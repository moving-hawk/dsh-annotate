import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';

// The plugin's browser fragments are classic scripts concatenated by
// scripts/build.mjs; each harness below therefore evaluates the same fragments in
// one function scope, exactly like the bundle. i18n.js always comes first.
const readSource = name => readFileSync(new URL(`../src/${name}.js`, import.meta.url), 'utf8');
const i18nSource = readSource('i18n');

function bundle(...names) {
  return [i18nSource, ...names.map(readSource)].join('\n');
}

// A parameter that is `undefined` still answers `typeof x === 'undefined'`, so
// these slots model both a browser and a bare Node process.
function sandbox(body, args = {}) {
  const params = ['document', 'window', 'navigator', 'MutationObserver', 'localStorage', 'React', 'h'];
  const factory = new Function(...params, body);
  return factory(
      args.document, args.window, args.navigator, args.MutationObserver,
      args.localStorage, args.React, args.h);
}

function localeApi(args = {}) {
  return sandbox(bundle() + `
    return {I18N_DICTS, getLocale, setLocale, subscribeLocale, t, bindHostLocale,
      normalizeLocale, detectLocale};`, args);
}

function fakeElement(attributes = {}) {
  const map = new Map(Object.entries(attributes));
  return {
    nodeType: 1,
    lang: attributes.lang || '',
    children: [],
    getAttribute(name) { return map.has(name) ? map.get(name) : null; },
    setAttribute(name, value) {
      map.set(name, value);
      // Real DOM attributes reflect onto same-named properties; `lang` is the
      // one this module reads.
      if (name === 'lang') this.lang = value;
    },
    removeAttribute(name) { map.delete(name); },
    addEventListener() {},
    removeEventListener() {},
    appendChild(child) { this.children.push(child); return child; },
    querySelector() { return null; },
    querySelectorAll() { return []; }
  };
}

// One fake browser: `window.document === document` is what i18n requires before
// it trusts the navigator language list.
function fakeBrowser({lang = '', languages = []} = {}) {
  const documentElement = fakeElement(lang ? {lang} : {});
  const document = {
    documentElement,
    body: fakeElement(),
    head: fakeElement(),
    createElement(tag) { return fakeElement({tag}); },
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; }
  };
  const window = {document};
  const navigator = languages.length ? {languages, language: languages[0]} : {language: ''};
  return {document, window, navigator, documentElement};
}

function fakeLifetime() {
  const disposers = [];
  return {
    disposers,
    add(disposer) {
      if (typeof disposer === 'function') disposers.push(disposer);
      return disposer;
    },
    listen(target, type, handler) {
      return this.add(() => {
        if (target && typeof target.removeEventListener === 'function')
          target.removeEventListener(type, handler);
      });
    }
  };
}

// ---------------------------------------------------------------------------
// Dictionaries
// ---------------------------------------------------------------------------
test('i18n dictionaries: zh and en carry the same keys, placeholders and no blanks', () => {
  const {I18N_DICTS} = localeApi();
  const zh = Object.keys(I18N_DICTS.zh).sort();
  const en = Object.keys(I18N_DICTS.en).sort();
  assert.deepEqual(zh, en, 'both dictionaries must expose the same key set');
  assert.ok(zh.length > 100, `the dictionary covers the plugin UI (${zh.length} keys)`);

  const placeholders = value => [...String(value).matchAll(/\{([A-Za-z0-9_]+)\}/g)]
      .map(match => match[1]).sort();

  for (const key of zh) {
    const zhText = I18N_DICTS.zh[key];
    const enText = I18N_DICTS.en[key];
    assert.equal(typeof zhText, 'string', `${key} must be a string`);
    assert.equal(typeof enText, 'string', `${key} must be a string`);
    assert.notEqual(zhText.trim(), '', `${key} has no Chinese text`);
    assert.notEqual(enText.trim(), '', `${key} has no English text`);
    assert.deepEqual(placeholders(zhText), placeholders(enText),
        `${key} keeps the same {placeholders} in both languages`);
  }
});

