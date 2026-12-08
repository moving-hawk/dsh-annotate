// Find an unfinished stand-alone !query in the text before a collapsed caret.
function detectBangTrigger(text, caretOffset) {
  if (typeof text !== 'string' || !Number.isSafeInteger(caretOffset) ||
      caretOffset < 1 || caretOffset > text.length) return null;
  var start = text.lastIndexOf('!', caretOffset - 1);
  // Off the line start a `!` needs real whitespace before it: text, punctuation
  // or an atomic chip that is flush against the bang must not open the picker.
  if (start < 0 || (start > 0 && !/\s/.test(text.charAt(start - 1)))) return null;
  var query = text.slice(start + 1, caretOffset);
  // The replaced span itself still never includes whitespace or an atomic chip.
  if (/[\s!\uFFFC]/.test(query) || text.charAt(caretOffset) === '!') return null;
  return {start: start, end: caretOffset, query: query};
}

// `opts` accepts raw `draft` or an already projected `inDraftIds` Set.
function filterPickerCandidates(items, query, opts) {
  var needle = normalizeText(query).replace(/!/g, '').toLowerCase();
  // Number-like queries are ID prefixes, not keywords. `!F`, `!F3`, `!F3-` and
  // `!F3-2` must only match formula IDs so a TeX body or note that merely
  // contains `f` and `3` can never leak into the popup.
  var isFormulaPrefix = /^f(?:\d+(?:-\d*)?)?$/.test(needle);
  var isNotePrefix = /^n(?:\d+(?:-\d*)?)?$/.test(needle);
  var isNumericPrefix = /^\d+(?:-\d*)?$/.test(needle);
  // `f3` means the third turn first; `f30` is only a longer prefix, never the
  // exact turn the user typed.
  var exactFormulaTurn = /^f(\d+)$/.test(needle) ? needle.slice(1) : null;
  var used = opts && opts.inDraftIds;
  if (!used) {
    used = new Set();
    var tokens = /!(F\d+-\d+|N?\d+-\d+)!/g, match,
        draft = String(opts && opts.draft || '');
    while ((match = tokens.exec(draft)) !== null) used.add(match[1]);
  }
  function fuzzy(value) {
    var text = normalizeText(value).toLowerCase();
    if (!needle || text.indexOf(needle) >= 0) return true;
    var at = 0;
    for (var i = 0; i < needle.length; i++) {
      at = text.indexOf(needle.charAt(i), at);
      if (at < 0) return false;
      at += 1;
    }
    return true;
  }
  function compareId(a, b) {
    var left = a.id.replace(/^N/, '').split('-'), right = b.id.replace(/^N/, '').split('-');
    return Number(left[0]) - Number(right[0]) || Number(left[1]) - Number(right[1]);
  }
  function toCandidate(item, kind) {
    var candidate = {kind: kind, id: item.id, item: item, token: '!' + item.id + '!',
      label: normalizeText(item.anchor && (item.anchor.quote || item.anchor.exact) || item.quote || item.exact || item.note),
      inDraft: used.has(item.id)};
    if (kind === 'note') candidate.hint = t('picker.noteHint');
    return candidate;
  }
  var pending = [], notes = [];
  (items || []).forEach(function(item) {
    if (!item || typeof item.id !== 'string' || !/^N?\d+-\d+$/.test(item.id)) return;
    if (isNote(item)) notes.push(item);
    else if (!item.sentAt) pending.push(item);
  });
  // Formula clips are a third candidate family: they already exist on the
  // assistant side, so they are offered after questions/batch/notes.
  var formulas = Array.isArray(opts && opts.formulas) ? opts.formulas : [];
  function formulaMatches(entry) {
    var id = String(entry.id || '').toLowerCase();
    if (isFormulaPrefix) return id.indexOf(needle) === 0;
    if (isNumericPrefix) return id.slice(1).indexOf(needle) === 0;
    if (!needle) return true;
    if (id.indexOf(needle) >= 0) return true;
    if (String(entry.turn == null ? '' : entry.turn).indexOf(needle) >= 0) return true;
    return fuzzy(entry.lead || '') || fuzzy(entry.tex || '');
  }
  function compareFormula(a, b) {
    var left = a.item, right = b.item;
    var leftExact = exactFormulaTurn !== null && String(left.turn == null ? '' : left.turn) === exactFormulaTurn ? 0 : 1;
    var rightExact = exactFormulaTurn !== null && String(right.turn == null ? '' : right.turn) === exactFormulaTurn ? 0 : 1;
    if (leftExact !== rightExact) return leftExact - rightExact;
    var leftId = /^[A-Za-z]?(\d+)-(\d+)$/.exec(a.id), rightId = /^[A-Za-z]?(\d+)-(\d+)$/.exec(b.id);
    return (leftId ? Number(leftId[1]) : Infinity) - (rightId ? Number(rightId[1]) : Infinity) ||
        (leftId ? Number(leftId[2]) : Infinity) - (rightId ? Number(rightId[2]) : Infinity);
  }
  function formulaCandidates(prefixOnly) {
    var out = [];
    for (var f = 0; f < formulas.length; f++) {
      var entry = formulas[f];
      if (!entry || typeof entry.id !== 'string' || !isFormulaId(entry.id)) continue;
      if (!formulaMatches(entry)) continue;
      out.push({
        kind: 'formula',
        id: entry.id,
        item: entry,
        token: '!' + entry.id + '!',
        label: normalizeText(entry.lead ? entry.lead + ' · ' + entry.tex : entry.tex),
        inDraft: used.has(entry.id),
        hint: t('picker.formulaHint')
      });
    }
    var formulaLimit = typeof getPluginSetting === 'function' ? getPluginSetting('pickerFormulaLimit') : 20;
    if (!(typeof formulaLimit === 'number' && formulaLimit > 0)) formulaLimit = 20;
    if (prefixOnly) {
      out.sort(compareFormula);
      if (out.length > formulaLimit)
        return needle === 'f' ? out.slice(-formulaLimit) : out.slice(0, formulaLimit);
      return out;
    }
    return out.length > formulaLimit ? out.slice(-formulaLimit) : out;
  }
  function candidates(group, kind) {
    return group.filter(function(item) {
      var anchor = item.anchor || {};
      return item.id.toLowerCase().indexOf(needle) >= 0 || fuzzy(anchor.quote || item.quote) ||
          fuzzy(anchor.exact || item.exact) || fuzzy(item.note);
    }).sort(compareId).map(function(item) { return toCandidate(item, kind); });
  }
  // A formula-id prefix offers formulas only: no pending questions, no batch
  // entry and no private notes, even when their text happens to match.
  if (isFormulaPrefix) return formulaCandidates(true);
  // A note-id prefix (`n`, `n3`, `n3-`, `n3-1`) only offers matching notes:
  // formulas and pending questions never mix in.
  if (isNotePrefix) {
    return notes.filter(function(item) {
      return item.id.toLowerCase().indexOf(needle) === 0;
    }).sort(compareId).map(function(item) { return toCandidate(item, 'note'); });
  }
  // A bare number (`2`, `2-`, `2-1`) is an ID prefix, never fuzzy text: a
  // question, note or formula that merely contains the digit must not appear.
  if (isNumericPrefix) {
    var numeric = pending.filter(function(item) {
      return item.id.toLowerCase().indexOf(needle) === 0;
    }).sort(compareId).map(function(item) { return toCandidate(item, 'pending'); });
    numeric = numeric.concat(notes.filter(function(item) {
      return item.id.slice(1).toLowerCase().indexOf(needle) === 0;
    }).sort(compareId).map(function(item) { return toCandidate(item, 'note'); }));
    return numeric.concat(formulaCandidates(true));
  }
  var result = candidates(pending, 'pending');
  var batchLabel = t('picker.batchLabel');
  if (pending.length >= 2 && ('all'.indexOf(needle) >= 0 || fuzzy(batchLabel)))
    result.push({kind: 'batch', token: '!all!', label: batchLabel});
  return result.concat(candidates(notes, 'note'), formulaCandidates(false));
}

