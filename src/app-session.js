// Session binding, send receipts, polling, and fork inheritance.
function createSessionFlow(host, lifetime, store, state, actions) {
  var commentBackfill = new Map();
  var detecting = false;
  var lastSeenTurn = 0, tickCount = 0, boundRoot = null;
  var pendingInherit = null, forkTries = 0;
  // Last sources/gap set the sent-turn gap sweep was run against.
  var sentTurnSignature = '';
  var TICK_SAFETY_INTERVAL = 5;
  var BACKFILL_DELAY = 600, BACKFILL_RETRIES = 4;
  // A switch into a long conversation commits its transcript rows, the
  // virtualized official TurnNavigator and the turnOutline projection several
  // hundred ms after the bind. These settle passes re-run the rail's cheap sync
  // so the official rail is hidden and our ladder rendered without a click.
  var SETTLE_SYNC_DELAYS = [250];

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
    if (tail >= 0 && text.endsWith(exact) && (tail === 0 || /\s/.test(text.charAt(tail - 1))))
      return text.length;
    // Same tolerant fallback extractSentComment() uses: the host may normalize
    // the quote's newlines/indentation before the message is durable.
    if (typeof locateLooseRow === 'function') {
      var loose = locateLooseRow(text, item);
      if (loose >= 0) return loose;
    }
    return -1;
  }

  function receiptSources() {
    var snapshot = host.chatSnapshot();
    var raw = new Map(), durable = [];
    var keys = snapshot && snapshot.order || [];
    for (var i = keys.length - 1; i >= 0; i--) {
      var text = userNodeText(snapshot, keys[i]);
      if (!text) continue;
      raw.set(keys[i], text);
      durable.push({
        key: keys[i], text: text, turn: userNodeTurn(chatSnapshotNode(snapshot, keys[i]))
      });
    }
    var dom = host.queryAll(USER_TEXT_SELECTOR).reverse().map(function(element) {
      var row = element.closest('[data-chat-node-key]');
      return row && {
        key: row.getAttribute('data-chat-node-key'),
        text: element.textContent || '',
        turn: rowTurnOf(row)
      };
    }).filter(function(entry) { return entry && entry.key && !raw.has(entry.key); });
    return {
      raw: raw, durable: durable, dom: dom,
      pending: host.pendingSubmissionTexts().reverse()
    };
  }

  // A local echo is not yet an authoritative receipt: it has no durable node and
  // no turn, so the caller must wait for one of the other two sources before it
  // can record `sentTurn`.
  function findReceipt(sources, item) {
    for (var p = 0; p < sources.pending.length; p++) {
      var text = sources.pending[p];
      if (receiptOffset(text, item) >= 0) return {text: text, turn: 0, echo: true};
    }
    return findDurableReceipt(sources, item);
  }

  function findDurableReceipt(sources, item) {
    for (var i = 0; i < sources.durable.length; i++) {
      var node = sources.durable[i];
      if (receiptOffset(node.text, item) >= 0) return node;
    }
    for (var d = 0; d < sources.dom.length; d++) {
      var row = sources.dom[d];
      if (receiptOffset(row.text, item) >= 0) return row;
    }
    return null;
  }

  // Questions that were already sent but whose send turn is still unknown: the
  // receipt only ever matched a local echo, or the durable row appeared before
  // its turn coordinate was readable. Both the retained backfill job and the
  // fork's legacy send evidence read this same gap set.
  function sentTurnGaps() {
    var items = store.list(), out = [];
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (isQuestion(item) && item.sentAt && !isValidSentTurn(item.sentTurn)) out.push(item);
    }
    return out;
  }

  // Cheap identity of the durable/dom receipt rows. A gap sweep only re-runs
  // when the readable sources or the store actually changed, so a quiet
  // transcript does not pay for row matching on every tick.
  function receiptSourceSignature(sources) {
    var parts = [];
    for (var i = 0; i < sources.durable.length; i++)
      parts.push(sources.durable[i].key + '#' + sources.durable[i].turn);
    for (var d = 0; d < sources.dom.length; d++)
      parts.push(sources.dom[d].key + '#' + sources.dom[d].turn);
    return parts.join('|');
  }

  // A question sent from this page and then abandoned by a session switch keeps
  // `sentAt` without `sentTurn`, and its backfill job is gone. One sweep over
  // the authoritative sources fills the field in as soon as the turn becomes
  // readable; an echo-only match never writes a turn. The sweep key covers both
  // the readable rows and the gap set, so it re-runs only when one of them
  // changed.
  function backfillSentTurns(sources, gaps) {
    if (!gaps.length) return false;
    var ids = [], signature = receiptSourceSignature(sources);
    for (var g = 0; g < gaps.length; g++) ids.push(gaps[g].id);
    var key = signature + '||' + ids.join(',');
    if (key === sentTurnSignature) return false;
    var confirmed = new Map();
    for (var i = 0; i < gaps.length; i++) {
      var receipt = findDurableReceipt(sources, gaps[i]);
      if (receipt && isValidSentTurn(receipt.turn)) confirmed.set(gaps[i].id, receipt.turn);
    }
    if (!confirmed.size) return false;
    // The signature is the "already attempted" marker of the next pass, so it
    // may only advance once the write landed: a refused write (quota, storage
    // unavailable) must leave the same receipt retryable instead of being
    // suppressed for this source signature.
    if (!store.markSent(confirmed)) return false;
    sentTurnSignature = key;
    return true;
  }

  function checkReceipts() {
    if (detecting || !state.sessionId) return;
    var pending = store.pending();
    var gaps = sentTurnGaps();
    if (!pending.length && !commentBackfill.size && !gaps.length) return;
    detecting = true;
    try {
      var sources = receiptSources(), matched = new Map(), wrote = false, now = Date.now();
      pending.forEach(function(item) {
        var receipt = findReceipt(sources, item);
        if (!receipt) return;
        // Every match consumes the question. Only a durable node or a rendered
        // row publishes the turn the message actually landed in; a bare echo
        // contributes 0 and the fork fallback covers it until the snapshot
        // catches up.
        matched.set(item.id, receipt.turn);
        commentBackfill.set(item.id, {receipt: receipt, tries: 0, retryAt: now + BACKFILL_DELAY});
      });
      if (matched.size) store.markSent(matched);
      commentBackfill.forEach(function(job, id) {
        var item = store.get(id);
        if (!isQuestion(item)) { commentBackfill.delete(id); return; }
        // The durable node replaces the echo that matched first; a row that was
        // published before its turn coordinate was known is re-read the same
        // way, so the turn lands as soon as the source publishes it.
        if (job.receipt.echo || !isValidSentTurn(job.receipt.turn)) {
          var durable = findDurableReceipt(sources, item);
          if (durable) job.receipt = durable;
        }
        var beforeNote = String(item.note || '');
        var beforeTurn = item.sentTurn;
        var text = job.receipt.text || sources.raw.get(job.receipt.key);
        var comment = '';
        if (text) {
          var at = receiptOffset(text, item);
          comment = at >= 0 ? commentAfter(text, at) : '';
          if (comment && beforeNote !== comment) store.updateNote(id, comment);
        }
        // A matched row is not a settled receipt until it names a valid send
        // turn: a durable node can be published before its turn coordinate is
        // readable, and deleting the job then loses `sentTurn` for good. Every
        // source is re-read until the turn arrives, bounded by BACKFILL_RETRIES.
        var settled = !!text && isValidSentTurn(job.receipt.turn);
        if (settled) store.markSent(new Map([[id, job.receipt.turn]]));
        // Both writes are verified by reading the record back, because a store
        // write may be refused (quota, unavailable storage) and its return value
        // also covers "nothing to change". Only confirmed state settles the job;
        // otherwise the same receipt is retried instead of being dropped.
        var after = store.get(id) || {};
        var commentStored = !comment || String(after.note || '') === comment;
        var turnStored = !settled || after.sentTurn === job.receipt.turn;
        if (String(after.note || '') !== beforeNote || after.sentTurn !== beforeTurn) wrote = true;
        if (settled && commentStored && turnStored) commentBackfill.delete(id);
        else if (now >= job.retryAt) {
          job.tries += 1;
          job.retryAt = now + BACKFILL_DELAY;
          if (job.tries >= BACKFILL_RETRIES) commentBackfill.delete(id);
        }
      });
      if (backfillSentTurns(sources, gaps)) wrote = true;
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

  // Legacy records carry only `sentAt`: nothing says which user turn sent them,
  // and a question annotated on turn 7 can be sent in turn 8. The parent's chat
  // snapshot at fork time answers it — the earliest user message that contains
  // the record's reference row is the send turn. `items` are the parent records
  // still lacking `sentTurn`, and the row is located with the same
  // `receiptOffset` test the receipt path uses, so prose that merely mentions
  // `!N-M!` can never be mistaken for the send row. `covered` reports whether
  // the snapshot published any turn-tagged user message at all, which separates
  // "the row was sent after the cut" from "the snapshot was empty or unloaded".
  function sentEvidence(snapshot, items) {
    var evidence = {covered: false, turns: {}};
    var order = snapshot && snapshot.order;
    if (!Array.isArray(order)) return evidence;
    var rows = [];
    for (var i = 0; i < order.length; i++) {
      var node = chatSnapshotNode(snapshot, order[i]);
      var text = userNodeTextOf(node);
      var turn = userNodeTurn(node);
      if (!text || !isValidSentTurn(turn)) continue;
      evidence.covered = true;
      rows.push({text: text, turn: turn});
    }
    if (!rows.length || !Array.isArray(items)) return evidence;
    for (var r = 0; r < items.length; r++) {
      var item = items[r];
      if (!isQuestion(item) || !item.sentAt || isValidSentTurn(item.sentTurn)) continue;
      for (var j = 0; j < rows.length; j++) {
        if (receiptOffset(rows[j].text, item) < 0) continue;
        var seen = evidence.turns[item.id];
        if (!isValidSentTurn(seen) || rows[j].turn < seen) evidence.turns[item.id] = rows[j].turn;
      }
    }
    return evidence;
  }

  // The event seq of one Chat snapshot node, as published for render ordering.
  // Real hosts expose `anchorSeq`; a synthetic or older node may carry the
  // event seq directly or inside its data, and the turn's closing event is the
  // last resort.
  function nodeEventSeq(node) {
    if (!node) return null;
    var turn = node.location && node.location.turn;
    var candidates = [node.anchorSeq, node.seq, node.data && node.data.seq,
      turn && turn.end && turn.end.seq];
    for (var i = 0; i < candidates.length; i++) {
      var value = candidates[i];
      if (typeof value === 'number' && Number.isFinite(value)) return value;
    }
    return null;
  }

  // Translate the host's inclusive fork boundary into the user turn the child
  // session actually inherited. The Chat snapshot publishes every loaded turn's
  // closing event, and the host's fork cut is that event's seq, so the largest
  // turn whose close fits inside the boundary is exactly the inherited prefix; a
  // turn the boundary stops inside is truncated and stays out. Without a
  // readable timeline the loaded nodes' own positions answer the same question.
  // A boundary no turn can be resolved from yields `null`, which keeps the
  // child's own rendered rows authoritative instead of guessing.
  function forkCutAtSeq(snapshot, atSeq) {
    if (!snapshot || !Number.isSafeInteger(atSeq) || atSeq < 0) return null;
    var cut = null, turns = snapshot.timeline && snapshot.timeline.turns;
    if (turns && typeof turns.forEach === 'function') {
      turns.forEach(function(entry) {
        var turn = entry && typeof entry === 'object' ? entry.turn : entry;
        var end = entry && typeof entry === 'object' && entry.end ? entry.end.seq : null;
        if (!isValidSentTurn(turn) || !Number.isSafeInteger(end) || end > atSeq) return;
        if (!isValidSentTurn(cut) || turn > cut) cut = turn;
      });
    }
    if (isValidSentTurn(cut)) return cut;
    var order = snapshot.order;
    if (!Array.isArray(order)) return null;
    for (var i = 0; i < order.length; i++) {
      var node = chatSnapshotNode(snapshot, order[i]);
      var seq = nodeEventSeq(node);
      if (seq === null || seq > atSeq) continue;
      var nodeTurn = userNodeTurn(node);
      if (!isValidSentTurn(nodeTurn)) continue;
      if (!isValidSentTurn(cut) || nodeTurn > cut) cut = nodeTurn;
    }
    return isValidSentTurn(cut) ? cut : null;
  }

  // Record the cut for forks started from this page, so the child inherits
  // exactly the annotations that existed before the cut even when the
  // plugin binds to the child late. The cut, the parent snapshot and the legacy
  // send evidence are all captured before the host runs: the fork may switch the
  // view away from the parent before `onCreated` is called.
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
      var cut = null, evidence = null;
      if (source && source === state.sessionId && source === host.currentSessionId()) {
        var snapshot = host.chatSnapshot();
        // `atSeq` is the host's inclusive event boundary: the child copies the
        // events before it, so only the turns complete at that boundary were
        // inherited. An omitted boundary forks the latest completed turn.
        cut = options && Number.isSafeInteger(options.atSeq) ?
            forkCutAtSeq(snapshot, options.atSeq) :
            host.lastTurn();
        if (Number.isSafeInteger(cut)) evidence = sentEvidence(snapshot, sentTurnGaps());
      }
      var previous = options && options.onCreated;
      var next = Object.assign({}, options, {
        onCreated: function(childId) {
          if (active && source && childId) {
            var cuts = readForkCuts();
            var record = {parentId: source, cutTurn: cut, at: Date.now()};
            if (evidence && evidence.covered) {
              record.sentCovered = true;
              record.sentTurns = evidence.turns;
            }
            cuts[childId] = record;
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

  // A note, or a question that was never sent, existed at the cut as soon as its
  // source turn is 1..cut. A sent question is different: `sentTurn` names the
  // user turn that actually carried it, which can be later than the annotated
  // turn, and `sentAt` makes the inherited record undeletable in the child.
  function inheritsBeforeCut(item, cut, evidence) {
    if (!isQuestion(item) || !item.sentAt) return true;
    if (isValidSentTurn(item.sentTurn)) return item.sentTurn <= cut;
    // Legacy record without `sentTurn`: the parent snapshot captured at fork
    // time is the only proof of when it was sent. When that snapshot covered the
    // transcript, a record absent from turns 1..cut was sent after the cut.
    if (!evidence) return true;
    if (!Object.prototype.hasOwnProperty.call(evidence, item.id)) return false;
    return isValidSentTurn(evidence[item.id]) && evidence[item.id] <= cut;
  }

  function inheritFork(childId, domCut) {
    var parentId = forkParentOf(childId);
    if (!parentId) return 0;
    var cuts = readForkCuts();
    var known = cuts[childId] || null;
    if (known && known.done) return 0;
    var cut = hasRecordedCut(known) ? known.cutTurn : domCut;
    // A recorded cut can name more turns than this child owns: an older host
    // ignored the fork boundary, or the record came from a build that could not
    // read the host's fork field. The child's own rendered rows are the floor, so
    // converge down instead of inheriting records the child never received. A
    // cut explicitly recorded as the empty transcript keeps its meaning.
    if (domCut > 0 && Number.isSafeInteger(cut) && cut > domCut &&
        !(known && known.cutKnown === true && known.cutTurn === 0))
      cut = domCut;
    // A recorded cut can name more turns than this child owns: an older host
    // ignored the fork boundary, or the record came from a build that could not
    // read the host's fork field. The child's own rendered rows are the floor, so
    // converge down instead of inheriting records the child never received. A
    // cut explicitly recorded as the empty transcript keeps its meaning.

    // A recorded cut can name more turns than this child owns: an older host
    // ignored the fork boundary, or the record came from a build that could not
    // read the host's fork field. The child's own rendered rows are the floor, so
    // converge down instead of inheriting records the child never received. A
    // cut explicitly recorded as the empty transcript keeps its meaning.

    if (!Number.isSafeInteger(cut) || (cut === 0 && !hasRecordedCut(known))) return -1;  // rows not rendered yet; retry from tick
    var evidence = known && known.sentCovered === true && known.sentTurns &&
        typeof known.sentTurns === 'object' ?
        known.sentTurns :
        null;
    var added = 0, refused = false;
    var items = loadStoreItems(parentId);
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if ((item.turn || 0) > cut) continue;
      if (!inheritsBeforeCut(item, cut, evidence)) continue;
      if (store.get(item.id)) continue;
      var copy = JSON.parse(JSON.stringify(item));
      copy.inheritedFrom = parentId;
      copy.inheritedAt = Date.now();
      if (Array.isArray(copy.previousTags)) copy.previousTags = copy.previousTags.slice();
      // A refused write leaves the record un-inherited, and the cut is not
      // marked done either: the next tick retries instead of losing the parent's
      // annotations for good.
      if (store.add(copy)) added += 1;
      else refused = true;
    }
    cuts[childId] = {
      parentId: parentId,
      cutTurn: cut,
      at: (known && known.at) || Date.now(),
      done: !refused,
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
    tickCount = 0;
    commentBackfill.clear();
    // A different session publishes different receipt rows, so the gap sweep has
    // to run again.
    sentTurnSignature = '';
    pendingInherit = null;
    forkTries = 0;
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
    // Check send receipts right on bind so already-sent pending questions are
    // marked and backfilled before the first decoration pass. Pending questions
    // stay anchored to their source turn and never move across turns. A question
    // that was only ever proven by a local echo also gets its `sentTurn` here:
    // switching away and back clears its backfill job.
    if (store.pending().length || sentTurnGaps().length) checkReceipts();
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
    checkReceipts();
    var turn = host.lastTurn();
    if (turn > lastSeenTurn) {
      lastSeenTurn = turn;
      lifetime.later(actions.decorateUserRows, 400);
      lifetime.later(actions.decorateUserRows, 1200);
    } else if (turn < lastSeenTurn) {
      lastSeenTurn = turn;
    }
    // User rows are cheap to re-check (a decorated row returns at once) and
    // must never be left as raw !N-M! text, so re-check them every tick.
    actions.decorateUserRows();
    // Assistant rows only refresh on observed mutations, which the host can
    // avoid when its own commit drops our spans; the tick keeps the newest rows
    // honest and a periodic sweep is the last-resort self-heal.
    actions.maintainAssistantRows();
    tickCount += 1;
    if (tickCount % TICK_SAFETY_INTERVAL === 0) actions.scheduleDecorate({safety: true});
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
    if (transcript || changed || userRow) state.transcriptDirty = true;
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
    isDetecting: function() { return detecting; }};
}