test('i18n dictionaries: protocol tokens are never translated', () => {
  const {I18N_DICTS} = localeApi();
  for (const [locale, dict] of Object.entries(I18N_DICTS)) {
    for (const [key, text] of Object.entries(dict)) {
      // Copy may mention tokens (they are literal references); it must never
      // wrap them in translation. A translated marker would break codecs.
      assert.doesNotMatch(text, /历史批注|Historical annotations/i,
          `${locale}/${key} must not translate the history marker`);
    }
  }
  // The hint keeps every reference shape byte-identical in both languages.
  for (const locale of ['zh', 'en']) {
    const hint = I18N_DICTS[locale]['history.hint'];
    for (const token of ['!2-1!', '!all!', '!2-*!', '!2-[1-3]!', '!N1-1!'])
      assert.ok(hint.includes(token), `${locale} hint keeps ${token}`);
  }
});

// ---------------------------------------------------------------------------
// Detection, normalization and switching
// ---------------------------------------------------------------------------
test('i18n detection: a bare Node process defaults to Chinese', () => {
  const {getLocale, detectLocale} = localeApi();
  assert.equal(detectLocale(), 'zh');
  assert.equal(getLocale(), 'zh');
});

test('i18n detection: <html lang> wins over the browser language list', () => {
  const browser = fakeBrowser({lang: 'en-US', languages: ['zh-CN']});
  const {getLocale} = localeApi(browser);
  assert.equal(getLocale(), 'en');
});

test('i18n detection: the browser language list is the last resort', () => {
  assert.equal(localeApi(fakeBrowser({languages: ['zh-TW']})).getLocale(), 'zh');
  assert.equal(localeApi(fakeBrowser({languages: ['ja-JP']})).getLocale(), 'en');
  assert.equal(localeApi(fakeBrowser({languages: ['fr']})).getLocale(), 'en');
  assert.equal(localeApi(fakeBrowser({languages: ['en-GB']})).getLocale(), 'en');
});

test('i18n detection: an injected document without a window is not a browser', () => {
  const browser = fakeBrowser({languages: ['en-US']});
  // The harness passes a document but no coherent window: Node's own
  // navigator.language must not leak into the plugin UI.
  const {getLocale} = localeApi({document: browser.document});
  assert.equal(getLocale(), 'zh');
});

test('i18n normalizeLocale: Chinese keeps every region, everything else is English', () => {
  const {normalizeLocale} = localeApi();
  for (const tag of ['zh', 'zh-CN', 'zh-TW', 'zh-Hans', 'ZH-cn', 'zh_Hant'])
    assert.equal(normalizeLocale(tag), 'zh', `${tag} is Chinese`);
  for (const tag of ['en', 'en-US', 'ja', 'de-AT', 'pt-BR'])
    assert.equal(normalizeLocale(tag), 'en', `${tag} reads as English`);
  assert.equal(normalizeLocale(''), '');
  assert.equal(normalizeLocale(null), '');
});

test('i18n host service: ctx.locale snapshot outranks <html lang> and switches live', () => {
  const browser = fakeBrowser({lang: 'zh-CN'});
  const handlers = new Set();
  let active = 'en';
  const ctx = {
    locale: {getSnapshot() { return {active}; }},
    on(event, handler) {
      assert.equal(event, 'locale/change');
      handlers.add(handler);
      return () => handlers.delete(handler);
    }
  };
  const api = localeApi(browser);
  const lifetime = fakeLifetime();
  let notified = 0;
  api.subscribeLocale(() => { notified += 1; });
  const release = api.bindHostLocale(ctx, lifetime);

  assert.equal(api.getLocale(), 'en', 'the host locale wins over <html lang>');
  active = 'zh';
  for (const handler of handlers) handler({active});
  assert.equal(api.getLocale(), 'zh');
  assert.equal(notified, 1);

  // The binding is fully releasable: after dispose nothing reacts anymore.
  release();
  assert.deepEqual(handlers.size, 0);
  active = 'en';
  assert.equal(api.getLocale(), 'zh', 'released listeners no longer switch the locale');
});

