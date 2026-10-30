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
    tipTarget: null,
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
    decorateTimer: 0,
    lastSeenTurn: 0,
    tickTimer: 0,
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

  function insertQuestion(item) {
    if (!isQuestion(item)) return false;
    var shell = shellOf(state.sessionId);
    if (!shell) return false;
    // Append through the public revision-guarded facade. Chip occurrences occupy
    // one detect-coordinate unit, not their clipboard token's string length.
    try {
      var snapshot = shell.state.getSnapshot();
      var span = draftEndSpan(snapshot);
      var applied = shell.insertReference(
          {
            source: 'annotate',
            ref: item.id,
            label: item.id,
            appearance: 'session',
            clipboardText: '!' + item.id + '!'
          },
          span);
      if (applied) {
        if (typeof shell.focus === 'function') shell.focus();
        return true;
      }
    } catch (_) {
    }
    toast('引用未插入，请在输入框输入 !' + item.id + '!');
    return false;
  }
  function askFromNote(item) {
    if (!isNote(item)) return;
    var question = addAnnotation(item.anchor, item.note, [], 'question');
    insertQuestion(question);
    decorateAll();
  }
  function selectionAction(index, anchor, rect) {
    hideBar();
    if (index === 0) {
      insertQuestion(addAnnotation(anchor, '', [], 'question'));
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
  function userQuestions(id) {
    try {
      var snapshot = ctx.uiConversation.binding(state.sessionId).target('chat').getSnapshot();
      return userQuestionEntries(snapshot, id);
    } catch (_) {
      return [];
    }
  }
  function renumberPending(turn) {
    var changes = store.renumber(turn);
    if (!changes) return false;
    var shell = shellOf(state.sessionId), draft = shell && readDraft(shell);
    if (draft)
      writeDraft(shell, draft.replace(/!(\d+-\d+)!/g, function(token, id) {
        return changes[id] ? '!' + changes[id] + '!' : token;
      }));
    scheduleChipScan();
    return true;
  }

  function isOurs(element) {
    return element && element.closest ?
        element.closest(
            '.dshAnnoBar,.dshAnnoEditor,.dshAnnoDock,.dshAnnoTip,.dshAnnoToast,.dshAnnoReader,.dshAnnoChooser') :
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

  function readDraft(shell) {
    try {
      var snapshot = shell.state.getSnapshot();
      return snapshot && typeof snapshot.draft === 'string' ? snapshot.draft : '';
    } catch (_) {
      return null;
    }
  }

  function writeDraft(shell, text) {
    try {
      shell.setDraft(text);
      return true;
    } catch (_) {
      return false;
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
  function rowStamp(row, items) {
    return [
      state.decorateEpoch, state.picksVersion, store.version(), items.length,
      row.getAttribute('data-chat-node-key') || '', textDigest(row.textContent)
    ].join('|');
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
          decorationIntact(row, items)) {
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
      row.setAttribute(STAMP_ATTR, rowStamp(row, items));
    }
    var userRows = document.querySelectorAll(USER_ROW_SELECTOR);
    for (var u = 0; u < userRows.length; u++) {
      try {
        decorateUserTags(userRows[u], store);
      } catch (error) {
        if (window.console && window.console.warn) {
          window.console.warn('dsh-annotate: decorate user row failed', error);
        }
      }
    }
  }

  function decorateUserRows() {
    if (state.disposed) return;
    var rows = document.querySelectorAll(USER_ROW_SELECTOR);
    for (var i = 0; i < rows.length; i++) decorateUserTags(rows[i], store);
  }

  function scheduleDecorate() {
    if (state.decorateTimer || state.disposed) return;
    state.decorateTimer = later(function() {
      state.decorateTimer = 0;
      decorateAll();
    }, 120);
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

  function openEditor(payload) {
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
    if (payload.mode === 'edit') {
      titleText.textContent = (isNote(payload.anno) ? '编辑笔记 ' : '编辑追问 ') + payload.anno.id;
    } else if (payload.mode === 'revise') {
      titleText.textContent = '修订批注 ' + payload.anno.id;
    } else {
      titleText.textContent = payload.type === 'note' ? '新建笔记' : '新建追问';
    }
    var titleMeta = document.createElement('span');
    titleMeta.style.cssText =
        'font-weight:400;font-size:11px;color:var(--dsw-alias-label-tertiary,#7a7a80);';
    if (payload.mode === 'edit' || payload.mode === 'revise') {
      titleMeta.textContent = locationText(payload.anno.anchor) +
          (payload.mode === 'revise' ? ' · 将生成第' + (lastTurn() + 1) + '轮的新批注' : '');
    } else if (payload.anchor) {
      titleMeta.textContent = payload.type === 'note' ?
          '原文第' + payload.anchor.sourceTurn + '轮 · 私人笔记' :
          '第' + (lastTurn() + 1) + '轮追问';
    }
    title.appendChild(titleText);
    title.appendChild(titleMeta);

    var quote = document.createElement('div');
    quote.className = 'dshAnnoEditorQuote';
    quote.textContent = '“' +
        truncate((payload.mode === 'edit' || payload.mode === 'revise') ?
                     normalizeText(payload.anno.anchor.quote) :
                     normalizeText(payload.quote),
                 220) +
        '”';

    var textarea = document.createElement('textarea');
    textarea.placeholder = payload.type === 'note' || isNote(payload.anno) ?
        '写下私人笔记（不会发送）' :
        '写下专属注释（追问内容可在主输入框补充）';
    textarea.value = (payload.mode === 'edit' || payload.mode === 'revise') ?
        String(payload.anno.note || '') :
        '';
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
    if (payload.mode === 'edit') {
      store.updateNote(payload.anno.id, value);
    } else if (payload.mode === 'new') {
      addAnnotation(payload.anchor, value, [], payload.type);
    } else if (payload.mode === 'revise') {
      insertQuestion(addAnnotation(
          payload.anno.anchor, value, [payload.anno.id].concat(payload.anno.previousTags || [])));
    }
    closeEditor();
    decorateAll();
    syncComposer();
  }

  // ---------- tooltip ----------
  function hideTip() {
    if (state.tipHideTimer) {
      window.clearTimeout(state.tipHideTimer);
      state.tipHideTimer = 0;
    }
    if (state.tip && state.tip.parentNode) state.tip.parentNode.removeChild(state.tip);
    state.tip = null;
    state.tipTarget = null;
    state.tipId = null;
  }

  function showTip(target) {
    var ids =
        (target.getAttribute('data-dsh-anno-tags') || target.getAttribute('data-dsh-anno-tag') ||
         '').split(/\s+/);
    if (state.tipTarget === target) return;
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
      note.textContent = (isNote(item) ? '笔记 ' : '追问 ') + id + ' · ' +
          (String(item.note || '').trim() || '（无专属注释）');
      tip.appendChild(note);
      if (isQuestion(item) && item.sentAt) {
        var questions = userQuestions(id);
        if (!questions.length) {
          var unavailable = document.createElement('div');
          unavailable.className = 'dshAnnoTipContext';
          unavailable.textContent = '关联提问尚未加载';
          tip.appendChild(unavailable);
        }
        questions.forEach(function(question) {
          var whole = document.createElement('div');
          whole.className = 'dshAnnoTipContext';
          whole.textContent = '整条提问（含所有引用）：\n' + question.text;
          tip.appendChild(whole);
        });
      }
    });
    if (!tip.childNodes.length) return;
    document.body.appendChild(tip);
    var rect = target.getBoundingClientRect();
    tip.style.left =
        Math.max(8, Math.min(rect.left, window.innerWidth - tip.offsetWidth - 8)) + 'px';
    tip.style.top = Math.max(8, rect.top - tip.offsetHeight - 8) + 'px';
    state.tip = tip;
    state.tipTarget = target;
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
    store.remove(id);
    decorateAll();
    syncComposer();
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
    if (state.tipTarget === mark) return;
    showTip(mark, true);
  }

  function onMouseOut(event) {
    var mark = event.target && event.target.closest ? event.target.closest('.dshAnnoMark') : null;
    if (!mark) return;
    var related = event.relatedTarget;
    if (related && related.nodeType === 1 && related.closest && related.closest('.dshAnnoMark'))
      return;
    if (state.tipTarget === mark) hideTipSoon();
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

  function toast(message) {
    if (state.toast && state.toast.parentNode) state.toast.parentNode.removeChild(state.toast);
    var el = document.createElement('div');
    el.className = 'dshAnnoToast';
    el.setAttribute('data-dsh-annotate', '');
    el.textContent = message;
    document.body.appendChild(el);
    state.toast = el;
    if (state.toastTimer) window.clearTimeout(state.toastTimer);
    state.toastTimer = later(function() {
      if (el.parentNode) el.parentNode.removeChild(el);
      if (state.toast === el) state.toast = null;
      state.toastTimer = 0;
    }, 2600);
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

  function HistoryBody() {
    var bump = React.useState(0);
    var force = bump[1];
    var editState = React.useState(null);
    var editing = editState[0];
    var setEditing = editState[1];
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
        }
        force(function(n) {
          return n + 1;
        });
      });
    }, []);

    function startEdit(item) {
      setEditing({
        id: item.id,
        text: String(item.note || ''),
        revise: isQuestion(item) && item.sentAt != null
      });
    }

    function saveEdit() {
      if (!editing) return;
      if (editing.revise) {
        var old = store.get(editing.id);
        if (old) {
          insertQuestion(
              addAnnotation(old.anchor, editing.text, [old.id].concat(old.previousTags || [])));
        }
      } else {
        store.updateNote(editing.id, editing.text);
      }
      setEditing(null);
      decorateAll();
      syncComposer();
    }

    function cancelEdit() {
      setEditing(null);
    }

    function removeItem(id) {
      store.remove(id);
      setEditing(null);
      hideTip();
      decorateAll();
      syncComposer();
    }

    function toggleTurn(turn) {
      var next = Object.assign({}, collapsed);
      next[turn] = collapsed[turn] === false ? true : false;
      setCollapsed(next);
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

    function renderItem(item) {
      var isEditing = editing !== null && editing.id === item.id;
      var quote = truncate(normalizeText(item.anchor.quote), 220);
      var noteText = String(item.note || '').trim();
      var overlaps = overlapsFor(item);
      var children = [
        h('div', {key: 'actions', className: 'dshAnnoSbTopActions'},
          h('button', {
            key: 'edit',
            type: 'button',
            className: 'dshAnnoSbIcon',
            'data-dsh-anno-sb-edit': item.id,
            title: isQuestion(item) && item.sentAt ? '修订（生成当前轮新批注）' : '编辑注释',
            onClick: function() {
              startEdit(item);
            }
          },
            '✎'),
          (isQuestion(item) && item.sentAt) ? null :
                                              h('button', {
                                                key: 'del',
                                                type: 'button',
                                                className: 'dshAnnoSbIcon',
                                                'data-dsh-anno-sb-del': item.id,
                                                title: '删除批注',
                                                onClick: function() {
                                                  removeItem(item.id);
                                                }
                                              },
                                                '×')),
        h('div', {key: 'meta', className: 'dshAnnoSbItemMeta'},
          isNote(item) ? h('button', {
            type: 'button',
            className: 'dshAnnoSbBtn',
            'data-dsh-anno-note-ask': item.id,
            onClick: function() {
              askFromNote(item);
            }
          },
                           '追问') :
                         null,
          h('button', {
            key: 'tag',
            type: 'button',
            className: 'dshAnnoSbItemTag',
            'data-dsh-anno-sb-tag': item.id,
            title: '跳到原文',
            onClick: function(id) {
              return function(event) {
                event.stopPropagation();
                jumpTo(id);
              };
            }(item.id)
          },
            item.id),
          (isNote(item) ? ' 笔记 · 原文第' : ' 追问 · 原文第') + (item.anchor.sourceTurn || '?') +
              '轮 · ' + formatStamp(item.createdAt))
      ];
      if (isEditing) {
        children.push(h('div', {key: 'quote', className: 'dshAnnoSbItemQuote'}, '“' + quote + '”'));
        children.push(h('textarea', {
          key: 'edit',
          className: 'dshAnnoSbEdit',
          value: editing.text,
          autoFocus: true,
          onChange: function(event) {
            setEditing({id: item.id, text: event.target.value, revise: editing.revise});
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
                '取消'),
              editing.revise ?
                  h('span', {className: 'dshAnnoSbReviseHint'}, '保存后生成当前轮新批注') :
                  null));
      } else {
        children.push(h('div', {key: 'quote', className: 'dshAnnoSbItemQuote'}, '“' + quote + '”'));
        if (noteText) {
          children.push(h('div', {key: 'note', className: 'dshAnnoSbItemNote'}, noteText));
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
            'data-dsh-anno-type': isNote(item) ? 'note' : 'question',
            onContextMenu: function(event) {
              event.preventDefault();
              event.stopPropagation();
              toggleReader(item, event.currentTarget, {
                container: event.currentTarget.closest('[data-dsh-anno-sidebar]'),
                posKey: 'side:' + item.id
              });
            }
          },
          children);
    }

    var all = store.list().slice();
    var pending = all.filter(function(item) {
                       return isQuestion(item) && !item.sentAt;
                     })
                      .sort(function(a, b) {
                        return (a.createdAt || 0) - (b.createdAt || 0);
                      });
    var sent = all.filter(function(item) {
      return isNote(item) || item.sentAt;
    });
    var byTurn = {};
    sent.forEach(function(item) {
      if (!byTurn[item.turn]) byTurn[item.turn] = [];
      byTurn[item.turn].push(item);
    });
    var turns = Object.keys(byTurn).map(Number).sort(function(a, b) {
      return b - a;
    });

    var children = [h(
        'div', {className: 'dshAnnoSbHead', key: 'head'},
        h('div', {className: 'dshAnnoSbTitle', key: 'title'}, '批注历史'),
        h('span', {className: 'dshAnnoSbVersion', key: 'version'}, 'v' + PLUGIN_VERSION),
        h('div', {className: 'dshAnnoSbSub', key: 'sub'},
          all.length + ' 条' + (pending.length ? ' · ' + pending.length + ' 条待发送追问' : '')))];

    if (!all.length) {
      children.push(
          h('div', {className: 'dshAnnoSbEmpty', key: 'empty'}, '选中正文：追问、笔记或复制。'));
    } else {
      for (var t = 0; t < turns.length; t++) {
        var turn = turns[t];
        var items = byTurn[turn].slice().sort(function(a, b) {
          return (a.c || 0) - (b.c || 0);
        });
        var isCollapsed = collapsed[turn] !== false;
        children.push(
            h('button', {
              type: 'button',
              className: 'dshAnnoSbGroupHead' + (isCollapsed ? ' is-collapsed' : ''),
              key: 'turn' + turn,
              onClick: function(value) {
                return function() {
                  toggleTurn(value);
                };
              }(turn)
            },
              h('span', {className: 'dshAnnoSbGroupChevron'}, isCollapsed ? '▸' : '▾'),
              h('span', null, '第 ' + turn + ' 轮'),
              h('span', {className: 'dshAnnoSbGroupCount'}, items.length + ' 条')));
        if (!isCollapsed) {
          for (var i = 0; i < items.length; i++) children.push(renderItem(items[i]));
        }
      }
      if (pending.length) {
        children.push(
            h('div', {className: 'dshAnnoSbGroupHead is-current', key: 'current'},
              h('span', {className: 'dshAnnoSbGroupChevron'}, '▾'), h('span', null, '当前轮次'),
              h('span', {className: 'dshAnnoSbGroupCount'}, pending.length + ' 条待发送追问')));
        for (var p = 0; p < pending.length; p++) children.push(renderItem(pending[p]));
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
            return '查看和修改本会话的批注';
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

  // ---------- composer sync ----------
  // v0.3: the composer no longer carries an auto-inserted annotation block.
  // Only legacy drafts written by v0.2 are cleaned once, so an old block is
  // not silently sent as if it were the user's own text.
  function syncComposer() {
    if (state.disposed) return;
    var shell = shellOf(store.sessionId());
    if (!shell) return;
    var draft = readDraft(shell);
    if (!draft) return;
    if (draft.indexOf(BLOCK_HEAD) === 0 && draft.indexOf(BLOCK_TAIL_PREFIX) >= 0) {
      writeDraft(shell, stripExistingBlock(draft, ''));
    }
  }

  // ---------- send detection ----------
  // A referenced annotation is expanded into the user message as "[2-1] …",
  // so its tag appearing in the newest user row is the send receipt.
  function detectSent() {
    var pending = store.pending();
    if (!pending.length) return;
    var rows = document.querySelectorAll(USER_ROW_SELECTOR);
    if (!rows.length) return;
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
    if (!sentIds.length) return;
    store.markSent(sentIds);
  }

  // ---------- !N-M! reference chips ----------
  var chipScanTimer = 0;
  var chipRetry = 0;

  function serializeAnnotation(ref) {
    var item = store.get(ref);
    if (!isQuestion(item)) return '';
    return ' ' + annotationRowText(item) + ' ';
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

  function expandTagExpression(expression, start, end, snapshot, occurrences) {
    var ids = resolveTagExpression(expression);
    if (!ids.length) return false;
    var shift = 0;
    for (var j = 0; j < occurrences.length; j++) {
      var other = occurrences[j];
      if (other.offset + other.length <= start) shift += other.length - 1;
    }
    var span = {start: start - shift, end: end - shift, draftRev: snapshot.draftRev};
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
    return true;
  }

  function scanChips() {
    if (state.disposed) return;
    var shell = shellOf(store.sessionId());
    if (!shell) return;
    var snapshot;
    try {
      snapshot = shell.state.getSnapshot();
    } catch (_) {
      return;
    }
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
          expandTagExpression(special[1], exprStart, exprEnd, snapshot, occurrences)) {
        return;
      }
    }
    var re = /!(\d+)-(\d+)!/g;
    var match;
    while ((match = re.exec(draft)) !== null) {
      var id = match[1] + '-' + match[2];
      var start = match.index;
      var end = start + match[0].length;
      if (!isQuestion(store.get(id))) continue;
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
      var shift = 0;
      for (var j = 0; j < occurrences.length; j++) {
        var other = occurrences[j];
        if (other.offset + other.length <= start) shift += other.length - 1;
      }
      var span = {start: start - shift, end: end - shift, draftRev: snapshot.draftRev};
      var applied = false;
      try {
        applied = shell.insertReference(
            {
              source: 'annotate',
              ref: id,
              label: id,
              appearance: 'session',
              clipboardText: '!' + id + '!'
            },
            span);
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
      return;
    }
    chipRetry = 0;
    var chips = document.querySelectorAll('[data-composer-chip="annotate"]');
    for (var c = 0; c < chips.length; c++) stripChipTitle(chips[c]);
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
      syncComposer();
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
    state.pendingInherit = null;
    state.forkTries = 0;
    if (sid && forkParentOf(sid)) {
      var cuts = readForkCuts();
      var known = cuts[sid];
      if (!known || !known.done) state.pendingInherit = {sessionId: sid, since: Date.now()};
    }
    state.decorateEpoch += 1;
    decorateAll();
    if (sid) syncComposer();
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
  }

  function onMutations(mutations) {
    if (state.disposed) return;

    var external = false;
    var sessionChanged = false;
    for (var i = 0; i < mutations.length; i++) {
      var mutation = mutations[i];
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
    if (external) scheduleDecorate();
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
  }

  function start() {
    injectStyles();

    patchFork();
    document.documentElement.setAttribute('data-dsh-annotate-version', PLUGIN_VERSION);
    registerHistory();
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
          if (item)
            openEditor({
              mode: isQuestion(item) && item.sentAt ? 'revise' : 'edit',
              anno: item,
              rect: marker.getBoundingClientRect()
            });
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
      var selection = window.getSelection();
      if (selection && !selection.isCollapsed) return;
      var item = store.get(mark.getAttribute('data-dsh-anno-id'));
      if (!item) return;
      if (markClickTimer) {
        window.clearTimeout(markClickTimer);
        markClickTimer = 0;
        return;
      }
      markClickTimer = later(function() {
        markClickTimer = 0;
        openEditor({
          mode: isQuestion(item) && item.sentAt ? 'revise' : 'edit',
          anno: item,
          rect: mark.getBoundingClientRect()
        });
      }, 260);
    };
    var cancelMarkClick = function() {
      if (markClickTimer) {
        window.clearTimeout(markClickTimer);
        markClickTimer = 0;
      }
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
    document.addEventListener('dblclick', cancelMarkClick, true);
    document.addEventListener('contextmenu', contextMenu, true);
    document.addEventListener('scroll', scroll, true);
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
      document.removeEventListener('dblclick', cancelMarkClick, true);
      document.removeEventListener('contextmenu', contextMenu, true);
      document.removeEventListener('scroll', scroll, true);
      observer.disconnect();
      titleObserver.disconnect();
      window.clearInterval(state.tickTimer);
    });
    scheduleDecorate();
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
    if (chipScanTimer) window.clearTimeout(chipScanTimer);
    if (state.decorateTimer) window.clearTimeout(state.decorateTimer);
    if (state.toastTimer) window.clearTimeout(state.toastTimer);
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
    for (var r = 0; r < rows.length; r++) unwrapRow(rows[r]);
    document.querySelectorAll(USER_ROW_SELECTOR).forEach(unwrapUserRow);
    document.documentElement.removeAttribute('data-dsh-annotate-version');
    var style = document.getElementById(STYLE_ID);
    if (style && style.parentNode) style.parentNode.removeChild(style);
  }

  return {start: start, dispose: dispose};
}
