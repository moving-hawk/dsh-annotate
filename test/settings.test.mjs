import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';

const i18nSource = readFileSync(new URL('../src/i18n.js', import.meta.url), 'utf8');
const coreSource = readFileSync(new URL('../src/core.js', import.meta.url), 'utf8');
const hostSource = readFileSync(new URL('../src/app-host.js', import.meta.url), 'utf8');
const lifetimeSource = readFileSync(new URL('../src/app-lifetime.js', import.meta.url), 'utf8');
const overlaysSource = readFileSync(new URL('../src/app-overlays.js', import.meta.url), 'utf8');
const pickerSource = readFileSync(new URL('../src/app-picker.js', import.meta.url), 'utf8');
const selectionSource = readFileSync(new URL('../src/selection.js', import.meta.url), 'utf8');
const readerSource = readFileSync(new URL('../src/reader.js', import.meta.url), 'utf8');
const outlineSource = readFileSync(new URL('../src/app-outline.js', import.meta.url), 'utf8');
const settingsSource = readFileSync(new URL('../src/app-settings.js', import.meta.url), 'utf8');

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
    clear() { map.clear(); }
  };
}

function matchSingleSelector(el, selector) {
  let rest = selector.trim();
  if (!rest) return false;
  const tagMatch = /^[a-zA-Z0-9-]+/.exec(rest);
  if (tagMatch) {
    if (el.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest.length > 0) {
    if (rest[0] === '.') {
      const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m) return false;
      if (!el.className.split(/\s+/).includes(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '[') {
      const m = /^\[([^=\]]+)(?:="([^"]*)")?\]/.exec(rest);
      if (!m) return false;
      if (!el.hasAttribute(m[1])) return false;
      if (m[2] !== undefined && el.getAttribute(m[1]) !== m[2]) return false;
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

function createFakeElement(tag, attrs = {}) {
  const el = {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    className: '',
    attributes: new Map(),
    style: {},
    children: [],
    childNodes: [],
    listeners: new Map(),
    parentNode: null,
    parentElement: null,
    isConnected: true,
    hidden: false,
    scrollTop: 0,
    clientHeight: 160,
    scrollHeight: 400,
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
      if (name === 'class') this.className = String(value);
    },
    getAttribute(name) {
      if (name === 'class') return this.className || null;
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    },
    hasAttribute(name) { return this.attributes.has(name); },
    removeAttribute(name) { this.attributes.delete(name); },
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      child.parentElement = this;
      this.children.push(child);
      this.childNodes.push(child);
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      const cidx = this.childNodes.indexOf(child);
      if (cidx >= 0) this.childNodes.splice(cidx, 1);
      child.parentNode = null;
      child.parentElement = null;
      return child;
    },
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    },
    dispatch(type, data = {}) {
      const event = {target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...data};
      for (const fn of [...(this.listeners.get(type) || [])]) fn(event);
    },
    contains(target) {
      for (let cur = target; cur; cur = cur.parentNode) if (cur === this) return true;
      return false;
    },
    matches(selector) {
      return selector.split(',').some(part => matchSingleSelector(this, part));
    },
    closest(selector) {
      for (let cur = this; cur; cur = cur.parentNode) {
        if (cur.nodeType === 1 && cur.matches(selector)) return cur;
      }
      return null;
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = node => {
        for (const child of node.children) {
          if (child.nodeType === 1) {
            if (child.matches(selector)) out.push(child);
            walk(child);
          }
        }
      };
      walk(this);
      return out;
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    getBoundingClientRect() {
      const width = parseFloat(this.style.width) || 240;
      const height = parseFloat(this.style.maxHeight) || 120;
      const left = parseFloat(this.style.left) || 100;
      const top = parseFloat(this.style.top) || 100;
      return {left, top, width, height, right: left + width, bottom: top + height};
    },
    get firstChild() { return this.children[0] || null; },
    get textContent() {
      if (this._text !== undefined) return this._text;
      return this.children.map(c => c.textContent).join('');
    },
    set textContent(val) {
      this.children = [];
      this.childNodes = [];
      this._text = String(val == null ? '' : val);
    }
  };
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') el.textContent = v;
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v);
  }
  return el;
}