test('i18n host service: a snapshot published after binding is honored', () => {
  const browser = fakeBrowser({lang: 'zh-CN'});
  const api = localeApi(browser);
  const ctx = {};
  const release = api.bindHostLocale(ctx, fakeLifetime());
  assert.equal(api.getLocale(), 'zh');

  // The client locale plugin may load after this module; the reader is a live
  // function, so the next read already sees the host selection.
  ctx.locale = {getSnapshot() { return {active: 'en'}; }};
  assert.equal(api.getLocale(), 'en', 'a late snapshot is read live');
  release();
  assert.equal(api.getLocale(), 'zh', 'releasing drops the host reader');
});

test('i18n host service: a release runs its disposers exactly once', () => {
  const browser = fakeBrowser({lang: 'zh-CN'});
  const api = localeApi(browser);
  let unsubscribed = 0;
  const ctx = {
    locale: {getSnapshot() { return {active: 'zh'}; }},
    on() {
      // A host unsubscribe that is not idempotent: a second call must not reach it.
      return () => { unsubscribed += 1; };
    }
  };
  const release = api.bindHostLocale(ctx, fakeLifetime());
  assert.equal(api.getLocale(), 'zh');
  release();
  assert.doesNotThrow(() => release());
  assert.equal(unsubscribed, 1, 'the second release must not unsubscribe again');
  assert.equal(api.getLocale(), 'zh', 'releasing drops the host reader');
});

test('i18n <html lang>: a MutationObserver on the lang attribute is the fallback', () => {
  const browser = fakeBrowser({lang: 'zh-CN'});
  let observed = null;
  let callback = null;
  class Observer {
    constructor(fn) { callback = fn; }
    observe(target, options) { observed = {target, options}; }
    disconnect() { observed = null; }
  }
  const api = localeApi({...browser, MutationObserver: Observer});
  const lifetime = fakeLifetime();
  let notified = 0;
  api.subscribeLocale(() => { notified += 1; });
  api.bindHostLocale({effect() {}}, lifetime);

  assert.equal(api.getLocale(), 'zh');
  assert.deepEqual(observed && observed.options.attributeFilter, ['lang']);
  browser.documentElement.setAttribute('lang', 'en-US');
  callback();
  assert.equal(api.getLocale(), 'en');
  assert.equal(notified, 1);

  // Releasing through the lifetime disconnects the observer.
  for (const dispose of lifetime.disposers) dispose();
  assert.equal(observed, null);
});

test('i18n setLocale/subscribeLocale: explicit selection with release', () => {
  const api = localeApi();
  const seen = [];
  const unsubscribe = api.subscribeLocale(() => { seen.push(api.getLocale()); });
  assert.equal(api.setLocale('en'), 'en');
  assert.equal(api.t('selection.copy'), 'Copy');
  assert.equal(api.setLocale('zh-CN'), 'zh');
  assert.deepEqual(seen, ['en', 'zh']);
  assert.equal(api.setLocale('en'), 'en');
  assert.equal(seen.length, 3);
  assert.equal(api.setLocale('en-US'), 'en');
  assert.equal(seen.length, 3, 'selecting the active locale does not notify twice');
  unsubscribe();
  api.setLocale('zh');
  assert.equal(seen.length, 3, 'an unsubscribed listener stays silent');
});