// Body-level popup and capture arbitration; all edits use public shell CAS.
function createBangPicker(host, lifetime, store, composer, _actions) {
  var refreshJob = Symbol(), popup = null, displayed = null, dismissed = null, selected = 0;
  var composingEditor = null, attached = false, disposed = false, releases = [];
  // Formula rows keep their mounted Markdown/KaTeX root while they survive a
  // filter change, so `!F` -> `!F3` -> `!F3-2` reuses the same DOM node instead
  // of unmounting and remounting the formula (which flashes and collapses).
  var rowCache = new Map();
  // The popup stays anchored at the `!` that opened the current trigger cycle:
  // typing more characters must grow the query, never drag the popup right.
  var anchorRect = null, anchorOrigin = null;
  // Dragging a long formula's horizontal scrollbar must not be cancelled by
  // the popup's mousedown preventDefault, nor close the popup via focusout.
  var formulaScrollDrag = false, suppressScrollClick = false;

  function hasInlineMath(text) {
    return typeof text === 'string' && /\$[^$\n]+\$|\\\([^\n]+?\\\)/.test(text);
  }

  function unmountRow(entry) {
    if (!entry || !entry.mounted || !entry.mounted.length) return;
    // Fragment tests load this source without a renderer.
    if (typeof markdownUnmount === 'function') {
      entry.mounted.forEach(function(el) { markdownUnmount(el); });
    }
    entry.mounted = [];
  }

  function clearRows() {
    rowCache.forEach(function(entry) { unmountRow(entry); });
    rowCache.clear();
  }

  function editorOf(target) {
    var editor = target && target.closest && target.closest('[contenteditable], textarea, input');
    return editor && (editor.isContentEditable || editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') &&
        host.isComposerTarget(editor) ? editor : null;
  }

  function readContext() {
    var editor = editorOf(document.activeElement), sid = store.sessionId();
    if (!editor || editor === composingEditor || !sid ||
        (typeof host.currentSessionId === 'function' && host.currentSessionId() !== sid)) return null;
    var shell = host.shellOf(sid), snapshot = host.readSnapshot(shell);
    if (!snapshot || !Number.isSafeInteger(snapshot.draftRev) || isFrozenPhase(snapshot.phase) ||
        !shell || typeof shell.caretSpan !== 'function') return null;
    var draft = String(snapshot.draft || ''), units = host.draftProjection(shell, snapshot);
    var detect = draftDetectText(draft, units);
    if (detect === null) return null;
    var caret;
    try { caret = shell.caretSpan(); } catch (_) { return null; }
    if (!caret || caret.start !== caret.end) return null;
    var trigger = detectBangTrigger(detect, caret.end);
    if (!trigger) return null;
    var scopes = composerDraftScopes(draft, function(id) { return store.get(id); }, units);
    var inDraftIds = new Set(scopes.entries.map(function(entry) { return entry.id; }));
    // Formula tokens are not store records, so composerDraftScopes ignores
    // them; mark them here so the picker can show the already-used state.
    var formulaToken = /!(F\d+-\d+)!/g, formulaMatch;
    while ((formulaMatch = formulaToken.exec(draft)) !== null) inDraftIds.add(formulaMatch[1]);
    var formulas = _actions && typeof _actions.formulas === 'function' ? _actions.formulas() : [];
    var candidates = filterPickerCandidates(store.list(), trigger.query, {
      inDraftIds: inDraftIds,
      formulas: Array.isArray(formulas) ? formulas : []
    });
    return candidates.length ? {editor: editor, sid: sid, shell: shell, snapshot: snapshot,
      trigger: trigger, candidates: candidates} : null;
  }

  function close() {
    lifetime.cancel(refreshJob);
    formulaScrollDrag = false;
    suppressScrollClick = false;
    clearRows();
    anchorRect = null;
    anchorOrigin = null;
    if (popup && popup.parentNode) popup.parentNode.removeChild(popup);
    popup = null;
    displayed = null;
    dismissed = null;
    selected = 0;
  }

  function sameTrigger(a, b) {
    return !!a && !!b && a.sid === b.sid && a.editor === b.editor && a.shell === b.shell &&
        a.snapshot.draftRev === b.snapshot.draftRev && a.snapshot.draft === b.snapshot.draft &&
        a.trigger.start === b.trigger.start && a.trigger.end === b.trigger.end &&
        a.trigger.query === b.trigger.query;
  }

  function sameCandidates(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
      var left = a[i], right = b[i];
      if (!left || !right) return false;
      if (left.kind !== right.kind || left.token !== right.token ||
          !!left.inDraft !== !!right.inDraft || left.label !== right.label) return false;
      if (left.kind === 'formula') {
        var leftTex = left.item && left.item.tex != null ? String(left.item.tex) : '';
        var rightTex = right.item && right.item.tex != null ? String(right.item.tex) : '';
        var leftLead = left.item && left.item.lead != null ? String(left.item.lead) : '';
        var rightLead = right.item && right.item.lead != null ? String(right.item.lead) : '';
        if (leftTex !== rightTex || leftLead !== rightLead) return false;
      }
    }
    return true;
  }

  function pick(candidate) {
    var live = readContext();
    var valid = !!candidate && sameTrigger(displayed, live) && live.candidates.some(function(item) {
      return item.kind === candidate.kind && item.token === candidate.token;
    });
    close();
    if (!valid) return;
    var span = {start: live.trigger.start, end: live.trigger.end, draftRev: live.snapshot.draftRev};
    if (host.insertText(live.shell, candidate.token + ' ', span)) scheduleComposerUxScan(composer);
  }

  function measureAnchor() {
    if (!displayed) return null;
    var editor = displayed.editor, rect = null;
    // Selection geometry is read-only; the shell owns all coordinate mapping.
    try {
      var selection = window.getSelection();
      if (selection && selection.rangeCount && selection.isCollapsed && editor.contains(selection.anchorNode)) {
        var caret = selection.getRangeAt(0).getBoundingClientRect();
        if (caret.height || caret.width) rect = caret;
      }
    } catch (_) {}
    if (!rect) rect = editor.getBoundingClientRect();
    anchorRect = rect;
    anchorOrigin = {sid: displayed.sid, editor: displayed.editor, start: displayed.trigger.start};
    return rect;
  }

  // Lock the measurement to the first caret of this `!` trigger cycle; only a
  // new bang, another editor or an explicit scroll/resize remeasurement moves it.
  function anchoredRect() {
    if (!displayed) return null;
    if (anchorRect && anchorOrigin && anchorOrigin.sid === displayed.sid &&
        anchorOrigin.editor === displayed.editor && anchorOrigin.start === displayed.trigger.start) {
      return anchorRect;
    }
    anchorRect = null;
    anchorOrigin = null;
    return measureAnchor();
  }

  function position() {
    if (!popup || !displayed) return;
    var rect = anchoredRect();
    if (!rect) return;
    var margin = 8, gap = 5;
    var above = Math.max(0, rect.top - margin - gap), below = Math.max(0, window.innerHeight - rect.bottom - margin - gap);
    var openUp = above >= 180 || above >= below;
    popup.style.setProperty('--dshAnnoPickerAvailableHeight', (openUp ? above : below) + 'px');
    var maxWidth = Math.max(0, window.innerWidth - 2 * margin);
    popup.style.maxWidth = maxWidth + 'px';
    popup.style.left = Math.max(margin, Math.min(rect.left, window.innerWidth - popup.offsetWidth - margin)) + 'px';
    popup.style.top = openUp ? 'auto' : Math.max(margin, rect.bottom + gap) + 'px';
    popup.style.bottom = openUp ? Math.max(margin, window.innerHeight - rect.top + gap) + 'px' : 'auto';
  }

  // Scroll and resize change viewport coordinates, so the locked anchor is
  // stale: remeasure once and reposition.
  function reposition() {
    anchorRect = null;
    anchorOrigin = null;
    position();
  }

  function highlight(index, scroll) {
    var count = displayed.candidates.length;
    selected = (index + count) % count;
    Array.from(popup.children).forEach(function(row, i) {
      row.classList.toggle('is-active', i === selected);
      row.setAttribute('aria-selected', String(i === selected));
    });
    if (scroll) popup.children[selected].scrollIntoView({block: 'nearest'});
  }

  function createRow(candidate, formula) {
    var row = document.createElement('div');
    row.className = 'dshAnnoBangPickerOption is-' + candidate.kind +
      (candidate.inDraft ? ' is-used' : '') + (formula ? ' is-formula' : '');
    row.setAttribute('role', 'option');
    var token = document.createElement('span');
    token.className = 'dshAnnoBangPickerToken';
    token.textContent = candidate.token;
    var entry = {row: row, mounted: [], candidate: candidate, index: 0};
    function setTextOrMount(el, text) {
      if (hasInlineMath(text) && typeof markdownMount === 'function' &&
          markdownMount(el, text, {variant: 'compact'})) {
        entry.mounted.push(el);
      } else {
        el.textContent = text;
      }
    }
    var content;
    if (formula) {
      content = document.createElement('div');
      content.className = 'dshAnnoBangPickerFormula';
      content.setAttribute('data-dsh-anno-picker-formula', '1');
      var rendered = typeof markdownMount === 'function' &&
          markdownMount(content, '$$\n' + formula.tex + '\n$$', {variant: 'compact'});
      if (rendered) entry.mounted.push(content);
      else content.textContent = candidate.label;
    } else {
      content = document.createElement('span');
      content.className = 'dshAnnoBangPickerLabel';
      setTextOrMount(content, candidate.label);
    }
    row.append(token, content);
    var hintText = null;
    if (formula) {
      var lead = formula.lead == null ? '' : String(formula.lead);
      hintText = candidate.inDraft ?
        t('picker.inDraft') + (lead ? ' · ' + lead : '') : (lead || t('picker.formulaHint'));
    } else if (candidate.kind === 'note' || candidate.inDraft) {
      // Derived from the locale at paint time, never from `candidate.hint`: a row
      // repainted after a language switch must not reuse copy captured when the
      // candidate list was filtered.
      hintText = candidate.kind === 'note' ? t('picker.noteHint') : t('picker.inDraft');
    }
    if (hintText !== null) {
      var hint = document.createElement('span');
      hint.className = 'dshAnnoBangPickerHint';
      setTextOrMount(hint, hintText);
      row.appendChild(hint);
    }
    // Listeners are bound once per cached row; on reuse `entry.candidate` and
    // `entry.index` are updated instead of attaching duplicate handlers.
    row.addEventListener('mouseenter', function() {
      if (row.parentNode !== popup) return;
      highlight(entry.index, false);
    });
    row.addEventListener('click', function(event) {
      if (suppressScrollClick) {
        suppressScrollClick = false;
        return;
      }
      if (event.button === 0) pick(entry.candidate);
    });
    return entry;
  }

  function show(context) {
    var oldToken = displayed && displayed.candidates[selected] &&
        displayed.candidates[selected].token;
    var keep = displayed && displayed.sid === context.sid && displayed.trigger.start === context.trigger.start &&
        displayed.trigger.query === context.trigger.query;
    displayed = context;
    if (!popup) {
      popup = document.createElement('div');
      popup.className = 'dshAnnoBangPicker';
      popup.setAttribute('data-dsh-annotate', '');
      popup.setAttribute('role', 'listbox');
      popup.setAttribute('aria-label', t('picker.popupAria'));
      popup.style.position = 'fixed';
      // Keep the composer focused for row clicks, but never swallow a drag on
      // an actual horizontal scrollbar on a wide formula (below clientHeight).
      popup.addEventListener('mousedown', function(event) {
        var target = /** @type {Element|null} */ (event.target);
        var scroller = /** @type {HTMLElement|null} */ (
          target && typeof target.closest === 'function' ?
              target.closest('.dshAnnoBangPickerFormula') : null
        );
        if (scroller && typeof event.clientY === 'number' &&
            scroller.scrollWidth > scroller.clientWidth &&
            scroller.offsetHeight - scroller.clientHeight >= 3) {
          var rect = scroller.getBoundingClientRect();
          if (event.clientY > rect.top + scroller.clientHeight) {
            formulaScrollDrag = true;
            suppressScrollClick = true;
            return;
          }
        }
        suppressScrollClick = false;
        event.preventDefault();
      });
      document.body.appendChild(popup);
    }
    popup.setAttribute('aria-label', t('picker.popupAria'));
    // The wider popup gives formula rows room to breathe; the scroll container
    // inside each row keeps long equations from stretching the whole popup.
    popup.classList.toggle('has-formula', context.candidates.some(function(candidate) {
      return candidate.kind === 'formula';
    }));
    var formerScroll = popup.scrollTop;
    var liveKeys = new Set();
    var rows = context.candidates.map(function(candidate, index) {
      var formula = candidate.kind === 'formula' && candidate.item &&
          candidate.item.tex ? candidate.item : null;
      // The locale is part of the key: hints are copy captured when the row is
      // built, so a language switch must build new rows instead of reusing the
      // ones painted in the previous language.
      var key = candidate.kind + ':' + candidate.token + ':' + (candidate.inDraft ? '1' : '0') + ':' +
          getLocale() + ':' +
          (formula ? formula.tex + '\0' + (formula.lead || '') : candidate.label);
      liveKeys.add(key);
      var entry = rowCache.get(key);
      if (entry) entry.candidate = candidate;
      else {
        entry = createRow(candidate, formula);
        rowCache.set(key, entry);
      }
      entry.index = index;
      return entry.row;
    });
    // Only rows that left the new candidate list are torn down; surviving rows
    // keep their mounted KaTeX subtree untouched.
    rowCache.forEach(function(entry, key) {
      if (liveKeys.has(key)) return;
      rowCache.delete(key);
      unmountRow(entry);
    });
    popup.replaceChildren.apply(popup, rows);
    popup.scrollTop = keep ? formerScroll : 0;
    var index = keep ? context.candidates.findIndex(function(item) { return item.token === oldToken; }) : 0;
    highlight(Math.max(index, 0), false);
    position();
  }

  function update() {
    var context = readContext();
    if (sameTrigger(dismissed, context)) return;
    dismissed = null;
    if (!context) {
      close();
      return;
    }
    // Repeated `input`/`selectionchange`/`keyup` for the same trigger must not
    // destroy and rebuild the popup rows (or remount KaTeX) at all.
    if (popup && sameTrigger(displayed, context) &&
        sameCandidates(displayed.candidates, context.candidates)) return;
    show(context);
  }

  function scheduleUpdate() { if (!disposed) lifetime.frame(refreshJob, update); }

  // A language switch must rebuild the cached rows, because candidate identity
  // (trigger + candidate list) is unchanged and `update()` would skip them,
  // leaving hints in the previous language. The listbox label is repainted from
  // the mounted node even when the trigger context cannot be read any more, and
  // the already rendered context is a safe fallback: `show()` keeps the row
  // scroll offset, so a switch never scrolls the popup back to the top.
  function refreshLocale() {
    if (disposed || !popup) return;
    popup.setAttribute('aria-label', t('picker.popupAria'));
    var context = readContext() || displayed;
    if (!context) return;
    show(context);
  }

  function onKeydown(event) {
    var editor = editorOf(event.target);
    if (!popup || !editor || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        editor === composingEditor || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    var key = event.key;
    if (['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].indexOf(key) < 0) return;
    if (key !== 'Escape') {
      // A closing ! or caret move can precede the queued input refresh.
      var live = readContext();
      if (!live || displayed.sid !== live.sid || displayed.shell !== live.shell) { close(); return; }
      if (!sameTrigger(displayed, live) || !sameCandidates(displayed.candidates, live.candidates)) show(live);
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (key === 'Escape') {
      var previous = displayed;
      close();
      dismissed = previous;
    } else if (key === 'ArrowUp' || key === 'ArrowDown') highlight(selected + (key === 'ArrowUp' ? -1 : 1), true);
    else pick(displayed.candidates[selected]);
  }

  function attach() {
    if (attached || disposed) return;
    attached = true;
    releases.push(lifetime.listen(window, 'keydown', onKeydown, true));
    releases.push(lifetime.listen(window, 'input', function(event) {
      var editor = editorOf(event.target);
      if (!editor) return;
      if (event.isComposing || editor === composingEditor) close();
      else scheduleUpdate();
    }, true));
    releases.push(lifetime.listen(window, 'keyup', function(event) {
      // Some IMEs and hosts publish the Lexical snapshot after `input`; refresh
      // again on keyup (for `!` or while the popup is open) so the filter never
      // lags one keystroke behind. Navigation keys are handled by onKeydown.
      if (event.isComposing || ['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].indexOf(event.key) >= 0) return;
      if (!editorOf(event.target)) return;
      if (event.key === '!' || popup) scheduleUpdate();
    }, true));
    releases.push(lifetime.listen(window, 'compositionstart', function(event) {
      composingEditor = editorOf(event.target);
      if (composingEditor) close();
    }, true));
    releases.push(lifetime.listen(window, 'compositionend', function(event) {
      var editor = editorOf(event.target);
      if (!editor || editor !== composingEditor) return;
      composingEditor = null;
      scheduleUpdate();
    }, true));
    releases.push(lifetime.listen(window, 'pointerdown', function(event) {
      if (!popup || !popup.contains(event.target)) close();
    }, true));
    releases.push(lifetime.listen(window, 'focusout', function(event) {
      var editor = editorOf(event.target);
      if (!editor) return;
      if (composingEditor === editor) composingEditor = null;
      // A scrollbar drag takes focus out of the composer; keep the popup up.
      if (formulaScrollDrag) return;
      close();
    }, true));
    function endScrollDrag() {
      if (!formulaScrollDrag) return;
      formulaScrollDrag = false;
      if (displayed && displayed.editor && document.activeElement !== displayed.editor &&
          typeof displayed.editor.focus === 'function') {
        try { displayed.editor.focus({preventScroll: true}); } catch (_) {}
      }
    }
    releases.push(lifetime.listen(window, 'mouseup', endScrollDrag, true));
    releases.push(lifetime.listen(window, 'pointerup', endScrollDrag, true));
    releases.push(lifetime.listen(document, 'selectionchange', function() { if (popup) scheduleUpdate(); }));
    releases.push(lifetime.listen(window, 'scroll', reposition, true));
    releases.push(lifetime.listen(window, 'resize', reposition));
    var sid = store.sessionId();
    releases.push(lifetime.add(store.subscribe(function() {
      if (sid !== store.sessionId()) {
        sid = store.sessionId();
        composingEditor = null;
        close();
      } else if (popup) scheduleUpdate();
    })));
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    close();
    composingEditor = null;
    releases.splice(0).forEach(function(release) { release(); });
  }

  return {attach: attach, refresh: scheduleUpdate, refreshLocale: refreshLocale,
    close: close, isOpen: function() { return !!popup; }, dispose: dispose};
}