function createFakeDocument() {
  return {
    head: createFakeElement('head'),
    body: createFakeElement('body'),
    documentElement: createFakeElement('html'),
    createElement(tag) { return createFakeElement(tag); },
    createTextNode(text) { return {nodeType: 3, nodeValue: String(text), textContent: String(text)}; },
    createRange() {
      return {
        setStart() {}, setEnd() {}, setStartBefore() {}, setEndAfter() {},
        getBoundingClientRect() { return {top: 100, height: 20, left: 100, width: 100, right: 200, bottom: 120}; }
      };
    },
    querySelector(sel) { return this.body.querySelector(sel); },
    querySelectorAll(sel) { return this.body.querySelectorAll(sel); },
    getElementById(id) { return this.head.querySelector(`[id="${id}"]`) || this.body.querySelector(`[id="${id}"]`); },
    addEventListener() {},
    removeEventListener() {}
  };
}

function createMiniReact() {
  let states = [];
  let stateIndex = 0;
  let effects = [];
  let cleanups = [];

  const React = {
    Fragment: Symbol('fragment'),
    createElement(type, props, ...children) {
      const flat = [];
      const push = item => {
        if (Array.isArray(item)) item.forEach(push);
        else if (item !== null && item !== undefined && item !== false && item !== true) flat.push(item);
      };
      children.forEach(push);
      return {type, props: props || {}, children: flat};
    },
    useState(initial) {
      const idx = stateIndex++;
      if (states.length <= idx) states[idx] = typeof initial === 'function' ? initial() : initial;
      const setState = next => {
        states[idx] = typeof next === 'function' ? next(states[idx]) : next;
      };
      return [states[idx], setState];
    },
    useEffect(fn) {
      effects.push(fn);
    },
    useLayoutEffect(fn) {
      effects.push(fn);
    }
  };

  function mount(Component) {
    states = [];
    cleanups = [];
    stateIndex = 0;
    effects = [];
    const first = Component();
    for (const fn of effects) {
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    }
    return {
      tree: first,
      rerender() {
        stateIndex = 0;
        effects = [];
        return Component();
      },
      unmount() {
        for (const fn of cleanups) fn();
        cleanups = [];
      }
    };
  }

  return {React, h: React.createElement, mount};
}

function findVNode(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  for (const child of node.children || []) {
    const found = findVNode(child, predicate);
    if (found) return found;
  }
  return null;
}

function findAllVNodes(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children || []) findAllVNodes(child, predicate, out);
  return out;
}

