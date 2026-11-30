// Session binding, send receipts, polling, and fork inheritance.
function createSessionFlow(host, lifetime, store, state, actions) {
  var inflightRefs = new Map();
  var commentBackfill = new Map();
  var detecting = false;
  var lastSeenTurn = 0, tickCount = 0, boundRoot = null;
  var renumberTarget = 0, renumberTargetAt = 0;
  var pendingInherit = null, forkTries = 0;
  var TICK_SAFETY_INTERVAL = 5;
  var BACKFILL_DELAY = 600, BACKFILL_RETRIES = 4;
  // A switch into a long conversation commits its transcript rows, the
  // virtualized official TurnNavigator and the turnOutline projection several
  // hundred ms after the bind. These settle passes re-run the rail's cheap sync
  // so the official rail is hidden and our ladder rendered without a click.
  var SETTLE_SYNC_DELAYS = [250];

  // ---------- send-in-flight fence ----------
  // A chip serialized by the host is part of a prompt that may reach the chat
  // snapshot a few frames later. Renumbering it during that window would make
  // the sent `!2-1!` point at nothing and leave the record stuck as "unsent".
  var INFLIGHT_REF_MS = 5000;
  // A just-admitted prompt retires its local echo and publishes its durable node
  // in the same session update, but the chat snapshot and DOM land a frame or
  // two later. Do not renumber during that gap.
  var RENUMBER_GRACE_MS = 1500;
  function rememberInflightRef(id) {
    if (!id) return;
    var now = Date.now();
    inflightRefs.set(id, now);
    if (inflightRefs.size <= 64) return;
    inflightRefs.forEach(function(at, key) {
      if (now - at > INFLIGHT_REF_MS) inflightRefs.delete(key);
    });
  }
  function sendInFlight() {
    // A local echo is mounted from the submit click until the durable row lands.
    if (host.query('[data-submission-echo],[data-pending-steering]')) return true;
    var shell = host.shellOf(state.sessionId), snapshot = host.readSnapshot(shell);
    if (snapshot && isFrozenPhase(snapshot.phase)) return true;
    if (host.pendingSubmissionTexts().length) return true;
    var now = Date.now(), pending = store.pending();
    for (var i = 0; i < pending.length; i++) {
      var at = inflightRefs.get(pending[i].id);
      if (at && now - at < INFLIGHT_REF_MS) return true;
    }
    return false;
  }

  // Match the codec's exact reference row, not an arbitrary mention, a
  // decorated DOM span, or a previousTags token inside somebody else's row.
  // The codec prepends a space, so an inline reference after prose is valid.
  function receiptOffset(text, item) {
    var row = annotationRowText(item);
    if (!row) return -1;
    var at = -1;
    while ((at = text.indexOf(row, at + 1)) >= 0) {
      if (at === 0 || /\s/.test(text.charAt(at - 1))) return at + row.length;
    }
    var exact = annotationRowExact(item);
    var tail = text.length - exact.length;
    return tail >= 0 && text.endsWith(exact) && (tail === 0 || /\s/.test(text.charAt(tail - 1))) ?
        text.length : -1;
  }

  function receiptSources() {
    var snapshot = host.chatSnapshot();
    var raw = new Map(), durable = [];
    var keys = snapshot && snapshot.order || [];
    for (var i = keys.length - 1; i >= 0; i--) {
      var text = userNodeText(snapshot, keys[i]);
      if (!text) continue;
      raw.set(keys[i], text);
      durable.push({key: keys[i], text: text});
    }
    var dom = host.queryAll(USER_TEXT_SELECTOR).reverse().map(function(element) {
      var row = element.closest('[data-chat-node-key]');
      return row && {key: row.getAttribute('data-chat-node-key'), text: element.textContent || ''};
    }).filter(function(entry) { return entry && entry.key && !raw.has(entry.key); });
    return {raw: raw, durable: durable, dom: dom, pending: host.pendingSubmissionTexts().reverse()};
  }

  function findReceipt(sources, item) {
    for (var p = 0; p < sources.pending.length; p++) {
      var text = sources.pending[p];
      if (receiptOffset(text, item) >= 0) return {text: text};
    }
    for (var i = 0; i < sources.durable.length; i++) {
      var node = sources.durable[i];
      if (receiptOffset(node.text, item) >= 0) return node;
    }
    for (var d = 0; d < sources.dom.length; d++) {
      var row = sources.dom[d];
      if (receiptOffset(row.text, item) >= 0) return {key: row.key};
    }
    return null;
  }

  function checkReceipts() {
    if (detecting || !state.sessionId) return;
    var pending = store.pending();
    if (!pending.length && !commentBackfill.size) return;
    detecting = true;
    try {
      var sources = receiptSources(), sentIds = [], wrote = false, now = Date.now();
      pending.forEach(function(item) {
        var receipt = findReceipt(sources, item);
        if (!receipt) return;
        sentIds.push(item.id);
        commentBackfill.set(item.id, {receipt: receipt, tries: 0, retryAt: now + BACKFILL_DELAY});
      });
      if (sentIds.length) store.markSent(sentIds);
      commentBackfill.forEach(function(job, id) {
        var item = store.get(id);
        if (!isQuestion(item)) { commentBackfill.delete(id); return; }
        var text = job.receipt.text || sources.raw.get(job.receipt.key);
        if (text) {
          var at = receiptOffset(text, item);
          var comment = at >= 0 ? commentAfter(text, at) : '';
          if (comment && String(item.note || '') !== comment) {
            store.updateNote(id, comment);
            wrote = true;
          }
          commentBackfill.delete(id);
        } else if (now >= job.retryAt) {
          job.tries += 1;
          job.retryAt = now + BACKFILL_DELAY;
          if (job.tries >= BACKFILL_RETRIES) commentBackfill.delete(id);
        }
      });
      if (wrote) actions.onBackfill();
      if (commentBackfill.size && !lifetime.has('commentBackfill')) {
        var nearest = Infinity;
        commentBackfill.forEach(function(job) { nearest = Math.min(nearest, job.retryAt); });
        lifetime.later(checkReceipts, Math.max(0, nearest - Date.now()), 'commentBackfill');
      } else if (!commentBackfill.size) lifetime.cancel('commentBackfill');
    } finally { detecting = false; }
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
    var service = host.sessionService();
    if (!service || typeof service.fork !== 'function') return;
    var original = service.fork;
    var descriptor = Object.getOwnPropertyDescriptor(service, 'fork');
    var active = true;
    /**
     * Mirrors the host service's call signature, so `this` must be forwarded
     * unchanged to both the original and the previous `onCreated`.
     * @this {any}
     * @param {any} options
     */
    function wrapper(options) {
      var source = options && options.sessionId;
      var cut = source && source === state.sessionId && source === host.currentSessionId() ?
          host.lastTurn() : null;
      var previous = options && options.onCreated;
      var next = Object.assign({}, options, {
        onCreated: function(childId) {
          if (active && source && childId) {
            var cuts = readForkCuts();
            cuts[childId] = {parentId: source, cutTurn: cut, at: Date.now()};
            // Older cuts use 0 for unknown; record a known empty transcript
            // explicitly so its cut cannot be replaced by later child rows.
            if (cut === 0) cuts[childId].cutKnown = true;
            writeForkCuts(cuts);
          }
          if (typeof previous === 'function') return previous.apply(this, arguments);
        }
      });
      return original.call(this, next);
    }
    try { service.fork = wrapper; } catch (_) { return; }
    lifetime.add(function() {
      active = false;
      if (service.fork !== wrapper) return;
      if (descriptor) Object.defineProperty(service, 'fork', descriptor);
      else delete service.fork;
    });
  }

  // Fork metadata: a cut recorded by patchFork() always wins, because the
  // session list does not reliably project parentSession for fork children.
  function forkParentOf(childId) {
    if (!childId) return '';
    var cuts = readForkCuts();
    var cut = cuts[childId];
    if (cut && cut.parentId) return cut.parentId;
    return host.parentSessionOf(childId);
  }

  function hasRecordedCut(known) {
    return known && Number.isSafeInteger(known.cutTurn) && (known.cutTurn > 0 || known.cutKnown);
  }

  function inheritFork(childId, domCut) {
    var parentId = forkParentOf(childId);
    if (!parentId) return 0;
    var cuts = readForkCuts();
    var known = cuts[childId] || null;
    if (known && known.done) return 0;
    var cut = hasRecordedCut(known) ? known.cutTurn : domCut;
    if (!Number.isSafeInteger(cut) || (cut === 0 && !hasRecordedCut(known))) return -1;  // rows not rendered yet; retry from tick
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
    var pending = pendingInherit;
    if (!pending || pending.sessionId !== state.sessionId) return;
    pending.tries = (pending.tries || 0) + 1;
    var known = readForkCuts()[state.sessionId];
    var cut = host.lastTurn();
    if (!hasRecordedCut(known) && !cut && Date.now() - pending.since < 4000 && pending.tries < 20)
      return;
    pendingInherit = null;
    var added = inheritFork(state.sessionId, cut);
    if (added > 0) {
      actions.decorateAll();
    }
  }

  // The client list can arrive after the first bind, so keep probing for a
  // parent once the rows are on screen.
  function watchForFork() {
    if (!state.sessionId || pendingInherit || forkTries >= 20) return;
    var cuts = readForkCuts();
    var known = cuts[state.sessionId];
    if (known && known.done) return;
    forkTries += 1;
    if (!forkParentOf(state.sessionId)) return;
    pendingInherit = {sessionId: state.sessionId, since: Date.now()};
  }

  // ---------- lifecycle ----------
  // The official TurnNavigator is a <nav> of `button[data-index]` marks (usually
  // wrapped by a one-child slot). Its late mount, or a virtualized re-render of
  // its marks, is the signal that the outline rail must re-assert the official
  // hide and render our own ladder. Our own body-portal UI is excluded.
  function isOfficialRailNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if (typeof node.closest === 'function' && node.closest('[data-dsh-annotate]')) return false;
    var tag = String(node.tagName || '').toUpperCase();
    if (tag === 'NAV') return true;
    if (tag === 'BUTTON' && typeof node.hasAttribute === 'function' &&
        node.hasAttribute('data-index')) return true;
    if (typeof node.querySelector !== 'function') return false;
    return !!(node.querySelector('nav') || node.querySelector('button[data-index]'));
  }

  function syncOutline() {
    if (state.disposed) return;
    if (typeof actions.syncOutline === 'function') actions.syncOutline();
  }

  function scheduleOutlineSync() {
    if (state.disposed) return;
    if (typeof lifetime.later === 'function')
      lifetime.later(syncOutline, 40, 'outlineSync');
    else
      syncOutline();
  }

  // Cheap settle passes after a rebind. `lifetime.resetSession()` on the next
  // switch cancels them, so a superseded session never repaints the rail. A
  // reduced runtime without timers still self-heals from the 900ms tick.
  function scheduleSettleSync() {
    if (typeof lifetime.later !== 'function') return;
    for (var i = 0; i < SETTLE_SYNC_DELAYS.length; i++) {
      lifetime.later(function() { syncOutline(); }, SETTLE_SYNC_DELAYS[i]);
    }
  }

  function bindSession(force, deferDecorate) {
    var sid = host.currentSessionId(), root = host.currentSessionRoot();
    if (!force && sid === state.sessionId && root === boundRoot) return;
    boundRoot = root;
    lifetime.resetSession();
    actions.resetSessionUI();
    state.sessionId = sid;
    store.load(sid);
    lastSeenTurn = host.lastTurn();
    var pendingOnBind = store.pending();
    tickCount = 0;
    commentBackfill.clear();
    pendingInherit = null;
    forkTries = 0;
    renumberTarget = 0;
    renumberTargetAt = 0;
    inflightRefs.clear();
    host.subscribeInput(function() {
      actions.scheduleChipScan();
      actions.scheduleChipDock(40);
      // Lexical can publish the draft and caret after the native DOM event.
      if (actions.refreshPicker) actions.refreshPicker();
    });
    lifetime.add(store.subscribe(actions.scheduleChipScan), true);
    actions.scheduleChipScan();
    actions.scheduleChipDock(80);
    if (sid && forkParentOf(sid)) {
      var cuts = readForkCuts();
      var known = cuts[sid];
      if (!known || !known.done) pendingInherit = {sessionId: sid, since: Date.now()};
    }
    // A pending item whose turn is not newer than the last visible turn was
    // recorded for a turn that has already started (or ended). Detect its send
    // receipt first; only the true leftovers move to the next question turn.
    if (pendingOnBind.length && pendingOnBind.some(function(item) {
          return item.turn <= lastSeenTurn;
        })) {
      checkReceipts();
      renumberTarget = lastSeenTurn + 1;
      renumberTargetAt = 0;
      if (!sendInFlight()) {
        var nextTurn = renumberTarget;
        renumberTarget = 0;
        actions.movePendingTo(nextTurn);
      }
    }
    if (deferDecorate && typeof lifetime.later === 'function')
      lifetime.later(actions.decorateAll, 0, 'decorate');
    else
      actions.decorateAll();
    scheduleSettleSync();
    if (pendingInherit) inheritPending();
  }

  function tick() {
    if (state.disposed) return;
    bindSession(false);
    if (pendingInherit)
      inheritPending();
    else
      watchForFork();
    // The official rail and the transcript rows of a long conversation can land
    // several hundred ms after the switch; each tick re-runs the rail's cheap
    // sync so a late mount is hidden and our ladder appears on its own.
    syncOutline();
    // Receipts arrive on a different schedule than turn changes (the host can
    // open the new turn before the durable user node or steering row paints).
    // Detect on every tick, then renumber only what is still genuinely unsent.
    checkReceipts();
    var turn = host.lastTurn();
    if (turn > lastSeenTurn) {
      lastSeenTurn = turn;
      renumberTarget = turn + 1;
      renumberTargetAt = Date.now();
      lifetime.later(actions.decorateUserRows, 400);
      lifetime.later(actions.decorateUserRows, 1200);
    } else if (turn < lastSeenTurn) {
      lastSeenTurn = turn;
    }
    if (renumberTarget) {
      // A prompt still in flight owns the ids written into it; moving them now
      // would leave the sent `!2-1!` pointing at a renumbered 3-1 record.
      var receiptGraceOver = Date.now() - renumberTargetAt >= RENUMBER_GRACE_MS;
      if (!sendInFlight() && receiptGraceOver) {
        var nextTurn = renumberTarget;
        renumberTarget = 0;
        if (actions.movePendingTo(nextTurn))
          actions.decorateAll();
        else
          actions.decorateUserRows();
      }
    }
    // User rows are cheap to re-check (a decorated row returns at once) and
    // must never be left as raw !N-M! text, so re-check them every tick.
    actions.decorateUserRows();
    // Assistant rows only refresh on observed mutations, which the host can
    // avoid when its own commit drops our spans; the tick keeps the newest rows
    // honest and a periodic sweep is the last-resort self-heal.
    actions.maintainAssistantRows();
    tickCount += 1;
    if (tickCount % TICK_SAFETY_INTERVAL === 0) actions.scheduleDecorate();
    actions.scheduleChipDock(0);
    // The composer can grow under a visible hint; keep it above the input box.
    actions.positionToast();
  }

  function onMutations(mutations) {
    if (state.disposed) return;
    var transcript = false, composer = false, changed = false, official = false, userRow = false;
    function hasUserRowNode(node) {
      if (!node || node.nodeType !== 1) return false;
      if (typeof node.matches === 'function' && node.matches(USER_ROW_SELECTOR)) return true;
      return typeof node.querySelector === 'function' && !!node.querySelector(USER_ROW_SELECTOR);
    }
    function targetInUserRow(el) {
      return !!(el && typeof el.closest === 'function' &&
          el.closest(USER_ROW_SELECTOR) &&
          !el.closest('[data-dsh-anno-rich],[data-dsh-annotate],.' + OWN_CLASS));
    }
    function scanNodeList(list, listTarget, checkUserRow) {
      if (!list || !list.length) return;
      for (var n = 0; n < list.length; n++) {
        if (official && transcript && (changed || !checkUserRow || userRow)) break;
        var node = list[n];
        if (!changed && node.nodeType === 1 && (node.hasAttribute('data-conversation-session') ||
            node.querySelector('[data-conversation-session]'))) changed = true;
        if (node.nodeType === 1 && (node.hasAttribute('data-dsh-annotate') ||
            node.classList.contains(OWN_CLASS) || node.classList.contains('dshAnnoMark') ||
            node.classList.contains('dshAnnoTag'))) continue;
        if (!official && isOfficialRailNode(node)) official = true;
        if (checkUserRow && !changed && !userRow && hasUserRowNode(node)) userRow = true;
        if (!transcript && host.inSession(listTarget)) transcript = true;
      }
    }
    for (var i = 0; i < mutations.length; i++) {
      if (official && transcript && composer && (changed || userRow)) break;
      var mutation = mutations[i];
      var target = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
      if (mutation.attributeName === 'data-conversation-session') changed = true;
      if (target && target.closest('[data-dsh-anno-rich],[data-dsh-annotate]')) continue;
      if (host.isComposerTarget(target)) { composer = true; continue; }
      if (!changed && !userRow && targetInUserRow(target)) userRow = true;
      if (mutation.type === 'attributes' || mutation.type === 'characterData') {
        if (!transcript && host.inSession(target) && !target.closest('.' + OWN_CLASS)) transcript = true;
        continue;
      }
      scanNodeList(mutation.addedNodes, target, true);
      if (!(official && transcript && changed)) scanNodeList(mutation.removedNodes, target, false);
    }
    if (changed) bindSession(false, true);
    // The official rail mounting (or its virtualized marks re-rendering) after a
    // rebind: debounce into a single sync after React finishes painting.
    if (official) scheduleOutlineSync();
    // Hide the host's plain-text user bubble and mount the Markdown container
    // inside the mutation microtask before the browser paints its first frame.
    if (userRow && !changed && typeof actions.decorateUserRows === 'function') actions.decorateUserRows();
    if (transcript) actions.scheduleDecorate();
    if (composer || changed) {
      actions.scheduleChipScan();
      actions.scheduleChipDock(80);
    }
  }

  function start() {
    patchFork();
    bindSession(true);
    lifetime.observe(document.body, onMutations, {
      childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ['data-streaming', 'data-chat-turn', 'data-conversation-session']
    });
    lifetime.interval(tick, 900);
  }

  return {start: start, detectSent: checkReceipts,
    isDetecting: function() { return detecting; }, rememberInflightRef: rememberInflightRef};
}
