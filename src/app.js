// ============================== §6 app ==============================
function createApp(ctx) {
  var store = createStore();
  var reader = createAnnotationReader({ctx: ctx, React: React, require: require});
  var interactionRegistered = false;
  var state = {
    sessionId: null,
    editor: null,
    editorPayload: null,
    bar: null,
    barPayload: null,
    tip: null,
    tipKey: '',
    tipId: null,
    tipHideTimer: 0,
    chooser: null,
    chooserKey: null,
    editorPos: null,
    decorateEpoch: 0,
    picksVersion: 0,
    pendingInherit: null,
    forkTries: 0,
    toast: null,
    toastTimer: 0,
    toastAnchor: null,
    toastAnchorRect: null,
    decorateTimer: 0,
    lastSeenTurn: 0,
    tickCount: 0,
    tickTimer: 0,
    chipDock: null,
    chipDockTimer: 0,
    richFrame: 0,
    commentBackfill: null,
    disposers: [],
    disposed: false,
  };

  var timers = new Set();
  function later(callback, delay) {
    var sessionId = state.sessionId;
    var timer = window.setTimeout(function() {
      timers.delete(timer);
      if (!state.disposed && sessionId === state.sessionId) callback();
    }, delay);
    timers.add(timer);
    return timer;
  }

  // A question never touches the composer: it only creates the record and the
  // source marker. The user types `!n-m!` in the input to reference it, and
  // the next user comment becomes the question's comment on send.
  function selectionAction(index, anchor, rect) {
    hideBar();
    if (index === 0) {
      addAnnotation(anchor, '', [], 'question');
      decorateAll();
    } else if (index === 1)
      openEditor({mode: 'new', type: 'note', anchor: anchor, quote: anchor.quote, rect: rect});
    else {
      var clipboard = window.navigator && window.navigator.clipboard;
      if (clipboard)
        clipboard.writeText(anchor.quote).catch(function() {
          toast('复制失败，请使用 Ctrl/Cmd+C');
        });
      else
        toast('请使用 Ctrl/Cmd+C 复制当前选区');
    }
  }
  function registerSelectionInteraction() {
    var registry = ctx.uiConversation && ctx.uiConversation.interactions;
    if (!registry || !ctx.slots) return;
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
                    selectionAction(index, payload.anchor, payload.rect);
                    props.dismiss();
                  }
                },
                label);
          }));
    }
    state.disposers.push(ctx.slots.inject('conversation.chat.text-interaction', function() {
      return ctx.slots.register({name: 'conversation.chat.text-interaction', key: id}, Toolbar);
    }));
    state.disposers.push(registry.register({
      id: id,
      onInteraction: function(request) {
        if (request.sessionId !== state.sessionId || request.trigger !== 'selection') return;
        var selected = readSelection();
        if (!selected) return;
        var anchor = anchorFromRange(selected.row, selected.range);
        if (!anchor) return;
        state.barPayload = {anchor: anchor, rect: selected.rect};
        request.open();
      }
    }));
    interactionRegistered = true;
  }
  // Public Conversation Chat snapshot for the bound session. User messages are
  // rendered as plain text by the host, and the plugin's own `!n-m!` spans make
  // the DOM irreversible, so every user-message text read goes through here.
  function chatSnapshot() {
    if (!state.sessionId) return null;
    try {
      var binding = ctx.uiConversation.binding(state.sessionId);
      var target = binding && binding.target('chat');
      return target && target.getSnapshot() || null;
    } catch (_) {
      return null;
    }
  }
  function userQuestions(id) {
    return userQuestionEntries(chatSnapshot(), id);
  }
  // ---------- annotation id changes (delete / turn move) ----------
  // The draft is one text document plus atomic chip occurrences, so a rewrite of
  // several chips at once has to go through `setDraft`: read the plain text,
  // drop/rename the `!n-m!` tokens there, and let the next chip scan turn the
  // remaining tokens back into chips. This keeps the user's typed text and never
  // leaves a token that scanChips() would insert again.
  function applyTagChanges(text, skipId, changes) {
    return String(text == null ? '' : text).replace(/!(\d+-\d+)!/g, function(token, id) {
      if (skipId && id === skipId) return token;
      return changes && changes[id] ? '!' + changes[id] + '!' : token;
    });
  }

  function isFrozenPhase(phase) {
    return phase === 'adjudicating' || phase === 'submitting' || phase === 'sending';
  }

  function writeDraftText(shell, text) {
    if (!shell || typeof text !== 'string') return false;
    var written = false;
    try {
      shell.setDraft(text);
      written = true;
    } catch (_) {
      written = false;
    }
    if (!written) return false;
    scheduleChipScan();
    scheduleChipDock(60);
    return true;
  }

  // Rewrite every `!old!` token in the draft and rebuild the chips, so a
  // renumbered record still points at the same annotation.
  function rewriteDraftTags(changes) {
    if (!changes || typeof changes !== 'object') return false;
    var shell = shellOf(state.sessionId), snapshot = shell && readSnapshot(shell);
    if (!snapshot) return false;
    var draft = String(snapshot.draft || '');
    var next = applyTagChanges(draft, '', changes);
    if (next === draft) return false;
    return writeDraftText(shell, next);
  }

  // The chip's own token plus every renumbered token leaves the draft in one
  // setDraft write. The record is already gone, so nothing can re-chip it.
  function removeDraftTag(id, changes) {
    if (!id) return false;
    var shell = shellOf(state.sessionId), snapshot = shell && readSnapshot(shell);
    if (!snapshot) return false;
    if (isFrozenPhase(snapshot.phase)) return false;
    var draft = String(snapshot.draft || '');
    var token = '!' + id + '!';
    var at = draft.indexOf(token);
    if (at < 0)
      return changes && typeof changes === 'object' ? rewriteDraftTags(changes) : false;
    var end = at + token.length;
    // insertReference() leaves one separator space after a chip. Drop it when it
    // is redundant (the token starts the line/draft or a space already precedes
    // it); keep it when it separates two words, so neighbours never merge.
    var before = at > 0 ? draft.charAt(at - 1) : '';
    if (draft.charAt(end) === ' ' && (before === '' || /\s/.test(before))) end += 1;
    var next = applyTagChanges(draft.slice(0, at) + draft.slice(end), id, changes);
    if (writeDraftText(shell, next)) return true;
    // Fallback: revision-guarded deletion of the chip's single detect unit.
    return removeChipSpan(shell, snapshot, id);
  }

  function findOccurrence(snapshot, id) {
    var occurrences = snapshot && snapshot.occurrences || [];
    for (var i = 0; i < occurrences.length; i++) {
      if (occurrences[i].source === 'annotate' && occurrences[i].ref === id) return occurrences[i];
    }
    return null;
  }

  function removeChipSpan(shell, snapshot, id) {
    var occurrence = findOccurrence(snapshot, id);
    if (!occurrence || !shell || typeof shell.insertText !== 'function') return false;
    var applied = false;
    try {
      // One chip occupies exactly one detect unit.
      applied = shell.insertText(
          '', draftSpanToDetect(snapshot, occurrence.offset, occurrence.offset + 1));
    } catch (_) {
      applied = false;
    }
    if (applied) scheduleChipDock(30);
    return applied === true;
  }

  // After a new turn starts, unsent questions move to the new question turn.
  // The store owns the renumbering; this only adapts the draft.
  function movePendingTo(turn) {
    var changes = false;
    try {
      if (store && typeof store.movePendingTo === 'function')
        changes = store.movePendingTo(turn);
      else if (store && typeof store.renumber === 'function')
        changes = store.renumber(turn);
    } catch (_) {
      changes = false;
    }
    if (!changes) return false;
    rewriteDraftTags(changes);
    return true;
  }
  function renumberPending(turn) {
    return movePendingTo(turn);
  }

  // One delete path for the sidebar and the chip ×: remove the record, then
  // strip its own token plus every renumbered token from the draft. Deleting a
  // note renumbers its source turn; deleting an unsent question renumbers that
  // question turn (sent ids never change).
  function deleteAnno(id, anchorEl) {
    // Snapshot the trigger box first: removing a chip rewrites the draft and
    // detaches the element before the hint exists.
    var anchorRect = anchorRectOf(anchorEl);
    var item = id ? store.get(id) : null;
    if (!item) {
      // A chip whose record disappeared elsewhere still has to leave the
      // composer, so the send cannot reference an unknown annotation.
      var stale = id ? removeDraftTag(id, null) : false;
      if (stale) {
        toast('已移除失效引用 !' + id + '!', anchorEl, anchorRect);
        scheduleChipDock(40);
      }
      return stale;
    }
    if (isQuestion(item) && item.sentAt) {
      // Sent questions keep their record and history; only the reference that
      // has not been sent yet leaves the composer.
      var unlinked = removeDraftTag(item.id, null);
      hideTip();
      hideChooser();
      decorateAll();
      scheduleChipDock(40);
      if (unlinked)
        toast('已移除引用 !' + item.id + '!，已发送的追问记录保留', anchorEl, anchorRect);
      return unlinked;
    }
    var changes = false;
    try {
      changes = store.remove(item.id);
    } catch (_) {
      changes = false;
    }
    if (changes === false || changes === undefined || changes === null) return false;
    removeDraftTag(item.id, typeof changes === 'object' ? changes : {});
    hideTip();
    hideChooser();
    decorateAll();
    scheduleChipDock(40);
    return true;
  }

  function isOurs(element) {
    return element && element.closest ?
        element.closest(
            '.dshAnnoBar,.dshAnnoEditor,.dshAnnoDock,.dshAnnoTip,.dshAnnoToast,.dshAnnoReader,.dshAnnoChooser,.dshAnnoChipDock,.dshAnnoChipDel') :
        null;
  }

  function currentSessionId() {
    var holder = document.querySelector('[data-conversation-session]');
    var fromDom = holder ? holder.getAttribute('data-conversation-session') : '';
    if (fromDom) return fromDom;
    try {
      var face = ctx.get && ctx.get('uiSession');
      var adapter = face && face.adapter;
      var source = adapter && adapter.current;
      if (source && typeof source.getSnapshot === 'function') {
        var binding = source.getSnapshot();
        if (binding && typeof binding.key === 'string') return binding.key;
      }
    } catch (_) {
    }
    try {
      var raw = localStorage.getItem('dsh.sessions.current');
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed.sessionId === 'string') return parsed.sessionId;
      }
    } catch (_) {
    }
    return '';
  }

  function shellOf(sessionId) {
    if (!sessionId || !ctx.sessions || !ctx.conversation) return null;
    try {
      var scoped = ctx.sessions.scope(sessionId);
      if (!scoped) return null;
      return ctx.conversation.input.for(scoped);
    } catch (_) {
      return null;
    }
  }

  // The published input snapshot: {draft, occurrences, draftRev, phase, ...}.
  // `draft` is clipboard text, occurrence offsets index into it, and every chip
  // occupies one detect unit.
  function readSnapshot(shell) {
    if (!shell || !shell.state || typeof shell.state.getSnapshot !== 'function') return null;
    try {
      var snapshot = shell.state.getSnapshot();
      return snapshot && typeof snapshot === 'object' ? snapshot : null;
    } catch (_) {
      return null;
    }
  }

  function lastTurn() {
    var rows = document.querySelectorAll('[data-chat-turn]');
    var max = 0;
    for (var i = 0; i < rows.length; i++) {
      var value = parseInt(rows[i].getAttribute('data-chat-turn') || '0', 10);
      if (value > max) max = value;
    }
    return max;
  }

  function assistantRows() {
    return document.querySelectorAll(ROW_SELECTOR);
  }

  function rowOfNode(node) {
    var element = node && node.nodeType === 3 ? node.parentElement : node;
    if (!element || !element.closest) return null;
    return element.closest(ROW_SELECTOR);
  }

  var STAMP_ATTR = 'data-dsh-anno-stamp';
  // The text digest of the last decoration pass, kept beside the stamp so a
  // cheap periodic check does not have to parse the stamp string.
  var DIGEST_ATTR = 'data-dsh-anno-digest';
  // Latest streaming state per assistant row key, for the settle transition.
  var rowStreaming = new Map();
  var TICK_ROW_MAINTENANCE = 3;
  var TICK_SAFETY_INTERVAL = 5;

  function textDigest(value) {
    var text = String(value || '');
    var hash = 5381;
    for (var i = 0; i < text.length; i++) {
      hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
    }
    return text.length + ':' + hash;
  }

  // Re-decorating an already decorated row replaces the marks, which drops
  // the element under the pointer and makes the hover tooltip flicker. The
  // stamp records the exact inputs of the last decoration pass so an
  // unchanged row is left alone.
  function rowStamp(row, items, digest) {
    return [
      state.decorateEpoch, state.picksVersion, store.version(), items.length,
      row.getAttribute('data-chat-node-key') || '',
      digest === undefined ? textDigest(row.textContent) : digest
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
    var pattern = /!(\d+)-(\d+)!/;
    var node;
    while ((node = walker.nextNode())) {
      var probe = node.nodeValue;
      // The host may have split one token across adjacent text nodes.
      var sibling = node.nextSibling, guard = 0;
      while (sibling && sibling.nodeType === 3 && guard < 4) {
        probe += sibling.nodeValue;
        guard += 1;
        var joined = pattern.exec(probe);
        if (joined && isQuestion(store.get(joined[1] + '-' + joined[2]))) return true;
        sibling = sibling.nextSibling;
      }
      var match = pattern.exec(probe);
      if (match && isQuestion(store.get(match[1] + '-' + match[2]))) return true;
    }
    return false;
  }

  function decorationIntact(row, items) {
    if (!items.length) return !row.querySelector('.dshAnnoMark');
    return row.querySelector('.dshAnnoMark') !== null;
  }

  function decorateAll() {
    if (state.disposed) return;
    var rows = assistantRows();
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var key = row.getAttribute('data-chat-node-key');
      if (!key) continue;
      var items = store.list().filter(function(item) {
        return item.anchor && item.anchor.messageKey === key;
      });
      if (!isStreamingRow(row) && row.getAttribute(STAMP_ATTR) === rowStamp(row, items) &&
          decorationIntact(row, items) && !hasUntaggedReply(row)) {
        continue;
      }
      try {
        if (!items.length) {
          unwrapRow(row);
        } else {
          decorateRow(row, items);
        }
        decorateReplyTags(row, store);
      } catch (error) {
        if (window.console && window.console.warn) {
          window.console.warn('dsh-annotate: decorate row failed', error);
        }
        continue;
      }
      var digest = textDigest(row.textContent);
      row.setAttribute(STAMP_ATTR, rowStamp(row, items, digest));
      row.setAttribute(DIGEST_ATTR, digest);
    }
    decorateUserRows();
  }

  // Sent user messages: first make sure every host bubble has its Markdown
  // container (one snapshot read per pass, never per row), then decorate the
  // reference tokens inside each container, then keep the hidden host bubble's
  // own decorations - detectSent() and the reference popups still read it.
  function decorateUserRows() {
    if (state.disposed) return;
    var snapshot = chatSnapshot();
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
    var richRoots = document.querySelectorAll('[data-dsh-anno-rich]');
    for (var r = 0; r < richRoots.length; r++) {
      try {
        decorateUserRichTags(richRoots[r], store);
      } catch (error) {
        if (window.console && window.console.warn) {
          window.console.warn('dsh-annotate: decorate user rich row failed', error);
        }
      }
    }
    // React commits a createRoot().render() asynchronously, so the tag pass
    // above may run before the Markdown DOM exists; one frame later it is there.
    if (rendered) scheduleRichDecorate();
    var rows = document.querySelectorAll(USER_ROW_SELECTOR);
    for (var i = 0; i < rows.length; i++) {
      try {
        decorateUserTags(rows[i], store);
      } catch (error) {
        if (window.console && window.console.warn) {
          window.console.warn('dsh-annotate: decorate user row failed', error);
        }
      }
    }
  }

  // The Markdown containers are React-owned: a just-committed tree has no
  // reference spans until one more pass. Cheap enough to run once per frame for
  // the (rare) tick that mounted a bubble.
  function scheduleRichDecorate() {
    if (state.richFrame || state.disposed) return;
    if (typeof window.requestAnimationFrame !== 'function') return;
    state.richFrame = window.requestAnimationFrame(function() {
      state.richFrame = 0;
      if (state.disposed) return;
      var roots = document.querySelectorAll('[data-dsh-anno-rich]');
      for (var i = 0; i < roots.length; i++) {
        try {
          decorateUserRichTags(roots[i], store);
        } catch (_) {
        }
      }
    });
  }

  function scheduleDecorate() {
    if (state.decorateTimer || state.disposed) return;
    state.decorateTimer = later(function() {
      state.decorateTimer = 0;
      decorateAll();
    }, 120);
  }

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
    var rows = assistantRows();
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
    var row = rowOfNode(range.startContainer);
    if (!row || row !== rowOfNode(range.endContainer)) return null;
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
    var anchor = anchorFromRange(payload.selection.row, payload.selection.range);
    if (!anchor) return;
    var bar = document.createElement('div');
    bar.className = 'dshAnnoBar';
    bar.setAttribute('data-dsh-annotate', '');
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
        selectionAction(index, anchor, payload.rect);
      });
      bar.appendChild(button);
    });
    document.body.appendChild(bar);
    bar.style.left =
        Math.max(8, Math.min(payload.rect.left, window.innerWidth - bar.offsetWidth - 8)) + 'px';
    bar.style.top = Math.max(8, payload.rect.top - bar.offsetHeight - 8) + 'px';
    state.bar = bar;
  }

  function onMouseUp(event) {
    if (state.disposed || interactionRegistered) return;
    if (event.button !== 0) return;
    if (isOurs(event.target)) return;
    if (event.target && event.target.closest && event.target.closest('[data-composer-seat]'))
      return;
    var selection = readSelection();
    if (!selection) {
      hideBar();
      return;
    }
    showBar({selection: selection, rect: selection.rect});
  }

  function closeEditor() {
    if (state.editor && state.editor.parentNode) state.editor.parentNode.removeChild(state.editor);
    state.editor = null;
    state.editorPayload = null;
  }

  // Only private notes have an editor now. Questions are created by marking
  // the source passage and are referenced by typing their id in the composer.
  function openEditor(payload) {
    if (!payload) return;
    var noteItem = payload.anno && isNote(payload.anno) ? payload.anno : null;
    if (payload.anno && !noteItem) return;
    if (!noteItem && payload.type !== 'note') return;
    closeEditor();
    hideBar();
    var card = document.createElement('div');
    card.className = 'dshAnnoEditor';
    card.setAttribute('data-dsh-annotate', '');
    card.addEventListener('mousedown', function(event) {
      event.stopPropagation();
    });

    var title = document.createElement('div');
    title.className = 'dshAnnoEditorTitle';
    var titleText = document.createElement('span');
    titleText.textContent = noteItem ? '编辑笔记 ' + noteItem.id : '新建笔记';
    var titleMeta = document.createElement('span');
    titleMeta.style.cssText =
        'font-weight:400;font-size:11px;color:var(--dsw-alias-label-tertiary,#7a7a80);';
    if (noteItem) {
      titleMeta.textContent = locationText(noteItem.anchor);
    } else if (payload.anchor) {
      titleMeta.textContent = '原文第' + payload.anchor.sourceTurn + '轮 · 私人笔记';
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
    textarea.placeholder = '写下私人笔记（不会发送）';
    textarea.value = noteItem ? String(noteItem.note || '') : '';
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
    hint.textContent = 'Ctrl+Enter 保存 · Esc 取消';
    var actions = document.createElement('span');
    actions.style.cssText = 'display:inline-flex;gap:6px;';
    var cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'dshAnnoBtn dshAnnoBtnSecond';
    cancel.textContent = '取消';
    cancel.addEventListener('click', closeEditor);
    var save = document.createElement('button');
    save.type = 'button';
    save.className = 'dshAnnoBtn';
    save.textContent = '保存';
    save.addEventListener('click', function() {
      saveEditor(textarea.value);
    });
    actions.appendChild(cancel);
    actions.appendChild(save);
    foot.appendChild(hint);
    foot.appendChild(actions);

    card.appendChild(title);
    card.appendChild(quote);
    card.appendChild(textarea);
    card.appendChild(foot);
    document.body.appendChild(card);
    state.editor = card;
    state.editorPayload = payload;

    var rect = payload.rect || {left: window.innerWidth / 2 - 196, top: 120, bottom: 160};
    var height = card.offsetHeight;
    var left;
    var top;
    if (state.editorPos) {
      left = state.editorPos.left;
      top = state.editorPos.top;
    } else {
      left = Math.max(8, Math.min(rect.left, window.innerWidth - card.offsetWidth - 8));
      top = rect.top - height - 10;
      if (top < 8) top = Math.min(window.innerHeight - height - 8, rect.bottom + 10);
    }
    left = Math.max(8, Math.min(left, window.innerWidth - card.offsetWidth - 8));
    top = Math.max(8, Math.min(top, window.innerHeight - height - 8));
    card.style.left = left + 'px';
    card.style.top = Math.max(8, top) + 'px';

    // The title row is the drag handle; the position is reused next time so
    // the editor stays where the user put it.
    title.addEventListener('mousedown', function(event) {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      var startRect = card.getBoundingClientRect();
      var offsetX = event.clientX - startRect.left;
      var offsetY = event.clientY - startRect.top;
      function move(e) {
        var nextLeft =
            Math.max(8, Math.min(e.clientX - offsetX, window.innerWidth - card.offsetWidth - 8));
        var nextTop =
            Math.max(8, Math.min(e.clientY - offsetY, window.innerHeight - card.offsetHeight - 8));
        card.style.left = nextLeft + 'px';
        card.style.top = nextTop + 'px';
      }
      function up() {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        state.editorPos = {
          left: parseFloat(card.style.left) || 8,
          top: parseFloat(card.style.top) || 8
        };
      }
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }

  function addAnnotation(anchor, note, previousTags, type) {
    type = type === 'note' ? 'note' : 'question';
    var turn = type === 'note' ? anchor.sourceTurn : lastTurn() + 1;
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

  function saveEditor(note) {
    var payload = state.editorPayload;
    if (!payload) return;
    var value = String(note == null ? '' : note);
    if (payload.mode === 'edit' && payload.anno && isNote(payload.anno)) {
      store.updateNote(payload.anno.id, value);
    } else if (payload.mode === 'new' && payload.type === 'note' && payload.anchor) {
      addAnnotation(payload.anchor, value, [], 'note');
    }
    closeEditor();
    decorateAll();
  }

  // ---------- tooltip ----------
  function hideTip() {
    if (state.tipHideTimer) {
      window.clearTimeout(state.tipHideTimer);
      state.tipHideTimer = 0;
    }
    if (state.tip) {
      // A Markdown note owns a React root inside the tooltip; the root has to be
      // unmounted even though the host node is about to be removed.
      var rich = state.tip.querySelectorAll('[data-dsh-anno-tip-rich]');
      for (var i = 0; i < rich.length; i++) markdownUnmount(rich[i]);
      if (state.tip.parentNode) state.tip.parentNode.removeChild(state.tip);
    }
    state.tip = null;
    state.tipKey = '';
    state.tipId = null;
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
    var marks = document.querySelectorAll('.dshAnnoMark');
    for (var i = 0; i < marks.length; i++) {
      var markKey = tipKeyOf(marks[i]);
      if (markKey === key) out.push(marks[i]);
    }
    return out;
  }

  // Bounding box of every segment of one annotation (a multi-line range spans
  // lines; the union is what the bubble centres on).
  function tipUnion(marks) {
    var union = null;
    for (var i = 0; i < marks.length; i++) {
      var rect = marks[i].getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) continue;
      if (!union) {
        union = {left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom};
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
    var margin = 8;
    var width = tip.offsetWidth, height = tip.offsetHeight;
    var viewportWidth = window.innerWidth, viewportHeight = window.innerHeight;
    var left = Math.round(union.left + union.width / 2 - width / 2);
    left = Math.max(margin, Math.min(left, viewportWidth - margin - width));
    // Above the whole range first; below it only when there is no room left.
    var top = Math.round(union.top - margin - height);
    if (top < margin) top = Math.round(union.bottom + margin);
    var seat = composerSeatRect();
    if (seat && top + height > seat.top - margin && top < seat.bottom + margin)
      top = Math.round(seat.top - margin - height);
    top = Math.max(margin, Math.min(top, viewportHeight - margin - height));
    if (seat && top + height > seat.top - margin && top < seat.bottom + margin)
      top = Math.max(margin, Math.min(top, seat.top - margin - height));
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
  }

  function showTip(target) {
    var key = tipKeyOf(target);
    // Another segment of the annotation already on screen: keep it, do not
    // rebuild (the pointer may cross several segments without a gap).
    if (key && state.tip && state.tipKey === key) {
      if (state.tipHideTimer) {
        window.clearTimeout(state.tipHideTimer);
        state.tipHideTimer = 0;
      }
      return;
    }
    var ids =
        (target.getAttribute('data-dsh-anno-tags') || target.getAttribute('data-dsh-anno-tag') ||
         '').split(/\s+/);
    hideTip();
    var tip = document.createElement('div');
    tip.className = 'dshAnnoTip is-note';
    tip.setAttribute('data-dsh-annotate', '');
    tip.addEventListener('mouseenter', function() {
      if (state.tipHideTimer) window.clearTimeout(state.tipHideTimer);
      state.tipHideTimer = 0;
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
        var head = (isNote(item) ? '笔记 ' : '追问 ') + id + ' · ';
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
        note.textContent = '笔记 ' + id + ' · ' + (noteText || '（无专属注释）');
      else if (!item.sentAt)
        note.textContent = '追问 ' + id + ' · 待发送';
      else
        note.textContent = '追问 ' + id + ' · ' + (noteText || '（无 comment）');
      tip.appendChild(note);
    });
    if (!tip.childNodes.length) return;
    document.body.appendChild(tip);
    var union = tipUnion(tipMarksFor(key)) || target.getBoundingClientRect();
    placeTip(tip, union);
    state.tip = tip;
    state.tipKey = key;
  }

  function hideTipSoon() {
    if (state.tipHideTimer) window.clearTimeout(state.tipHideTimer);
    state.tipHideTimer = later(function() {
      state.tipHideTimer = 0;
      hideTip();
    }, 140);
  }

  function hideReader() {
    reader.hide();
  }
  function toggleReader(item, element, options) {
    reader.toggle(
        item.anchor, element,
        Object.assign({sessionId: state.sessionId, posKey: 'doc:' + item.id}, options));
  }
  function composerTopEdge() {
    var seat = document.querySelector('[data-composer-seat]');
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
    state.picksVersion += 1;
    decorateAll();
    hideChooser();
  }

  function deleteClusterItem(id) {
    if (!id) return;
    deleteAnno(id);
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
    var card = document.createElement('div');
    card.className = 'dshAnnoChooser';
    card.setAttribute('data-dsh-annotate', '');
    card.addEventListener('mousedown', function(event) {
      event.stopPropagation();
    });

    var head = document.createElement('div');
    head.className = 'dshAnnoChooserHead';
    head.textContent = members.length > 1 ? '这处有 ' + members.length + ' 条批注' : '这处批注';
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
        badge.textContent = '本轮';
        row.appendChild(badge);
      }
      var note = document.createElement('span');
      note.className = 'dshAnnoChooserNote';
      note.textContent = String(item.note || '').trim() || '（无注释）';
      row.appendChild(note);
      if (isNote(item) || !item.sentAt) {
        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'dshAnnoChooserDel';
        del.title = '删除这条批注';
        del.setAttribute('data-dsh-anno-choice-delete', id);
        del.textContent = '✕';
        del.addEventListener('click', function(event) {
          event.preventDefault();
          event.stopPropagation();
          var target = event.currentTarget.getAttribute('data-dsh-anno-choice-delete');
          deleteClusterItem(target);
        });
        row.appendChild(del);
      }
      row.addEventListener('click', function(event) {
        var choice = event.currentTarget.getAttribute('data-dsh-anno-choice');
        chooseCluster(key, choice);
      });
      card.appendChild(row);
    }
    document.body.appendChild(card);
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

  // ---------- references popup (left-click a transcript marker tag) ----------
  function referenceEntries(id) {
    return Array
        .from(document.querySelectorAll(
            '[data-dsh-anno-user-tag="' + id + '"],[data-dsh-anno-reply="' + id + '"]'))
        // The hidden host bubble of a sent user message keeps the old reference
        // spans for detectSent(); it must never be a jump target.
        .filter(function(el) {
          return !el.getClientRects || el.getClientRects().length > 0;
        })
        .filter(function(el) {
          return el.closest('[data-conversation-session]')
                     ?.getAttribute('data-conversation-session') === state.sessionId;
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

  function flashElement(el) {
    if (!el || !el.classList) return;
    el.classList.add('dshAnnoFlash');
    later(function() {
      el.classList.remove('dshAnnoFlash');
    }, 1400);
  }

  function jumpToReference(entry) {
    var el = entry && entry.el;
    if (!el || !el.isConnected) return;
    el.scrollIntoView({block: 'center', behavior: 'smooth'});
    flashElement(el);
    var chip = el.querySelector ? el.querySelector('.dshAnnoUserTag') : null;
    if (chip) flashElement(chip);
  }

  function stripChipTitle(chip) {
    chip.removeAttribute('title');
    chip.querySelectorAll('[title]').forEach(function(el) {
      el.removeAttribute('title');
    });
  }

  function onMouseOver(event) {
    var mark = event.target && event.target.closest ? event.target.closest('.dshAnnoMark') : null;
    if (!mark) return;
    // The superscript is a jump/reader target, not a hover target.
    if (event.target.closest('sup.dshAnnoTag')) {
      hideTipSoon();
      return;
    }
    var key = tipKeyOf(mark);
    if (key && state.tip && state.tipKey === key) {
      // Same annotation, another underline segment: only cancel a pending hide.
      if (state.tipHideTimer) {
        window.clearTimeout(state.tipHideTimer);
        state.tipHideTimer = 0;
      }
      return;
    }
    showTip(mark);
  }

  function onMouseOut(event) {
    var mark = event.target && event.target.closest ? event.target.closest('.dshAnnoMark') : null;
    if (!mark) return;
    var related = event.relatedTarget;
    var relatedMark = related && related.nodeType === 1 && related.closest ?
        related.closest('.dshAnnoMark') : null;
    // Moving between segments of the same range keeps the bubble up.
    if (relatedMark && tipKeyOf(relatedMark) === tipKeyOf(mark)) return;
    if (state.tip && state.tipKey === tipKeyOf(mark)) hideTipSoon();
  }

  // ---------- jump ----------
  function flash(id) {
    var elements = document.querySelectorAll('[data-dsh-anno-tags~="' + id + '"]');
    if (!elements.length) return false;
    for (var i = 0; i < elements.length; i++) {
      elements[i].classList.add('dshAnnoFlash');
      (function(element) {
        later(function() {
          element.classList.remove('dshAnnoFlash');
        }, 1400);
      })(elements[i]);
    }
    elements[0].scrollIntoView({block: 'center', behavior: 'smooth'});
    return true;
  }

  function findLoadEarlier() {
    var buttons = document.querySelectorAll('button');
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
      var groups = document.querySelectorAll('[data-chat-turn="' + turn + '"] [data-step-process]');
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
      var row = document.querySelector('[data-chat-node-key="' + anchor.messageKey + '"]');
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
    var scroller = document.querySelector('[data-conversation-scroll]');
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
      toast('目标消息尚未加载，请先向上滚动到' + locationText(item.anchor));
      return;
    }
    var acted = false;
    try {
      acted = tryLoadMessage(item);
    } catch (_) {
      acted = false;
    }
    later(function() {
      attemptJump(id, attempt + 1);
    }, acted ? 650 : 300);
  }

  function jumpTo(id) {
    attemptJump(id, 0);
  }

  function hideToast() {
    if (state.toastTimer) {
      window.clearTimeout(state.toastTimer);
      state.toastTimer = 0;
    }
    if (state.toast && state.toast.parentNode) state.toast.parentNode.removeChild(state.toast);
    state.toast = null;
    state.toastAnchor = null;
    state.toastAnchorRect = null;
  }

  function anchorRectOf(element) {
    if (!element || typeof element.getBoundingClientRect !== 'function') return null;
    var rect = null;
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
    var seat = document.querySelector('[data-composer-seat]');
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
    var el = document.createElement('div');
    el.className = 'dshAnnoToast';
    el.setAttribute('data-dsh-annotate', '');
    el.textContent = message;
    document.body.appendChild(el);
    state.toast = el;
    state.toastAnchor = anchorEl || null;
    state.toastAnchorRect = anchorRect || (anchorEl ? anchorRectOf(anchorEl) : null);
    positionToast();
    state.toastTimer = later(hideToast, 2600);
  }

  function formatStamp(timestamp) {
    if (!timestamp) return '';
    var date = new Date(timestamp);
    function pad(value) {
      return value < 10 ? '0' + value : String(value);
    }
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' +
        pad(date.getHours()) + ':' + pad(date.getMinutes());
  }

  var HISTORY_TABS = [
    {id: 'current', label: '当前轮次'},
    {id: 'questions', label: '全部追问历史'},
    {id: 'notes', label: '全部笔记'}
  ];

  // The history sidebar has three tabs. Every tab groups by turn and every
  // group can be collapsed; one `collapsed` map keyed by tab keeps the open
  // state when the user switches tabs. Notes are private, so only notes have
  // an editor; questions are created from the passage marker and referenced
  // by typing their id in the composer.
  function HistoryBody() {
    var bump = React.useState(0);
    var force = bump[1];
    var editState = React.useState(null);
    var editing = editState[0];
    var setEditing = editState[1];
    var tabState = React.useState('current');
    var tab = tabState[0];
    var setTab = tabState[1];
    var collapseState = React.useState({});
    var collapsed = collapseState[0];
    var setCollapsed = collapseState[1];
    React.useEffect(function() {
      var sessionId = store.sessionId();
      return store.subscribe(function() {
        if (sessionId !== store.sessionId()) {
          sessionId = store.sessionId();
          setEditing(null);
          setCollapsed({});
          setTab('current');
        }
        force(function(n) {
          return n + 1;
        });
      });
    }, []);
    function startEdit(item) {
      setEditing({id: item.id, text: String(item.note || '')});
    }

    function saveEdit() {
      if (!editing) return;
      store.updateNote(editing.id, editing.text);
      setEditing(null);
      decorateAll();
    }

    function cancelEdit() {
      setEditing(null);
    }

    function removeItem(id) {
      setEditing(function(current) {
        return current && current.id === id ? null : current;
      });
      deleteAnno(id);
    }

    function toggleGroup(key) {
      var next = Object.assign({}, collapsed);
      next[key] = collapsed[key] !== true;
      setCollapsed(next);
    }

    function groupCollapsed(key) {
      return collapsed[key] === true;
    }

    function byC(a, b) {
      return (a.c || 0) - (b.c || 0) || (a.createdAt || 0) - (b.createdAt || 0);
    }

    function overlapsFor(item) {
      var a = item.anchor || {};
      if (!a.messageKey) return [];
      var start = typeof a.offset === 'number' ? a.offset : 0;
      var end = start + String(a.quote || '').length;
      return store.list()
          .filter(function(other) {
            if (other.id === item.id) return false;
            var b = other.anchor || {};
            if (b.messageKey !== a.messageKey) return false;
            var bStart = typeof b.offset === 'number' ? b.offset : 0;
            var bEnd = bStart + String(b.quote || '').length;
            return start < bEnd && bStart < end;
          })
          .sort(function(x, y) {
            return (x.createdAt || 0) - (y.createdAt || 0);
          });
    }

    function groupHead(key, label, count) {
      var isCollapsed = groupCollapsed(key);
      return h(
          'button', {
            type: 'button',
            key: key,
            className: 'dshAnnoSbGroupHead' + (isCollapsed ? ' is-collapsed' : ''),
            'data-dsh-anno-group': key,
            onClick: function() {
              toggleGroup(key);
            }
          },
          h('span', {className: 'dshAnnoSbGroupChevron'}, isCollapsed ? '▸' : '▾'),
          h('span', null, label),
          h('span', {className: 'dshAnnoSbGroupCount'}, count + ' 条'));
    }

    function renderGrouped(keyPrefix, items, labelOf) {
      var byTurn = {};
      items.forEach(function(item) {
        var turn = item.turn || 0;
        if (!byTurn[turn]) byTurn[turn] = [];
        byTurn[turn].push(item);
      });
      var turns = Object.keys(byTurn).map(Number).sort(function(a, b) {
        return a - b;
      });
      var out = [];
      for (var t = 0; t < turns.length; t++) {
        var turn = turns[t];
        var group = byTurn[turn].slice().sort(byC);
        var groupKey = keyPrefix + turn;
        out.push(groupHead(groupKey, labelOf(turn), group.length));
        if (!groupCollapsed(groupKey)) {
          for (var i = 0; i < group.length; i++) out.push(renderItem(group[i]));
        }
      }
      return out;
    }

    function renderItem(item) {
      var isEditing = editing !== null && editing.id === item.id;
      var note = isNote(item);
      var sent = isQuestion(item) && item.sentAt != null;
      var quoteRaw = String(item.anchor && item.anchor.quote || '');
      var quote = truncate(normalizeText(quoteRaw), 220);
      var noteText = String(item.note || '').trim();
      // Markdown is an enhancement of the detail view: plain prose keeps the
      // existing truncated text node (and its innerText contract), only text
      // that actually looks like Markdown is rendered by the official renderer.
      var quoteRich = !isEditing && looksLikeMarkdown(quoteRaw);
      var noteRich = !isEditing && noteText !== '' && looksLikeMarkdown(noteText);
      var overlaps = overlapsFor(item);
      var actions = [];
      if (note) {
        actions.push(h(
            'button', {
              key: 'edit',
              type: 'button',
              className: 'dshAnnoSbIcon',
              'data-dsh-anno-sb-edit': item.id,
              title: '编辑笔记',
              onClick: function() {
                startEdit(item);
              }
            },
            '✎'));
      }
      if (note || !sent) {
        actions.push(h(
            'button', {
              key: 'del',
              type: 'button',
              className: 'dshAnnoSbIcon',
              'data-dsh-anno-sb-del': item.id,
              title: note ? '删除笔记并重排该轮编号' : '删除追问并重排该轮编号',
              onClick: function() {
                removeItem(item.id);
              }
            },
            '×'));
      }
      var children = [];
      if (actions.length) {
        children.push(
            h('div', {key: 'actions', className: 'dshAnnoSbTopActions'}, actions));
      }
      children.push(h(
          'div', {key: 'meta', className: 'dshAnnoSbItemMeta'},
          h(
              'button', {
                key: 'tag',
                type: 'button',
                className: 'dshAnnoSbItemTag',
                'data-dsh-anno-sb-tag': item.id,
                title: '跳到原文',
                onClick: function(event) {
                  event.stopPropagation();
                  jumpTo(item.id);
                }
              },
              item.id),
          h(
              'span', {key: 'kind', className: 'dshAnnoSbItemKind'},
              (note ? '笔记' : '追问') + ' · 原文第' +
                  ((item.anchor && item.anchor.sourceTurn) || '?') + '轮'),
          (!note && !sent) ?
              h('span', {key: 'state', className: 'dshAnnoSbPending'}, '待发送') :
              null,
          h('span', {key: 'time', className: 'dshAnnoSbTime'}, formatStamp(item.createdAt))));
      if (isEditing) {
        children.push(
            h('div', {key: 'quote', className: 'dshAnnoSbItemQuote'}, '“' + quote + '”'));
        children.push(h('textarea', {
          key: 'edit',
          className: 'dshAnnoSbEdit',
          value: editing.text,
          autoFocus: true,
          onChange: function(event) {
            setEditing({id: item.id, text: event.target.value});
          },
          onKeyDown: function(event) {
            if (event.key === 'Escape') {
              event.preventDefault();
              cancelEdit();
            }
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
              event.preventDefault();
              saveEdit();
            }
          }
        }));
        children.push(
            h('div', {key: 'editActions', className: 'dshAnnoSbEditActions'},
              h('button', {
                type: 'button',
                className: 'dshAnnoSbBtn',
                'data-dsh-anno-sb-save': '',
                onClick: saveEdit
              },
                '保存'),
              h('button', {
                type: 'button',
                className: 'dshAnnoSbBtn is-ghost',
                'data-dsh-anno-sb-cancel': '',
                onClick: cancelEdit
              },
                '取消')));
      } else {
        children.push(quoteRich ?
            h('div', {key: 'quote', className: 'dshAnnoSbItemQuote dshAnnoSbRich is-rich'},
              h(RichMarkdown, {text: quoteRaw, variant: 'compact'})) :
            h('div', {key: 'quote', className: 'dshAnnoSbItemQuote'}, '“' + quote + '”'));
        // A pending question shows only its id and source excerpt; its comment
        // is whatever the user writes under the reference in the composer.
        if (noteText && (note || sent)) {
          children.push(noteRich ?
              h('div', {key: 'note', className: 'dshAnnoSbItemNote dshAnnoSbRich is-rich'},
                h(RichMarkdown, {text: noteText, variant: 'compact'})) :
              h('div', {key: 'note', className: 'dshAnnoSbItemNote'}, noteText));
        }
      }
      if (overlaps.length) {
        children.push(
            h('div', {key: 'overlap', className: 'dshAnnoSbOverlap'},
              h('span', {key: 'label', className: 'dshAnnoSbOverlapLabel'}, '重叠'),
              overlaps.map(function(other) {
                return h(
                    'button', {
                      key: other.id,
                      type: 'button',
                      className: 'dshAnnoSbOverlapTag',
                      'data-dsh-anno-sb-overlap': other.id,
                      title: '跳到这条重叠批注',
                      onClick: function(event) {
                        event.stopPropagation();
                        jumpTo(other.id);
                      }
                    },
                    other.id);
              })));
      }
      return h(
          'div', {
            key: item.id,
            className: 'dshAnnoSbItem',
            'data-dsh-anno-row': item.id,
            'data-dsh-anno-type': note ? 'note' : 'question',
            'data-dsh-anno-state': note ? 'note' : (sent ? 'sent' : 'pending'),
            onContextMenu: function(event) {
              event.preventDefault();
              event.stopPropagation();
              var current = store.get(item.id) || item;
              toggleReader(current, event.currentTarget, {
                container: event.currentTarget.closest('[data-dsh-anno-sidebar]') ||
                    undefined,
                posKey: 'side:' + current.id
              });
            }
          },
          children);
    }

    var all = store.list().slice();
    var pending = all
                      .filter(function(item) {
                        return isQuestion(item) && !item.sentAt;
                      })
                      .sort(byC);
    var sentQuestions = all.filter(function(item) {
      return isQuestion(item) && item.sentAt;
    });
    var notes = all.filter(function(item) {
      return isNote(item);
    });
    var currentTurn = lastTurn();
    var currentNotes = notes
                           .filter(function(item) {
                             return item.turn === currentTurn;
                           })
                           .sort(byC);
    var counts = {
      current: pending.length + currentNotes.length,
      questions: sentQuestions.length,
      notes: notes.length
    };

    var children = [
      h(
          'div', {className: 'dshAnnoSbHead', key: 'head'},
          h('div', {className: 'dshAnnoSbTitle', key: 'title'}, '批注历史'),
          h('span', {className: 'dshAnnoSbVersion', key: 'version'}, 'v' + PLUGIN_VERSION),
          h(
              'div', {className: 'dshAnnoSbSub', key: 'sub'},
              all.length + ' 条' +
                  (pending.length ? ' · ' + pending.length + ' 条待发送' : ''))),
      h(
          'div', {className: 'dshAnnoSbTabs', key: 'tabs'},
          HISTORY_TABS.map(function(spec) {
            return h(
                'button', {
                  key: spec.id,
                  type: 'button',
                  className: 'dshAnnoSbTab' + (tab === spec.id ? ' is-active' : ''),
                  'data-dsh-anno-tab': spec.id,
                  onClick: function() {
                    setTab(spec.id);
                  }
                },
                spec.label,
                h('span', {className: 'dshAnnoSbTabCount'}, String(counts[spec.id])));
          }))
    ];

    if (tab === 'current') {
      if (!pending.length && !currentNotes.length) {
        children.push(
            h('div', {className: 'dshAnnoSbEmpty', key: 'empty'},
              '本轮还没有待发送追问或笔记。选中正文即可添加。'));
      } else {
        // Ascending by turn: this reply's notes come before the next question.
        if (currentNotes.length) {
          var noteKey = 'current:n:' + currentTurn;
          children.push(groupHead(
              noteKey, '本轮笔记 · 第 ' + currentTurn + ' 轮', currentNotes.length));
          if (!groupCollapsed(noteKey)) {
            for (var c = 0; c < currentNotes.length; c++)
              children.push(renderItem(currentNotes[c]));
          }
        }
        if (pending.length) {
          children.push(groupHead('current:q', '待发送追问', pending.length));
          if (!groupCollapsed('current:q')) {
            for (var p = 0; p < pending.length; p++) children.push(renderItem(pending[p]));
          }
        }
      }
    } else if (tab === 'questions') {
      if (!sentQuestions.length) {
        children.push(
            h('div', {className: 'dshAnnoSbEmpty', key: 'empty'},
              '还没有已发送的追问。在输入框引用追问后发送，这里会出现记录与你的 comment。'));
      } else {
        children = children.concat(renderGrouped('questions:', sentQuestions, function(turn) {
          return '第 ' + turn + ' 轮提问';
        }));
      }
    } else {
      if (!notes.length) {
        children.push(
            h('div', {className: 'dshAnnoSbEmpty', key: 'empty'},
              '还没有私人笔记。选中正文后点「笔记」写下私人笔记。'));
      } else {
        children = children.concat(renderGrouped('notes:', notes, function(turn) {
          return '第 ' + turn + ' 轮回复';
        }));
      }
    }

    return h(
        'div', {className: 'dshAnnoSb', 'data-dsh-anno-sidebar': ''},
        h('div', {className: 'dshAnnoSbList'}, children));
  }

  function registerHistory() {
    if (!ctx || !ctx.sidebarRightTabs || !ctx.sidebarRight || !ctx.slots) return;
    ctx.effect(function() {
      return ctx.sidebarRightTabs.register({
        id: HISTORY_ID,
        kind: HISTORY_KIND,
        priority: 'extension',
        title: function() {
          return '批注';
        },
        guide: [{
          id: 'history',
          order: 60,
          title: function() {
            return '批注历史';
          },
          description: function() {
            return '查看本会话的追问历史与私人笔记';
          }
        }]
      });
    }, 'dsh-annotate: history tab type');
    ctx.effect(function() {
      return ctx.slots.inject('sidebar.right.pane.tab', function() {
        return ctx.slots.register({name: 'sidebar.right.pane.tab', key: HISTORY_ID}, HistoryBody);
      });
    }, 'dsh-annotate: history tab body');
  }

  // ---------- send detection ----------
  // A referenced annotation expands into the user message as
  // `!2-1! “quoted text”` followed by the user's comment on the next line, so
  // its tag appearing in the newest user row is the send receipt. The comment
  // itself is read from the snapshot's raw user text: decorateUserTags() has
  // already replaced the DOM text with tag spans, so the DOM cannot restore it.
  function newestUserTextFor(id) {
    var entries = userQuestions(id);
    if (!entries.length) return '';
    var best = entries[0];
    for (var i = 1; i < entries.length; i++) {
      // Same id can appear in several later messages; the newest turn wins.
      if ((entries[i].turn || 0) >= (best.turn || 0)) best = entries[i];
    }
    return String(best.text || '');
  }

  function detectSent() {
    var pending = store.pending();
    if (pending.length) {
      var rows = document.querySelectorAll(USER_ROW_SELECTOR);
      if (rows.length) {
        var text = '';
        var decoratedIds = {};
        for (var r = rows.length - 1; r >= 0 && r >= rows.length - 4; r--) {
          text += '\n' + (rows[r].textContent || '');
          var rowTags = rows[r].querySelectorAll('[data-dsh-anno-user-tag]');
          for (var t = 0; t < rowTags.length; t++) {
            decoratedIds[rowTags[t].getAttribute('data-dsh-anno-user-tag')] = true;
          }
        }
        var sentIds = [];
        for (var i = 0; i < pending.length; i++) {
          var pid = pending[i].id;
          if (decoratedIds[pid] || text.indexOf('!' + pid + '!') >= 0) sentIds.push(pid);
        }
        if (sentIds.length) {
          store.markSent(sentIds);
          state.commentBackfill = {sessionId: state.sessionId, ids: sentIds, tries: 0};
        }
      }
    }
    backfillComments();
  }

  // Back-fill every comment that followed a just-sent reference row. The store
  // commit from updateNote() refreshes the sidebar by subscription; hover cards
  // are rebuilt on the next mouseover.
  function backfillComments() {
    var job = state.commentBackfill;
    if (!job || job.sessionId !== state.sessionId) {
      state.commentBackfill = null;
      return;
    }
    var waiting = [];
    var wrote = false;
    for (var i = 0; i < job.ids.length; i++) {
      var item = store.get(job.ids[i]);
      if (!item || !isQuestion(item)) continue;
      var message = newestUserTextFor(item.id);
      if (!message) {
        // The new user node is not in the snapshot yet; retry a few ticks.
        waiting.push(item.id);
        continue;
      }
      var comment = extractSentComment(message, item);
      if (comment && String(item.note || '') !== comment) {
        store.updateNote(item.id, comment);
        wrote = true;
      }
    }
    if (wrote) {
      hideTip();
      decorateUserRows();
      scheduleChipDock(40);
    }
    if (!waiting.length) {
      state.commentBackfill = null;
      return;
    }
    if (job.tries >= 4) {
      state.commentBackfill = null;
      return;
    }
    job.tries += 1;
    job.ids = waiting;
    later(backfillComments, 600);
  }

  // ---------- !N-M! reference chips ----------
  var chipScanTimer = 0;
  var chipRetry = 0;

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
      var copyId = requoteToCurrentTurn(item.id);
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
      var turn = lastTurn() + 1;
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

  // Copies of private notes that the codec made when the composer still held
  // an un-scanned `!N-m!` token. Mapped by note id so a retried send reuses the
  // copy instead of creating a second one.
  var noteCodecCopies = new Map();

  // The new question a note is copied into. `keep` records the copy for the
  // codec retry path; `take` consumes such a record first, so a scan after a
  // failed send does not create a duplicate.
  function copyNoteToCurrentTurn(note, options) {
    if (!isNote(note)) return null;
    var opts = options || {};
    if (opts.take) {
      var mapped = noteCodecCopies.get(note.id);
      noteCodecCopies.delete(note.id);
      var pending = mapped ? store.get(mapped) : null;
      if (pending && isQuestion(pending) && !pending.sentAt) return pending;
    }
    var copy = addAnnotation(note.anchor, '', [], 'question');
    if (opts.keep) noteCodecCopies.set(note.id, copy.id);
    return copy;
  }

  function noteCodecCopy(note) {
    var mapped = noteCodecCopies.get(note.id);
    var existing = mapped ? store.get(mapped) : null;
    if (existing && isQuestion(existing) && !existing.sentAt) return existing;
    return copyNoteToCurrentTurn(note, {keep: true});
  }

  // Insert the note body right after the chip that now carries the reference.
  // Detect coordinates: the chip occupies one unit, so its mapped start plus
  // one is the collapsed span directly behind it.
  function insertTextAfterChip(shell, id, text) {
    var snapshot = readSnapshot(shell);
    if (!snapshot || typeof shell.insertText !== 'function') return false;
    var occurrence = findOccurrence(snapshot, id);
    if (!occurrence) return false;
    var at = draftSpanToDetect(snapshot, occurrence.offset, occurrence.offset + 1);
    var applied = false;
    try {
      applied = shell.insertText(
                   ' ' + text, {start: at.start + 1, end: at.start + 1, draftRev: snapshot.draftRev}) ===
          true;
    } catch (_) {
      applied = false;
    }
    return applied;
  }

  // Replace one `!N-m!` note index in the draft with the current-turn question
  // that carries it. The note body follows the chip as the comment; the note
  // record itself is never modified.
  function copyNoteReference(note, start, end, snapshot, shell) {
    if (!note || !shell) return false;
    var copy = copyNoteToCurrentTurn(note, {take: true});
    if (!copy) return false;
    var body = String(note.note || '').trim();
    var applied = false;
    if (typeof shell.insertReference === 'function') {
      try {
        applied = shell.insertReference(
                      annotationReference(copy.id),
                      draftSpanToDetect(snapshot, start, end)) ===
            true;
      } catch (_) {
        applied = false;
      }
    }
    if (applied && (!body || insertTextAfterChip(shell, copy.id, body))) {
      scheduleChipScan();
      scheduleChipDock(60);
      return true;
    }
    // Fallback (or a host without insertText): one setDraft write over the
    // pre-insertion text; the next scan turns the new token into a chip and
    // leaves the note body as the following text.
    var draft = String(snapshot.draft || '');
    var next = draft.slice(0, start) + '!' + copy.id + '!' + (body ? ' ' + body : '') +
        draft.slice(end);
    return writeDraftText(shell, next);
  }

  function registerAnnotationSource() {
    if (!ctx || !ctx.inputTriggers) return;
    ctx.effect(function() {
      return ctx.inputTriggers.registerSource({
        trigger: '@',
        name: 'annotate',
        showGroupTitle: false,
        candidates: function() {
          return Promise.resolve([]);
        },
        onPick: function() {
          return undefined;
        },
        openReference: function(session, reference) {
          jumpTo(reference.ref);
          return true;
        },
        codec: {
          clipboardText: function(ref) {
            return isQuestion(store.get(ref)) ? '!' + ref + '!' : '';
          },
          serialize: function(ref) {
            return Promise.resolve(serializeAnnotation(ref));
          }
        }
      });
    }, 'dsh-annotate: annotation reference source');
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
    var ids = [];
    var parts = String(parsed[2] || '').split(',');
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i].trim();
      if (!part) continue;
      var range = /^(\d+)-(\d+)$/.exec(part);
      if (range) {
        var from = parseInt(range[1], 10);
        var to = parseInt(range[2], 10);
        for (var c = from; c <= to; c++) ids.push(turn + '-' + c);
      } else if (/^\d+$/.test(part)) {
        ids.push(turn + '-' + part);
      }
    }
    var seen = {};
    return ids.filter(function(id) {
      if (seen[id]) return false;
      seen[id] = true;
      return isQuestion(store.get(id));
    });
  }

  // Convert a clipboard range into the detect projection the host expects for
  // insertion: every atomic occurrence before the target takes one unit.
  function draftSpanToDetect(snapshot, start, end) {
    var occurrences = snapshot.occurrences || [];
    var shift = 0;
    for (var i = 0; i < occurrences.length; i++) {
      var other = occurrences[i];
      if (other.offset + other.length <= start) shift += other.length - 1;
    }
    return {start: start - shift, end: end - shift, draftRev: snapshot.draftRev};
  }

  function expandTagExpression(expression, start, end, snapshot) {
    var ids = resolveTagExpression(expression);
    if (!ids.length) return false;
    var span = draftSpanToDetect(snapshot, start, end);
    var tokens = ids.map(function(id) {
                      return '!' + id + '!';
                    })
                     .join(' ');
    var scoped = ctx.sessions && ctx.sessions.scope ? ctx.sessions.scope(store.sessionId()) : null;
    if (!scoped || typeof scoped.bail !== 'function') return false;
    try {
      if (scoped.bail('slash/input-insert-text', {text: tokens, span: span}) !== true) return false;
    } catch (_) {
      return false;
    }
    scheduleChipScan();
    scheduleChipDock(80);
    return true;
  }

  function scanChips() {
    if (state.disposed) return;
    var shell = shellOf(store.sessionId());
    if (!shell) return;
    var snapshot = readSnapshot(shell);
    if (!snapshot) return;
    // Never edit the draft while an attempt owns it: a chip or note copy
    // inserted mid-send would race the serializer.
    if (isFrozenPhase(snapshot.phase)) return;
    var draft = snapshot.draft || '';
    var occurrences = snapshot.occurrences || [];
    var special = /!(all|\d+-(?:\*|\[[0-9,\-\s]+\]))!/i.exec(draft);
    if (special) {
      var exprStart = special.index;
      var exprEnd = exprStart + special[0].length;
      var alreadyChip = false;
      for (var e = 0; e < occurrences.length; e++) {
        if (occurrences[e].source === 'annotate' && occurrences[e].offset === exprStart &&
            occurrences[e].length === special[0].length) {
          alreadyChip = true;
          break;
        }
      }
      if (!alreadyChip &&
          expandTagExpression(special[1], exprStart, exprEnd, snapshot)) {
        return;
      }
    }
    // `!n-m!` refers to a question; `!Nn-m!` is a private note's index.
    var re = /!(N?)(\d+)-(\d+)!/g;
    var match;
    while ((match = re.exec(draft)) !== null) {
      var id = match[1] + match[2] + '-' + match[3];
      var start = match.index;
      var end = start + match[0].length;
      var referenced = store.get(id);
      if (isNote(referenced)) {
        // Copying a note is a deliberate reference to it, not a revision: the
        // token becomes a current-turn question chip and the note body becomes
        // the comment. The note record itself is untouched.
        if (copyNoteReference(referenced, start, end, snapshot, shell)) return;
        continue;
      }
      if (!isQuestion(referenced)) continue;
      var isChip = false;
      for (var i = 0; i < occurrences.length; i++) {
        var occurrence = occurrences[i];
        if (occurrence.source === 'annotate' && occurrence.offset === start &&
            occurrence.length === match[0].length) {
          isChip = true;
          break;
        }
      }
      if (isChip) continue;
      var span = draftSpanToDetect(snapshot, start, end);
      var applied = false;
      try {
        applied = shell.insertReference(annotationReference(id), span);
      } catch (_) {
        applied = false;
      }
      if (!applied && chipRetry < 3) {
        chipRetry += 1;
        scheduleChipScan();
      } else {
        chipRetry = 0;
        // A batch expansion leaves more !id! tokens in the draft; keep
        // scanning until none remain (each pass consumes one token).
        if (applied) scheduleChipScan();
      }
      scheduleChipDock(60);
      return;
    }
    chipRetry = 0;
    var chips = document.querySelectorAll('[data-composer-chip="annotate"]');
    for (var c = 0; c < chips.length; c++) stripChipTitle(chips[c]);
    scheduleChipDock(60);
  }

  function scheduleChipScan() {
    if (chipScanTimer || state.disposed) return;
    chipScanTimer = later(function() {
      chipScanTimer = 0;
      scanChips();
    }, 25);
  }

  function onComposerInput(event) {
    if (event && event.isComposing) return;
    var target = event && event.target;
    if (!target || !target.closest) return;
    if (!target.closest('[data-composer-seat]')) return;
    scheduleChipScan();
    scheduleChipDock(40);
  }

  // ---------- chip × overlay ----------
  // Lexical owns the composer contenteditable, so the close button never enters
  // it: one body-level fixed layer holds one small button per chip, placed from
  // the chip's own client rect and re-synced on input, scroll, resize and tick.
  var chipDockButtons = new Map();
  // The chip element each close button currently sits on (its toast anchor).
  var chipDockChips = new Map();

  function composerChips() {
    return Array.prototype.slice.call(
        document.querySelectorAll('[data-composer-chip="annotate"]'));
  }

  function chipDockKey(occurrence, index) {
    // The shell's occurrenceId is stable per chip node, so a button survives a
    // renumber; the fallback keeps fixture/compat hosts deterministic.
    if (occurrence && occurrence.occurrenceId != null) return 'o' + occurrence.occurrenceId;
    return 'r' + (occurrence && occurrence.ref || '') + '#' + index;
  }

  function chipTextId(chip) {
    var match = /(\d+-\d+)/.exec((chip && chip.textContent) || '');
    return match ? match[1] : '';
  }

  // Pair rendered chips with their occurrences. Our chip labels carry the id,
  // so a text match wins; equal counts fall back to document order, which is
  // clipboard order for both sides.
  function chipOccurrencePairs(chips, occurrences) {
    var pairs = [], used = [], i, j;
    for (i = 0; i < chips.length; i++) {
      var wanted = chipTextId(chips[i]);
      var found = -1;
      for (j = 0; j < occurrences.length; j++) {
        if (used[j] || occurrences[j].ref !== wanted) continue;
        found = j;
        break;
      }
      if (found < 0) continue;
      used[found] = true;
      pairs.push({chip: chips[i], occurrence: occurrences[found], index: found});
    }
    if (pairs.length === chips.length) return pairs;
    if (chips.length !== occurrences.length) return pairs;
    pairs = [];
    for (i = 0; i < chips.length; i++)
      pairs.push({chip: chips[i], occurrence: occurrences[i], index: i});
    return pairs;
  }

  function ensureChipDock() {
    if (state.chipDock && state.chipDock.isConnected) return state.chipDock;
    var dock = document.createElement('div');
    dock.className = 'dshAnnoChipDock';
    dock.setAttribute('data-dsh-annotate', '');
    document.body.appendChild(dock);
    state.chipDock = dock;
    return dock;
  }

  function teardownChipDock() {
    if (state.chipDockTimer) {
      window.clearTimeout(state.chipDockTimer);
      state.chipDockTimer = 0;
    }
    if (state.chipDock && state.chipDock.parentNode)
      state.chipDock.parentNode.removeChild(state.chipDock);
    state.chipDock = null;
    chipDockButtons.forEach(function(button) {
      if (button.parentNode) button.parentNode.removeChild(button);
    });
    chipDockButtons.clear();
    chipDockChips.clear();
  }

  function chipDockButton(dock, key, id, rect, chip) {
    var button = chipDockButtons.get(key);
    if (!button || !button.isConnected) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'dshAnnoChipDel';
      button.setAttribute('data-dsh-annotate', '');
      button.setAttribute('aria-label', '删除这条追问引用');
      // Keep the composer focused and the caret untouched.
      button.addEventListener('mousedown', function(event) {
        event.preventDefault();
        event.stopPropagation();
      });
      button.addEventListener('click', function(event) {
        event.preventDefault();
        event.stopPropagation();
        var target = button.getAttribute('data-dsh-anno-chip-del');
        if (!target) return;
        deleteAnno(target, chipDockChips.get(button) || button);
        scheduleChipDock(40);
      });
      chipDockButtons.set(key, button);
    }
    chipDockChips.set(button, chip || null);
    if (button.getAttribute('data-dsh-anno-chip-del') !== id)
      button.setAttribute('data-dsh-anno-chip-del', id);
    if (button.textContent !== '×') button.textContent = '×';
    button.style.left = Math.round(rect.right - 7) + 'px';
    button.style.top = Math.round(rect.top - 7) + 'px';
    if (button.parentNode !== dock) dock.appendChild(button);
    return button;
  }

  function refreshChipDock() {
    if (state.disposed) {
      teardownChipDock();
      return;
    }
    var shell = shellOf(state.sessionId), snapshot = shell && readSnapshot(shell);
    var chips = shell && snapshot ? composerChips() : [];
    if (!shell || !snapshot || !chips.length || isFrozenPhase(snapshot.phase)) {
      teardownChipDock();
      return;
    }
    var occurrences = (snapshot.occurrences || []).filter(function(occurrence) {
      return occurrence && occurrence.source === 'annotate' && occurrence.ref;
    });
    var pairs = chipOccurrencePairs(chips, occurrences);
    if (!pairs.length) {
      teardownChipDock();
      return;
    }
    var dock = ensureChipDock();
    var seat = document.querySelector('[data-composer-seat]');
    var seatRect = seat ? seat.getBoundingClientRect() : null;
    var live = new Set();
    for (var i = 0; i < pairs.length; i++) {
      var chip = pairs[i].chip;
      var rect = chip.getBoundingClientRect();
      if (!rect || !rect.width || !rect.height) continue;
      if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
      if (seatRect && (rect.bottom < seatRect.top - 4 || rect.top > seatRect.bottom + 4)) continue;
      // A chip scrolled out of the composer's inner scroller still reports a
      // rect; only paint the button when the chip really owns that point.
      var atPoint = document.elementFromPoint(
          rect.left + 1, rect.top + rect.height / 2);
      if (!atPoint || (atPoint !== chip && !chip.contains(atPoint))) continue;
      var key = chipDockKey(pairs[i].occurrence, pairs[i].index);
      live.add(key);
      chipDockButton(dock, key, pairs[i].occurrence.ref, rect, chip);
    }
    chipDockButtons.forEach(function(button, key) {
      if (live.has(key)) return;
      chipDockButtons.delete(key);
      chipDockChips.delete(button);
      if (button.parentNode) button.parentNode.removeChild(button);
    });
  }

  function scheduleChipDock(delay) {
    if (state.disposed || state.chipDockTimer) return;
    state.chipDockTimer = later(function() {
      state.chipDockTimer = 0;
      refreshChipDock();
    }, typeof delay === 'number' ? delay : 60);
  }
  // ---------- fork inheritance ----------
  function readForkCuts() {
    try {
      var parsed = JSON.parse(localStorage.getItem(FORK_CUT_KEY) || '{}');
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function writeForkCuts(cuts) {
    try {
      localStorage.setItem(FORK_CUT_KEY, JSON.stringify(cuts || {}));
    } catch (_) {
    }
  }

  // The fork child is an ordinary Session whose header names its parent;
  // subagent children also name a parent but are not conversation forks.
  function parentSessionOf(sessionId) {
    if (!sessionId || !ctx.sessions) return '';
    try {
      var snapshot = ctx.sessions.list && ctx.sessions.list.getSnapshot ?
          ctx.sessions.list.getSnapshot() :
          null;
      var entry = snapshot && snapshot.byId ? snapshot.byId[sessionId] : null;
      if (entry && entry.parentId && entry.origin !== 'subagent') return entry.parentId;
    } catch (_) {
    }
    return '';
  }

  function loadStoreItems(sessionId) {
    if (!sessionId) return [];
    try {
      var raw = localStorage.getItem(STORE_PREFIX + sessionId);
      if (!raw) return [];
      var parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.items)) return [];
      return parsed.items.filter(isValidItem);
    } catch (_) {
      return [];
    }
  }

  // Record the cut for forks started from this page, so the child inherits
  // exactly the annotations that existed before the cut even when the
  // plugin binds to the child late.
  function patchFork() {
    var service = ctx.sessions;
    if (!service || typeof service.fork !== 'function' || service.__dshAnnoForkPatched) return;
    var original = service.fork.bind(service);
    service.fork = function(options) {
      var source = options && options.sessionId;
      var cut = source && source === currentSessionId() ? lastTurn() : 0;
      var previous = options && options.onCreated;
      var next = Object.assign({}, options, {
        onCreated: function(childId) {
          if (source && childId) {
            var cuts = readForkCuts();
            cuts[childId] = {parentId: source, cutTurn: cut, at: Date.now()};
            writeForkCuts(cuts);
          }
          if (typeof previous === 'function') previous(childId);
        }
      });
      return original(next);
    };
    service.__dshAnnoForkPatched = true;
  }

  // Fork metadata: a cut recorded by patchFork() always wins, because the
  // session list does not reliably project parentSession for fork children.
  function forkParentOf(childId) {
    if (!childId) return '';
    var cuts = readForkCuts();
    var cut = cuts[childId];
    if (cut && cut.parentId) return cut.parentId;
    return parentSessionOf(childId);
  }

  function inheritFork(childId, forceCut) {
    var parentId = forkParentOf(childId);
    if (!parentId) return 0;
    var cuts = readForkCuts();
    var known = cuts[childId] || null;
    if (known && known.done) return 0;
    var cut = forceCut || (known && known.cutTurn) || 0;
    if (!cut) return -1;  // rows not rendered yet; retry from tick
    var added = 0;
    var items = loadStoreItems(parentId);
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if ((item.turn || 0) > cut) continue;
      if (store.get(item.id)) continue;
      var copy = JSON.parse(JSON.stringify(item));
      copy.inheritedFrom = parentId;
      copy.inheritedAt = Date.now();
      if (Array.isArray(copy.previousTags)) copy.previousTags = copy.previousTags.slice();
      store.add(copy);
      added += 1;
    }
    cuts[childId] = {
      parentId: parentId,
      cutTurn: cut,
      at: (known && known.at) || Date.now(),
      done: true,
      inherited: added
    };
    writeForkCuts(cuts);
    return added;
  }

  function inheritPending() {
    var pending = state.pendingInherit;
    if (!pending || pending.sessionId !== state.sessionId) return;
    pending.tries = (pending.tries || 0) + 1;
    var cut = lastTurn();
    if (!cut && Date.now() - pending.since < 4000 && pending.tries < 20) return;
    state.pendingInherit = null;
    var added = inheritFork(state.sessionId, cut);
    if (added > 0) {
      decorateAll();
    }
  }

  // The client list can arrive after the first bind, so keep probing for a
  // parent once the rows are on screen.
  function watchForFork() {
    if (!state.sessionId || state.pendingInherit || state.forkTries >= 20) return;
    var cuts = readForkCuts();
    var known = cuts[state.sessionId];
    if (known && known.done) return;
    if (!forkParentOf(state.sessionId)) return;
    state.forkTries += 1;
    state.pendingInherit = {sessionId: state.sessionId, since: Date.now()};
  }

  // ---------- lifecycle ----------
  function bindSession(force) {
    var sid = currentSessionId();
    if (!force && sid === state.sessionId) return;
    // The previous session's Markdown containers React roots must go before its
    // rows are re-decorated; the next pass rebuilds them for the new session.
    teardownAllUserRich();
    state.sessionId = sid;
    clearClusters();
    state.decorateEpoch += 1;
    store.load(sid);
    state.lastSeenTurn = lastTurn();
    var pendingOnBind = store.pending();
    if (pendingOnBind.length && pendingOnBind.some(function(item) {
          return item.turn <= state.lastSeenTurn;
        })) {
      renumberPending(state.lastSeenTurn + 1);
    }
    hideBar();
    closeEditor();
    hideTip();
    hideReader();
    hideChooser();
    teardownChipDock();
    noteCodecCopies.clear();
    rowStreaming.clear();
    state.tickCount = 0;
    state.commentBackfill = null;
    state.pendingInherit = null;
    state.forkTries = 0;
    if (sid && forkParentOf(sid)) {
      var cuts = readForkCuts();
      var known = cuts[sid];
      if (!known || !known.done) state.pendingInherit = {sessionId: sid, since: Date.now()};
    }
    state.decorateEpoch += 1;
    decorateAll();
    if (state.pendingInherit) inheritPending();
  }

  function tick() {
    if (state.disposed) return;
    bindSession(false);
    if (state.pendingInherit)
      inheritPending();
    else
      watchForFork();
    var turn = lastTurn();
    if (turn > state.lastSeenTurn) {
      detectSent();
      if (renumberPending(turn + 1))
        decorateAll();
      else
        decorateUserRows();
      state.lastSeenTurn = turn;
      later(decorateUserRows, 400);
      later(decorateUserRows, 1200);
    } else if (turn < state.lastSeenTurn) {
      state.lastSeenTurn = turn;
    }
    // User rows are cheap to re-check (a decorated row returns at once) and
    // must never be left as raw !N-M! text, so re-check them every tick.
    decorateUserRows();
    // Assistant rows only refresh on observed mutations, which the host can
    // avoid when its own commit drops our spans; the tick keeps the newest rows
    // honest and a periodic sweep is the last-resort self-heal.
    maintainAssistantRows();
    state.tickCount += 1;
    if (state.tickCount % TICK_SAFETY_INTERVAL === 0) scheduleDecorate();
    scheduleChipDock(0);
    // The composer can grow under a visible hint; keep it above the input box.
    if (state.toast) positionToast();
  }

  function onMutations(mutations) {
    if (state.disposed) return;

    var external = false;
    var sessionChanged = false;
    for (var i = 0; i < mutations.length; i++) {
      var mutation = mutations[i];
      // The Markdown container is a React subtree owned by the official
      // renderer: KaTeX/Shiki commit their own nodes there, and none of those
      // mutations are a page render the annotation layer must react to. The
      // 900ms tick still re-runs the tag pass, so self-healing is unaffected.
      if (mutation.target && mutation.target.nodeType === 1 && mutation.target.closest &&
          mutation.target.closest('[data-dsh-anno-rich]'))
        continue;
      if (mutation.type === 'characterData') {
        if (!mutation.target.parentElement?.closest('.' + OWN_CLASS)) external = true;
        continue;
      }
      if (mutation.type === 'attributes') {
        if (mutation.attributeName === 'data-conversation-session') sessionChanged = true;
        external = true;
        continue;
      }
      var nodes = [];
      for (var a = 0; a < mutation.addedNodes.length; a++) nodes.push(mutation.addedNodes[a]);
      for (var b = 0; b < mutation.removedNodes.length; b++) nodes.push(mutation.removedNodes[b]);
      if (!nodes.length) continue;
      var allOurs = true;
      for (var n = 0; n < nodes.length; n++) {
        var node = nodes[n];
        if (node.nodeType === 3) {
          allOurs = false;
          break;
        }
        if (node.nodeType === 1 && node.classList &&
            (node.classList.contains(OWN_CLASS) || node.classList.contains('dshAnnoMark') ||
             node.classList.contains('dshAnnoTag')))
          continue;
        // Overlays (tooltip, reader, editor, dock) carry our marker attribute;
        // they are appended to <body> and must not read as page renders.
        if (node.nodeType === 1 && node.hasAttribute && node.hasAttribute('data-dsh-annotate'))
          continue;
        allOurs = false;
        break;
      }
      if (!allOurs) external = true;
    }
    if (external) {
      scheduleDecorate();
      scheduleChipDock(120);
    }
    if (sessionChanged) bindSession(true);
  }

  function onDocumentMouseDown(event) {
    if (isOurs(event.target)) return;
    hideBar();
    if (state.editor && !state.editor.contains(event.target)) closeEditor();
    if (state.chooser && !state.chooser.contains(event.target)) hideChooser();
    hideTip();
  }

  function onKeyDown(event) {
    if (event.key !== 'Escape') return;
    hideReader();
    if (state.editor) {
      closeEditor();
      return;
    }
    hideBar();
    hideTip();
    hideChooser();
  }

  function onScroll() {
    hideBar();
    hideTip();
    if (state.toast) positionToast();
    scheduleChipDock(30);
  }

  // Optional host keybinding toggles the annotation tab. The shortcut service is
  // injected dynamically, so hosts without it (and the synthetic fixture) skip
  // this without breaking anything.
  //
  // The registry validates every declared profile default inside register() and
  // throws for a reserved or conflicting binding, so the map must be valid in
  // one shot (no second registration). Desktop and Web on macOS/Windows accept
  // three modifiers; Web Linux accepts only Ctrl+/, Ctrl+Shift+, and
  // Ctrl+Shift+. — and Ctrl+/ is already the host's shortcuts.open — so the
  // period chord is used there. The user can rebind it in 设置 → 快捷键.
  function historyShortcutDefaults() {
    return {
      'desktop:macos': {code: 'KeyA', modifiers: ['primary', 'alt', 'shift']},
      'desktop:windows': {code: 'KeyA', modifiers: ['primary', 'alt', 'shift']},
      'desktop:linux': {code: 'KeyA', modifiers: ['primary', 'alt', 'shift']},
      'web:macos': {code: 'KeyA', modifiers: ['primary', 'alt', 'shift']},
      'web:windows': {code: 'KeyA', modifiers: ['primary', 'alt', 'shift']},
      'web:linux': {code: 'Period', modifiers: ['primary', 'shift']}
    };
  }

  // Is the annotation tab rendering on screen right now? commandTarget() only
  // resolves elements that live in a live dock pane (or float) whose dock column
  // is expanded, so a non-null answer means "the annotation page is visible".
  function annotationSidebarTarget(panel) {
    if (!panel || typeof panel.commandTarget !== 'function') return null;
    var roots = document.querySelectorAll('[data-dsh-anno-sidebar]');
    for (var i = 0; i < roots.length; i++) {
      var root = roots[i];
      if (!root || !root.isConnected) continue;
      var target = null;
      try {
        target = panel.commandTarget(root);
      } catch (_) {
        target = null;
      }
      if (target) return target;
    }
    return null;
  }

  // The shortcut is a same-key toggle: while the annotation page is on screen it
  // closes it, otherwise it opens/switches to it. "On screen" is decided by
  // commandTarget(annotation root) rather than by the active tab, because the
  // annotation tab may be visible while another page is current in the dock
  // column. Closing goes through hide(tabId) so both a floating page and an
  // expanded dock column are covered; hosts without hide() fall back to
  // toggleExpanded(), and hosts with neither fall back to plain opening.
  function historyShortcutCommand() {
    return {
      id: 'dsh-annotate.history',
      label: function() {
        return '开关批注历史';
      },
      aliases: ['annotations', 'toggle annotations', '批注'],
      defaults: historyShortcutDefaults(),
      regions: ['page', 'editable', 'terminal'],
      modals: [],
      resolve: function(context) {
        var panel = ctx.sidebarRight;
        if (!panel || typeof panel.commandTarget !== 'function' ||
            typeof panel.openTabFromTarget !== 'function')
          return {status: 'blocked', reason: '当前会话不可用'};
        var target = null;
        try {
          target = panel.commandTarget(context && context.target);
        } catch (_) {
          target = null;
        }
        if (!target) return {status: 'blocked', reason: '当前会话不可用'};
        return {
          status: 'handled',
          run: function() {
            var live = null;
            try {
              live = annotationSidebarTarget(panel);
            } catch (_) {
              live = null;
            }
            if (live) {
              try {
                if (live.tabId !== undefined && live.tabId !== null &&
                    typeof panel.hide === 'function') {
                  panel.hide(live.tabId);
                  return;
                }
                if (typeof panel.toggleExpanded === 'function' &&
                    (typeof panel.isExpanded !== 'function' || panel.isExpanded())) {
                  panel.toggleExpanded();
                  return;
                }
              } catch (_) {
              }
            }
            try {
              panel.openTabFromTarget(HISTORY_KIND, target);
            } catch (_) {
              toast('无法打开批注侧栏');
            }
          }
        };
      }
    };
  }

  // One registration attempt: any rejection (reserved, conflicting, unsupported)
  // is reported once and the plugin keeps working without the shortcut.
  function registerHistoryShortcut() {
    if (!ctx || typeof ctx.inject !== 'function') return;
    try {
      ctx.inject(['shortcuts'], function(scoped) {
        var shortcuts = scoped && scoped.shortcuts;
        if (!shortcuts || typeof shortcuts.register !== 'function') return;
        try {
          return shortcuts.register(historyShortcutCommand());
        } catch (error) {
          if (window.console && window.console.warn)
            window.console.warn(
                'dsh-annotate: history shortcut unavailable; rebind it in 设置 → 快捷键',
                error);
          return undefined;
        }
      });
    } catch (_) {
    }
  }

  function start() {
    injectStyles();

    patchFork();
    document.documentElement.setAttribute('data-dsh-annotate-version', PLUGIN_VERSION);
    registerHistory();
    registerHistoryShortcut();
    registerSelectionInteraction();
    registerAnnotationSource();
    bindSession(true);
    var mouseUp = function(event) {
      onMouseUp(event);
    };
    var mouseDown = function(event) {
      onDocumentMouseDown(event);
    };
    var mouseOver = function(event) {
      onMouseOver(event);
    };
    var mouseOut = function(event) {
      onMouseOut(event);
    };
    var keyDown = function(event) {
      onKeyDown(event);
    };
    var scroll = function() {
      onScroll();
    };
    var markClickTimer = 0;
    var clickMark = function(event) {
      if (event.button !== 0) return;
      var target = event.target;
      if (!target || !target.closest) return;
      var marker = target.closest('sup.dshAnnoTag[data-dsh-anno-marker]');
      if (marker) {
        // Source markers jump directly to their most recent sent reference.
        // Right-click keeps the local revision history.
        event.preventDefault();
        event.stopPropagation();
        var id = marker.getAttribute('data-dsh-anno-tag');
        var latest = referenceEntries(id)[0];
        if (latest)
          jumpToReference(latest);
        else {
          var item = store.get(id);
          if (item && isNote(item))
            openEditor({mode: 'edit', anno: item, rect: marker.getBoundingClientRect()});
          else if (item)
            toast('在输入框输入 !' + id + '! 并附上追问内容', marker);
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
      if (event.detail > 1 || markClickTimer) {
        cancelMarkClick();
        return;
      }
      var selection = window.getSelection();
      if (selection && !selection.isCollapsed) return;
      var item = store.get(mark.getAttribute('data-dsh-anno-id'));
      if (!item) return;
      markClickTimer = later(function() {
        markClickTimer = 0;
        if (isNote(item))
          openEditor({mode: 'edit', anno: item, rect: mark.getBoundingClientRect()});
        else
          toast('在输入框输入 !' + item.id + '! 并附上追问内容', mark);
      }, 260);
    };
    var cancelMarkClick = function() {
      if (markClickTimer) {
        window.clearTimeout(markClickTimer);
        markClickTimer = 0;
      }
    };
    // Records the source underline can delete without opening the sidebar:
    // a private note, or a question that has not been sent yet. Sent questions
    // are history and stay untouched.
    function removableMarkIds(mark) {
      var ids = (mark.getAttribute('data-dsh-anno-tags') || mark.getAttribute('data-dsh-anno-id') ||
                 '')
                    .split(/\s+/)
                    .filter(Boolean);
      var removable = [], sent = [];
      ids.forEach(function(id) {
        var item = store.get(id);
        if (!item) return;
        if (isNote(item) || (isQuestion(item) && !item.sentAt))
          removable.push(id);
        else if (isQuestion(item) && item.sentAt)
          sent.push(id);
      });
      return {removable: removable, sent: sent};
    }

    // Double clicking one of our underlines deletes that one record and lets the
    // store renumber the remaining ids (and the draft tokens with them).
    var dblclickMark = function(event) {
      if (event.button !== 0) return;
      cancelMarkClick();
      var target = event.target;
      if (!target || !target.closest) return;
      if (isOurs(target)) return;
      // The superscript marker and the reference tags keep their own actions.
      if (target.closest('sup.dshAnnoTag') || target.closest('[data-dsh-anno-tag]')) return;
      var mark = target.closest('.dshAnnoMark');
      if (!mark) return;
      if (target.closest('a')) return;
      event.preventDefault();
      event.stopPropagation();
      var candidates = removableMarkIds(mark);
      var preferred = mark.getAttribute('data-dsh-anno-id');
      var pick = candidates.removable.indexOf(preferred) >= 0 ?
          preferred :
          candidates.removable.length === 1 ? candidates.removable[0] : '';
      if (!pick) {
        if (candidates.removable.length > 1)
          toast('该处有多个批注，请在侧栏删除', mark);
        else if (candidates.sent.length)
          toast('已发送追问不能双击删除', mark);
        return;
      }
      // A slow double click may already have opened the single-click editor or
      // hint; the delete must not leave either behind.
      closeEditor();
      hideTip();
      hideToast();
      deleteAnno(pick);
    };
    var contextMenu = function(event) {
      var target = event.target;
      if (!target || !target.closest) return;
      var marker = target.closest('sup.dshAnnoTag[data-dsh-anno-marker]');
      if (marker) {
        event.preventDefault();
        event.stopPropagation();
        showChooser(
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
          var match = /(\d+)-(\d+)/.exec(tag.textContent || '');
          if (match) id = match[1] + '-' + match[2];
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
      showChooser(key, mark, mark.getAttribute('data-dsh-anno-id'));
    };
    var composerInput = function(event) {
      onComposerInput(event);
    };
    var copy = function(event) {
      if (event.target && event.target.closest &&
          event.target.closest('input,textarea,[contenteditable]'))
        return;
      var selection = readSelection();
      if (!selection) {
        var browserSelection = window.getSelection();
        if (browserSelection && !browserSelection.isCollapsed &&
            browserSelection.rangeCount === 1) {
          var range = browserSelection.getRangeAt(0);
          var startElement = range.startContainer.nodeType === 3 ?
              range.startContainer.parentElement :
              range.startContainer;
          var endElement = range.endContainer.nodeType === 3 ? range.endContainer.parentElement :
                                                               range.endContainer;
          var source = startElement.closest('[data-dsh-anno-reader-source]');
          if (source && source === endElement.closest('[data-dsh-anno-reader-source]'))
            selection = {row: source, range: range};
        }
      }
      if (!selection || !event.clipboardData) return;
      var anchor = anchorFromRange(selection.row, selection.range);
      if (!anchor) return;
      event.clipboardData.setData('text/plain', anchor.quote);
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    document.addEventListener('copy', copy, true);
    document.addEventListener('input', composerInput, true);
    document.addEventListener('mouseup', mouseUp, true);
    document.addEventListener('mousedown', mouseDown, true);
    document.addEventListener('mouseover', mouseOver, true);
    document.addEventListener('mouseout', mouseOut, true);
    document.addEventListener('keydown', keyDown, true);
    document.addEventListener('click', clickMark, true);
    document.addEventListener('dblclick', dblclickMark, true);
    document.addEventListener('contextmenu', contextMenu, true);
    document.addEventListener('scroll', scroll, true);
    var resize = function() {
      if (state.toast) positionToast();
      scheduleChipDock(80);
    };
    window.addEventListener('resize', resize);
    var titleObserver = new MutationObserver(function(mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var target = mutations[i].target;
        if (target && target.nodeType === 1 && target.hasAttribute('title') && target.closest &&
            target.closest('[data-composer-chip="annotate"]')) {
          target.removeAttribute('title');
        }
      }
    });
    titleObserver.observe(
        document.body, {subtree: true, attributes: true, attributeFilter: ['title']});
    var observer = new MutationObserver(onMutations);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['data-streaming', 'data-chat-turn', 'data-conversation-session']
    });
    state.tickTimer = window.setInterval(tick, 900);
    state.disposers.push(function() {
      document.removeEventListener('copy', copy, true);
      if (markClickTimer) window.clearTimeout(markClickTimer);
      document.removeEventListener('input', composerInput, true);
      document.removeEventListener('mouseup', mouseUp, true);
      document.removeEventListener('mousedown', mouseDown, true);
      document.removeEventListener('mouseover', mouseOver, true);
      document.removeEventListener('mouseout', mouseOut, true);
      document.removeEventListener('keydown', keyDown, true);
      document.removeEventListener('click', clickMark, true);
      document.removeEventListener('dblclick', dblclickMark, true);
      document.removeEventListener('contextmenu', contextMenu, true);
      document.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', resize);
      observer.disconnect();
      titleObserver.disconnect();
      window.clearInterval(state.tickTimer);
    });
    scheduleDecorate();
    scheduleChipDock(80);
  }

  function dispose() {
    if (state.disposed) return;
    state.disposed = true;
    timers.forEach(function(timer) {
      window.clearTimeout(timer);
    });
    timers.clear();
    reader.dispose();
    hideChooser();
    hideTip();
    teardownChipDock();
    if (chipScanTimer) window.clearTimeout(chipScanTimer);
    if (state.decorateTimer) window.clearTimeout(state.decorateTimer);
    if (state.toastTimer) window.clearTimeout(state.toastTimer);
    if (state.richFrame && typeof window.cancelAnimationFrame === 'function')
      window.cancelAnimationFrame(state.richFrame);
    state.richFrame = 0;
    // Restore the host user bubbles before the reference spans are unwrapped:
    // afterwards no .dshAnnoRich container and no display:none bubble is left.
    teardownAllUserRich();
    for (var i = 0; i < state.disposers.length; i++) {
      try {
        state.disposers[i]();
      } catch (_) {
      }
    }
    state.disposers = [];
    var nodes = [state.bar, state.editor, state.tip, state.toast];
    for (var n = 0; n < nodes.length; n++) {
      if (nodes[n] && nodes[n].parentNode) nodes[n].parentNode.removeChild(nodes[n]);
    }
    var rows = document.querySelectorAll(ROW_SELECTOR);
    for (var r = 0; r < rows.length; r++) {
      unwrapRow(rows[r]);
      dropRowStamp(rows[r]);
    }
    rowStreaming.clear();
    document.querySelectorAll(USER_ROW_SELECTOR).forEach(unwrapUserRow);
    disposeMarkdownRoots();
    document.documentElement.removeAttribute('data-dsh-annotate-version');
    var style = document.getElementById(STYLE_ID);
    if (style && style.parentNode) style.parentNode.removeChild(style);
  }

  return {start: start, dispose: dispose};
}
