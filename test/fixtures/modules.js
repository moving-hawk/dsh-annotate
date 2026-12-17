// Shared fixture module table: the installed React, MarkdownText and theme
// bundles, loaded from the package builds the running DSH ships, with no DSH
// boot.
//
// The Web client's own `create({staticModules})` only carries the packages the
// shell inlines (`@deepseek-ai/cordis`, `zod`, `@deepseek-ai/dsh-client-store`);
// React and the UI packages arrive as lazily registered module bundles. This
// table reproduces that resolution for the fixtures: each `<script src>` bundle
// registers itself through `__ModuleLoader__.load`, and `require()` below
// resolves package-local chunks plus the bare React specifiers.
//
// The bundles install no CSS when their factory runs: each registers
// `meta().stylesheets`, and the shell's renderer installs that text from the
// materialized record. The fixture installs the same text straight from the
// registration instead (see `installModuleStyles`): the theme's tokens and the
// primitives' component/KaTeX styles, without running either factory for them.
(function () {
  var registry = new Map();
  var loaded = [];
  var bootStops = 0;

  function key(id, chunk) {
    return id + '/' + (chunk || 'client.js');
  }

  // Packages whose registration carries document styles. Their factories stay
  // unexecuted for this purpose; the primitives factory still runs later via
  // `__materializeFixtureModules` when the page asks for MarkdownText.
  var STYLE_MODULES = [
    '@deepseek-ai/dsh-client-ui-primitives',
    '@deepseek-ai/dsh-client-ui-theme'
  ];
  var THEME_ID = '@deepseek-ai/dsh-client-ui-theme';
  // Where each package's `plugins/<pkg>/assets/...` reference is served. The
  // fixture server routes exactly the files these bundles name, so a reference
  // outside these packages throws instead of resolving to a path it would 404.
  var ASSET_PREFIX = {
    '@deepseek-ai/dsh-client-ui-primitives': '/official/pkg/primitives/',
    '@deepseek-ai/dsh-client-ui-theme': '/official/pkg/theme/'
  };
  var stylesByModule = {};
  var styleFailures = [];
  var reportedFailures = 0;

  function assetUrl(reference) {
    var parts = String(reference).split('/');
    var owner = parts[0] === 'plugins' ? parts[1] + '/' + parts[2] : '';
    if (!ASSET_PREFIX[owner] || parts.length < 5 || parts[3] !== 'assets')
      throw new Error('fixture: asset outside the served whitelist: ' + reference);
    for (var index = 0; index < parts.length; index += 1) {
      if (parts[index] === '' || parts[index] === '.' || parts[index] === '..')
        throw new Error('fixture: malformed asset reference: ' + reference);
    }
    return ASSET_PREFIX[owner] + parts.slice(3).join('/');
  }

  function publishStyleEvidence(plugin) {
    window.__fixtureStyles = {
      installed: stylesByModule,
      failed: styleFailures.slice()
    };
    if (plugin === THEME_ID) {
      window.__fixtureTheme = {
        plugin: plugin,
        installed: stylesByModule[plugin].slice(),
        failed: styleFailures.filter(function (failure) {
          return failure.indexOf(plugin + ' ') === 0;
        })
      };
    }
    var evidence = window.__fixtureEvidence;
    if (evidence && Array.isArray(evidence.errors)) {
      while (reportedFailures < styleFailures.length)
        evidence.errors.push(styleFailures[reportedFailures++]);
    }
  }

  // Mirrors the renderer's DocumentStyles: one `data-plugin`/`data-path` style
  // element per registered stylesheet, appended to <head> in registration
  // order. `text` receives the module system's asset context; the fixture's
  // resolver is the served-asset whitelist above rather than a path join. A
  // stylesheet whose producer throws loses only itself.
  function installModuleStyles(spec) {
    var stylesheets = {};
    var installed = [];
    stylesByModule[spec.id] = installed;
    try {
      stylesheets = spec.meta().stylesheets || {};
    } catch (error) {
      styleFailures.push(spec.id + ' meta: ' + String(error));
      if (window.console && window.console.error) window.console.error(error);
    }
    Object.keys(stylesheets).forEach(function (path) {
      try {
        var element = document.createElement('style');
        element.setAttribute('data-plugin', spec.id);
        element.setAttribute('data-path', path);
        element.textContent = stylesheets[path].text({asset: assetUrl});
        document.head.appendChild(element);
        installed.push(path);
      } catch (error) {
        styleFailures.push(spec.id + ' ' + path + ': ' + String(error));
        if (window.console && window.console.error) window.console.error(error);
      }
    });
    publishStyleEvidence(spec.id);
  }

  window.__fixtureEvidence = window.fixtureEvidence || {};
  window.__ModuleLoader__ = {
    load: function (spec) {
      registry.set(key(spec.id, spec.chunk), spec);
      loaded.push(spec.id + ':' + (spec.chunk || 'client.js'));
      // Whitelist: only the packages above supply document styles, and only
      // from their registration — no factory runs to produce them.
      if (!spec.chunk && STYLE_MODULES.indexOf(spec.id) >= 0) installModuleStyles(spec);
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
        [PRIMITIVES_ID + '/client']: materialize(key(PRIMITIVES_ID)),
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
