// Native input-dock contribution: no composer DOM reads or writes here.
function createStagingDock(host, lifetime, store, composer, actions) {
  var listeners = new Set();
  var registered = false, disposed = false, releaseSlot = null, releaseStore = null;

  function refresh() {
    listeners.forEach(function(notify) { notify(); });
  }

  function sessionMatches(sid) {
    return !disposed && !!sid && sid === store.sessionId() &&
        (typeof host.currentSessionId !== 'function' || sid === host.currentSessionId());
  }

  function readDock(sid) {
    if (!sessionMatches(sid)) return null;
    var pending = store.pending().slice().sort(byCreation);
    var shell = host.shellOf(sid), snapshot = host.readSnapshot(shell);
    var units = snapshot && host.draftProjection(shell, snapshot);
    var scopes = units ? composerDraftScopes(snapshot.draft, function(id) { return store.get(id); }, units) :
        {entries: [], trailingText: ''};
    var used = new Set(scopes.entries.map(function(entry) { return entry.id; }));
    return {shell: shell, snapshot: snapshot, units: units, pending: pending, used: used,
      canInsert: !!units && Number.isSafeInteger(snapshot.draftRev) && !isFrozenPhase(snapshot.phase)};
  }

  function insert(view, ids) {
    if (!view || !view.canInsert || !ids.length) return;
    var snapshot = view.snapshot, shell = view.shell;
    var detect = draftDetectText(String(snapshot.draft || ''), view.units);
    if (detect === null) return;
    var caret;
    try {
      if (shell && typeof shell.caretSpan === 'function') caret = shell.caretSpan();
      else caret = {start: detect.length, end: detect.length};
    } catch (_) { return; }
    if (!caret || !Number.isSafeInteger(caret.start) || !Number.isSafeInteger(caret.end) ||
        caret.start < 0 || caret.start > caret.end || caret.end > detect.length) return;
    var text = ids.map(function(id) { return '!' + id + '!'; }).join(' ') + ' ';
    if (host.insertText(shell, text, {start: caret.start, end: caret.end, draftRev: snapshot.draftRev}))
      scheduleComposerUxScan(composer);
  }

  function preserveCaret(event) { event.preventDefault(); }

  function StagingDockComponent(props) {
    var sid = props && props.session ? props.session.sessionId : store.sessionId();
    var revision = React.useState(0), setRevision = revision[1];
    React.useEffect(function() {
      function notify() { setRevision(function(value) { return value + 1; }); }
      listeners.add(notify);
      // Catch mutations between the first render and effect subscription. The
      // native slot already re-renders when its owner `input` snapshot changes.
      notify();
      return function() { listeners.delete(notify); };
    }, []);

    var view = readDock(sid);
    if (!view || !view.pending.length) return null;

    var pills = view.pending.map(function(item) {
      var id = item.id, used = view.used.has(id), quote = item.anchor && item.anchor.quote;
      function currentItem() { return sessionMatches(sid) && store.get(id) === item && !item.sentAt; }
      return h('span', {key: id, className: 'dshAnnoStagingCapsule' + (used ? ' is-used' : ' is-pending'),
        title: quote || undefined,
        onContextMenu: function(event) {
          if (!currentItem() || typeof actions.openReader !== 'function') return;
          event.preventDefault();
          event.stopPropagation();
          actions.openReader(item, event.currentTarget);
        }},
      h('button', {type: 'button', className: 'dshAnnoStagingInsert',
        disabled: !view.canInsert,
        'aria-label': t('staging.insertAria', {id: id}) +
            (used ? t('staging.insertedSuffix') : ''),
        onMouseDown: preserveCaret,
        onClick: function() {
          var live = readDock(sid);
          if (live && currentItem() && live.pending.indexOf(item) >= 0) insert(live, [id]);
        }}, id),
      h('button', {type: 'button', className: 'dshAnnoStagingDelete',
        'aria-label': t('staging.deleteAria', {id: id}), disabled: !view.canInsert,
        onMouseDown: preserveCaret,
        onClick: function(event) {
          var live = readDock(sid);
          if (live && live.canInsert && currentItem() && live.pending.indexOf(item) >= 0)
            composer.deleteAnno(id, event.currentTarget);
        }}, '×'));
    });
    return h('div', {className: 'dshAnnoStaging', 'data-dsh-annotate': ''}, pills);
  }

  function register() {
    if (disposed || typeof host.registerInputDock !== 'function') return false;
    if (registered) return true;
    try {
      var release = host.registerInputDock({id: 'dsh-annotate.staging', order: 25}, StagingDockComponent);
      if (release === false) return false;
      if (typeof release === 'function') releaseSlot = lifetime.add(release);
      releaseStore = lifetime.add(store.subscribe(refresh));
      registered = true;
      return true;
    } catch (_) { /* The dock slot is optional on older hosts. */
      if (releaseSlot) releaseSlot();
      return false;
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (releaseStore) releaseStore();
    if (releaseSlot) releaseSlot();
    refresh();
    listeners.clear();
  }

  return {register: register, refresh: refresh, dispose: dispose};
}
