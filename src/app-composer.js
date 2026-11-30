// Composer projection, reference codec, and annotation mutations.
function createComposer(host, lifetime, store, actions) {
  var noteCodecCopies = new Map();
  var scanBlock = null;
  var CHIP_BUDGET = 32;
  var CHIP_RETRIES = 3;

  function currentShell() { return host.shellOf(store.sessionId()); }

  function applyTagChanges(text, skipId, changes) {
    return String(text == null ? '' : text).replace(/!(F\d+-\d+|N?\d+-\d+)!/g,
        function(token, id) {
          return id !== skipId && changes && changes[id] ? '!' + changes[id] + '!' : token;
        });
  }

  function snapshotKey(snapshot) {
    return [snapshot.draftRev, snapshot.phase, snapshot.draft, store.version()];
  }

  function sameKey(a, b) {
    return a && b && a.every(function(value, index) { return value === b[index]; });
  }

  function projection(shell, snapshot) {
    return host.draftProjection(shell, snapshot);
  }

  function overlapsAtomic(units, start, end) {
    return units.some(function(unit) { return unit.offset < end && unit.offset + unit.length > start; });
  }

  // Whole-draft compatibility fallback is permitted only when it won't flatten
  // a foreign reference, a Quote, or a claimed command.
  function writeDraftText(shell, snapshot, text, units) {
    if (!units || units.some(function(unit) { return unit.source !== 'annotate'; })) return false;
    var fresh = host.readSnapshot(shell);
    if (!fresh || fresh.draftRev !== snapshot.draftRev || fresh.draft !== snapshot.draft ||
        isFrozenPhase(fresh.phase)) return false;
    try { shell.setDraft(text); } catch (_) { return false; }
    fresh = host.readSnapshot(shell);
    return !!fresh && fresh.draft === text;
  }

  function retainedSeparatorStart(draft, at, end, units) {
    var before = at > 0 ? draft.charAt(at - 1) : '';
    if (draft.charAt(end) === ' ' && (before === '' || /\s/.test(before)) &&
        !overlapsAtomic(units, end, end + 1)) return end + 1;
    return end;
  }

  // Apply edits right-to-left so earlier clipboard offsets are still valid.
  // Each edit uses the latest revision, and leaves other sources' nodes intact.
  function editDraft(shell, snapshot, units, edits, fallback) {
    if (!edits.length || !units || isFrozenPhase(snapshot.phase)) return false;
    var current = snapshot;
    for (var i = edits.length - 1; i >= 0; i--) {
      var edit = edits[i];
      var liveUnits = projection(shell, current);
      if (!liveUnits || isFrozenPhase(current.phase)) return false;
      var span = draftSpanToDetect(current, edit.start, edit.end, liveUnits);
      if (!host.insertText(shell, edit.text, span)) {
        // A present, rejecting CAS endpoint must not be bypassed; compatibility
        // shells without one can fall back before any partial edit.
        return i === edits.length - 1 && typeof shell.insertText !== 'function' &&
            writeDraftText(shell, snapshot, fallback, units);
      }
      if (i > 0) {
        current = host.readSnapshot(shell);
        if (!current) return false;
      }
    }
    return true;
  }

  function rewriteDraftTags(changes, removeId) {
    var shell = currentShell(), snapshot = host.readSnapshot(shell);
    if (!snapshot || isFrozenPhase(snapshot.phase)) return false;
    var units = projection(shell, snapshot);
    if (!units) return false;
    var draft = String(snapshot.draft || ''), edits = [],
        re = /!(F\d+-\d+|N?\d+-\d+)!/g, match;
    while ((match = re.exec(draft)) !== null) {
      var id = match[1], start = match.index, end = re.lastIndex;
      if (units.some(function(unit) {
        return unit.offset < end && unit.offset + unit.length > start &&
            !(unit.source === 'annotate' && unit.ref === id && unit.offset === start &&
              unit.offset + unit.length === end);
      })) continue;
      if (id === removeId) {
        end = retainedSeparatorStart(draft, start, end, units);
        edits.push({start: start, end: end, text: ''});
      } else {
        var next = applyTagChanges(match[0], '', changes);
        if (next !== match[0]) edits.push({start: start, end: end, text: next});
      }
    }
    var fallback = draft;
    for (var i = edits.length - 1; i >= 0; i--)
      fallback = fallback.slice(0, edits[i].start) + edits[i].text + fallback.slice(edits[i].end);
    var applied = editDraft(shell, snapshot, units, edits, fallback);
    if (edits.length) scheduleChipScan();
    return applied;
  }

  function findOccurrence(snapshot, id, wanted) {
    return (snapshot.occurrences || []).find(function(occurrence) {
      if (occurrence.source !== 'annotate' || occurrence.ref !== id) return false;
      return wanted.occurrenceId != null ? occurrence.occurrenceId === wanted.occurrenceId :
          occurrence.offset === wanted.offset && occurrence.length === wanted.length;
    });
  }

  function unlinkOccurrence(id, wanted) {
    var shell = currentShell(), snapshot = host.readSnapshot(shell);
    if (!snapshot || isFrozenPhase(snapshot.phase)) return false;
    var occurrence = findOccurrence(snapshot, id, wanted);
    if (!occurrence) return false;
    var units = projection(shell, snapshot);
    if (!units) return false;
    var draft = String(snapshot.draft || ''), start = occurrence.offset;
    var end = retainedSeparatorStart(draft, start, start + occurrence.length, units);
    return editDraft(shell, snapshot, units, [{start: start, end: end, text: ''}],
        draft.slice(0, start) + draft.slice(end));
  }

  function draftStillReferences(id) {
    var shell = currentShell(), snapshot = host.readSnapshot(shell);
    if (!snapshot) return true;  // Do not delete on an unverifiable draft.
    if ((snapshot.occurrences || []).some(function(o) { return o.source === 'annotate' && o.ref === id; }))
      return true;
    var units = projection(shell, snapshot);
    if (!units) return true;
    var token = '!' + id + '!', draft = String(snapshot.draft || ''), at = -1;
    while ((at = draft.indexOf(token, at + 1)) >= 0) {
      if (!overlapsAtomic(units, at, at + token.length)) return true;
    }
    return false;
  }

  function deleteAnno(id, anchorEl, occurrence) {
    if (!id) return false;
    var anchorRect = actions.anchorRectOf(anchorEl);
    actions.detectSent();
    // A formula clip is not a stored annotation record: deleting its chip is
    // only an unbind of this draft occurrence, never a record removal.
    if (isFormulaId(id)) {
      var unbound = occurrence ? unlinkOccurrence(id, occurrence) : rewriteDraftTags(null, id);
      if (unbound) {
        actions.onDeleted();
        actions.toast('已移除公式引用 !' + id + '!', anchorEl, anchorRect);
      }
      actions.scheduleChipDock(40);
      return !!unbound;
    }
    var item = store.get(id);
    if (occurrence && !unlinkOccurrence(id, occurrence)) return false;
    if (!item) {
      var stale = occurrence || rewriteDraftTags(null, id);
      if (stale) actions.toast('已移除失效引用 !' + id + '!', anchorEl, anchorRect);
      actions.scheduleChipDock(40);
      return !!stale;
    }
    if ((isQuestion(item) && item.sentAt) || (occurrence && draftStillReferences(id))) {
      var unlinked = occurrence || rewriteDraftTags(null, id);
      if (unlinked && item.sentAt) {
        actions.onDeleted();
        actions.toast('已移除引用 !' + id + '!，已发送的追问记录保留', anchorEl, anchorRect);
      }
      actions.scheduleChipDock(40);
      return !!unlinked;
    }
    var changes;
    try { changes = store.remove(item.id); } catch (_) { return false; }
    if (changes === false || changes == null) return false;
    rewriteDraftTags(changes, occurrence ? null : item.id);
    actions.onDeleted();
    return true;
  }

  function movePendingTo(turn) {
    var changes;
    try { changes = store.movePendingTo(turn); } catch (_) { return false; }
    if (!changes) return false;
    rewriteDraftTags(changes);
    return true;
  }

  // The codec expands a chip into the annotation's reference block (which
  // ends with a newline), so the user's text becomes the next-line comment.
  //
  // Referencing an already-sent question cannot reuse its number: the record
  // belongs to an older question turn. The send path creates the current-turn
  // copy once and serializes the new id, so the source marker and the message
  // reference share one cluster with the old record.
  //
  // A private note index (`!N2-1!`) is copied the same way when the send
  // happens before the chip scan replaced it: the message carries the new
  // question row plus the note body as the comment.
  function serializeAnnotation(ref) {
    // A formula clip is sent as the lightweight inline token; the user bubble
    // decorates it back into a hoverable/jumpable capsule.
    if (isFormulaId(ref)) return ' !' + ref + '! ';
    var item = store.get(ref);
    if (isNote(item)) {
      var noteCopy = noteCodecCopy(item);
      if (!noteCopy) return '';
      actions.rememberInflightRef(noteCopy.id);
      var body = String(item.note || '').trim();
      return ' ' + annotationRowText(noteCopy) + (body ? body + '\n' : '');
    }
    if (!isQuestion(item)) return '';
    var target = item;
    if (item.sentAt) {
      var copyId = requoteToCurrentTurn(item.id);
      if (copyId) target = store.get(copyId) || item;
    }
    // The host is serializing this exact id into the prompt now. Keep it out of
    // renumbering until the sent message (or its echo) is observable.
    actions.rememberInflightRef(target.id);
    return ' ' + annotationRowText(target);
  }

  function annotationReference(id) {
    return {
      source: 'annotate',
      ref: id,
      label: id,
      appearance: 'session',
      clipboardText: '!' + id + '!'
    };
  }

  // A pending current-turn copy of one sent question, created by an earlier
  // attempt at this send (the codec is retried, the draft is kept on failure).
  function pendingRequoteOf(id) {
    var pending = store.pending();
    for (var i = pending.length - 1; i >= 0; i--) {
      var item = pending[i];
      if (Array.isArray(item.previousTags) && item.previousTags[0] === id) return item;
    }
    return null;
  }

  // Create (or reuse) the current-turn copy of a sent question. The copy keeps
  // the old anchor and chains previousTags, while the old record stays
  // untouched. Returns the copy id, or '' when the record is not a sent
  // question.
  function requoteToCurrentTurn(id) {
    var item = store.get(id);
    if (!isQuestion(item) || !item.sentAt) return '';
    var target = pendingRequoteOf(item.id);
    if (!target) {
      var turn = host.lastTurn() + 1;
      var tag = store.nextTag(turn, 'question');
      target = store.add({
        id: tag.id,
        turn: turn,
        c: tag.c,
        type: 'question',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        sentAt: null,
        note: '',
        anchor: JSON.parse(JSON.stringify(item.anchor || {})),
        previousTags: [item.id].concat(Array.isArray(item.previousTags) ? item.previousTags : [])
      });
    }
    return target.id;
  }

  // The codec runs during send and must allocate the id it serializes. A
  // subsequent scan can reuse that pending item, but must not consume its link
  // or persist a new item until the corresponding draft edit has succeeded.
  function pendingNoteCopy(note) {
    var existing = noteCodecCopies.get(note);
    return existing && !existing.sentAt && store.get(existing.id) === existing ? existing : null;
  }

  function noteCopyCandidate(note) {
    var turn = host.lastTurn() + 1;
    var tag = store.nextTag(turn, 'question');
    return {id: tag.id, turn: turn, c: tag.c, type: 'question', sentAt: null,
      createdAt: Date.now(), updatedAt: Date.now(), note: '',
      anchor: JSON.parse(JSON.stringify(note.anchor)), previousTags: []};
  }

  function noteCodecCopy(note) {
    var existing = pendingNoteCopy(note);
    if (existing) return existing;
    var copy = store.add(noteCopyCandidate(note));
    noteCodecCopies.set(note, copy);
    return copy;
  }

  function copyNoteReference(note, start, end, snapshot, shell, units) {
    var existing = pendingNoteCopy(note);
    var copy = existing || noteCopyCandidate(note);
    var body = String(note.note || '').trim();
    var replacement = '!' + copy.id + '!' + (body ? ' ' + body : '');
    if (!replaceText(shell, snapshot, units, start, end, replacement)) return false;
    if (!existing) store.add(copy);
    noteCodecCopies.delete(note);
    return true;
  }

  function registerAnnotationSource() {
    host.registerSource({
      trigger: '@', name: 'annotate', showGroupTitle: false,
      candidates: function() { return Promise.resolve([]); },
      onPick: function() { return undefined; },
      openReference: function(_session, reference) { actions.jumpTo(reference.ref); return true; },
      codec: {
        clipboardText: function(ref) {
          return isFormulaId(ref) || isQuestion(store.get(ref)) ? '!' + ref + '!' : '';
        },
        serialize: function(ref) { return Promise.resolve(serializeAnnotation(ref)); }
      }
    });
  }

  function resolveTagExpression(expression) {
    var items = store.list();
    if (/^all$/i.test(expression)) {
      return store.pending()
          .slice()
          .sort(function(a, b) {
            return (a.createdAt || 0) - (b.createdAt || 0);
          })
          .map(function(item) {
            return item.id;
          });
    }
    var parsed = /^(\d+)-(?:\*|\[([0-9,\-\s]+)\])$/.exec(expression);
    if (!parsed) return [];
    var turn = parseInt(parsed[1], 10);
    if (expression.indexOf('*') >= 0) {
      return items
          .filter(function(item) {
            return isQuestion(item) && item.turn === turn;
          })
          .sort(function(a, b) {
            return (a.c || 0) - (b.c || 0);
          })
          .map(function(item) {
            return item.id;
          });
    }
    var candidates = items.filter(function(item) {
      return isQuestion(item) && item.turn === turn;
    }).sort(function(a, b) { return a.c - b.c; });
    var ids = new Set();
    String(parsed[2] || '').split(',').forEach(function(part) {
      part = part.trim();
      var range = /^(\d+)-(\d+)$/.exec(part);
      if (range) {
        var from = Number(range[1]), to = Number(range[2]);
        candidates.forEach(function(item) {
          if (item.c >= from && item.c <= to) ids.add(item.id);
        });
      } else if (/^\d+$/.test(part)) {
        var id = turn + '-' + part;
        if (isQuestion(store.get(id))) ids.add(id);
      }
    });
    return Array.from(ids);
  }

  // Convert a clipboard range into the detect projection the host expects for
  // insertion: every atomic occurrence before the target takes one unit.
  function draftSpanToDetect(snapshot, start, end, units) {
    function offset(pos) {
      var shift = 0;
      units.forEach(function(unit) {
        if (unit.offset + unit.length <= pos) shift += unit.length - 1;
      });
      return pos - shift;
    }
    return {start: offset(start), end: offset(end), draftRev: snapshot.draftRev};
  }

  function replaceText(shell, snapshot, units, start, end, text) {
    var draft = String(snapshot.draft || '');
    return editDraft(shell, snapshot, units, [{start: start, end: end, text: text}],
        draft.slice(0, start) + text + draft.slice(end));
  }

  function firstSpecial(draft, units) {
    var re = /!(all|\d+-(?:\*|\[[0-9,\-\s]+\]))!/gi, match;
    while ((match = re.exec(draft)) !== null) {
      if (overlapsAtomic(units, match.index, re.lastIndex)) continue;
      var ids = resolveTagExpression(match[1]);
      if (ids.length) return {start: match.index, end: re.lastIndex,
        text: ids.map(function(id) { return '!' + id + '!'; }).join(' ')};
    }
    return null;
  }

  function firstChipToken(draft, units) {
    var re = /!(F\d+-\d+|N?\d+-\d+)!/g, match;
    while ((match = re.exec(draft)) !== null) {
      if (overlapsAtomic(units, match.index, re.lastIndex)) continue;
      var id = match[1], item = store.get(id);
      var formula = !item && isFormulaId(id) && typeof actions.getFormula === 'function' ?
          actions.getFormula(id) : null;
      if (isNote(item) || isQuestion(item) || formula)
        return {item: item, formula: formula, start: match.index, end: re.lastIndex};
    }
    return null;
  }

  function scanChips() {
    var shell = currentShell(), snapshot = host.readSnapshot(shell);
    if (!snapshot || isFrozenPhase(snapshot.phase)) return;
    lifetime.cancel('chipScan');
    var inserted = false;
    for (var pass = 0; pass < CHIP_BUDGET; pass++) {
      var key = snapshotKey(snapshot);
      var failures = scanBlock && sameKey(scanBlock.key, key) ? scanBlock.failures : 0;
      if (failures > CHIP_RETRIES) break;
      var units = projection(shell, snapshot);
      if (!units) break;
      var draft = String(snapshot.draft || '');
      var special = firstSpecial(draft, units), applied = false;
      if (special) applied = replaceText(shell, snapshot, units, special.start, special.end, special.text);
      // A stale or unsupported expansion must not block a later plain reference.
      var token = !applied && firstChipToken(draft, units);
      if (token) {
        if (token.formula) {
          try {
            applied = shell.insertReference(annotationReference(token.formula.id),
                draftSpanToDetect(snapshot, token.start, token.end, units)) === true;
          } catch (_) {}
        } else if (isNote(token.item)) {
          applied = copyNoteReference(token.item, token.start, token.end, snapshot, shell, units);
        } else {
          try {
            applied = shell.insertReference(annotationReference(token.item.id),
                draftSpanToDetect(snapshot, token.start, token.end, units)) === true;
          } catch (_) {}
        }
      }
      if (!special && !token) { scanBlock = null; break; }
      if (applied) inserted = true;
      var next = host.readSnapshot(shell);
      if (!next || isFrozenPhase(next.phase)) break;
      if (!applied || (snapshot.draftRev === next.draftRev && snapshot.draft === next.draft)) {
        scanBlock = {key: key, failures: failures + 1};
        if (failures < CHIP_RETRIES || !sameKey(key, snapshotKey(next))) scheduleChipScan();
        break;
      }
      scanBlock = null;
      snapshot = next;
    }
    // Only a pass that consumed its full edit budget may continue for leftovers.
    if (pass === CHIP_BUDGET) scheduleChipScan();
    actions.stripTitles();
    if (inserted && typeof lifetime.frame === 'function')
      lifetime.frame('chipStrip', actions.stripTitles);
    actions.scheduleChipDock(inserted ? 0 : 60);
  }

  function scheduleChipScan() { lifetime.later(scanChips, 16, 'chipScan'); }

  function onComposerInput(event) {
    if (event && !event.isComposing && host.isComposerTarget(event.target)) {
      scheduleChipScan();
      actions.scheduleChipDock(40);
    }
  }

  function reset() { scanBlock = null; noteCodecCopies.clear(); }

  return {register: registerAnnotationSource, scan: scanChips, schedule: scheduleChipScan,
    onInput: onComposerInput, reset: reset, deleteAnno: deleteAnno, movePendingTo: movePendingTo};
}

function isFrozenPhase(phase) {
  return phase === 'adjudicating' || phase === 'submitting' || phase === 'sending';
}