// ---------------------------------------------------------------------------
// t(key, vars) and translated output in English
// ---------------------------------------------------------------------------
test('i18n t(): interpolation, missing variables and unknown keys', () => {
  const api = localeApi();
  api.setLocale('zh');
  assert.equal(api.t('history.copyQuestion', {tag: '!2-1!'}),
      '已复制 !2-1!，粘贴到输入框即可引用');
  api.setLocale('en');
  assert.equal(api.t('history.copyQuestion', {tag: '!2-1!'}),
      'Copied !2-1!; paste it into the composer to reference it');
  assert.equal(api.t('history.copyQuestion'), 'Copied {tag}; paste it into the composer to reference it',
      'a missing variable stays as its placeholder');
  assert.equal(api.t('no.such.key'), 'no.such.key', 'an unknown key falls back to the key');
  assert.equal(api.t('settings.range', {min: 40, max: 600, unit: 'chars'}),
      '(range 40–600 chars)');
});

test('i18n en: locationText and historyCopyMessage render English', () => {
  const api = sandbox(bundle('core', 'app-history') + `
    return {setLocale, locationText, historyCopyMessage, annotationRowText};`, {
    localStorage: {getItem() { return null; }, setItem() {}, removeItem() {}}
  });
  api.setLocale('en');
  assert.equal(
      api.locationText({sourceTurn: 3, role: 'assistant', heading: 'Setup', blockIndex: 2}),
      'Turn 3 · assistant · “Setup” · body block 2');
  assert.equal(
      api.historyCopyMessage({id: '2-1', type: 'question'}),
      'Copied !2-1!; paste it into the composer to reference it');
  assert.equal(
      api.historyCopyMessage({id: 'N1-1', type: 'note'}),
      'Copied !N1-1!; pasting it into the composer turns it into a pending question');

  // The send codec's row format is protocol, not copy: English must not touch it.
  assert.equal(
      api.annotationRowText({
        id: '3-1', type: 'question', anchor: {quote: 'quote'},
        previousTags: ['2-1']
      }),
      '!3-1! “quote”（历史批注：!2-1!）\n');
});

test('i18n en: the native settings page renders English labels', () => {
  const storage = new Map();
  const React = {
    Fragment: Symbol('fragment'),
    createElement(type, props, ...children) {
      const flat = [];
      const push = item => {
        if (Array.isArray(item)) item.forEach(push);
        else if (item !== null && item !== undefined && typeof item !== 'boolean') flat.push(item);
      };
      children.forEach(push);
      return {type, props: props || {}, children: flat};
    },
    useState(initial) {
      return [typeof initial === 'function' ? initial() : initial, () => {}];
    },
    useEffect() { return undefined; }
  };
  const api = sandbox(bundle('core', 'app-settings') + `
    return {setLocale, t, registerAnnotationSettings};`, {
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    },
    React,
    h: React.createElement
  });
  api.setLocale('en');
  const registered = [];
  assert.equal(api.registerAnnotationSettings({
    registerPluginSettings(component) { registered.push(component); return true; }
  }), true);
  assert.equal(registered.length, 1);

  const tree = registered[0]();
  const texts = [];
  (function walk(node) {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') { texts.push(node); return; }
    if (Array.isArray(node)) { node.forEach(walk); return; }
    (node.children || []).forEach(walk);
  })(tree);
  const joined = texts.join('\n');
  assert.match(joined, /Annotation plugin settings/);
  assert.match(joined, /Restore defaults/);
  assert.match(joined, /Hover previews/);
  assert.match(joined, /Formula reference hover previews/);
  assert.match(joined, /Maximum characters of context and excerpt in a hover preview/);
  assert.match(joined, /\(range 40–600 chars\)/);
  assert.doesNotMatch(joined, /[\u4e00-\u9fff]/u, 'no Chinese copy leaks into the English page');
});

