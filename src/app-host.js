// Host adapter: session-scoped snapshots, transcript DOM, and optional services.
function createAnnotationHost(ctx, state, lifetime) {
  // Public Conversation Chat snapshot for the bound session. User messages are
  // rendered as plain text by the host, and the plugin's own `!n-m!` spans make
  // the DOM irreversible, so prefer the original text available here.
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

  // The session-controller snapshot carries the exact prompt text of accepted
  // local echoes (`pendingSubmissions[].text`) before the durable chat node
  // exists. It is the earliest authoritative send receipt the plugin can read.
  function sessionSnapshot() {
    var binding = sessionBinding();
    if (!binding) return null;
    try {
      var face = binding.session;
      return face && typeof face.getSnapshot === 'function' ? face.getSnapshot() : null;
    } catch (_) {
      return null;
    }
  }
  function pendingSubmissionTexts() {
    var snapshot = sessionSnapshot();
    var submissions = snapshot && snapshot.pendingSubmissions;
    var out = [];
    if (!Array.isArray(submissions)) return out;
    for (var i = 0; i < submissions.length; i++) {
      var text = submissions[i] && submissions[i].text;
      if (typeof text === 'string' && text) out.push(text);
    }
    return out;
  }

  // The bound Session's public projection carrier. `binding.projections` is the
  // legacy home; current hosts keep the same store on `binding.session`.
  function sessionBinding() {
    if (!state.sessionId) return null;
    try {
      var binding = ctx.sessions && typeof ctx.sessions.binding === 'function' ?
          ctx.sessions.binding(state.sessionId) :
          null;
      return binding || null;
    } catch (_) {
      return null;
    }
  }

  function projectionFace(key) {
    var binding = sessionBinding();
    var projections = binding && (binding.session && binding.session.projections ||
        binding.projections);
    if (!projections || typeof projections.faceOf !== 'function') return null;
    try {
      var face = projections.faceOf(key);
      return face && typeof face.getSnapshot === 'function' ? face : null;
    } catch (_) {
      return null;
    }
  }

  function turnOutlineFace() { return projectionFace('turnOutline'); }

  // Whole-log turn outline published by the host: [{turn, seq, prompt, response}]
  // for every started turn, including turns this client has not paged in. The
  // plugin only ever reads it as wire data and tolerates an absent projection.
  function turnOutline() {
    var face = turnOutlineFace();
    if (!face) return null;
    try {
      var snapshot = face.getSnapshot();
      return Array.isArray(snapshot) ? snapshot : null;
    } catch (_) {
      return null;
    }
  }

  // Projection change feed, session-scoped so a rebind releases the old stream.
  function subscribeTurnOutline(listener) {
    if (typeof listener !== 'function') return;
    var face = turnOutlineFace();
    if (!face) return;
    return subscribe(face, listener);
  }

  // Whole-log display formulas published by the plugin's own host projection.
  // Older hosts without the projection resolve to null and the client falls
  // back to the live DOM alone.
  function formulaOutline() {
    var face = projectionFace('annotateFormulas');
    if (!face) return null;
    try {
      var snapshot = face.getSnapshot();
      return Array.isArray(snapshot) ? snapshot : null;
    } catch (_) {
      return null;
    }
  }

  function subscribeFormulaOutline(listener) {
    if (typeof listener !== 'function') return;
    var face = projectionFace('annotateFormulas');
    if (!face) return;
    return subscribe(face, listener);
  }

  // Commit any deferred older-history page waiting in `pendingConsumption` so
  // jump targets actually mount into the transcript DOM.
  function consumeOlder() {
    var binding = sessionBinding();
    var session = binding && binding.session;
    if (!session || typeof session.consumeOlder !== 'function') return false;
    try {
      var snap = typeof session.getSnapshot === 'function' ? session.getSnapshot() : null;
      if (snap && snap.historyLoadStatus && snap.historyLoadStatus !== 'pendingConsumption')
        return false;
      return session.consumeOlder() === true;
    } catch (_) {
      return false;
    }
  }

  // Page history back through `seq` until the target turn is loaded. Older
  // hosts without the jump loader keep working (the call resolves false and
  // the rail simply stays put). A throwing loader is a failure, not an escape.
  function loadThrough(seq) {
    var binding = sessionBinding();
    var session = binding && binding.session;
    if (!session || typeof session.loadThrough !== 'function') return Promise.resolve(false);
    try {
      consumeOlder();
      var pending = session.loadThrough(seq);
      return pending && typeof pending.then === 'function' ?
          pending.then(function() {
            consumeOlder();
            return true;
          }) :
          Promise.resolve((consumeOlder(), true));
    } catch (_) {
      return Promise.resolve(false);
    }
  }

  // Conversation roots eligible as "the transcript this plugin decorates": the
  // center-column occurrence (`data-conversation-variant="main"`), and the
  // pre-variant shells that rendered exactly one root without the attribute.
  // Embedded occurrences — right-sidebar subagent chat, side chat, review — use
  // the same session attribute for a child Session, so document order alone can
  // point the plugin at a transcript it must never annotate.
  function conversationRoots() {
    return Array.from(document.querySelectorAll('[data-conversation-session]'))
        .filter(function(root) {
          var variant = root.getAttribute('data-conversation-variant');
          return variant === 'main' || variant === null;
        });
  }

  function currentSessionRoot() {
    var roots = conversationRoots();
    for (var i = 0; i < roots.length; i++)
      if (roots[i].getAttribute('data-conversation-variant') === 'main') return roots[i];
    return roots[0] || null;
  }

  function currentSessionId() {
    // The id always comes from the element currentSessionRoot() returns, so the
    // transcript root and the bound session cannot come from two occurrences.
    var holder = currentSessionRoot();
    var fromDom = holder ? holder.getAttribute('data-conversation-session') : '';
    if (fromDom) return fromDom;
    // Without a mounted root, the main view's own Session key stays the same
    // identity the root carries: it survives a global panel replacing the main
    // column and it never names an embedded occurrence's child Session.
    var source = mainViewSource();
    if (source) {
      // A public main-view source is authoritative once it is reachable: an
      // absent or empty key means "no main Session", not "ask an older hint".
      try {
        var binding = source.getSnapshot();
        return binding && typeof binding.key === 'string' ? binding.key : '';
      } catch (_) {
        return '';
      }
    }
    // Only a shell without the uiSession adapter falls back to the navigator's
    // persisted selection.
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

  // The main-view Session binding published by the uiSession adapter. Null when
  // the shell predates the service or the service is not reachable right now;
  // an existing but keyless/empty source still counts as public truth.
  function mainViewSource() {
    try {
      var face = ctx.get && ctx.get('uiSession');
      var adapter = face && face.adapter;
      var source = adapter && adapter.current;
      return source && typeof source.getSnapshot === 'function' ? source : null;
    } catch (_) {
      return null;
    }
  }

  function shellOf(sessionId) {
    if (!sessionId || !ctx.sessions || !ctx.conversation) return null;
    try {
      var scoped = scopeOf(sessionId);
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
    var rows = queryAll('[data-chat-turn]');
    var max = 0;
    for (var i = 0; i < rows.length; i++) {
      var value = parseInt(rows[i].getAttribute('data-chat-turn') || '0', 10);
      if (value > max) max = value;
    }
    return max;
  }

  function assistantRows() {
    return queryAll(ROW_SELECTOR);
  }

  function rowOfNode(node) {
    var element = node && node.nodeType === 3 ? node.parentElement : node;
    if (!element || !element.closest) return null;
    return inSession(element) ? element.closest(ROW_SELECTOR) : null;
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
  function ownedRootOf(element) {
    return element && element.closest ? element.closest('[data-conversation-session]') : null;
  }

  // The transcript is the root element itself, not a Session id: an embedded
  // occurrence can render the same Session (the review page can show a Session
  // that is also open in the main column) and the main-view adapter can name a
  // Session while only an embedded occurrence is mounted. Comparing roots keeps
  // those DOM subtrees out of every row query.
  function inRoot(element, root) {
    if (!root || ownedRootOf(element) !== root) return false;
    // The root must also advertise the bound id: during a switch the mounted
    // root can still name the previous Session, and its rows must not receive
    // the new Session's records before the rebind.
    return root.getAttribute('data-conversation-session') === state.sessionId;
  }

  function inSession(element) {
    return inRoot(element, currentSessionRoot());
  }

  function queryAll(selector) {
    var root = currentSessionRoot();
    if (!root) return [];
    return Array.from(document.querySelectorAll(selector)).filter(function(element) {
      return inRoot(element, root);
    });
  }

  function query(selector) {
    return queryAll(selector)[0] || null;
  }

  function scrollContainer() {
    var selector = '[data-conversation-scroll]';
    var scoped = query(selector);
    if (scoped) return scoped;
    var root = query('[data-conversation-session]');
    if (root) {
      // Pre-variant layouts keep the scrollport above the Session root.
      var ancestor = root.closest(selector);
      if (ancestor) return ancestor;
    }
    // A page-level scrollport is the legacy layout where the host renders it
    // outside every Session root. One that belongs to some other root (an
    // embedded occurrence, or a main root still advertising the previous
    // Session before the rebind) is never adopted.
    var global = document.querySelector(selector);
    if (!global) return null;
    var holder = global.closest ? global.closest('[data-conversation-session]') : null;
    return holder ? (inSession(global) ? global : null) : global;
  }

  function composerSeat() {
    var seat = query('[data-composer-seat]');
    if (seat) return seat;
    // Compatibility hosts can mount the composer beside the transcript. Only
    // use an unscoped seat when there is no ambiguity about its owning
    // conversation (embedded occurrences never count as one).
    var seats = document.querySelectorAll('[data-composer-seat]');
    var roots = conversationRoots();
    return seats.length === 1 && roots.length === 1 && inSession(roots[0]) &&
        !seats[0].closest('[data-conversation-session]') ? seats[0] : null;
  }

  function composerChips() {
    var seat = composerSeat();
    return seat ? Array.from(seat.querySelectorAll('[data-composer-chip="annotate"]')) : [];
  }

  function isComposerTarget(target) {
    var seat = target && target.closest && target.closest('[data-composer-seat]');
    return !!seat && (inSession(seat) || seat === composerSeat());
  }

  function scopeOf(id) {
    try { return id && ctx.sessions && ctx.sessions.scope(id); } catch (_) { return null; }
  }

  function insertText(shell, text, span) {
    try {
      return !!(shell && typeof shell.insertText === 'function' &&
          shell.insertText(text, span) === true);
    } catch (_) { return false; }
  }

  function registerSelection(id, toolbar, onInteraction) {
    var registry = ctx.uiConversation && ctx.uiConversation.interactions;
    if (!registry || !ctx.slots) return false;
    var slot = 'conversation.chat.text-interaction';
    lifetime.add(ctx.slots.inject(slot, function() {
      return ctx.slots.register({name: slot, key: id}, toolbar);
    }));
    lifetime.add(registry.register({id: id, onInteraction: onInteraction}));
    return true;
  }

  function registerInputDock(options, component) {
    if (!ctx.slots) return false;
    var slot = 'conversation.input.dock';
    return lifetime.add(ctx.slots.inject(slot, function() {
      return ctx.slots.register({name: slot, id: options.id, order: options.order}, component);
    }));
  }

  function effect(register, label) {
    ctx.effect(function() { return lifetime.add(register()); }, label);
  }

  function registerPluginSettings(component) {
    if (!ctx.slots) return false;
    var slot = 'plugins.bundle.config';
    effect(function() {
      return ctx.slots.inject(slot, function() {
        return ctx.slots.register({name: slot, key: '@moving-hawk/dsh-annotate'}, component);
      });
    }, 'dsh-annotate: plugin settings page');
    return true;
  }

  function registerHistory(tab, component) {
    if (!ctx.sidebarRightTabs || !ctx.sidebarRight || !ctx.slots) return;
    effect(function() { return ctx.sidebarRightTabs.register(tab); }, 'dsh-annotate: history tab type');
    effect(function() {
      return ctx.slots.inject('sidebar.right.pane.tab', function() {
        return ctx.slots.register({name: 'sidebar.right.pane.tab', key: tab.id}, component);
      });
    }, 'dsh-annotate: history tab body');
  }

  function registerShortcut(command) {
    if (typeof ctx.inject !== 'function') return;
    try {
      lifetime.add(ctx.inject(['shortcuts'], function(scoped) {
        if (!scoped || !scoped.shortcuts || typeof scoped.shortcuts.register !== 'function') return;
        try { return lifetime.add(scoped.shortcuts.register(command)); } catch (error) {
          if (window.console && window.console.warn)
            window.console.warn(t('host.shortcutUnavailable'), error);
        }
      }));
    } catch (_) {}
  }

  function registerSource(source) {
    if (ctx.inputTriggers) effect(function() { return ctx.inputTriggers.registerSource(source); },
        'dsh-annotate: annotation reference source');
  }

  function draftProjection(shell, snapshot) {
    var units = (snapshot.occurrences || []).slice();
    // Current shells also expose their read-only captured draft. Quotes and the
    // already claimed /command are atomic but not public reference occurrences.
    try {
      var captured = shell.draftSnapshot;
      var quotes = snapshot.quotes || captured && captured.text === snapshot.draft && captured.quotes;
      if (quotes && quotes.length) {
        quotes.forEach(function(quote) {
          units.push({source: 'quote', offset: quote.offset, length: quote.length});
        });
      } else if (!quotes && composerSeat()?.querySelector('[data-composer-quote]')) {
        // On an older host without quote offsets we cannot safely map the edit.
        return null;
      }
    } catch (_) { return null; }
    if (snapshot.claim && snapshot.claim.token) {
      var command = snapshot.claim.token.trimEnd();
      if (command && String(snapshot.draft || '').indexOf(command) === 0)
        units.push({source: 'command', offset: 0, length: command.length});
    }
    return units;
  }

  function subscribe(source, listener) {
    if (!source || typeof source.subscribe !== 'function') return;
    try { return lifetime.add(source.subscribe(listener), true); } catch (_) {}
  }

  function subscribeInput(listener) {
    var shell = shellOf(state.sessionId);
    if (shell) subscribe(shell.state, listener);
  }

  return {currentSessionId: currentSessionId, currentSessionRoot: currentSessionRoot, sessionId: function() { return state.sessionId; },
    chatSnapshot: chatSnapshot, pendingSubmissionTexts: pendingSubmissionTexts,
    turnOutline: turnOutline, subscribeTurnOutline: subscribeTurnOutline,
    formulaOutline: formulaOutline, subscribeFormulaOutline: subscribeFormulaOutline,
    loadThrough: loadThrough, consumeOlder: consumeOlder,
    query: query, queryAll: queryAll, inSession: inSession, lastTurn: lastTurn,
    assistantRows: assistantRows, rowOfNode: rowOfNode, scrollContainer: scrollContainer, composerSeat: composerSeat,
    composerChips: composerChips, isComposerTarget: isComposerTarget, shellOf: shellOf,
    readSnapshot: readSnapshot, draftProjection: draftProjection, insertText: insertText,
    sessionService: function() { return ctx.sessions; }, parentSessionOf: parentSessionOf,
    sidebar: function() { return ctx.sidebarRight; }, registerSelection: registerSelection,
    registerHistory: registerHistory, registerPluginSettings: registerPluginSettings,
    registerShortcut: registerShortcut,
    registerSource: registerSource, registerInputDock: registerInputDock, subscribeInput: subscribeInput};
}
