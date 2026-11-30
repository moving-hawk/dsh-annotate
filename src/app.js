// A double click on an overlapping cluster must never guess. One removable
// record (a note or an unsent question) deletes directly; a preferred record
// that is itself removable wins; two or more removable records with an
// unremovable/absent preference open the existing chooser in place. Sent
// questions remain history and only raise the old notice.
function pickDoubleClickAction(items, preferredId) {
  var removable = [], sent = [];
  (items || []).forEach(function(item) {
    if (!item) return;
    if (isNote(item) || (isQuestion(item) && !item.sentAt)) removable.push(item.id);
    else if (isQuestion(item)) sent.push(item.id);
  });
  var result = {removable: removable, sent: sent};
  if (!removable.length) {
    result.action = sent.length ? 'toast' : 'none';
    result.pick = '';
    return result;
  }
  if (preferredId && removable.indexOf(preferredId) >= 0) {
    result.action = 'delete';
    result.pick = preferredId;
    return result;
  }
  if (removable.length === 1) {
    result.action = 'delete';
    result.pick = removable[0];
    return result;
  }
  result.action = 'chooser';
  result.pick = '';
  return result;
}

// Resolve the visual target for jump-flash highlighting. A user/steering row
// spans the full column width, so flashing the row lights up an entire band;
// narrow it to the visible message bubble (plugin rich container or native
// bubble). Non-row targets such as assistant headings keep highlighting
// themselves.
function flashTargetOf(element) {
  if (!element || typeof element.querySelector !== 'function') return element;
  var rich = element.querySelector('[data-dsh-anno-rich]');
  if (rich) return rich;
  if (typeof element.querySelectorAll === 'function') {
    var bubbles = element.querySelectorAll('[data-message-bubble]');
    for (var i = 0; i < bubbles.length; i++) {
      var bubble = bubbles[i];
      if (!bubble || (typeof bubble.hasAttribute === 'function' &&
          bubble.hasAttribute('data-dsh-anno-rich-hidden'))) continue;
      return bubble;
    }
  } else {
    var single = element.querySelector('[data-message-bubble]:not([data-dsh-anno-rich-hidden])');
    if (single) return single;
  }
  return element;
}

// Which formula trigger sits under this event target: a body/message reference
// capsule, a source badge, or the composer's annotation chip.
function formulaInteractionTarget(target) {
  if (!target || typeof target.closest !== 'function') return null;
  var capsule = target.closest('[data-dsh-anno-formula-ref]');
  if (capsule) {
    var ref = capsule.getAttribute('data-dsh-anno-formula-ref');
    if (isFormulaId(ref)) return {id: ref, element: capsule};
  }
  var badge = target.closest('sup.dshAnnoFormulaTag');
  if (badge) {
    var badgeId = badge.getAttribute('data-dsh-anno-tag');
    if (isFormulaId(badgeId)) return {id: badgeId, element: badge};
  }
  var chip = target.closest('[data-composer-chip="annotate"]');
  if (chip) {
    var chipId = formulaChipId(chip);
    if (chipId) return {id: chipId, element: chip};
  }
  return null;
}

// A formula jump is two-stage: a live `.katex-display` target lands at once;
// otherwise the projection's `seq` pages the missing turn in and the retry
// decorates the newly mounted row before flashing it.
function createFormulaJump(host, lifetime, actions) {
  var jumpEpoch = 0;
  function targetElement(id) {
    var element = host.query('[data-dsh-anno-formula-id="' + id + '"]');
    return element && element.isConnected !== false ? element : null;
  }
  // A formula that is still mounted but folded (zero height / no client rects)
  // cannot be scrolled to. The owning disclosure must be opened first: the
  // process-group header for a collapsed `[data-step-process-body]`, or the
  // Turn process header for a reply row hidden by "final answer only".
  function collapsedBox(element) {
    if (!element) return false;
    if (element.offsetHeight === 0) return true;
    return typeof element.getClientRects === 'function' && element.getClientRects().length === 0;
  }
  function disclosureOf(element) {
    if (!element || typeof element.closest !== 'function') return null;
    var group = element.closest('[data-step-process]');
    var body = group ? group.querySelector('[data-step-process-body]') : null;
    if (group && body && collapsedBox(body)) return group.querySelector('button');
    var hiddenRow = element.closest('[data-turn-process-hidden]');
    if (hiddenRow && typeof host.query === 'function') {
      var turn = hiddenRow.getAttribute('data-chat-turn') || '';
      if (turn) return host.query('button[data-turn-process="' + turn + '"]');
    }
    return null;
  }
  // Returns true when the target has a box, false when a disclosure was just
  // clicked or is still animating open (the caller retries).
  function revealTarget(element) {
    if (!element) return false;
    var disclosure = disclosureOf(element);
    if (!disclosure || !collapsedBox(element)) return true;
    if (disclosure.getAttribute('aria-expanded') !== 'false') return false;
    if (typeof disclosure.click !== 'function') return true;
    disclosure.click();
    return false;
  }
  function land(id) {
    var element = targetElement(id);
    if (!element) return false;
    element.scrollIntoView({block: 'center', behavior: 'smooth'});
    actions.flash(element);
    return true;
  }
  function attempt(id, round, epoch) {
    if (epoch !== jumpEpoch) return false;
    var mounted = targetElement(id);
    if (mounted) {
      if (revealTarget(mounted)) return land(id);
      if (round < 8) {
        lifetime.later(function() { attempt(id, round + 1, epoch); }, 300, 'formulaJump');
        return false;
      }
      actions.toast('目标公式所在步骤未能展开，请检查折叠状态');
      return false;
    }
    var entry = actions.getFormula(id);
    if (!entry) {
      if (round === 0) actions.toast('未找到公式 !' + id + '!，可能已随会话切换失效');
      return false;
    }
    if (round >= 8) {
      actions.toast('目标公式尚未加载，请先向上滚动到第' + (entry.turn || 1) + '轮');
      return false;
    }
    /** @type {any} */
    var pending;
    try {
      pending = actions.load(entry);
    } catch (_) {
      pending = false;
    }
    var waiting = pending && typeof pending.then === 'function' ? pending : null;
    if (waiting) {
      waiting.then(function() {
        if (epoch !== jumpEpoch) return;
        lifetime.cancel('formulaJump');
        actions.decorateAll();
        attempt(id, round + 1, epoch);
      }, function() {});
    }
    lifetime.later(function() { attempt(id, round + 1, epoch); }, waiting ? 380 : 300, 'formulaJump');
    return false;
  }
  return {
    jump: function(id) {
      jumpEpoch += 1;
      lifetime.cancel('formulaJump');
      return attempt(id, 0, jumpEpoch);
    },
    land: land
  };
}