// ---------------------------------------------------------------------------
// Mounted DOM, not just t(): a live switch must retranslate the nodes that are
// already on screen.
// ---------------------------------------------------------------------------
class DomNode {
  constructor(tag) {
    this.nodeType = 1;
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.className = '';
    this._text = '';
    this.style = {
      setProperty(name, value) { this[name] = String(value); },
      getPropertyValue(name) { return this[name] == null ? '' : String(this[name]); }
    };
    const self = this;
    this.classList = {
      toggle(name, force) {
        const parts = String(self.className).split(/\s+/).filter(Boolean);
        const has = parts.includes(name);
        const next = force === undefined ? !has : !!force;
        if (next && !has) parts.push(name);
        if (!next && has) parts.splice(parts.indexOf(name), 1);
        self.className = parts.join(' ');
      }
    };
  }
  get textContent() {
    return this._text + this.children.map(child => child.textContent || '').join('');
  }
  set textContent(value) {
    this._text = String(value == null ? '' : value);
    this.children = [];
  }
  get offsetWidth() { return 240; }
  get offsetHeight() { return 200; }
  appendChild(child) { this.children.push(child); child.parentNode = this; return child; }
  append(...nodes) { nodes.forEach(node => this.appendChild(node)); }
  removeChild(child) {
    const at = this.children.indexOf(child);
    if (at >= 0) this.children.splice(at, 1);
    child.parentNode = null;
    return child;
  }
  replaceChildren(...nodes) {
    this.children = [];
    nodes.forEach(node => this.appendChild(node));
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  contains(node) {
    for (let at = node; at; at = at.parentNode) if (at === this) return true;
    return false;
  }
  scrollIntoView() {}
  getBoundingClientRect() { return {left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0}; }
  addEventListener() {}
  removeEventListener() {}
}

function domDocument() {
  const documentElement = new DomNode('html');
  const body = new DomNode('body');
  documentElement.appendChild(body);
  const document = {
    documentElement,
    body,
    activeElement: null,
    createElement: tag => new DomNode(tag),
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener() {},
    removeEventListener() {}
  };
  const window = {
    document,
    innerWidth: 1200,
    innerHeight: 800,
    getSelection() { return null; },
    addEventListener() {},
    removeEventListener() {}
  };
  return {document, window, body};
}

test('i18n hot switch: an open ! picker repaints its mounted rows and aria-label', () => {
  const {document, window, body} = domDocument();
  const api = sandbox(bundle('core', 'app-composer', 'app-picker') + `
    return {setLocale, getLocale, t, createBangPicker};`, {
    document,
    window,
    localStorage: {getItem() { return null; }, setItem() {}, removeItem() {}}
  });
  assert.equal(api.setLocale('zh'), 'zh');

  const items = [
    {id: '2-1', type: 'question', anchor: {quote: 'quoted passage'}},
    {id: 'N1-1', type: 'note', note: 'private note', anchor: {quote: 'noted passage'}}
  ];
  const formulas = [
    {id: 'F1-1', tex: 'x^2', lead: ''},
    {id: 'F2-1', tex: 'y^2', lead: ''}
  ];
  const draft = '!2-1! !F2-1! !';
  const editor = {
    isContentEditable: true,
    closest() { return this; },
    contains: () => true,
    getBoundingClientRect: () => ({left: 40, top: 600, right: 240, bottom: 620, width: 200, height: 20})
  };
  document.activeElement = editor;
  const host = {
    isComposerTarget: target => target === editor,
    currentSessionId: () => 's1',
    shellOf: () => ({caretSpan: () => ({start: draft.length, end: draft.length})}),
    readSnapshot: () => ({draft, draftRev: 1, phase: 'idle'}),
    draftProjection: () => []
  };
  const store = {
    sessionId: () => 's1',
    get: id => items.find(item => item.id === id) || null,
    list: () => items,
    subscribe: () => () => {}
  };
  const lifetime = {
    frame: (key, run) => run(),
    cancel() {},
    listen() { return () => {}; },
    later(run) { run(); },
    add: disposer => disposer
  };
  const picker = api.createBangPicker(host, lifetime, store, {}, {formulas: () => formulas});
  const popup = () => body.children.find(node => node.getAttribute('role') === 'listbox');
  const rowOf = token =>
    popup().children.find(row => row.children[0] && row.children[0].textContent === token);

  picker.refresh();
  assert.ok(popup(), 'the ! trigger opens the mounted listbox');
  assert.equal(popup().getAttribute('aria-label'), '批注引用补全');
  assert.match(rowOf('!N1-1!').textContent, /笔记 · 选中转为追问/);
  assert.match(rowOf('!2-1!').textContent, /✓ 已在草稿中/);
  assert.match(rowOf('!F1-1!').textContent, /行间公式/);

  const before = rowOf('!N1-1!');
  assert.equal(api.setLocale('en'), 'en');
  picker.refreshLocale();
  assert.equal(popup().getAttribute('aria-label'), 'Annotation reference completion');
  assert.notEqual(rowOf('!N1-1!'), before, 'the cached row is rebuilt instead of reused');
  assert.match(rowOf('!N1-1!').textContent, /Note · selecting turns it into a question/);
  assert.match(rowOf('!2-1!').textContent, /already in draft/);
  assert.match(rowOf('!F1-1!').textContent, /Display formula/);
  assert.doesNotMatch(popup().textContent, /[\u4e00-\u9fff]/u,
      'no Chinese copy survives a switch to English');

  // Focus left the composer, so the trigger context cannot be read any more: the
  // mounted listbox is repainted from itself, label included.
  api.setLocale('zh');
  document.activeElement = null;
  picker.refreshLocale();
  assert.equal(popup().getAttribute('aria-label'), '批注引用补全');
  assert.match(rowOf('!N1-1!').textContent, /笔记 · 选中转为追问/);
  assert.match(rowOf('!F1-1!').textContent, /行间公式/);

  picker.dispose();
  assert.equal(popup(), undefined, 'disposal removes the mounted popup');
});

// ---------------------------------------------------------------------------
// Source coverage guards
// ---------------------------------------------------------------------------
const SOURCE_FILES = ['core', 'styles', 'selection', 'decorations', 'reader', 'rich', 'userrich',
  'app-lifetime', 'app-host', 'app-composer', 'app-session', 'app-chip-dock', 'app-overlays',
  'app-history', 'app-staging', 'app-picker', 'app-outline', 'app-settings', 'app', 'client'];

// Host-facing literals that must stay byte-identical: the send codec marker, the
// host's "load earlier" button label, and the official turn-label shape. These
// are protocol, not plugin copy.
const PROTOCOL_LITERALS = [
  ['core.js', '（历史批注：'],
  ['app-outline.js', '(?:第\\s*(\\d+)\\s*轮'],
  ['app.js', '加载更早|加载历史'],
  ['app-history.js', 'toggle annotations']
];

test('i18n coverage: no user-facing Chinese left outside src/i18n.js', () => {
  const cjk = /[\u4e00-\u9fff]/u;
  const stripComments = text => text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .map(line => {
        const at = line.indexOf('//');
        return at >= 0 ? line.slice(0, at) : line;
      })
      .join('\n');
  const leaks = [];
  for (const name of SOURCE_FILES) {
    const text = stripComments(readSource(name));
    text.split('\n').forEach((line, index) => {
      if (!cjk.test(line)) return;
      const allowed = PROTOCOL_LITERALS.some(([file, marker]) =>
        file === `${name}.js` && line.includes(marker));
      if (!allowed) leaks.push(`${name}.js:${index + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(leaks, [], 'every UI string must come from src/i18n.js');
});

test('i18n coverage: every referenced key exists in the dictionaries', () => {
  const {I18N_DICTS} = localeApi();
  const namespaces = [...new Set(Object.keys(I18N_DICTS.zh).map(key => key.split('.')[0]))];
  const reference = new RegExp(`'((?:${namespaces.join('|')})\\.[A-Za-z0-9.]+)'`, 'g');
  const missing = [];
  for (const name of SOURCE_FILES) {
    for (const match of readSource(name).matchAll(reference)) {
      if (!Object.prototype.hasOwnProperty.call(I18N_DICTS.zh, match[1]))
        missing.push(`${name}.js: ${match[1]}`);
    }
  }
  assert.deepEqual(missing, [], 'a translated key that does not exist would render as the raw key');
});