test('plugin settings: normalize, clamp, corrupt JSON fallback, legacy sync, and subscribe', () => {
  const storage = memoryStorage();
  const api = new Function(
      'localStorage',
      i18nSource + '\n' + coreSource +
      '\nreturn {PLUGIN_SETTINGS_KEY, PLUGIN_SETTINGS_SPEC, PLUGIN_SETTINGS_DEFAULTS, HOVER_CONTEXT_LIMIT_KEY,' +
      ' normalizePluginSettings, readPluginSettings, getPluginSetting, updatePluginSettings,' +
      ' resetPluginSettings, subscribePluginSettings, readHoverContextLimit, writeHoverContextLimit};')(storage);

  assert.equal(api.PLUGIN_SETTINGS_KEY, 'dsh-annotate/v1/settings');
  assert.deepEqual(api.readPluginSettings(storage), {
    hoverDelayMs: 350,
    hoverContextLimit: 180,
    enableFormulaHover: true,
    outlineCollapseThreshold: 12,
    enableOutlineHover: true,
    outlineResponseLimit: 120,
    pickerFormulaLimit: 20,
    readerMaxWidth: 640,
    readerMaxHeightVh: 30
  });

  // Clamping & type validation
  const normalized = api.normalizePluginSettings({
    hoverDelayMs: -50,
    hoverContextLimit: 9999,
    enableFormulaHover: 'nope',
    outlineCollapseThreshold: 0,
    enableOutlineHover: false,
    outlineResponseLimit: 999,
    pickerFormulaLimit: 2,
    readerMaxWidth: 200,
    readerMaxHeightVh: 95
  });
  assert.deepEqual(normalized, {
    hoverDelayMs: 0,
    hoverContextLimit: 600,
    enableFormulaHover: true,
    outlineCollapseThreshold: 1,
    enableOutlineHover: false,
    outlineResponseLimit: 400,
    pickerFormulaLimit: 5,
    readerMaxWidth: 360,
    readerMaxHeightVh: 70
  });

  // Corrupted JSON falls back cleanly to defaults
  storage.setItem(api.PLUGIN_SETTINGS_KEY, '{broken json');
  assert.deepEqual(api.readPluginSettings(storage), api.PLUGIN_SETTINGS_DEFAULTS);

  // Legacy hover-context-limit key compatibility when unified settings absent
  const legacyStorage = memoryStorage({[api.HOVER_CONTEXT_LIMIT_KEY]: '360'});
  assert.equal(api.readPluginSettings(legacyStorage).hoverContextLimit, 360);
  assert.equal(api.readHoverContextLimit(legacyStorage), 360);

  // Bidirectional sync + subscriber notification
  const events = [];
  const unsub = api.subscribePluginSettings(next => events.push(next));

  const updated = api.updatePluginSettings({hoverDelayMs: 120, hoverContextLimit: 240}, storage);
  assert.equal(updated.hoverDelayMs, 120);
  assert.equal(updated.hoverContextLimit, 240);
  assert.equal(storage.getItem(api.HOVER_CONTEXT_LIMIT_KEY), '240');
  assert.equal(api.readHoverContextLimit(storage), 240);
  assert.equal(events.length, 1);
  assert.equal(events[0].hoverContextLimit, 240);

  // writeHoverContextLimit syncs unified settings and notifies subscribers
  assert.equal(api.writeHoverContextLimit(80, storage), 80);
  assert.equal(api.getPluginSetting('hoverContextLimit', storage), 80);
  assert.equal(api.getPluginSetting('hoverDelayMs', storage), 120);
  assert.equal(events.length, 2);
  assert.equal(events[1].hoverContextLimit, 80);

  // resetPluginSettings restores all defaults and syncs legacy key
  const reset = api.resetPluginSettings(storage);
  assert.deepEqual(reset, api.PLUGIN_SETTINGS_DEFAULTS);
  assert.equal(storage.getItem(api.HOVER_CONTEXT_LIMIT_KEY), '180');
  assert.equal(events.length, 3);

  unsub();
  api.updatePluginSettings({hoverDelayMs: 500}, storage);
  assert.equal(events.length, 3);
});

test('overlays: enableFormulaHover, enableOutlineHover, and hoverDelayMs take effect live', () => {
  const storage = memoryStorage();
  const doc = createFakeDocument();
  const win = {innerWidth: 1200, innerHeight: 800};
  const timers = new Map();
  const lifetime = {
    later(callback, delay, key) { timers.set(key, {callback, delay}); return key; },
    cancel(key) { timers.delete(key); },
    listen() { return () => {}; },
    frame(_key, callback) { callback(); },
    add(disposer) { return disposer; },
    has(key) { return timers.has(key); },
    observe() {}, interval() {}, dispose() {}
  };
  const api = new Function(
      'document', 'window', 'localStorage', 'markdownMount', 'markdownUnmount',
      i18nSource + '\n' + coreSource + overlaysSource +
      '\nreturn {createAnnotationOverlays, updatePluginSettings};')(
      doc, win, storage, () => false, () => {});

  const overlays = api.createAnnotationOverlays(
      {queryAll: () => [], composerSeat: () => null, inSession: () => true, isComposerTarget: () => true},
      lifetime,
      {get: () => null},
      {
        getFormula: () => ({id: 'F1-1', turn: 1, index: 1, tex: 'E=mc^2', lead: '质能方程'}),
        hideBar() {}, addAnnotation() {}, decorateAll() {}, deleteAnno() {}, onPickChanged() {}
      });

  const capsule = createFakeElement('span', {'data-dsh-anno-formula-ref': 'F1-1', text: 'F1-1'});
  doc.body.appendChild(capsule);

  // Disable formula hover
  api.updatePluginSettings({enableFormulaHover: false});
  overlays.onMouseOver({target: capsule});
  assert.equal(timers.has('formulaTipShow'), false);
  assert.equal(doc.body.querySelector('.dshAnnoTip'), null);

  // Custom delay
  api.updatePluginSettings({enableFormulaHover: true, hoverDelayMs: 150});
  overlays.onMouseOver({target: capsule});
  assert.equal(timers.get('formulaTipShow').delay, 150);
  timers.delete('formulaTipShow');

  // 0ms delay shows immediately without timer
  api.updatePluginSettings({hoverDelayMs: 0});
  overlays.onMouseOver({target: capsule});
  assert.equal(timers.has('formulaTipShow'), false);
  assert.ok(doc.body.querySelector('.dshAnnoTip.is-formula'));
  overlays.hideTip();

  // Disable outline hover
  const pill = createFakeElement('button', {text: '1-1'});
  doc.body.appendChild(pill);
  api.updatePluginSettings({enableOutlineHover: false, hoverDelayMs: 200});
  assert.equal(overlays.scheduleItemTip({id: '1-1', anchor: {quote: 'hello'}}, pill), false);
  assert.equal(timers.has('outlineTipShow'), false);

  api.updatePluginSettings({enableOutlineHover: true, hoverDelayMs: 200});
  assert.equal(overlays.scheduleItemTip({id: '1-1', anchor: {quote: 'hello'}}, pill), true);
  assert.equal(timers.get('outlineTipShow').delay, 200);
});

