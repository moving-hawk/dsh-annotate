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

  // Draft `!id!` tokens a rewrite may touch: the same scan and atomic skip
  // rules as rewriteDraftTags. Shares them with the "does this draft care?"
  // pre-flight checks, so a token inside a Quote, command, or foreign node is
  // never counted as affected (and then silently skipped by the rewrite).
  function editableDraftTokens(snapshot, units) {
    if (!snapshot || !units) return [];
    var draft = String(snapshot.draft || ''), tokens = [],
        re = /!(F\d+-\d+|N?\d+-\d+)!/g, match;
    while ((match = re.exec(draft)) !== null) {
      var id = match[1], start = match.index, end = re.lastIndex;
      if (units.some(function(unit) {
        return unit.offset < end && unit.offset + unit.length > start &&
            !(unit.source === 'annotate' && unit.ref === id && unit.offset === start &&
              unit.offset + unit.length === end);
      })) continue;
      tokens.push({id: id, start: start, end: end, text: match[0]});
    }
    return tokens;
  }

  // Undo the spans a failed pass already rewrote. They were applied
  // right-to-left, so restoring them left-to-right puts every span back at its
  // original offset. A span whose text no longer matches was changed by
  // someone else: stop instead of overwriting that concurrent edit.
  function revertDraftEdits(shell, edits, oldTexts, from) {
    for (var k = from; k < edits.length; k++) {
      var edit = edits[k], oldText = oldTexts[k];
      var cur = host.readSnapshot(shell);
      if (!cur || isFrozenPhase(cur.phase)) return false;
      if (String(cur.draft || '').slice(edit.start, edit.start + edit.text.length) !== edit.text)
        return false;
      var curUnits = projection(shell, cur);
      if (!curUnits) return false;
      var span = draftSpanToDetect(cur, edit.start, edit.start + edit.text.length, curUnits);
      if (!host.insertText(shell, oldText, span)) return false;
    }
    return true;
  }

  // Apply edits right-to-left so earlier clipboard offsets are still valid.
  // Each edit uses the latest revision, and leaves other sources' nodes intact.
  // A failure mid-way is not a partial rename: the applied spans are restored
  // before reporting the failure, so the draft keeps its original ids.
  function editDraft(shell, snapshot, units, edits, fallback) {
    if (!edits.length || !units || isFrozenPhase(snapshot.phase)) return false;
    var current = snapshot;
    var oldTexts = edits.map(function(edit) {
      return String(snapshot.draft || '').slice(edit.start, edit.end);
    });
    for (var i = edits.length - 1; i >= 0; i--) {
      var edit = edits[i];
      var liveUnits = projection(shell, current);
      if (!liveUnits || isFrozenPhase(current.phase)) {
        revertDraftEdits(shell, edits, oldTexts, i + 1);
        return false;
      }
      var span = draftSpanToDetect(current, edit.start, edit.end, liveUnits);
      if (!host.insertText(shell, edit.text, span)) {
        // A present, rejecting CAS endpoint must not be bypassed; compatibility
        // shells without one can fall back before any partial edit.
        var applied = i === edits.length - 1 && typeof shell.insertText !== 'function' &&
            writeDraftText(shell, snapshot, fallback, units);
        if (!applied) revertDraftEdits(shell, edits, oldTexts, i + 1);
        return !!applied;
      }
      if (i > 0) {
        current = host.readSnapshot(shell);
        if (!current) {
          revertDraftEdits(shell, edits, oldTexts, i);
          return false;
        }
      }
    }
    return true;
  }

  function rewriteDraftTags(changes, removeId, requireEdit) {
    var shell = currentShell(), snapshot = host.readSnapshot(shell);
    if (!snapshot || isFrozenPhase(snapshot.phase)) return false;
    var units = projection(shell, snapshot);
    if (!units) return false;
    var draft = String(snapshot.draft || ''), edits = [];
    editableDraftTokens(snapshot, units).forEach(function(token) {
      var start = token.start, end = token.end;
      if (token.id === removeId) {
        end = retainedSeparatorStart(draft, start, end, units);
        edits.push({start: start, end: end, text: ''});
        return;
      }
      var next = applyTagChanges(token.text, '', changes);
      if (next !== token.text) edits.push({start: start, end: end, text: next});
    });
    // A draft with nothing to rewrite is not a failed rewrite; only the chip
    // unbind paths that must really detach one token require an edit.
    if (!edits.length) return !requireEdit;
    var fallback = draft;
    for (var i = edits.length - 1; i >= 0; i--)
      fallback = fallback.slice(0, edits[i].start) + edits[i].text + fallback.slice(edits[i].end);
    var applied = editDraft(shell, snapshot, units, edits, fallback);
    scheduleChipScan();
    return applied;
  }

  function tagPosition(id) {
    var match = /^(N?)(\d+)-(\d+)$/.exec(String(id == null ? '' : id));
    if (!match) return null;
    return {note: match[1] === 'N', turn: Number(match[2]), c: Number(match[3])};
  }

  // Predict the exact {oldId: newId} map `store.remove(item.id)` will produce,
  // mirroring `renumberGroup` in core.js so pre-flight checks match the store.
  function predictedRenumberChanges(item) {
    if (!item || typeof store.list !== 'function') return null;
    var note = isNote(item), list = store.list(), group = [], offset = 0;
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      if (!entry || entry.id === item.id) continue;
      if (isNote(entry) !== note || entry.turn !== item.turn) continue;
      if (!note && entry.sentAt) {
        if (entry.c > offset) offset = entry.c;
        continue;
      }
      group.push(entry);
    }
    group.sort(function(a, b) {
      return (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0) ||
          (Number(a.c) || 0) - (Number(b.c) || 0) ||
          (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0);
    });
    var changes = /** @type {Record<string, string>} */ (Object.create(null));
    for (var j = 0; j < group.length; j++) {
      var c = offset + j + 1;
      var nextId = (note ? 'N' : '') + item.turn + '-' + c;
      if (group[j].c !== c || group[j].id !== nextId) changes[group[j].id] = nextId;
    }
    return changes;
  }

  function draftHasContent(snapshot) {
    if (!snapshot) return false;
    if (typeof snapshot.draft !== 'string' || snapshot.draft.length > 0) return true;
    return Array.isArray(snapshot.occurrences) && snapshot.occurrences.length > 0;
  }

  function rawDraftMentionsAffected(snapshot, item, changes) {
    var draft = String(snapshot && snapshot.draft || '');
    var re = /!(F\d+-\d+|N?\d+-\d+)!/g, match;
    while ((match = re.exec(draft)) !== null) {
      if (match[1] === item.id || (changes && changes[match[1]])) return true;
    }
    var occurrences = Array.isArray(snapshot && snapshot.occurrences) ? snapshot.occurrences : [];
    return occurrences.some(function(occ) {
      return occ && occ.source === 'annotate' &&
          (occ.ref === item.id || (changes && !!changes[occ.ref]));
    });
  }

  // A draft token that names `item` itself cannot be repaired by a renumber:
  // after the delete it would point at no record at all, while the freed id can
  // already be handed to a different record. Only an exact token hit counts,
  // with the same scan and atomic skip rules as `rewriteDraftTags`; without a
  // projection the raw text and the `annotate` occurrences are the only
  // evidence available, and both are treated as a hit.
  function draftSelfReference(snapshot, units, item) {
    if (!snapshot || !item) return false;
    if (units) return editableDraftTokens(snapshot, units).some(function(token) {
      return token.id === item.id;
    });
    var draft = String(snapshot.draft || '');
    var re = /!(F\d+-\d+|N?\d+-\d+)!/g, match;
    while ((match = re.exec(draft)) !== null) {
      if (match[1] === item.id) return true;
    }
    var occurrences = Array.isArray(snapshot.occurrences) ? snapshot.occurrences : [];
    return occurrences.some(function(occurrence) {
      return occurrence && occurrence.source === 'annotate' && occurrence.ref === item.id;
    });
  }

  // A renumber only rewrites draft tags that name a record which actually
  // moves, so the references to *later* siblings are the whole draft state at
  // risk. With a usable projection only an editable token naming a moving
  // record counts; when the draft is non-empty and its projection is
  // unavailable (`units === null`), every delete predicted to renumber a
  // sibling (or whose raw draft names an affected id) is affected, so deleteAnno
  // never rewrites or mutates the store past an opaque draft.
  function draftRenumberAffected(snapshot, units, item) {
    if (!snapshot || !item) return false;
    var note = isNote(item);
    var changes = predictedRenumberChanges(item);
    if (!units) {
      if (!draftHasContent(snapshot)) return false;
      if (typeof snapshot.draft !== 'string') return true;
      if (!changes || Object.keys(changes).length > 0) return true;
      return rawDraftMentionsAffected(snapshot, item, changes);
    }
    return editableDraftTokens(snapshot, units).some(function(token) {
      if (token.id === item.id) return false;
      if (changes) return !!changes[token.id];
      var position = tagPosition(token.id);
      if (!position || position.note !== note || position.turn !== item.turn ||
          position.c <= item.c) return false;
      var target = typeof store.get === 'function' ? store.get(token.id) : null;
      return !!target && isNote(target) === note && (note || !target.sentAt);
    });
  }

  // The same map with keys and values swapped: applied to a draft that already
  // carries the post-delete ids, it restores the pre-delete ones.
  function invertChanges(changes) {
    var inverse = /** @type {Record<string, string>} */ (Object.create(null));
    if (changes) {
      Object.keys(changes).forEach(function(id) { inverse[changes[id]] = id; });
    }
    return inverse;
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

  function deleteAnno(id, _anchorEl, occurrence) {
    if (!id) return false;
    actions.detectSent();
    // A formula clip is not a stored annotation record: deleting its chip is
    // only an unbind of this draft occurrence, never a record removal.
    if (isFormulaId(id)) {
      var unbound = occurrence ? unlinkOccurrence(id, occurrence) : rewriteDraftTags(null, id, true);
      if (unbound) actions.onDeleted();
      actions.scheduleChipDock(40);
      return !!unbound;
    }
    var item = store.get(id);
    if (occurrence && !unlinkOccurrence(id, occurrence)) return false;
    if (!item) {
      var stale = occurrence || rewriteDraftTags(null, id, true);
      actions.scheduleChipDock(40);
      return !!stale;
    }
    // Clicking the composer chip × only unlinks that draft chip; the stored
    // question or note record always stays intact.
    if (occurrence) {
      actions.onDeleted();
      actions.scheduleChipDock(40);
      return true;
    }
    if (isQuestion(item) && item.sentAt) {
      var unlinked = rewriteDraftTags(null, id, true);
      if (unlinked) actions.onDeleted();
      actions.scheduleChipDock(40);
      return !!unlinked;
    }
    var shell = currentShell(), snapshot = shell ? host.readSnapshot(shell) : null;
    // A host rebind or a failed read returns no snapshot at all, and
    // "unreadable" is not "empty": the freed id can also be handed to a new
    // record immediately, so a draft this pass cannot inspect could resurrect as
    // a citation of a different record. Every record delete needs a readable
    // draft, not only the renumbering ones.
    if (!snapshot) {
      actions.toast(t('draft.unreadable'));
      return false;
    }
    var units = projection(shell, snapshot);
    if (draftSelfReference(snapshot, units, item)) {
      // The draft names the record being removed: no renumber keeps that token
      // meaningful, and the host offers no guaranteed semantic draft rollback,
      // so compensating a half-applied rewrite could strand it on a record it
      // does not describe. The user detaches it first, then deletes.
      actions.toast(t('draft.detachFirst'));
      return false;
    }
    var changes = predictedRenumberChanges(item);
    if (draftRenumberAffected(snapshot, units, item)) {
      // Later references do have a deterministic new id, so the draft is
      // rewritten first and the store is only mutated once that write landed.
      // A frozen phase, an unavailable projection, or an unpredictable renumber
      // map leaves no guaranteed rollback: fail closed before either side
      // changes.
      if (!changes || !units || isFrozenPhase(snapshot.phase) ||
          !rewriteDraftTags(changes, null, false)) {
        actions.toast(t('draft.detachFirst'));
        return false;
      }
      // The draft now names exactly the post-delete ids, so the store write must
      // land on those ids. A refused write (quota, privacy mode, throwing stub)
      // leaves memory and disk untouched; the draft is put back through the
      // inverse map as a best effort.
      var removed;
      try {
        removed = store.remove(item.id);
      } catch (_) {
        removed = false;
      }
      if (removed === false || removed == null) {
        rewriteDraftTags(invertChanges(changes), null, false);
        return false;
      }
      // The rewritten tags are plain text until a scan promotes them back to
      // native chips; do it now so a send inside the 16ms timer window cannot
      // serialize the stale `!id!` text.
      scanChips();
      actions.onDeleted();
      return true;
    }
    // No draft token is affected, so the delete is a single store write: either
    // the record disappears from memory and disk together, or nothing changes.
    var written;
    try {
      written = store.remove(item.id);
    } catch (_) {
      written = false;
    }
    if (written === false || written == null) return false;
    actions.onDeleted();
    return true;
  }

  // The codec expands a chip into the annotation's reference block (which
  // ends with a newline), so the user's text becomes the next-line comment.
  //
  // Referencing an already-sent question cannot reuse its number: the sent
  // record is immutable history. The send path creates a new pending copy under
  // the anchor's source turn once and serializes the new id, so the source
  // marker and the message reference share one cluster with the old record.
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
      var body = String(item.note || '').trim();
      return ' ' + annotationRowText(noteCopy) + (body ? body + '\n' : '');
    }
    if (!isQuestion(item)) return '';
    var target = item;
    if (item.sentAt) {
      var copyId = requoteToSourceTurn(item.id);
      if (copyId) target = store.get(copyId) || item;
    }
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

  // A pending copy of one sent question, created by an earlier attempt at this
  // send (the codec is retried, the draft is kept on failure).
  function pendingRequoteOf(id) {
    var pending = store.pending();
    for (var i = pending.length - 1; i >= 0; i--) {
      var item = pending[i];
      if (Array.isArray(item.previousTags) && item.previousTags[0] === id) return item;
    }
    return null;
  }

  // Create (or reuse) a pending copy of a sent question under its source turn.
  // The copy keeps the old anchor and chains previousTags, while the old record
  // stays untouched. Returns the copy id, or '' when the record is not a sent
  // question.
  function requoteToSourceTurn(id) {
    var item = store.get(id);
    if (!isQuestion(item) || !item.sentAt) return '';
    var target = pendingRequoteOf(item.id);
    if (!target) {
      var turn = (item.anchor && item.anchor.sourceTurn) || item.turn || host.lastTurn() || 1;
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
      // A refused write must not serialize an id no record backs.
      if (!target) return '';
    }
    return target.id;
  }

  // The codec runs during send and must allocate the id it serializes. A
  // subsequent scan can reuse that pending item; the record is written before
  // the draft names it and withdrawn again if that draft write fails.
  // Keyed by the note object and validated against the live record: records are
  // immutable here (a mutation replaces the ones it touches), so an unrelated
  // write keeps both identities and the cache survives it, while a rename or an
  // id handed to another note changes the object and misses. A cached copy is
  // reused only while the store still holds that exact object as an unsent
  // question, so a stale entry can never quote a different record.
  function pendingNoteCopy(note) {
    var cached = note ? noteCodecCopies.get(note) : null;
    if (!cached) return null;
    return store.get(cached.id) === cached && isQuestion(cached) && !cached.sentAt ? cached : null;
  }

  function noteCopyCandidate(note) {
    var turn = (note.anchor && note.anchor.sourceTurn) || note.turn || host.lastTurn() || 1;
    var tag = store.nextTag(turn, 'question');
    return {id: tag.id, turn: turn, c: tag.c, type: 'question', sentAt: null,
      createdAt: Date.now(), updatedAt: Date.now(), note: '',
      anchor: JSON.parse(JSON.stringify(note.anchor || {})), previousTags: []};
  }

  function noteCodecCopy(note) {
    var existing = pendingNoteCopy(note);
    if (existing) return existing;
    var copy = store.add(noteCopyCandidate(note));
    if (!copy) return null;
    noteCodecCopies.set(note, copy);
    return copy;
  }

  function copyNoteReference(note, start, end, snapshot, shell, units) {
    var existing = pendingNoteCopy(note);
    var copy = existing || noteCopyCandidate(note);
    var body = String(note.note || '').trim();
    var replacement = '!' + copy.id + '!' + (body ? ' ' + body : '');
    // Persist the copy before the draft names it: a refused write must never
    // leave the composer referencing an id no record backs, and the failure is
    // reported while the typed note index stays as it was.
    if (!existing && !store.add(copy)) {
      actions.toast(t('editor.saveFailed'));
      return false;
    }
    if (!replaceText(shell, snapshot, units, start, end, replacement)) {
      // The draft write failed, so the record it was created for is withdrawn;
      // a refused withdrawal leaves a visible, deletable pending record rather
      // than a dangling token.
      if (!existing) store.remove(copy.id);
      return false;
    }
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
    onInput: onComposerInput, reset: reset, deleteAnno: deleteAnno};
}

function isFrozenPhase(phase) {
  return phase === 'adjudicating' || phase === 'submitting' || phase === 'sending';
}
