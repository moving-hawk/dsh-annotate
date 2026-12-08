// Shared fixture module table: the installed React and MarkdownText bundles,
// loaded from the package builds the running DSH ships, with no DSH boot.
//
// The Web client's own `create({staticModules})` only carries the packages the
// shell inlines (`@deepseek-ai/cordis`, `zod`, `@deepseek-ai/dsh-client-store`);
// React and the UI packages arrive as lazily registered module bundles. This
// table reproduces that resolution for the fixtures: each `<script src>` bundle
// registers itself through `__ModuleLoader__.load`, and `require()` below
// resolves package-local chunks plus the bare React specifiers.
//
// A few language grammars the installed primitives bundle declares
// (`client.typescript.js`, `client.shellscript.js`, `client.json.js`) are not
// present in the package directory. They are stubbed here: only code fences in
// those three languages lose highlighting, and no fixture asserts on them.
(function () {
  var registry = new Map();
  var loaded = [];
  var bootStops = 0;

  function key(id, chunk) {
    return id + '/' + (chunk || 'client.js');
  }

  // The rolldown helpers the installed primitives package expects from its own
  // runtime chunk (that chunk is not shipped in the package directory): the lazy
  // CommonJS thunk `t`, `__exportAll` and `__toESM`. Faithful to the shipped
  // React runtime chunk so the MarkdownText factory builds unchanged.
  function lazyCommonJs(cb, mod) {
    return function () {
      mod = mod || cb((mod = {exports: {}}).exports, mod);
      return mod.exports;
    };
  }
  function exportAll(all, noSymbols) {
    var target = {};
    for (var name in all) Object.defineProperty(target, name, {get: all[name], enumerable: true});
    if (!noSymbols) Object.defineProperty(target, Symbol.toStringTag, {value: 'Module'});
    return target;
  }
  function toEsmCjs(mod, isNodeMode, target) {
    target = mod != null ? Object.create(Object.getPrototypeOf(mod)) : {};
    if (mod && (typeof mod === 'object' || typeof mod === 'function')) {
      Object.getOwnPropertyNames(mod).forEach(function (name) {
        if (name === '__esModule' || name in target) return;
        Object.defineProperty(target, name,
            {get: function () { return mod[name]; }, enumerable: true});
      });
    }
    if (!isNodeMode && !(mod && mod.__esModule))
      Object.defineProperty(target, 'default', {value: mod, enumerable: true});
    return target;
  }

  function registerStub(id, chunk, exportsOf) {
    registry.set(key(id, chunk), {
      id: id, chunk: chunk, deps: [], factory: function () { return exportsOf(); }
    });
  }

  var RUNTIME_EXPORTS = {n: exportAll, r: toEsmCjs, t: lazyCommonJs};

  window.__fixtureEvidence = window.fixtureEvidence || {};
  window.__ModuleLoader__ = {
    load: function (spec) {
      registry.set(key(spec.id, spec.chunk), spec);
      loaded.push(spec.id + ':' + (spec.chunk || 'client.js'));
      window.__fixturePluginLoad = spec;
      return undefined;
    },
    // The DSH shell calls this once to boot the app. The fixture denies the
    // boot: no profile, session, RPC or credentials are involved.
    create: function () {
      bootStops += 1;
      throw new Error('FixtureStop: DSH app boot denied by the fixture');
    }
  };

  var STORE_ID = '@deepseek-ai/dsh-client-store';
  var storeStub = {
    createSnapshotStore: function () {
      throw new Error('fixture stub: createSnapshotStore is unused by MarkdownText');
    }
  };

  var REACT_ID = '@deepseek-ai/dsh-client-ui-react';
  var PRIMITIVES_ID = '@deepseek-ai/dsh-client-ui-primitives';
  var BARE = {
    'react': key(REACT_ID, 'client.react.js'),
    'react/jsx-runtime': key(REACT_ID, 'client.react-jsx-runtime.js'),
    'react-dom': key(REACT_ID, 'client.react-dom.js'),
    'react-dom/client': key(REACT_ID, 'client.react-dom-client.js'),
    '@deepseek-ai/dsh-client-store': null
  };

  function materialize(name) {
    if (name in BARE) {
      if (BARE[name] === null) return storeStub;
      name = BARE[name];
    }
    var record = registry.get(name);
    if (!record) throw new Error('fixture: no module registered for ' + name);
    if (record.done) return record.exports;
    record.done = true;
    record.exports = record.factory(function require(spec) {
      if (spec.charAt(0) === '.') return materialize(record.id + '/' + spec.slice(2));
      return materialize(spec);
    });
    return record.exports;
  }

  // Chunks the installed package does not ship. Registered before any consumer
  // materializes: the runtime with the real helper semantics, the three
  // grammars with the lazy-thunk shape their `LANGS` array expects.
  registerStub(PRIMITIVES_ID, 'client.rolldown-runtime.js', function () {
    return {n: RUNTIME_EXPORTS.n, r: RUNTIME_EXPORTS.r, t: RUNTIME_EXPORTS.t};
  });
  ['client.typescript.js', 'client.shellscript.js', 'client.json.js'].forEach(function (chunk) {
    registerStub(PRIMITIVES_ID, chunk, function () { return {t: lazyCommonJs}; });
  });

  // This script runs *before* the bundles register themselves, so the table is
  // built by the page once every bundle script has executed. Idempotent.
  window.__materializeFixtureModules = function () {
    if (window.fixtureModules) return window.fixtureModules;
    try {
      window.fixtureModules = {
        'react': materialize('react'),
        'react/jsx-runtime': materialize('react/jsx-runtime'),
        'react-dom': materialize('react-dom'),
        'react-dom/client': materialize('react-dom/client'),
        [PRIMITIVES_ID]: materialize(key(PRIMITIVES_ID)),
        [STORE_ID]: storeStub
      };
      window.fixtureModuleRuntime = {
        loaded: loaded,
        registered: function () { return registry.size; },
        bootStops: function () { return bootStops; },
        has: function (id) { return !!window.fixtureModules[id]; }
      };
    } catch (error) {
      window.fixtureModules = null;
      window.fixtureModuleRuntime = {error: String(error), loaded: loaded, bootStops: function () { return bootStops; }};
      if (window.fixtureEvidence && Array.isArray(window.fixtureEvidence.errors))
        window.fixtureEvidence.errors.push(String(error));
      if (window.console && window.console.error) window.console.error(error);
    }
    return window.fixtureModules;
  };
})();