test('picker: pickerFormulaLimit dynamically caps formula candidates', () => {
  const storage = memoryStorage();
  const api = new Function(
      'localStorage',
      i18nSource + '\n' + coreSource + pickerSource +
      '\nreturn {filterPickerCandidates, updatePluginSettings};')(storage);

  const formulas = Array.from({length: 12}, (_, i) => ({
    id: `F1-${i + 1}`,
    turn: 1,
    index: i + 1,
    tex: `x_${i + 1}`,
    lead: `formula ${i + 1}`
  }));

  api.updatePluginSettings({pickerFormulaLimit: 5});
  const five = api.filterPickerCandidates([], 'f', {formulas});
  assert.equal(five.length, 5);
  assert.equal(five[0].id, 'F1-8');
  assert.equal(five[4].id, 'F1-12');

  api.updatePluginSettings({pickerFormulaLimit: 30});
  const allTwelve = api.filterPickerCandidates([], 'f', {formulas});
  assert.equal(allTwelve.length, 12);
});

test('reader: readerMaxWidth and readerMaxHeightVh dynamically size the card', () => {
  const storage = memoryStorage();
  const doc = createFakeDocument();
  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }
  const win = {
    innerWidth: 1400,
    innerHeight: 1000,
    MutationObserver: FakeMutationObserver,
    localStorage: storage,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(cb) { cb(); return 1; },
    cancelAnimationFrame() {},
    CSS: {highlights: new Map()},
    Highlight: class {}
  };
  const {React} = createMiniReact();
  const fakeRequire = name => {
    if (name === '@deepseek-ai/dsh-client-ui-primitives/client') {
      return {MarkdownText: props => React.createElement('p', null, props.text)};
    }
    if (name === 'react-dom/client') {
      return {
        createRoot(body) {
          return {
            render() { body.textContent = 'Hello markdown body'; },
            unmount() { body.textContent = ''; }
          };
        }
      };
    }
    throw new Error('Unexpected module: ' + name);
  };
  const api = new Function(
      'document', 'window', 'localStorage', 'React', 'require',
      i18nSource + '\n' + coreSource + selectionSource + readerSource +
      '\nreturn {createAnnotationReader, updatePluginSettings};')(
      doc, win, storage, React, fakeRequire);

  const reader = api.createAnnotationReader({
    document: doc,
    window: win,
    React,
    require: fakeRequire,
    readSource: () => [{key: 'm1', blocks: [{kind: 'text', text: 'Hello markdown body'}]}]
  });

  const item = {id: '1-1', anchor: {messageKey: 'm1', quote: 'Hello', exact: 'Hello'}};
  const trigger = createFakeElement('button');
  doc.body.appendChild(trigger);

  api.updatePluginSettings({readerMaxWidth: 480, readerMaxHeightVh: 50});
  reader.toggle(item, trigger);
  let card = doc.body.querySelector('.dshAnnoReader');
  assert.equal(card.style.width, '480px');
  assert.equal(card.style.maxHeight, '500px');
  reader.hide();

  api.updatePluginSettings({readerMaxWidth: 820, readerMaxHeightVh: 25});
  reader.toggle(item, trigger);
  card = doc.body.querySelector('.dshAnnoReader');
  assert.equal(card.style.width, '820px');
  assert.equal(card.style.maxHeight, '250px');
  reader.hide();
});

