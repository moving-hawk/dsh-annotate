  // Every plugin overlay lives directly under <body>, outside the host's drag
  // rows. macOS Desktop only excludes explicitly declared regions, so each
  // interactive card opts out of window dragging on its own visible rectangle.
  function bodyOverlay(className, dragExclude) {
    var element = document.createElement('div');
    element.className = className;
    element.setAttribute('data-dsh-annotate', '');
    if (dragExclude !== false) element.setAttribute('data-window-drag-exclude', '');
    document.body.appendChild(element);
    return element;
  }

// Note editor, hover tip, cluster chooser, and toast.
function createAnnotationOverlays(host, lifetime, store, actions) {
  // Keep a fixed-position card inside the viewport. Shared by the editor and
  // the hint bubble so both use the same margin contract.
  var state = {editor: null, editorPayload: null, editorPos: null, tip: null, tipKey: '',
    tipResizeObserver: null, formulaTipId: '', formulaTipPending: '',
    outlineTipId: '', outlineTipPending: '', chooser: null,
    chooserKey: null, toast: null, toastAnchor: null, toastAnchorRect: null};
  var unbindDrag = function() {};
  // Same-session, in-memory note drafts. This is deliberately not persisted:
  // switching sessions or disposing the app drops every staged draft.
  var noteDrafts = new Map();

  // The record id is reassigned by renumberGroup, so an editor draft must key
  // on the immutable anchor (plus creation time) instead of `anno.id`.
  function anchorDraftKey(anchor) {
    if (!anchor) return '';
    var exact = anchor.exact != null ? anchor.exact : anchor.quote;
    return String(anchor.messageKey || '') + ':' +
        (typeof anchor.offset === 'number' ? anchor.offset : '') + ':' +
        String(exact == null ? '' : exact);
  }

  function noteDraftKey(payload) {
    if (!payload) return '';
    var anno = payload.anno;
    if (anno) {
      if (anno.anchor) return 'note:' + String(anno.createdAt || '') + ':' + anchorDraftKey(anno.anchor);
      // Only a payload without an anchor has no stable identity left: fall back
      // to the (mutable) id rather than sharing one draft across every note.
      return anno.id ? 'id:' + anno.id : '';
    }
    if (!payload.anchor) return '';
    return 'anchor:' + anchorDraftKey(payload.anchor);
  }

  function clampToViewport(element, left, top, margin) {
    var pad = typeof margin === 'number' ? margin : 8;
    var maxLeft = Math.max(pad, window.innerWidth - element.offsetWidth - pad);
    var maxTop = Math.max(pad, window.innerHeight - element.offsetHeight - pad);
    return {
      left: Math.max(pad, Math.min(left, maxLeft)),
      top: Math.max(pad, Math.min(top, maxTop))
    };
  }

  function bindDrag(handle, target, onEnd) {
    var stopDrag = function() {};
    var unlisten = lifetime.listen(handle, 'mousedown', function(event) {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      stopDrag();
      var start = target.getBoundingClientRect();
      var offsetX = event.clientX - start.left;
      var offsetY = event.clientY - start.top;
      var offMove = lifetime.listen(document, 'mousemove', function(next) {
        var placed = clampToViewport(target, next.clientX - offsetX, next.clientY - offsetY);
        target.style.left = placed.left + 'px';
        target.style.top = placed.top + 'px';
      }, false, true);
      var offUp = lifetime.listen(document, 'mouseup', function() {
        stopDrag();
        onEnd();
      }, false, true);
      stopDrag = function() { offUp(); offMove(); };
    }, false, true);
    return function() { stopDrag(); unlisten(); };
  }

  // `keepDraft` is used only by an outside click, where the text was just
  // staged. Every explicit leave (Cancel, Esc, save) discards the cached draft
  // for that editor key, as does resetting the session.
  function closeEditor(keepDraft) {
    if (!keepDraft && state.editorKey) noteDrafts.delete(state.editorKey);
    unbindDrag();
    unbindDrag = function() {};
    if (state.editor && state.editor.parentNode) state.editor.parentNode.removeChild(state.editor);
    state.editor = null;
    state.editorPayload = null;
    state.editorKey = '';
    state.editorInitial = '';
    state.editorTextarea = null;
  }

  function editorText() {
    if (!state.editorTextarea) return '';
    var value = state.editorTextarea.value;
    return String(value == null ? '' : value);
  }

  function stashEditorDraft() {
    var text = editorText();
    if (!state.editorKey) return false;
    // Emptying the box or reverting to the saved value is an explicit discard:
    // drop any earlier staged draft so reopening cannot resurrect it.
    if (text.trim() === '' || text === state.editorInitial) {
      noteDrafts.delete(state.editorKey);
      return false;
    }
    noteDrafts.set(state.editorKey, text);
    return true;
  }

  // Only private notes have an editor now. Questions are created by marking
  // the source passage and are referenced by typing their id in the composer.
  function openEditor(payload) {
    if (!payload) return;
    var noteItem = payload.anno && isNote(payload.anno) ? payload.anno : null;
    if (payload.anno && !noteItem) return;
    if (!noteItem && payload.type !== 'note') return;
    closeEditor();
    actions.hideBar();
    var card = bodyOverlay('dshAnnoEditor');
    card.addEventListener('mousedown', function(event) {
      event.stopPropagation();
    });

    var title = document.createElement('div');
    title.className = 'dshAnnoEditorTitle';
    var titleText = document.createElement('span');
    titleText.textContent = noteItem ?
        t('editor.editTitle', {id: noteItem.id}) : t('editor.newTitle');
    var titleMeta = document.createElement('span');
    titleMeta.style.cssText =
        'font-weight:400;font-size:11px;color:var(--dsw-alias-label-tertiary,#7a7a80);';
    if (noteItem) {
      titleMeta.textContent = locationText(noteItem.anchor);
    } else if (payload.anchor) {
      titleMeta.textContent = t('editor.newMeta', {turn: payload.anchor.sourceTurn});
    }
    title.appendChild(titleText);
    title.appendChild(titleMeta);

    var quote = document.createElement('div');
    quote.className = 'dshAnnoEditorQuote';
    quote.textContent = '“' +
        truncate(
            normalizeText(noteItem ? noteItem.anchor.quote : payload.quote), 220) +
        '”';

    var textarea = document.createElement('textarea');
    textarea.placeholder = t('editor.placeholder');
    var draftKey = noteDraftKey(payload);
    var initialNote = noteItem ? String(noteItem.note || '') : '';
    var cachedDraft = draftKey ? noteDrafts.get(draftKey) : '';
    textarea.value = cachedDraft !== undefined && cachedDraft !== '' ? cachedDraft : initialNote;
    textarea.addEventListener('keydown', function(event) {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeEditor();
        return;
      }
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
        event.preventDefault();
        saveEditor(textarea.value);
      }
    });

    var foot = document.createElement('div');
    foot.className = 'dshAnnoEditorFoot';
    var hint = document.createElement('span');
    hint.className = 'dshAnnoEditorHint';
    hint.textContent = t('editor.hint');
    var actionRow = document.createElement('span');
    actionRow.style.cssText = 'display:inline-flex;gap:6px;';
    var cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'dshAnnoBtn dshAnnoBtnSecond';
    cancel.textContent = t('editor.cancel');
    cancel.addEventListener('click', function() {
      closeEditor();
    });
    var save = document.createElement('button');
    save.type = 'button';
    save.className = 'dshAnnoBtn';
    save.textContent = t('editor.save');
    save.addEventListener('click', function() {
      saveEditor(textarea.value);
    });
    actionRow.appendChild(cancel);
    actionRow.appendChild(save);
    foot.appendChild(hint);
    foot.appendChild(actionRow);

    card.appendChild(title);
    card.appendChild(quote);
    card.appendChild(textarea);
    card.appendChild(foot);
    state.editor = card;
    state.editorPayload = payload;
    state.editorKey = draftKey;
    state.editorInitial = initialNote;
    state.editorTextarea = textarea;

    var rect = payload.rect || {left: window.innerWidth / 2 - 196, top: 120, bottom: 160};
    var height = card.offsetHeight;
    var left = state.editorPos ? state.editorPos.left : rect.left;
    var top = state.editorPos ? state.editorPos.top : rect.top - height - 10;
    if (!state.editorPos && top < 8) top = rect.bottom + 10;
    var placed = clampToViewport(card, left, top);
    card.style.left = placed.left + 'px';
    card.style.top = placed.top + 'px';

    // The title row is the drag handle; the position is reused next time so
    // the editor stays where the user put it.
    unbindDrag = bindDrag(title, card, function() {
      state.editorPos = {
        left: parseFloat(card.style.left) || 8,
        top: parseFloat(card.style.top) || 8
      };
    });
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }

  function saveEditor(note) {
    var payload = state.editorPayload;
    if (!payload) return;
    var value = String(note == null ? '' : note);
    var stored = false;
    if (payload.mode === 'edit' && payload.anno && isNote(payload.anno)) {
      stored = store.updateNote(payload.anno.id, value) !== false;
    } else if (payload.mode === 'new' && payload.type === 'note' && payload.anchor) {
      stored = !!actions.addAnnotation(payload.anchor, value, [], 'note');
    }
    if (!stored) {
      // The write failed (quota, storage unavailable, a throwing shim): keep the
      // editor open with the typed text instead of discarding a note the user
      // cannot recover, and say why once.
      toast(t('editor.saveFailed'), state.editor, anchorRectOf(state.editor));
      return;
    }
    closeEditor();
    actions.decorateAll();
  }

  // ---------- tooltip ----------
  function hideTip() {
    lifetime.cancel('tipHide');
    lifetime.cancel('tipReposition');
    if (state.tipResizeObserver) {
      try {
        state.tipResizeObserver.disconnect();
      } catch (_) {
      }
      state.tipResizeObserver = null;
    }
    // A pending formula or outline preview belongs to the tip surface too:
    // replacing it with another hint (or closing the session) must not resurrect it.
    lifetime.cancel('formulaTipShow');
    lifetime.cancel('outlineTipShow');
    state.formulaTipPending = '';
    state.outlineTipPending = '';
    if (state.tip) {
      // A Markdown note owns a React root inside the tooltip; the root has to be
      // unmounted even though the host node is about to be removed.
      var rich = state.tip.querySelectorAll('[data-dsh-anno-tip-rich]');
      for (var i = 0; i < rich.length; i++) markdownUnmount(rich[i]);
      if (state.tip.parentNode) state.tip.parentNode.removeChild(state.tip);
    }
    state.tip = null;
    state.tipKey = '';
    state.formulaTipId = '';
    state.formulaTipPending = '';
    state.outlineTipId = '';
    state.outlineTipPending = '';
  }

  // ---------- formula clip hover preview ----------
  // The capsule/chip is the trigger; the preview opens only after a deliberate
  // 350ms dwell, and any pointer move away or click cancels it. A fast sweep
  // across a reference must never flash a card.
  function formulaTargetOf(target) {
    if (!target || typeof target.closest !== 'function') return null;
    var ref = target.closest('[data-dsh-anno-formula-ref]');
    if (ref) {
      var refId = ref.getAttribute('data-dsh-anno-formula-ref');
      if (isFormulaId(refId)) return {id: refId, element: ref};
    }
    var chip = target.closest('[data-composer-chip="annotate"]');
    if (chip && host.isComposerTarget(chip)) {
      var chipId = formulaChipId(chip);
      if (chipId) return {id: chipId, element: chip};
    }
    return null;
  }

  function cancelFormulaTip() {
    lifetime.cancel('formulaTipShow');
    state.formulaTipPending = '';
  }

  function showFormulaTip(entry, element) {
    if (!entry || !element || element.isConnected === false) return;
    var key = 'formula:' + entry.id;
    if (state.tip && state.tipKey === key) {
      lifetime.cancel('tipHide');
      return;
    }
    hideTip();
    var tip = bodyOverlay('dshAnnoTip is-formula');
    tip.addEventListener('mouseenter', function() {
      lifetime.cancel('tipHide');
    });
    tip.addEventListener('mouseleave', hideTipSoon);
    var rawLead = normalizeText(entry.lead);
    var limit = typeof readHoverContextLimit === 'function' ? readHoverContextLimit() : 180;
    var lead = rawLead ? (typeof truncateMathSafe === 'function' ?
        truncateMathSafe(rawLead, limit) :
        (rawLead.length > limit ? truncate(rawLead, limit) : rawLead)) : '';
    if (lead) {
      var sub = document.createElement('div');
      sub.className = 'dshAnnoTipLead';
      if ((/\$[^$\n]+\$|\\\([^\n]+?\\\)/.test(lead) ||
          (typeof looksLikeMarkdown === 'function' && looksLikeMarkdown(lead))) &&
          typeof markdownMount === 'function') {
        sub.setAttribute('data-dsh-anno-tip-rich', '');
        if (!markdownMount(sub, lead, {variant: 'compact'})) {
          sub.removeAttribute('data-dsh-anno-tip-rich');
          sub.textContent = lead;
        }
      } else {
        sub.textContent = lead;
      }
      tip.appendChild(sub);
    }
    var body = document.createElement('div');
    body.className = 'dshAnnoTipFormula';
    body.setAttribute('data-dsh-anno-tip-rich', '');
    var tex = String(entry.tex == null ? '' : entry.tex);
    // The official renderer is an enhancement: without it the raw TeX still
    // shows, and markdownUnmount() is a no-op for a plain-text container.
    if (!markdownMount(body, '$$\n' + tex + '\n$$', {variant: 'compact'}))
      body.textContent = tex;
    tip.appendChild(body);
    var rect = anchorRectOf(element) || element.getBoundingClientRect();
    placeTip(tip, rect);
    state.tip = tip;
    state.tipKey = key;
    state.formulaTipId = entry.id;
    lifetime.cancel('tipHide');
    watchTipSize(tip, function() {
      if (element.isConnected === false) return null;
      return anchorRectOf(element) || element.getBoundingClientRect();
    });
  }

  // ---------- outline pill hover preview ----------
  function cancelItemTip() {
    lifetime.cancel('outlineTipShow');
    state.outlineTipPending = '';
  }

  function showItemTip(item, element) {
    if (!item || !item.id || !element || element.isConnected === false) return;
    var key = 'outline:' + item.id;
    if (state.tip && state.tipKey === key) {
      lifetime.cancel('tipHide');
      return;
    }
    hideTip();
    var tip = bodyOverlay('dshAnnoTip is-outline-preview');
    tip.addEventListener('mouseenter', function() {
      lifetime.cancel('tipHide');
    });
    tip.addEventListener('mouseleave', function(event) {
      var related = /** @type {any} */ (event && event.relatedTarget);
      var relatedEl = related && related.nodeType === 3 ? related.parentElement : related;
      if (relatedEl && typeof tip.contains === 'function' && tip.contains(relatedEl)) return;
      hideTipSoon();
      var intoOutline = relatedEl && typeof relatedEl.closest === 'function' &&
          relatedEl.closest('.dshAnnoOutline');
      if (!intoOutline && actions && typeof actions.onOutlineTipLeave === 'function') {
        try {
          actions.onOutlineTipLeave(event);
        } catch (_) {
        }
      }
    });
    var rawQuote = String(item.anchor && (item.anchor.quote || item.anchor.exact) || '');
    var limit = typeof readHoverContextLimit === 'function' ? readHoverContextLimit() : 180;
    var normalizedQuote = normalizeText(rawQuote);
    var quote = normalizedQuote ? (typeof truncateMathSafe === 'function' ?
        truncateMathSafe(rawQuote, limit) :
        (normalizedQuote.length > limit ? truncate(normalizedQuote, limit) : normalizedQuote)) : '';
    if (quote) {
      var quoteEl = document.createElement('div');
      quoteEl.className = 'dshAnnoTipQuote';
      var quoteRich = (/\$[^$\n]+\$|\\\([^\n]+?\\\)|\$\$[\s\S]+?\$\$/.test(quote) ||
          (typeof looksLikeMarkdown === 'function' && looksLikeMarkdown(quote))) &&
          typeof markdownMount === 'function';
      if (quoteRich) {
        quoteEl.className = 'dshAnnoTipQuote dshAnnoTipRich dshAnnoRich';
        quoteEl.setAttribute('data-dsh-anno-tip-rich', '');
        if (!markdownMount(quoteEl, quote, {variant: 'compact'})) {
          quoteEl.className = 'dshAnnoTipQuote';
          quoteEl.removeAttribute('data-dsh-anno-tip-rich');
          quoteEl.textContent = quote;
        }
      } else {
        quoteEl.textContent = quote;
      }
      tip.appendChild(quoteEl);
    }
    var noteText = String(item.note || '').trim();
    if (noteText) {
      var noteEl = document.createElement('div');
      noteEl.className = 'dshAnnoTipContext';
      var noteRich = (/\$[^$\n]+\$|\\\([^\n]+?\\\)|\$\$[\s\S]+?\$\$/.test(noteText) ||
          (typeof looksLikeMarkdown === 'function' && looksLikeMarkdown(noteText))) &&
          typeof markdownMount === 'function';
      if (noteRich) {
        noteEl.className = 'dshAnnoTipContext dshAnnoTipRich dshAnnoRich';
        noteEl.setAttribute('data-dsh-anno-tip-rich', '');
        if (!markdownMount(noteEl, noteText, {variant: 'compact'})) {
          noteEl.className = 'dshAnnoTipContext';
          noteEl.removeAttribute('data-dsh-anno-tip-rich');
          noteEl.textContent = noteText;
        }
      } else {
        noteEl.textContent = noteText;
      }
      tip.appendChild(noteEl);
    }
    if (!tip.firstChild) {
      if (tip.parentNode) tip.parentNode.removeChild(tip);
      return;
    }
    var rect = anchorRectOf(element) || element.getBoundingClientRect();
    placeTip(tip, rect);
    state.tip = tip;
    state.tipKey = key;
    state.outlineTipId = item.id;
    lifetime.cancel('tipHide');
    watchTipSize(tip, function() {
      if (element.isConnected === false) return null;
      return anchorRectOf(element) || element.getBoundingClientRect();
    });
  }

  function hoverDelayMs() {
    var delay = typeof getPluginSetting === 'function' ? getPluginSetting('hoverDelayMs') : 350;
    return typeof delay === 'number' && isFinite(delay) && delay >= 0 ? delay : 350;
  }

  function scheduleItemTip(item, element) {
    if (typeof getPluginSetting === 'function' && getPluginSetting('enableOutlineHover') === false)
      return false;
    if (!item || !item.id || !element || element.isConnected === false) return false;
    var key = 'outline:' + item.id;
    if (state.tip && state.tipKey === key) {
      lifetime.cancel('tipHide');
      return true;
    }
    if (state.outlineTipPending === item.id && lifetime.has('outlineTipShow')) return true;
    lifetime.cancel('outlineTipShow');
    if (state.tip) hideTip();
    var delay = hoverDelayMs();
    if (delay === 0) {
      state.outlineTipPending = '';
      showItemTip(item, element);
      return true;
    }
    state.outlineTipPending = item.id;
    lifetime.later(function() {
      state.outlineTipPending = '';
      showItemTip(item, element);
    }, delay, 'outlineTipShow');
    return true;
  }

  function leaveItemTip(element, event) {
    var related = event && event.relatedTarget;
    var relatedEl = related && related.nodeType === 3 ? related.parentElement : related;
    if (relatedEl && element && typeof element.contains === 'function' &&
        element.contains(relatedEl)) return;
    cancelItemTip();
    if (state.outlineTipId) {
      var intoTip = relatedEl && state.tip && typeof state.tip.contains === 'function' &&
          state.tip.contains(relatedEl);
      if (!intoTip) hideTipSoon();
    }
  }

  function scheduleFormulaTip(target) {
    if (typeof getPluginSetting === 'function' && getPluginSetting('enableFormulaHover') === false)
      return false;
    var hit = formulaTargetOf(target);
    if (!hit) return false;
    // A hidden/foreign bubble (or a detached element) must not preview.
    if (!host.inSession(hit.element) && !host.isComposerTarget(hit.element)) return false;
    var entry = actions.getFormula && actions.getFormula(hit.id);
    if (!entry) return false;
    var key = 'formula:' + entry.id;
    // The same card is already up: only a pending hide needs cancelling.
    if (state.tip && state.tipKey === key) {
      lifetime.cancel('tipHide');
      return true;
    }
    // Crossing child nodes of one capsule must not restart the dwell.
    if (state.formulaTipPending === entry.id && lifetime.has('formulaTipShow')) return true;
    lifetime.cancel('formulaTipShow');
    if (state.tip) hideTip();
    var delay = hoverDelayMs();
    if (delay === 0) {
      state.formulaTipPending = '';
      showFormulaTip(entry, hit.element);
      return true;
    }
    state.formulaTipPending = entry.id;
    lifetime.later(function() {
      state.formulaTipPending = '';
      showFormulaTip(entry, hit.element);
    }, delay, 'formulaTipShow');
    return true;
  }

  // One annotation can be drawn as several underline segments (inline code,
  // links, TeX, emphasis split the DOM). The hover bubble belongs to the whole
  // range, so its identity is the decoration's cluster key, never one segment.
  function tipKeyOf(mark) {
    if (!mark || !mark.getAttribute) return '';
    return mark.getAttribute('data-dsh-anno-cluster') ||
        mark.getAttribute('data-dsh-anno-tags') || '';
  }

  function tipMarksFor(key) {
    var out = [];
    if (!key) return out;
    var marks = host.queryAll('.dshAnnoMark');
    for (var i = 0; i < marks.length; i++) {
      var markKey = tipKeyOf(marks[i]);
      if (markKey === key) out.push(marks[i]);
    }
    return out;
  }

  // Bounding box of every segment of one annotation (a multi-line range spans
  // lines; the union is what the bubble centres on).
  function tipUnion(marks) {
    /** @type {{left:number, top:number, right:number, bottom:number, width:number, height:number}|null} */
    var union = null;
    for (var i = 0; i < marks.length; i++) {
      var rect = marks[i].getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) continue;
      if (!union) {
        union = {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          width: 0,
          height: 0
        };
      } else {
        union.left = Math.min(union.left, rect.left);
        union.top = Math.min(union.top, rect.top);
        union.right = Math.max(union.right, rect.right);
        union.bottom = Math.max(union.bottom, rect.bottom);
      }
    }
    if (!union) return null;
    union.width = union.right - union.left;
    union.height = union.bottom - union.top;
    return union;
  }

  function placeTip(tip, union) {
    if (!tip || !union) return;
    var margin = 8;
    // A cap left by an earlier pass is only dropped when the card no longer
    // needs to scroll. Clearing and re-writing the same `max-height` on every
    // ResizeObserver callback forces a synchronous layout each frame and can
    // re-trigger the observer forever.
    var capped = !!tip.style.maxHeight;
    if (capped && typeof tip.scrollHeight === 'number' && typeof tip.clientHeight === 'number' &&
        tip.scrollHeight <= tip.clientHeight + 1) {
      tip.style.maxHeight = '';
    }
    var width = tip.offsetWidth, height = tip.offsetHeight;
    var viewportWidth = window.innerWidth, viewportHeight = window.innerHeight;
    var seat = composerSeatRect();
    var maxLeft = Math.max(margin, viewportWidth - margin - width);
    var maxTop = Math.max(margin, viewportHeight - margin - height);

    function clamp(value, min, max) {
      return Math.max(min, Math.min(value, max));
    }

    function overlapsSeat(left, top, w, h) {
      if (!seat) return false;
      return left < seat.right + margin && left + w > seat.left - margin &&
          top < seat.bottom + margin && top + h > seat.top - margin;
    }

    var centerLeft = clamp(Math.round(union.left + union.width / 2 - width / 2), margin, maxLeft);
    var centerTop = clamp(Math.round(union.top + union.height / 2 - height / 2), margin, maxTop);

    // 1. Above
    var aboveTop = Math.round(union.top - margin - height);
    if (aboveTop >= margin && !overlapsSeat(centerLeft, aboveTop, width, height)) {
      tip.style.left = centerLeft + 'px';
      tip.style.top = aboveTop + 'px';
      return;
    }

    // 2. Below
    var belowTop = Math.round(union.bottom + margin);
    if (belowTop + height <= viewportHeight - margin &&
        !overlapsSeat(centerLeft, belowTop, width, height)) {
      tip.style.left = centerLeft + 'px';
      tip.style.top = belowTop + 'px';
      return;
    }

    // 3. Right
    var rightLeft = Math.round(union.right + margin);
    if (rightLeft + width <= viewportWidth - margin &&
        centerTop >= margin && centerTop + height <= viewportHeight - margin &&
        !overlapsSeat(rightLeft, centerTop, width, height)) {
      tip.style.left = rightLeft + 'px';
      tip.style.top = centerTop + 'px';
      return;
    }

    // 4. Left
    var leftLeft = Math.round(union.left - margin - width);
    if (leftLeft >= margin &&
        centerTop >= margin && centerTop + height <= viewportHeight - margin &&
        !overlapsSeat(leftLeft, centerTop, width, height)) {
      tip.style.left = leftLeft + 'px';
      tip.style.top = centerTop + 'px';
      return;
    }

    // 5. All four sides lack room: constrain maxHeight on the taller vertical side
    // so the tip scrolls internally without ever covering the anchor.
    var aboveAvail = Math.floor(union.top - 2 * margin);
    var belowLimit = seat ? Math.min(viewportHeight - margin, seat.top - margin) :
        viewportHeight - margin;
    var belowAvail = Math.floor(belowLimit - union.bottom - margin);
    var avail = Math.max(aboveAvail, belowAvail);
    if (avail >= 60) {
      var nextMaxHeight = avail + 'px';
      if (tip.style.maxHeight !== nextMaxHeight) tip.style.maxHeight = nextMaxHeight;
      var cappedHeight = Math.min(tip.offsetHeight, avail);
      var cappedTop = aboveAvail >= belowAvail ?
          Math.max(margin, Math.round(union.top - margin - cappedHeight)) :
          Math.round(union.bottom + margin);
      tip.style.left = centerLeft + 'px';
      tip.style.top = cappedTop + 'px';
      return;
    }

    // 6. Extreme fallback: clamp inside the viewport.
    var fallbackTop = clamp(aboveTop, margin, maxTop);
    if (seat && overlapsSeat(centerLeft, fallbackTop, width, height)) {
      fallbackTop = clamp(Math.round(seat.top - margin - height), margin, maxTop);
    }
    tip.style.left = centerLeft + 'px';
    tip.style.top = fallbackTop + 'px';
  }

  function watchTipSize(tip, anchorRectFn) {
    // A fresh tip replaces the watched one even when the caller skipped
    // hideTip(): drop the previous observer instead of leaking it.
    if (state.tipResizeObserver) {
      try {
        state.tipResizeObserver.disconnect();
      } catch (_) {
      }
      state.tipResizeObserver = null;
    }
    var repositioning = false;
    var lastWidth = tip.offsetWidth, lastHeight = tip.offsetHeight;
    function reposition() {
      if (repositioning || state.tip !== tip || tip.isConnected === false) return;
      // A same-size callback is not a real layout change; placing again would
      // only churn styles (and, with a max-height clamp, layout).
      if (tip.offsetWidth === lastWidth && tip.offsetHeight === lastHeight) return;
      lastWidth = tip.offsetWidth;
      lastHeight = tip.offsetHeight;
      var rect = typeof anchorRectFn === 'function' ? anchorRectFn() : null;
      if (!rect) return;
      repositioning = true;
      try {
        placeTip(tip, rect);
      } finally {
        repositioning = false;
      }
    }
    if (typeof window.ResizeObserver === 'function') {
      try {
        var observer = new window.ResizeObserver(reposition);
        observer.observe(tip);
        state.tipResizeObserver = observer;
      } catch (_) {
        state.tipResizeObserver = null;
      }
    }
    if (typeof lifetime.frame === 'function') {
      lifetime.frame('tipReposition', reposition);
    }
  }

  function showTip(target) {
    var key = tipKeyOf(target);
    // Another segment of the annotation already on screen: keep it, do not
    // rebuild (the pointer may cross several segments without a gap).
    if (key && state.tip && state.tipKey === key) {
      lifetime.cancel('tipHide');
      return;
    }
    var ids =
        (target.getAttribute('data-dsh-anno-tags') || target.getAttribute('data-dsh-anno-tag') ||
         '').split(/\s+/);
    hideTip();
    var tip = bodyOverlay('dshAnnoTip is-note');
    tip.addEventListener('mouseenter', function() {
      lifetime.cancel('tipHide');
    });
    tip.addEventListener('mouseleave', hideTipSoon);
    ids.forEach(function(id) {
      var item = store.get(id);
      if (!item) return;
      var note = document.createElement('div');
      note.className = 'dshAnnoTipNote';
      // A pending question has no comment yet: its text is whatever the user
      // types under the reference, and only a sent question gets it back-filled.
      // Hovering the source marker shows only the record's own text: a note's
      // note, or the comment a sent question received. The whole user message
      // is not repeated here (the sidebar keeps the full history).
      var noteText = String(item.note || '').trim();
      if (noteText && looksLikeMarkdown(noteText)) {
        // The header stays a plain text prefix (existing innerText contracts
        // keep matching); only the note body is rendered as Markdown.
        var head = t('tip.head', {
          kind: t(isNote(item) ? 'history.kindNote' : 'history.kindQuestion'),
          id: id
        });
        var rich = document.createElement('div');
        rich.className = 'dshAnnoTipRich dshAnnoRich';
        rich.setAttribute('data-dsh-anno-tip-rich', '');
        if (markdownMount(rich, noteText, {variant: 'compact'})) {
          note.textContent = head;
          note.appendChild(rich);
        } else {
          // No official renderer: degrade to the plain text we always showed.
          note.textContent = head + noteText;
        }
      } else if (isNote(item))
        note.textContent = t('tip.note', {kind: t('history.kindNote'), id: id,
          text: noteText || t('tip.noNote')});
      else if (!item.sentAt)
        note.textContent = t('tip.pending', {kind: t('history.kindQuestion'), id: id});
      else
        note.textContent = t('tip.note', {kind: t('history.kindQuestion'), id: id,
          text: noteText || t('tip.noComment')});
      tip.appendChild(note);
    });
    if (!tip.firstChild) {
      if (tip.parentNode) tip.parentNode.removeChild(tip);
      return;
    }
    var union = tipUnion(tipMarksFor(key)) || target.getBoundingClientRect();
    placeTip(tip, union);
    state.tip = tip;
    state.tipKey = key;
    watchTipSize(tip, function() {
      if (target.isConnected === false) return null;
      return tipUnion(tipMarksFor(key)) || target.getBoundingClientRect();
    });
  }

  function hideTipSoon() {
    lifetime.cancel('tipHide');
    lifetime.later(hideTip, 140, 'tipHide');
  }

  function composerTopEdge() {
    var seat = host.composerSeat();
    return seat ? seat.getBoundingClientRect().top : window.innerHeight;
  }

  function hideChooser() {
    if (state.chooser && state.chooser.parentNode)
      state.chooser.parentNode.removeChild(state.chooser);
    state.chooser = null;
    state.chooserKey = null;
  }

  function chooseCluster(key, id) {
    if (!key || !id) return;
    clusterPicks.set(key, id);
    actions.onPickChanged();
    hideChooser();
  }

  function deleteClusterItem(id) {
    if (!id) return;
    actions.deleteAnno(id);
    hideChooser();
  }

  function showChooser(key, anchorEl, visibleId) {
    if (!key) return;
    var members = clusterMembers.get(key);
    if (!members || !members.length) return;
    if (state.chooser && state.chooserKey === key) {
      hideChooser();
      return;
    }
    hideChooser();
    hideTip();
    var card = bodyOverlay('dshAnnoChooser');
    card.addEventListener('mousedown', function(event) {
      event.stopPropagation();
    });

    var head = document.createElement('div');
    head.className = 'dshAnnoChooserHead';
    head.textContent = members.length > 1 ?
        t('chooser.headMany', {count: members.length}) : t('chooser.head');
    card.appendChild(head);

    for (var i = 0; i < members.length; i++) {
      var id = members[i].id;
      var item = store.get(id);
      if (!item) continue;
      var row = document.createElement('div');
      row.className = 'dshAnnoChooserRow' + (id === visibleId ? ' is-visible' : '');
      row.setAttribute('data-dsh-anno-choice', id);
      var tag = document.createElement('span');
      tag.className = 'dshAnnoChooserTag';
      tag.textContent = id;
      row.appendChild(tag);
      if (isNote(item) || !item.sentAt) {
        var badge = document.createElement('span');
        badge.className = 'dshAnnoChooserBadge';
        badge.textContent = t('chooser.thisTurn');
        row.appendChild(badge);
      }
      var note = document.createElement('span');
      note.className = 'dshAnnoChooserNote';
      note.textContent = String(item.note || '').trim() || t('chooser.noNote');
      row.appendChild(note);
      if (isNote(item) || !item.sentAt) {
        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'dshAnnoChooserDel';
        del.title = t('chooser.delete');
        del.setAttribute('data-dsh-anno-choice-delete', id);
        del.textContent = '✕';
        del.addEventListener('click', function(event) {
          event.preventDefault();
          event.stopPropagation();
          var current = /** @type {HTMLElement|null} */ (event.currentTarget);
          var target = current && current.getAttribute('data-dsh-anno-choice-delete');
          if (target) deleteClusterItem(target);
        });
        row.appendChild(del);
      }
      row.addEventListener('click', function(event) {
        var current = /** @type {HTMLElement|null} */ (event.currentTarget);
        var choice = current && current.getAttribute('data-dsh-anno-choice');
        if (choice) chooseCluster(key, choice);
      });
      card.appendChild(row);
    }
    state.chooser = card;
    state.chooserKey = key;

    var rect = anchorEl.getBoundingClientRect();
    var width = card.offsetWidth;
    var height = card.offsetHeight;
    var left = Math.max(
        8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8));
    var limit = Math.min(window.innerHeight - 8, composerTopEdge() - 8);
    var top = rect.top - height - 8;
    if (top < 8) top = rect.bottom + 8;
    top = Math.max(8, Math.min(top, limit - height));
    card.style.left = left + 'px';
    card.style.top = top + 'px';
  }

  function onMouseOver(event) {
    if (scheduleFormulaTip(event.target)) return;
    var mark = event.target && event.target.closest ? event.target.closest('.dshAnnoMark') : null;
    if (!mark || !host.inSession(mark)) return;
    // The superscript is a jump/reader target, not a hover target.
    if (event.target.closest('sup.dshAnnoTag')) {
      hideTipSoon();
      return;
    }
    var key = tipKeyOf(mark);
    if (key && state.tip && state.tipKey === key) {
      // Same annotation, another underline segment: only cancel a pending hide.
      lifetime.cancel('tipHide');
      return;
    }
    showTip(mark);
  }

  function onMouseOut(event) {
    var formulaHit = formulaTargetOf(event.target);
    if (formulaHit) {
      var formulaNext = event.relatedTarget;
      var formulaNextElement = formulaNext && formulaNext.nodeType === 3 ?
          formulaNext.parentElement : formulaNext;
      // Moving between child nodes of the same capsule is still inside it.
      if (formulaNextElement && formulaHit.element &&
          typeof formulaHit.element.contains === 'function' &&
          formulaHit.element.contains(formulaNextElement)) return;
      var nextHit = formulaNextElement && formulaNextElement.nodeType === 1 &&
          typeof formulaNextElement.closest === 'function' ?
          formulaTargetOf(formulaNextElement) : null;
      // Leaving the capsule before the dwell elapses must cancel the preview,
      // not merely delay it.
      if (!nextHit || nextHit.id !== formulaHit.id) cancelFormulaTip();
      if (state.formulaTipId === formulaHit.id) {
        var intoTip = formulaNext && state.tip && typeof state.tip.contains === 'function' &&
            state.tip.contains(formulaNext);
        if (!intoTip) hideTipSoon();
      }
      return;
    }
    var mark = event.target && event.target.closest ? event.target.closest('.dshAnnoMark') : null;
    if (!mark || !host.inSession(mark)) return;
    var related = event.relatedTarget;
    var relatedMark = related && related.nodeType === 1 && related.closest ?
        related.closest('.dshAnnoMark') : null;
    // Moving between segments of the same range keeps the bubble up.
    if (relatedMark && tipKeyOf(relatedMark) === tipKeyOf(mark)) return;
    if (state.tip && state.tipKey === tipKeyOf(mark)) hideTipSoon();
  }

  function hideToast() {
    lifetime.cancel('toast');
    if (state.toast && state.toast.parentNode) state.toast.parentNode.removeChild(state.toast);
    state.toast = null;
    state.toastAnchor = null;
    state.toastAnchorRect = null;
  }

  function anchorRectOf(element) {
    if (!element || typeof element.getBoundingClientRect !== 'function') return null;
    var rect;
    try {
      rect = element.getBoundingClientRect();
    } catch (_) {
      rect = null;
    }
    if (!rect || (!rect.width && !rect.height)) return null;
    return {
      left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
      width: rect.width, height: rect.height
    };
  }

  function composerSeatRect() {
    var seat = host.composerSeat();
    var rect = seat ? anchorRectOf(seat) : null;
    return rect && (rect.width || rect.height) ? rect : null;
  }

  // A hint bubble is placed next to the element that triggered it. Above the
  // anchor is preferred; below is the fallback; whatever happens it stays fully
  // inside the viewport and clear of the composer.
  function toastTopFor(anchorRect, height, composer, margin, viewportHeight) {
    function clear(top) {
      if (top < margin || top + height > viewportHeight - margin) return false;
      if (!composer) return true;
      return top + height <= composer.top - margin || top >= composer.bottom + margin;
    }
    var above = Math.round(anchorRect.top - margin - height);
    if (clear(above)) return above;
    var below = Math.round(anchorRect.bottom + margin);
    if (clear(below)) return below;
    return null;
  }

  function positionToast() {
    var el = state.toast;
    if (!el || !el.parentNode) return;
    var margin = 8;
    var width = el.offsetWidth, height = el.offsetHeight;
    var viewportWidth = window.innerWidth, viewportHeight = window.innerHeight;
    var composer = composerSeatRect();
    var anchorRect = state.toastAnchor ? anchorRectOf(state.toastAnchor) : null;
    if (!anchorRect) anchorRect = state.toastAnchorRect;
    var left, top;
    if (anchorRect) {
      left = Math.round(anchorRect.left + anchorRect.width / 2 - width / 2);
      top = toastTopFor(anchorRect, height, composer, margin, viewportHeight);
      if (top === null) {
        // Both sides are blocked: park it in the band right above the composer.
        var floor = composer ? composer.top - margin : viewportHeight - margin;
        top = Math.round(floor - height);
      }
    } else {
      // No trigger element: keep the bottom-centered notice, lifted above the
      // composer when one is on screen.
      var bottom = Math.min(
          viewportHeight - 96, composer ? composer.top - 12 : viewportHeight - 96);
      top = Math.round(bottom - height);
      left = Math.round((viewportWidth - width) / 2);
    }
    left = Math.max(margin, Math.min(left, viewportWidth - margin - width));
    top = Math.max(margin, Math.min(top, viewportHeight - margin - height));
    if (composer && top + height > composer.top - margin && top < composer.bottom + margin)
      top = Math.max(margin, Math.min(top, composer.top - margin - height));
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }

  // `anchorEl` is optional: with a trigger the bubble sits beside it, without
  // one it keeps the old bottom-centered placement. `anchorRect` pins the
  // trigger's box for callers that remove the element before the hint appears
  // (a chip deletion drops the chip synchronously).
  function toast(message, anchorEl, anchorRect) {
    hideToast();
    var el = bodyOverlay('dshAnnoToast', false);
    el.textContent = message;
    state.toast = el;
    state.toastAnchor = anchorEl || null;
    state.toastAnchorRect = anchorRect || (anchorEl ? anchorRectOf(anchorEl) : null);
    positionToast();
    lifetime.later(hideToast, 2600, 'toast');
  }
  function closeOutside(target) {
    if (state.editor && !state.editor.contains(target)) {
      // An outside click is not an explicit cancel: stage non-empty edits for
      // this session so reopening the same note/selection resumes them.
      stashEditorDraft();
      closeEditor(true);
    }
    if (state.chooser && !state.chooser.contains(target)) hideChooser();
    hideTip();
  }

  function reset() {
    closeEditor();
    noteDrafts.clear();
    hideTip();
    hideChooser();
    hideToast();
  }

  return {openEditor: openEditor, closeEditor: closeEditor, hasEditor: function() { return !!state.editor; },
    closeOutside: closeOutside, showChooser: showChooser, hideChooser: hideChooser,
    onMouseOver: onMouseOver, onMouseOut: onMouseOut, hideTip: hideTip, hideTipSoon: hideTipSoon,
    cancelFormulaTip: cancelFormulaTip,
    watchTipSize: watchTipSize,
    scheduleItemTip: scheduleItemTip, cancelItemTip: cancelItemTip, leaveItemTip: leaveItemTip,
    formulaTipId: function() { return state.formulaTipId; },
    outlineTipId: function() { return state.outlineTipId; },
    toast: toast, hideToast: hideToast, positionToast: positionToast,
    anchorRectOf: anchorRectOf, reset: reset};
}
