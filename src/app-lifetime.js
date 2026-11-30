// Own asynchronous resources. A session generation ends even on a same-id rebind.
function createLifetime() {
  var jobs = new Map();
  var mounted = new Set();
  var scoped = new Set();
  var disposed = false;

  function add(disposer, sessionScoped) {
    if (typeof disposer !== 'function') return function() {};
    var bucket = sessionScoped ? scoped : mounted;
    function release() {
      if (!bucket.delete(release)) return;
      try { disposer(); } catch (_) {}
    }
    bucket.add(release);
    if (disposed) release();
    return release;
  }

  function cancel(key) {
    var cancelJob = jobs.get(key);
    if (!cancelJob) return;
    jobs.delete(key);
    cancelJob();
  }

  function schedule(key, callback, start, stop, onCancel) {
    if (disposed || jobs.has(key)) return;
    function run() {
      if (jobs.get(key) !== cancelJob) return;
      jobs.delete(key);
      callback();
    }
    var id = start(run);
    function cancelJob() {
      stop(id);
      if (onCancel) onCancel();
    }
    jobs.set(key, cancelJob);
    return key;
  }

  function later(callback, delay, key, onCancel) {
    return schedule(key === undefined ? Symbol() : key, callback, function(run) {
      return window.setTimeout(run, delay);
    }, function(id) { window.clearTimeout(id); }, onCancel);
  }

  function frame(key, callback) {
    if (typeof window.requestAnimationFrame !== 'function') return;
    schedule(key, callback, function(run) { return window.requestAnimationFrame(run); },
        function(id) {
          if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(id);
        });
  }

  function listen(target, type, handler, options, sessionScoped) {
    target.addEventListener(type, handler, options);
    return add(function() { target.removeEventListener(type, handler, options); }, sessionScoped);
  }

  function interval(callback, delay) {
    var id = window.setInterval(callback, delay);
    return add(function() { window.clearInterval(id); });
  }

  function observe(target, callback, options) {
    var observer = new MutationObserver(callback);
    add(function() { observer.disconnect(); });
    observer.observe(target, options);
  }

  function resetSession() {
    jobs.forEach(function(_, key) { cancel(key); });
    scoped.forEach(function(release) { release(); });
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    resetSession();
    Array.from(mounted).reverse().forEach(function(release) { release(); });
  }

  return {add: add, listen: listen, interval: interval, observe: observe, later: later,
    frame: frame, cancel: cancel, has: function(key) { return jobs.has(key); },
    resetSession: resetSession, dispose: dispose};
}