test('outline: outlineResponseLimit and outlineCollapseThreshold respond to live settings', () => {
  const storage = memoryStorage();
  const doc = createFakeDocument();
  const win = {innerWidth: 1200, innerHeight: 800, addEventListener() {}, removeEventListener() {}};
  const api = new Function(
      'document', 'window', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame',
      i18nSource + '\n' + coreSource + lifetimeSource + outlineSource +
      '\nreturn {outlineResponseText, createOutlineRail, createLifetime, updatePluginSettings};')(
      doc, win, storage, fn => { fn(); return 1; }, () => {});

  const block = createFakeElement('div');
  block.appendChild(doc.createTextNode('A'.repeat(250)));

  api.updatePluginSettings({outlineResponseLimit: 50});
  const shortText = api.outlineResponseText(block);
  assert.equal(shortText.length, 50);
  assert.ok(shortText.endsWith('…'));

  api.updatePluginSettings({outlineResponseLimit: 200});
  const longText = api.outlineResponseText(block);
  assert.equal(longText.length, 200);
  assert.ok(longText.endsWith('…'));

  // Build minimal session DOM with 1 turn and 4 annotations to verify collapse threshold live refresh
  const sessionRoot = createFakeElement('div', {'data-conversation-session': 's1'});
  const scroller = createFakeElement('div', {'data-conversation-scroll': '1'});
  const row = createFakeElement('div', {
    'data-chat-flow-kind': 'assistant',
    'data-chat-node-key': 'm1',
    'data-chat-turn': '1'
  });
  row.appendChild(doc.createTextNode('Turn 1 reply'));
  scroller.appendChild(row);
  sessionRoot.appendChild(scroller);
  doc.body.appendChild(sessionRoot);

  const items = Array.from({length: 4}, (_, i) => ({
    id: `1-${i + 1}`,
    turn: 1,
    c: i + 1,
    type: 'question',
    anchor: {messageKey: 'm1', sourceTurn: 1, quote: `q${i + 1}`}
  }));
  const store = {
    sessionId: () => 's1',
    list: () => items,
    subscribe: () => () => {}
  };
  const host = {
    currentSessionRoot: () => sessionRoot,
    scrollContainer: () => scroller,
    composerSeat: () => null,
    turnOutline: () => null,
    subscribeTurnOutline: () => () => {},
    chatSnapshot: () => null
  };
  const lifetime = api.createLifetime();
  const rail = api.createOutlineRail(host, lifetime, store, {});
  api.updatePluginSettings({outlineCollapseThreshold: 12});
  rail.start();
  const tick1 = doc.body.querySelector('[data-dsh-anno-outline-tick="1"]');
  assert.ok(tick1);
  tick1.dispatch('mouseenter');
  assert.equal(doc.body.querySelectorAll('.dshAnnoOutlineItem').length, 4);
  assert.equal(doc.body.querySelector('[data-dsh-anno-outline-disclosure]'), null);

  // Lower threshold to 3 -> subscriber triggers automatic refresh & collapses 4 items
  api.updatePluginSettings({outlineCollapseThreshold: 3});
  assert.ok(doc.body.querySelector('[data-dsh-anno-outline-disclosure]'));

  rail.dispose();
});