// Composition root: selection surface and transcript decoration/navigation.
function createApp(ctx) {
  var state = {sessionId: null, disposed: false, bar: null, barPayload: null, contextMenuIntent: null,
    decorateEpoch: 0, picksVersion: 0, formulaMap: new Map(), formulaRows: new Map()};
  var store = createStore();
  var reader = createAnnotationReader({ctx: ctx, React: React, require: require});
  var interactionRegistered = false;

  var lifetime = createLifetime();
  var host = createAnnotationHost(ctx, state, lifetime);
  var overlays = createAnnotationOverlays(host, lifetime, store, {
    addAnnotation: addAnnotation, hideBar: hideBar, decorateAll: decorateAll, deleteAnno: deleteAnno,
    // The 350ms hover preview resolves its TeX/lead through this lookup; without
    // it every formula preview is silently inert in the real composition.
    getFormula: getFormula,
    onPickChanged: function() { state.picksVersion += 1; decorateAll(); }
  });
  var formulaJump = createFormulaJump(host, lifetime, {
    getFormula: getFormula, decorateAll: function() { decorateAll(); }, flash: flashElement,
    toast: overlays.toast, load: loadFormulaTarget
  });
  // The dock renders only the body-level chip × overlay: composer formula chips
  // stay native `Fn-m` text and their preview lives in the ! completion popup.
  var dock = createChipDock(host, lifetime, deleteAnno);
  var composer = createComposer(host, lifetime, store, {
    getFormula: getFormula,
    detectSent: function() { flow.detectSent(); },
    rememberInflightRef: function(id) { flow.rememberInflightRef(id); },
    jumpTo: jumpTo, toast: overlays.toast, anchorRectOf: overlays.anchorRectOf,
    stripTitles: dock.stripTitles, scheduleChipDock: dock.schedule,
    onDeleted: function() { overlays.hideTip(); overlays.hideChooser(); decorateAll(); dock.schedule(40); }
  });
  var staging = createStagingDock(host, lifetime, store, composer, {
    openReader: openReader, focusComposer: focusComposer, toast: overlays.toast
  });
  var picker = createBangPicker(host, lifetime, store, composer, {
    toast: overlays.toast, formulas: formulaList
  });
  var outline = createOutlineRail(host, lifetime, store, {
    scrollToElement: scrollToElement, flashElement: flashJumpTarget,
    jumpToItem: jumpToItem, openReader: openReader,
    previewItem: overlays.scheduleItemTip,
    leavePreview: overlays.leaveItemTip,
    hidePreview: overlays.hideTip
  });
  var flow = createSessionFlow(host, lifetime, store, state, {
    resetSessionUI: resetSessionUI, decorateAll: decorateAll, decorateUserRows: decorateUserRows,
    maintainAssistantRows: maintainAssistantRows, scheduleDecorate: scheduleDecorate,
    positionToast: overlays.positionToast, scheduleChipDock: dock.schedule,
    scheduleChipScan: composer.schedule, refreshPicker: picker.refresh, movePendingTo: composer.movePendingTo,
    syncOutline: function() { outline.sync(); },
    onBackfill: function() { overlays.hideTip(); decorateUserRows(); dock.schedule(40); }
  });

  function deleteAnno(id, element, occurrence) { return composer.deleteAnno(id, element, occurrence); }

  // ---------- formula clip registry (projection + live DOM) ----------
  var formulaFeedSid = null, formulaFeedRelease = null;
  function getFormula(id) {
    return isFormulaId(id) ? state.formulaMap.get(id) || null : null;
  }
  function formulaList() { return formulaListOf(state.formulaMap); }
  function releaseFormulaFeed() {
    if (formulaFeedRelease) {
      try { formulaFeedRelease(); } catch (_) {}
    }
    formulaFeedRelease = null;
    formulaFeedSid = null;
  }
  function bindFormulaFeed() {
    // Retry the feed when the projection face mounts after the first pass
    // (the sid guard alone would miss that late arrival).
    if (formulaFeedSid === state.sessionId && formulaFeedRelease) return;
    if (formulaFeedSid !== state.sessionId) releaseFormulaFeed();
    formulaFeedSid = state.sessionId;
    if (!state.sessionId) return;
    formulaFeedRelease = host.subscribeFormulaOutline(function() { scheduleDecorate(); }) || null;
  }
  // The projection covers every turn (including unloaded pages); the DOM adds
  // the live element, message key and the TeX actually rendered right now.
  function refreshFormulas() {
    var projected = null;
    try {
      var list = host.formulaOutline();
      if (Array.isArray(list)) projected = list;
    } catch (_) {
    }
    var built = buildFormulaMap(projected, collectDomFormulas(host.assistantRows()));
    state.formulaMap = built.map;
    state.formulaRows = built.rows;
  }
  function loadFormulaTarget(entry) {
    if (!entry) return false;
    if (Number.isSafeInteger(entry.seq) && entry.seq >= 0) return host.loadThrough(entry.seq);
    try {
      return tryLoadMessage({anchor: {sourceTurn: entry.turn, messageKey: entry.messageKey || ''}});
    } catch (_) {
      return false;
    }
  }

  function resetSessionUI() {
    releaseFormulaFeed();
    state.formulaMap = new Map();
    state.formulaRows = new Map();
    if (!state.disposed) {
      picker.close();
      outline.resetSession();
      staging.refresh();
    }
    state.contextMenuIntent = null;
    hideBar();
    overlays.reset();
    dock.reset();
    composer.reset();
    hideReader();
    teardownAllUserRich();
    rowStreaming.clear();
    clearClusters();
    state.decorateEpoch += 1;
  }

  // A question never touches the composer: it only creates the record and the
  // source marker. The user types `!n-m!` in the input to reference it, and
  // the next user comment becomes the question's comment on send.
  function selectionAction(index, anchor, rect, mathUnsupported) {
    hideBar();
    if (index === 0) {
      addAnnotation(anchor, '', [], 'question');
      decorateAll();
    } else if (index === 1)
      overlays.openEditor({mode: 'new', type: 'note', anchor: anchor, quote: anchor.quote, rect: rect});
    else {
      var notice = function() {
        if (mathUnsupported)
          overlays.toast('该公式选区无法精确转换为源码，已复制完整公式');
      };
      var clipboard = window.navigator && window.navigator.clipboard;
      if (clipboard)
        clipboard.writeText(anchor.quote).then(notice, function() {
          overlays.toast('复制失败，请使用 Ctrl/Cmd+C');
        });
      else
        overlays.toast('请使用 Ctrl/Cmd+C 复制当前选区');
    }
  }
  // The host's built-in Quote consumer owns the selection gesture (the
  // interaction registry dispatches to the first consumer that opens, and
  // Quote is mounted before plugins). Our official surface therefore attaches
  // to the unclaimed context-menu gesture: drag-select keeps Quote, while a
  // right click inside a valid assistant selection opens 追问/笔记/复制.
  function registerSelectionInteraction() {
    var id = 'dsh-annotate/selection';
    function Toolbar(props) {
      var payload = state.barPayload;
      if (!payload) return null;
      return h(
          'div', {className: 'dshAnnoBar is-native', 'data-dsh-annotate': ''},
          ['追问', '笔记', '复制'].map(function(label, index) {
            return h(
                'button', {
                  key: label,
                  type: 'button',
                  'data-dsh-anno-action': ['question', 'note', 'copy'][index],
                  onMouseDown: function(event) {
                    event.preventDefault();
                  },
                  onClick: function() {
                    selectionAction(
                        index, payload.anchor, payload.rect, payload.mathUnsupported);
                    props.dismiss();
                  }
                },
                label);
          }));
    }
    interactionRegistered = host.registerSelection(id, Toolbar, function(request) {
      if (request.sessionId !== state.sessionId || request.trigger !== 'contextmenu') return;
      var intent = state.contextMenuIntent;
      var anchor, rect, mathUnsupported;
      if (intent && Date.now() - intent.at < 3000) {
        anchor = intent.anchor;
        rect = intent.rect;
        mathUnsupported = intent.mathUnsupported;
      } else {
        // Keyboard context-menu (Shift+F10) has no right mousedown; the
        // host's hasSelection plus the live selection are authoritative.
        if (!request.hasSelection) return;
        var selected = readSelection();
        if (!selected) return;
        var meta = {};
        try {
          anchor = anchorFromRange(selected.row, selected.range, meta);
        } catch (_) {
          anchor = null;
        }
        if (!anchor) return;
        rect = selected.rect;
        mathUnsupported = !!meta.mathUnsupported;
      }
      state.contextMenuIntent = null;
      // Take over the context menu only after a valid assistant-row anchor
      // exists; every other right click keeps the browser default.
      request.preventDefault();
      state.barPayload = {
        anchor: anchor,
        rect: rect,
        mathUnsupported: mathUnsupported
      };
      request.open();
    });
  }

  function isOurs(element) {
    return element && element.closest ?
        element.closest(
            '.dshAnnoBar,.dshAnnoEditor,.dshAnnoDock,.dshAnnoTip,.dshAnnoToast,.dshAnnoReader,.dshAnnoChooser,.dshAnnoChipDock,.dshAnnoChipDel,' +
            '.dshAnnoStaging,.dshAnnoBangPicker,.dshAnnoOutline') :
        null;
  }

  var STAMP_ATTR = 'data-dsh-anno-stamp';
  // The text digest of the last decoration pass, kept beside the stamp so a
  // cheap periodic check does not have to parse the stamp string.
  var DIGEST_ATTR = 'data-dsh-anno-digest';
  // Latest streaming state per assistant row key, for the settle transition.
  var rowStreaming = new Map();
  var TICK_ROW_MAINTENANCE = 3;

  // Re-decorating an already decorated row replaces the marks, which drops
  // the element under the pointer and makes the hover tooltip flicker. The
  // stamp records the exact inputs of the last decoration pass so an
  // unchanged row is left alone.
  function rowStamp(row, items, digest, rowFormulas) {
    var formulas = (rowFormulas || []).map(function(entry) { return entry.id; }).join(',');
    return [
      state.decorateEpoch, state.picksVersion, store.version(), items.length,
      row.getAttribute('data-chat-node-key') || '',
      formulas, digest === undefined ? textDigest(row.textContent) : digest
    ].join('|');
  }

  function dropRowStamp(row) {
    row.removeAttribute(STAMP_ATTR);
    row.removeAttribute(DIGEST_ATTR);
  }

  function markTextNode(node) {
    return node && node.nodeValue &&
        !(node.parentElement && node.parentElement.closest('pre,.katex,math,svg,.' + OWN_CLASS));
  }

  // Does the row still show a literal `!n-m!` token that belongs to a known
  // question, while no reply-tag span carries it? Such a row must be decorated
  // even when its stamp happens to match (the host re-rendered our span away).
  function hasUntaggedReply(row) {
    var text = row.textContent || '';
    if (text.indexOf('!') < 0) return false;
    var walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT, {
      acceptNode: function(node) {
        return markTextNode(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });
    var pattern = /!(F?\d+)-(\d+)!/;
    function known(rawId) {
      return isQuestion(store.get(rawId)) || (isFormulaId(rawId) && !!getFormula(rawId));
    }
    var node;
    while ((node = walker.nextNode())) {
      var probe = node.nodeValue;
      // The host may have split one token across adjacent text nodes.
      var sibling = node.nextSibling, guard = 0;
      while (sibling && sibling.nodeType === 3 && guard < 4) {
        probe += sibling.nodeValue;
        guard += 1;
        var joined = pattern.exec(probe);
        if (joined && known(joined[1] + '-' + joined[2])) return true;
        sibling = sibling.nextSibling;
      }
      var match = pattern.exec(probe);
      if (match && known(match[1] + '-' + match[2])) return true;
    }
    return false;
  }

  function decorationIntact(row, items, rowFormulas) {
    var formulas = Array.isArray(rowFormulas) ? rowFormulas : [];
    for (var i = 0; i < formulas.length; i++) {
      var entry = formulas[i], element = entry && entry.element;
      if (!element || (typeof row.contains === 'function' && !row.contains(element))) continue;
      if (element.getAttribute('data-dsh-anno-formula-id') !== entry.id) return false;
      if (!element.classList.contains('dshAnnoFormulaHost')) return false;
      if (!element.querySelector('sup.dshAnnoFormulaTag')) return false;
    }
    if (!formulas.length &&
        (row.querySelector('sup.dshAnnoFormulaTag') || row.querySelector('.dshAnnoFormulaHost')))
      return false;
    if (!items.length) return !row.querySelector('.dshAnnoMark');
    return row.querySelector('.dshAnnoMark') !== null;
  }

  function decorateAll() {
    if (state.disposed) return;
    refreshFormulas();
    bindFormulaFeed();
    var rows = host.assistantRows();
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var key = row.getAttribute('data-chat-node-key');
      if (!key) continue;
      var items = store.list().filter(function(item) {
        return item.anchor && item.anchor.messageKey === key;
      });
      var rowFormulas = state.formulaRows.get(key) || [];
      if (!isStreamingRow(row) &&
          row.getAttribute(STAMP_ATTR) === rowStamp(row, items, undefined, rowFormulas) &&
          decorationIntact(row, items, rowFormulas) && !hasUntaggedReply(row)) {
        continue;
      }
      try {
        if (!items.length) {
          unwrapRow(row);
        } else {
          decorateRow(row, items);
        }
        // Formulas are numbered even on a row without manual annotations; the
        // badge never adds `.dshAnnoMark`, so no underline/toast is triggered.
        decorateRowFormulas(row, rowFormulas);
        decorateReplyTags(row, store, getFormula);
      } catch (error) {
        if (window.console && window.console.warn) {
          window.console.warn('dsh-annotate: decorate row failed', error);
        }
        continue;
      }
      var digest = textDigest(row.textContent);
      row.setAttribute(STAMP_ATTR, rowStamp(row, items, digest, rowFormulas));
      row.setAttribute(DIGEST_ATTR, digest);
    }
    decorateUserRows();
    // A rebind lands here after `state.sessionId` changed (bindSession calls
    // resetSessionUI first, then decorateAll), so the rail re-binds the new
    // session's turnOutline feed exactly once per session generation.
    outline.bindSession();
    outline.refresh();
  }

  // Sent user messages: first make sure every host bubble has its Markdown
  // container (one snapshot read per pass, never per row), then decorate the
  // reference tokens inside each container, then keep the hidden host bubble's
  // own decorations - detectSent() and the reference popups still read it.
  function decorateUserRows() {
    if (state.disposed) return;
    // A user bubble can be decorated (120ms mutation pass) long before the 900ms
    // tick observes the new turn. Detect the receipt first so a just-sent chip
    // is never mistaken for an unsent one.
    if (!flow.isDetecting()) flow.detectSent();
    var snapshot = host.chatSnapshot();
    var rendered = 0;
    try {
      rendered = syncUserRichRows(function(key) {
        return userNodeText(snapshot, key);
      }, state.sessionId, function(id) {
        // Store lookup for the question-row plan: a sent message renders its
        // `!id!` row as a quote block only while the record exists; a missing
        // record (or a hand-typed literal token) stays plain text.
        return store.get(id);
      });
    } catch (error) {
      if (window.console && window.console.warn) {
        window.console.warn('dsh-annotate: sync user rich rows failed', error);
      }
    }
    var richRoots = host.queryAll('[data-dsh-anno-rich]');
    for (var r = 0; r < richRoots.length; r++) {
      try {
        decorateUserRichTags(richRoots[r], store, getFormula);
      } catch (error) {
        if (window.console && window.console.warn) {
          window.console.warn('dsh-annotate: decorate user rich row failed', error);
        }
      }
    }
    // React commits a createRoot().render() asynchronously, so the tag pass
    // above may run before the Markdown DOM exists; one frame later it is there.
    if (rendered) scheduleRichDecorate();
    var rows = host.queryAll(USER_ROW_SELECTOR);
    for (var i = 0; i < rows.length; i++) {
      try {
        decorateUserTags(rows[i], store, getFormula);
      } catch (error) {
        if (window.console && window.console.warn) {
          window.console.warn('dsh-annotate: decorate user row failed', error);
        }
      }
    }
  }

  // The Markdown containers are React-owned: a just-committed tree has no
  // reference spans until one more pass. Try a microtask right after React's
  // commit before paint, and keep the frame pass as the fallback.
  var richMicrotaskQueued = false;
  function decorateRichRoots() {
    if (state.disposed) return;
    var roots = host.queryAll('[data-dsh-anno-rich]');
    for (var i = 0; i < roots.length; i++) {
      try { decorateUserRichTags(roots[i], store, getFormula); } catch (_) {}
    }
  }

  function scheduleRichDecorate() {
    if (!richMicrotaskQueued && typeof Promise === 'function') {
      richMicrotaskQueued = true;
      Promise.resolve().then(function() {
        richMicrotaskQueued = false;
        decorateRichRoots();
      });
    }
    lifetime.frame('richDecorate', decorateRichRoots);
  }

  function scheduleDecorate() { lifetime.later(decorateAll, 120, 'decorate'); }

  // The host (react.memo AssistantMarkdown) re-commits its markdown subtree when
  // an answer settles and can drop our reply spans without leaving a mutation we
  // classify as external. Watch the newest rows from the tick: a changed text
  // digest, a literal token without its tag, or a streaming -> settled
  // transition all force one more decoration pass.
  function assistantRowNeedsDecorate(row) {
    var key = row.getAttribute('data-chat-node-key');
    var streaming = isStreamingRow(row);
    var wasStreaming = rowStreaming.get(key) === true;
    rowStreaming.set(key, streaming);
    if (wasStreaming && !streaming) return true;
    if (streaming || !row.getAttribute(STAMP_ATTR)) return false;
    var text = row.textContent || '';
    if (text.indexOf('!') < 0) return false;
    var digest = row.getAttribute(DIGEST_ATTR);
    if (digest !== textDigest(text)) return true;
    return hasUntaggedReply(row);
  }

  function maintainAssistantRows() {
    var rows = host.assistantRows();
    var checked = 0;
    for (var i = rows.length - 1; i >= 0 && checked < TICK_ROW_MAINTENANCE; i--) {
      var row = rows[i];
      if (!row.getAttribute('data-chat-node-key')) continue;
      checked += 1;
      if (!assistantRowNeedsDecorate(row)) continue;
      dropRowStamp(row);
      scheduleDecorate();
      return;
    }
  }

  // ---------- selection ----------
  function lastClientRect(range) {
    var rects = range.getClientRects();
    if (rects && rects.length) return rects[rects.length - 1];
    var bounding = range.getBoundingClientRect();
    if (bounding && (bounding.width || bounding.height)) return bounding;
    return null;
  }

  function readSelection() {
    var selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    var range = selection.getRangeAt(0);
    var row = host.rowOfNode(range.startContainer);
    if (!row || row !== host.rowOfNode(range.endContainer)) return null;
    if (isStreamingRow(row)) return null;
    if (!(range.toString() || '').trim()) return null;
    var rect = lastClientRect(range);
    if (!rect) return null;
    return {range: range, row: row, rect: rect};
  }

  function hideBar() {
    if (state.bar && state.bar.parentNode) state.bar.parentNode.removeChild(state.bar);
    state.bar = null;
    state.barPayload = null;
  }

  function showBar(payload) {
    hideBar();
    var meta = {};
    var anchor = anchorFromRange(payload.selection.row, payload.selection.range, meta);
    if (!anchor) return;
    var bar = bodyOverlay('dshAnnoBar');
    ['追问', '笔记', '复制'].forEach(function(label, index) {
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.setAttribute('data-dsh-anno-action', ['question', 'note', 'copy'][index]);
      button.addEventListener('mousedown', function(event) {
        event.preventDefault();
        event.stopPropagation();
      });
      button.addEventListener('click', function(event) {
        event.preventDefault();
        event.stopPropagation();
        selectionAction(index, anchor, payload.rect, !!meta.mathUnsupported);
      });
      bar.appendChild(button);
    });
    bar.style.left =
        Math.max(8, Math.min(payload.rect.left, window.innerWidth - bar.offsetWidth - 8)) + 'px';
    bar.style.top = Math.max(8, payload.rect.top - bar.offsetHeight - 8) + 'px';
    state.bar = bar;
  }

  function onMouseUp(event) {
    if (state.disposed || interactionRegistered) return;
    if (event.button !== 0) return;
    if (isOurs(event.target)) return;
    if (host.isComposerTarget(event.target))
      return;
    var selection = readSelection();
    if (!selection) {
      hideBar();
      return;
    }
    showBar({selection: selection, rect: selection.rect});
  }

  function addAnnotation(anchor, note, previousTags, type) {
    type = type === 'note' ? 'note' : 'question';
    var turn = type === 'note' ? anchor.sourceTurn : host.lastTurn() + 1;
    var tag = store.nextTag(turn, type);
    var item = {
      id: tag.id,
      turn: turn,
      c: tag.c,
      type: type,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      sentAt: null,
      note: String(note || ''),
      anchor: JSON.parse(JSON.stringify(anchor)),
      previousTags: previousTags || []
    };
    store.add(item);
    return item;
  }

  function hideReader() {
    reader.hide();
  }
  function toggleReader(item, element, options) {
    reader.toggle(
        item.anchor, element,
        Object.assign({sessionId: state.sessionId, posKey: 'doc:' + item.id}, options));
  }

  function openReader(item, element) {
    toggleReader(item, element, {});
  }

  function focusComposer() {
    var seat = host.composerSeat();
    var editor = seat && seat.querySelector('[contenteditable="true"],textarea');
    if (editor) editor.focus({preventScroll: true});
  }

  // ---------- references popup (left-click a transcript marker tag) ----------
  function referenceEntries(id) {
    return Array
        .from(host.queryAll(
            '[data-dsh-anno-user-tag="' + id + '"],[data-dsh-anno-reply="' + id + '"]'))
        // The hidden host bubble of a sent user message keeps the old reference
        // spans for detectSent(); it must never be a jump target.
        .filter(function(el) {
          return !el.getClientRects || el.getClientRects().length > 0;
        })
        .map(function(el, index) {
          return {
            el: el,
            documentIndex: index,
            turn: Number(el.closest('[data-chat-turn]')?.getAttribute('data-chat-turn')) || 0
          };
        })
        .sort(function(a, b) {
          return b.turn - a.turn || b.documentIndex - a.documentIndex;
        });
  }

  var flashing = new Map();
  function flashElement(el) {
    var target = flashTargetOf(el);
    if (!target || !target.classList) return;
    var former = flashing.get(target);
    if (former) former();
    target.classList.add('dshAnnoFlash');
    function clear() { target.classList.remove('dshAnnoFlash'); flashing.delete(target); }
    var key = lifetime.later(clear, 1400, target, clear);
    flashing.set(target, function() { lifetime.cancel(key); });
  }

  function jumpToReference(entry) {
    var el = entry && entry.el;
    if (!el || !el.isConnected) return;
    el.scrollIntoView({block: 'center', behavior: 'smooth'});
    flashElement(el);
    var chip = el.querySelector ? el.querySelector('.dshAnnoUserTag') : null;
    if (chip) flashElement(chip);
  }

  // ---------- jump ----------
  function flash(id) {
    var elements = host.queryAll('[data-dsh-anno-tags~="' + id + '"]');
    if (!elements.length) return false;
    elements.forEach(flashElement);
    elements[0].scrollIntoView({block: 'center', behavior: 'smooth'});
    return true;
  }

  function findLoadEarlier() {
    var buttons = host.queryAll('button');
    for (var i = 0; i < buttons.length; i++) {
      var text = (buttons[i].innerText || '').trim();
      if (/加载更早|加载历史|Load earlier|Load history/i.test(text)) return buttons[i];
    }
    return null;
  }

  function tryLoadMessage(item) {
    var anchor = item.anchor || {};
    var turn = anchor.sourceTurn;
    if (turn) {
      var groups = host.queryAll('[data-chat-turn="' + turn + '"] [data-step-process]');
      for (var g = 0; g < groups.length; g++) {
        var body = groups[g].querySelector('[data-step-process-body]');
        if (body && body.offsetHeight === 0) {
          var header = groups[g].querySelector('button');
          if (header) {
            header.click();
            return true;
          }
        }
      }
    }
    if (anchor.messageKey) {
      var row = host.queryAll('[data-chat-node-key]').find(function(element) {
        return element.getAttribute('data-chat-node-key') === anchor.messageKey;
      });
      if (row) {
        decorateAll();
        return true;
      }
    }
    var earlier = findLoadEarlier();
    if (earlier) {
      earlier.click();
      return true;
    }
    var scroller = host.scrollContainer();
    if (scroller && scroller.scrollTop > 0) {
      scroller.scrollTop = 0;
      return true;
    }
    return false;
  }

  function attemptJump(id, attempt) {
    var item = store.get(id);
    if (!item) return;
    var key = clusterOfAnno.get(id);
    if (key && clusterPicks.get(key) !== id) {
      clusterPicks.set(key, id);
      state.picksVersion += 1;
      decorateAll();
    }
    if (flash(id)) return;
    if (attempt >= 8) {
      overlays.toast('目标消息尚未加载，请先向上滚动到' + locationText(item.anchor));
      return;
    }
    var acted;
    try {
      acted = tryLoadMessage(item);
    } catch (_) {
      acted = false;
    }
    lifetime.later(function() {
      attemptJump(id, attempt + 1);
    }, acted ? 650 : 300);
  }

  function jumpTo(id) {
    // Formula clips live in a different registry: a live `.katex-display`
    // target, or the projection seq that pages its turn in first.
    if (isFormulaId(id)) {
      formulaJump.jump(id);
      return;
    }
    attemptJump(id, 0);
  }

  function jumpToItem(item) {
    jumpTo(item.id);
  }

  function flashJumpTarget(element) {
    if (!host.inSession(element) || !element.isConnected) return;
    flashElement(element);
  }

  function scrollToElement(element) {
    if (!host.inSession(element) || !element.isConnected) return;
    element.scrollIntoView({block: 'center', behavior: 'smooth'});
    flashElement(element);
  }

  function pointInsideSelection(event, range) {
    try {
      var rects = range.getClientRects ? range.getClientRects() : [];
      for (var i = 0; i < rects.length; i++) {
        var rect = rects[i];
        if (event.clientX >= rect.left && event.clientX <= rect.right &&
            event.clientY >= rect.top && event.clientY <= rect.bottom)
          return true;
      }
    } catch (_) {
    }
    return false;
  }

  function rememberContextMenuSelection(event) {
    state.contextMenuIntent = null;
    var selected = readSelection();
    if (!selected || !pointInsideSelection(event, selected.range)) return;
    var meta = {};
    var anchor;
    try {
      anchor = anchorFromRange(selected.row, selected.range, meta);
    } catch (_) {
      anchor = null;
    }
    if (!anchor) return;
    state.contextMenuIntent = {
      anchor: anchor,
      rect: selected.rect,
      mathUnsupported: !!meta.mathUnsupported,
      at: Date.now()
    };
  }

  function onDocumentMouseDown(event) {
    // Any press means the dwell is over: a click must never flash the card.
    overlays.cancelFormulaTip();
    // Capture right-button selection before the browser collapses it; a left
    // press invalidates any stale intent.
    if (event.button === 2) rememberContextMenuSelection(event);
    else state.contextMenuIntent = null;
    if (isOurs(event.target)) return;
    hideBar();
    overlays.closeOutside(event.target);
  }

  function onKeyDown(event) {
    if (event.key === 'Enter' && !event.isComposing && !event.shiftKey) {
      // Plain/accelerated Enter submits. Run the chip pass before the host's
      // keymap sees the gesture, so a just-typed second `!2-2!` cannot be
      // serialized as literal text.
      var target = event.target;
      if (host.isComposerTarget(target)) composer.scan();
      return;
    }
    if (event.key !== 'Escape') return;
    hideReader();
    if (overlays.hasEditor()) {
      overlays.closeEditor();
      return;
    }
    hideBar();
    overlays.cancelFormulaTip();
    overlays.hideTip();
    overlays.hideChooser();
  }

  function onScroll() {
    state.contextMenuIntent = null;
    hideBar();
    overlays.cancelFormulaTip();
    overlays.hideTip();
    overlays.positionToast();
    dock.schedule(30);
  }

  function start() {
    injectStyles();

    document.documentElement.setAttribute('data-dsh-annotate-version', PLUGIN_VERSION);
    registerAnnotationHistory(host, store, {decorateAll: decorateAll, deleteAnno: deleteAnno,
      jumpTo: jumpTo, toggleReader: toggleReader, toast: overlays.toast});
    registerAnnotationSettings(host);
    registerSelectionInteraction();
    composer.register();
    staging.register();
    picker.attach();
    outline.start();
    flow.start();
    dock.start();
    var clickMark = function(event) {
      if (event.button !== 0) return;
      // A click means an explicit jump/reader gesture: never let a queued
      // formula preview appear on top of it.
      overlays.cancelFormulaTip();
      var target = event.target;
      if (!host.inSession(target)) return;
      var formulaRef = target.closest('[data-dsh-anno-formula-ref]');
      if (formulaRef) {
        event.preventDefault();
        event.stopPropagation();
        overlays.hideTip();
        jumpTo(formulaRef.getAttribute('data-dsh-anno-formula-ref'));
        return;
      }
      var marker = target.closest('sup.dshAnnoTag[data-dsh-anno-marker]');
      if (marker) {
        // Source markers jump directly to their most recent sent reference.
        // Right-click keeps the local revision history.
        event.preventDefault();
        event.stopPropagation();
        var id = marker.getAttribute('data-dsh-anno-tag');
        if (isFormulaId(id)) {
          var formulaLatest = referenceEntries(id)[0];
          if (formulaLatest)
            jumpToReference(formulaLatest);
          else
            overlays.toast('在输入框输入 !' + id + '! 即可引用该公式', marker);
          return;
        }
        var latest = referenceEntries(id)[0];
        if (latest)
          jumpToReference(latest);
        else {
          var item = store.get(id);
          if (item && isNote(item))
            overlays.openEditor({mode: 'edit', anno: item, rect: marker.getBoundingClientRect()});
          else if (item)
            overlays.toast('在输入框输入 !' + id + '! 并附上追问内容', marker);
        }
        return;
      }
      var tag = target.closest('[data-dsh-anno-tag]');
      if (tag) {
        event.preventDefault();
        event.stopPropagation();
        jumpTo(tag.getAttribute('data-dsh-anno-tag'));
        return;
      }
      var mark = target.closest('.dshAnnoMark');
      if (!mark) return;
      if (target.closest('a')) return;
      // The second press of a double click edits/deletes, it never arms the
      // single-click editor/toast timer.
      if (event.detail > 1 || lifetime.has('markClick')) {
        cancelMarkClick();
        return;
      }
      var selection = window.getSelection();
      if (selection && !selection.isCollapsed) return;
      var markItem = store.get(mark.getAttribute('data-dsh-anno-id'));
      if (!markItem) return;
      lifetime.later(function() {
        if (isNote(markItem))
          overlays.openEditor({mode: 'edit', anno: markItem, rect: mark.getBoundingClientRect()});
        else
          overlays.toast('在输入框输入 !' + markItem.id + '! 并附上追问内容', mark);
      }, 260, 'markClick');
    };
    function cancelMarkClick() { lifetime.cancel('markClick'); }

    // Records the source underline can delete without opening the sidebar:
    // a private note, or a question that has not been sent yet. Sent questions
    // are history and stay untouched.
    function markAnnotationItems(mark) {
      var ids = (mark.getAttribute('data-dsh-anno-tags') || mark.getAttribute('data-dsh-anno-id') ||
                 '')
                    .split(/\s+/)
                    .filter(Boolean);
      return ids.map(function(id) { return store.get(id); }).filter(Boolean);
    }

    // Double clicking one of our underlines deletes that one record and lets the
    // store renumber the remaining ids (and the draft tokens with them).
    var dblclickMark = function(event) {
      if (event.button !== 0) return;
      cancelMarkClick();
      var target = event.target;
      if (!host.inSession(target)) return;
      if (isOurs(target)) return;
      // The superscript marker and the reference tags keep their own actions.
      if (target.closest('sup.dshAnnoTag') || target.closest('[data-dsh-anno-tag]')) return;
      var mark = target.closest('.dshAnnoMark');
      if (!mark) return;
      if (target.closest('a')) return;
      event.preventDefault();
      event.stopPropagation();
      var preferred = mark.getAttribute('data-dsh-anno-id');
      var decision = pickDoubleClickAction(markAnnotationItems(mark), preferred);
      if (decision.action === 'chooser') {
        // Several removable records and no single clear target: open the same
        // in-place chooser the right click uses instead of only hinting at the
        // sidebar. The user picks (or deletes) exactly one row there.
        overlays.closeEditor();
        overlays.hideTip();
        overlays.hideToast();
        var clusterKey = mark.getAttribute('data-dsh-anno-cluster') ||
            mark.getAttribute('data-dsh-anno-tags');
        if (clusterKey && clusterMembers.get(clusterKey))
          overlays.showChooser(clusterKey, mark, preferred);
        else
          overlays.toast('该处有多个批注，请在侧栏删除', mark);
        return;
      }
      if (decision.action === 'toast') {
        overlays.toast('已发送追问不能双击删除', mark);
        return;
      }
      if (decision.action !== 'delete') return;
      // A slow double click may already have opened the single-click editor or
      // hint; the delete must not leave either behind.
      overlays.closeEditor();
      overlays.hideTip();
      overlays.hideToast();
      deleteAnno(decision.pick);
    };
    var contextMenu = function(event) {
      var target = event.target;
      if (!host.inSession(target) && !host.isComposerTarget(target)) return;
      overlays.cancelFormulaTip();
      // Formula clips open the reader directly (source badge, message capsule
      // or composer chip), even when their turn is not paged in.
      var formulaTarget = formulaInteractionTarget(target);
      if (formulaTarget) {
        var formulaEntry = getFormula(formulaTarget.id);
        // Unknown/stale clip: keep the browser menu instead of a dead card.
        if (!formulaEntry) return;
        event.preventDefault();
        event.stopPropagation();
        overlays.hideTip();
        toggleReader(formulaReaderItem(formulaEntry), formulaTarget.element, {});
        return;
      }
      var marker = target.closest('sup.dshAnnoTag[data-dsh-anno-marker]');
      if (marker) {
        event.preventDefault();
        event.stopPropagation();
        overlays.showChooser(
            marker.getAttribute('data-dsh-anno-cluster'), marker,
            marker.getAttribute('data-dsh-anno-tag'));
        return;
      }
      var tag = target.closest(
          'span.dshAnnoUserTag, span.dshAnnoUserAnno, span.dshAnnoReplyTag, [data-composer-chip=\'annotate\']');
      if (tag) {
        event.preventDefault();
        event.stopPropagation();
        var id =
            tag.getAttribute('data-dsh-anno-user-tag') || tag.getAttribute('data-dsh-anno-tag');
        if (!id) {
          var match = /(N?\d+-\d+)/.exec(tag.textContent || '');
          if (match) id = match[1];
        }
        var item = id ? store.get(id) : null;
        if (item) toggleReader(item, tag, {});
        return;
      }
      var mark = target.closest('.dshAnnoMark');
      if (!mark) return;
      var key = mark.getAttribute('data-dsh-anno-cluster');
      var members = key ? clusterMembers.get(key) : null;
      if (!members || !members.length) return;
      event.preventDefault();
      event.stopPropagation();
      overlays.showChooser(key, mark, mark.getAttribute('data-dsh-anno-id'));
    };
    var copy = function(event) {
      var target = /** @type {Element|null} */ (event.target);
      if (target && target.closest && target.closest('input,textarea,[contenteditable]')) return;
      var selection = readSelection();
      if (!selection) {
        var browserSelection = window.getSelection();
        if (browserSelection && !browserSelection.isCollapsed &&
            browserSelection.rangeCount === 1) {
          var range = browserSelection.getRangeAt(0);
          // ElementRange boundaries are usually text nodes; a non-text
          // boundary is still an Element for `closest()` purposes.
          var startElement = /** @type {Element|null} */ (
              range.startContainer.nodeType === 3 ?
                  range.startContainer.parentElement :
                  range.startContainer);
          var endElement = /** @type {Element|null} */ (
              range.endContainer.nodeType === 3 ? range.endContainer.parentElement :
                                                  range.endContainer);
          var source = startElement?.closest?.('[data-dsh-anno-reader-source]');
          if (source && source === endElement?.closest?.('[data-dsh-anno-reader-source]'))
            selection = {row: source, range: range, rect: source.getBoundingClientRect()};
        }
      }
      if (!selection || !event.clipboardData) return;
      var meta = {}, anchor;
      try {
        anchor = anchorFromRange(selection.row, selection.range, meta);
      } catch (_) {
        anchor = null;
      }
      if (!anchor) return;
      // The clipboard always receives a real payload. An unmappable partial
      // selection copies the whole formula and says so instead of pretending
      // the partial copy succeeded.
      event.clipboardData.setData('text/plain', anchor.quote);
      if (meta.mathUnsupported)
        overlays.toast('该公式选区无法精确转换为源码，已复制完整公式');
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    lifetime.listen(document, 'copy', copy, true);
    lifetime.listen(document, 'input', composer.onInput, true);
    lifetime.listen(document, 'mouseup', onMouseUp, true);
    lifetime.listen(document, 'mousedown', onDocumentMouseDown, true);
    lifetime.listen(document, 'mouseover', overlays.onMouseOver, true);
    lifetime.listen(document, 'mouseout', overlays.onMouseOut, true);
    lifetime.listen(document, 'keydown', onKeyDown, true);
    lifetime.listen(document, 'click', clickMark, true);
    lifetime.listen(document, 'dblclick', dblclickMark, true);
    lifetime.listen(document, 'contextmenu', contextMenu, true);
    lifetime.listen(document, 'scroll', onScroll, true);
    var resize = function() {
      overlays.positionToast();
      dock.schedule(80);
    };
    lifetime.listen(window, 'resize', resize);
  }

  function dispose() {
    if (state.disposed) return;
    state.disposed = true;
    // Release listeners, hooks and async jobs even if a UI teardown fails.
    lifetime.dispose();
    picker.dispose();
    outline.dispose();
    staging.dispose();
    resetSessionUI();
    reader.dispose();
    document.querySelectorAll(ROW_SELECTOR).forEach(function(row) {
      unwrapRow(row);
      dropRowStamp(row);
    });
    document.querySelectorAll(USER_ROW_SELECTOR).forEach(unwrapUserRow);
    disposeMarkdownRoots();
    document.documentElement.removeAttribute('data-dsh-annotate-version');
    var style = document.getElementById(STYLE_ID);
    if (style && style.parentNode) style.parentNode.removeChild(style);
  }

  return {start: start, dispose: dispose};
}