test('plugin settings page: slot registration, graceful fallback, and interactive UI controls', () => {
  const storage = memoryStorage();
  const {React, h, mount} = createMiniReact();
  const registered = [];
  const effects = [];

  const api = new Function(
      'localStorage', 'React', 'h', 'window', 'document',
      i18nSource + '\n' + coreSource + lifetimeSource + hostSource + settingsSource +
      '\nreturn {createAnnotationHost, createLifetime, registerAnnotationSettings,' +
      ' readPluginSettings, writeHoverContextLimit, PLUGIN_SETTINGS_DEFAULTS, HOVER_CONTEXT_LIMIT_KEY};')(
      storage, React, h, {}, createFakeDocument());

  // 1. Safe fallback when ctx.slots is missing
  const bareHost = api.createAnnotationHost({effect() {}}, {sessionId: 's1'}, api.createLifetime());
  assert.equal(api.registerAnnotationSettings(bareHost), false);

  // 2. Registers into plugins.bundle.config keyed by the bundle package name
  const ctx = {
    effect(fn, label) {
      effects.push(label);
      return fn();
    },
    slots: {
      inject(slot, fn) { return fn(); },
      register(meta, component) {
        registered.push({meta, component});
        return () => {};
      }
    }
  };
  const host = api.createAnnotationHost(ctx, {sessionId: 's1'}, api.createLifetime());
  assert.equal(api.registerAnnotationSettings(host), true);
  assert.equal(registered.length, 1);
  assert.deepEqual(registered[0].meta, {name: 'plugins.bundle.config', key: '@moving-hawk/dsh-annotate'});
  assert.equal(effects[0], 'dsh-annotate: plugin settings page');

  // 3. Render & interact with the settings component
  const mounted = mount(registered[0].component);
  let tree = mounted.tree;
  assert.equal(tree.props['data-dsh-anno-settings'], '1');
  const groups = findAllVNodes(tree, n => n.type === 'section' && n.props.className === 'dshAnnoSettingsGroup');
  assert.equal(groups.length, 3);
  const controls = findAllVNodes(tree, n => n.props && n.props['data-dsh-anno-setting']);
  assert.equal(controls.length, 9);

  // Toggle boolean switch (enableFormulaHover)
  const formulaSwitch = findVNode(tree, n => n.props['data-dsh-anno-setting'] === 'enableFormulaHover');
  assert.equal(formulaSwitch.props.role, 'switch');
  assert.equal(formulaSwitch.props['aria-checked'], 'true');
  formulaSwitch.props.onClick();
  tree = mounted.rerender();
  assert.equal(api.readPluginSettings(storage).enableFormulaHover, false);
  assert.equal(
      findVNode(tree, n => n.props['data-dsh-anno-setting'] === 'enableFormulaHover').props['aria-checked'],
      'false');

  // Edit numeric input & clamp on Enter (hoverDelayMs -> 2500 clamps to 1500)
  const delayInput = findVNode(tree, n => n.props['data-dsh-anno-setting'] === 'hoverDelayMs');
  delayInput.props.onChange({target: {value: '2500'}});
  delayInput.props.onKeyDown({key: 'Enter', target: {value: '2500'}});
  tree = mounted.rerender();
  assert.equal(api.readPluginSettings(storage).hoverDelayMs, 1500);
  assert.equal(
      findVNode(tree, n => n.props['data-dsh-anno-setting'] === 'hoverDelayMs').props.value,
      '1500');

  // Click hoverContextLimit preset (360) -> updates both unified and legacy storage
  const preset360 = findVNode(tree, n => n.props['data-dsh-anno-setting-preset'] === 'hoverContextLimit:360');
  preset360.props.onClick();
  tree = mounted.rerender();
  assert.equal(api.readPluginSettings(storage).hoverContextLimit, 360);
  assert.equal(storage.getItem(api.HOVER_CONTEXT_LIMIT_KEY), '360');
  assert.equal(
      findVNode(tree, n => n.props['data-dsh-anno-setting-preset'] === 'hoverContextLimit:360').props['aria-pressed'],
      'true');

  // External writeHoverContextLimit syncs UI via subscribePluginSettings
  api.writeHoverContextLimit(80, storage);
  tree = mounted.rerender();
  assert.equal(
      findVNode(tree, n => n.props['data-dsh-anno-setting'] === 'hoverContextLimit').props.value,
      '80');

  // Click reset button -> restores all defaults
  const resetBtn = findVNode(tree, n => n.props['data-dsh-anno-settings-reset'] === '1');
  resetBtn.props.onClick();
  tree = mounted.rerender();
  assert.deepEqual(api.readPluginSettings(storage), api.PLUGIN_SETTINGS_DEFAULTS);
  assert.equal(
      findVNode(tree, n => n.props['data-dsh-anno-setting'] === 'hoverDelayMs').props.value,
      '350');

  mounted.unmount();
});
