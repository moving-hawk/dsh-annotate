import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');

function loadSrc(name) {
  return readFileSync(join(rootDir, 'src', `${name}.js`), 'utf8');
}

// Same scope as the build: the i18n fragment precedes every other module.
const i18nSource = loadSrc('i18n');
const coreSource = loadSrc('core');
const selectionSource = loadSrc('selection');
const decorationsSource = loadSrc('decorations');
const lifetimeSource = loadSrc('app-lifetime');
const outlineSource = loadSrc('app-outline');
const sessionSource = loadSrc('app-session');
const appSource = loadSrc('app');

// Spec-compliant NodeFilter constants.
const SPEC_NODE_FILTER = {
  SHOW_ELEMENT: 1,
  SHOW_TEXT: 4,
  FILTER_ACCEPT: 1,
  FILTER_REJECT: 2,
  FILTER_SKIP: 3,
};

function makePerfEnv() {
  const stats = {
    createTreeWalker: 0,
    acceptNodeTotal: 0,
    acceptNodeElement: 0,
    acceptNodeText: 0,
    acceptNodeInsideSkipped: 0,
    closestCalls: 0,
    textContentReads: 0,
    headingRectReads: 0,
    scrollerRectReads: 0,
    headingQueries: 0,
  };

  function resetStats() {
    for (const key of Object.keys(stats)) stats[key] = 0;
  }

  class TextNode {
    constructor(value) {
      this.nodeType = 3;
      this.nodeValue = String(value);
      this.parentNode = null;
      this.parentElement = null;
      this.inSkippedSubtree = false;
    }
    get textContent() { return this.nodeValue; }
    set textContent(v) { this.nodeValue = String(v); }
    get nextSibling() {
      if (!this.parentNode) return null;
      const list = this.parentNode.childNodes;
      const idx = list.indexOf(this);
      return idx >= 0 && idx + 1 < list.length ? list[idx + 1] : null;
    }
    appendData(str) { this.nodeValue += String(str); }
    replaceWith(...nodes) {
      if (!this.parentNode) return;
      const parent = this.parentNode;
      const idx = parent.childNodes.indexOf(this);
      if (idx < 0) return;
      const expanded = [];
      for (const n of nodes) {
        if (n && n.nodeType === 11) {
          expanded.push(...n.childNodes.slice());
          n.childNodes.length = 0;
        } else if (n) {
          expanded.push(n);
        }
      }
      parent.childNodes.splice(idx, 1, ...expanded);
      this.parentNode = null;
      this.parentElement = null;
      for (const n of expanded) {
        n.parentNode = parent;
        n.parentElement = parent.nodeType === 1 ? parent : null;
      }
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
  }

  class Fragment {
    constructor() {
      this.nodeType = 11;
      this.childNodes = [];
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      this.childNodes.push(child);
      child.parentNode = this;
      child.parentElement = null;
      return child;
    }
  }

  function matchSimple(el, part) {
    const trimmed = part.trim();
    if (!trimmed) return false;
    // Attribute selector(s) with optional tag/class prefix.
    const attrMatches = [...trimmed.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
    let base = trimmed.replace(/\[[^\]]+\]/g, '');
    const classes = [];
    base = base.replace(/\.([A-Za-z0-9_-]+)/g, (_, cls) => {
      classes.push(cls);
      return '';
    });
    const tag = base.trim();
    if (tag && el.tagName !== tag.toUpperCase()) return false;
    for (const cls of classes) {
      if (!el.classList.contains(cls)) return false;
    }
    for (const m of attrMatches) {
      const name = m[1];
      const val = m[2];
      if (!el.hasAttribute(name)) return false;
      if (val !== undefined && el.getAttribute(name) !== val) return false;
    }
    return true;
  }

  class ElementNode {
    constructor(tag) {
      this.nodeType = 1;
      this.tagName = String(tag).toUpperCase();
      this.attrs = new Map();
      this._classes = new Set();
      this.childNodes = [];
      this.parentNode = null;
      this.parentElement = null;
      this.style = {};
      this.rect = { left: 0, top: 0, right: 800, bottom: 40, width: 800, height: 40 };
      this.scrollTop = 0;
      this.scrollHeight = 0;
      this.clientHeight = 0;
      this.listeners = new Map();
      this.trackTextReads = false;
      this.trackRectAsHeading = false;
      this.trackRectAsScroller = false;
      this.classList = {
        add: (...names) => { names.forEach(n => n && this._classes.add(n)); },
        remove: (...names) => { names.forEach(n => this._classes.delete(n)); },
        contains: name => this._classes.has(name),
      };
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement || cur === doc.body) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get children() {
      return this.childNodes.filter(c => c.nodeType === 1);
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    get lastChild() {
      return this.childNodes[this.childNodes.length - 1] || null;
    }
    get nextSibling() {
      if (!this.parentNode) return null;
      const list = this.parentNode.childNodes;
      const idx = list.indexOf(this);
      return idx >= 0 && idx + 1 < list.length ? list[idx + 1] : null;
    }
    get className() { return Array.from(this._classes).join(' '); }
    set className(v) {
      this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean));
    }
    get textContent() {
      if (this.trackTextReads) stats.textContentReads += 1;
      let out = '';
      for (const child of this.childNodes) {
        out += child.nodeType === 3 ? child.nodeValue : child._rawTextContent();
      }
      return out;
    }
    _rawTextContent() {
      let out = '';
      for (const child of this.childNodes) {
        out += child.nodeType === 3 ? child.nodeValue : child._rawTextContent();
      }
      return out;
    }
    set textContent(v) {
      this.childNodes = [];
      if (v !== '' && v != null) this.appendChild(new TextNode(v));
    }
    setAttribute(name, value) {
      if (name === 'class') this.className = value;
      else this.attrs.set(name, String(value));
    }
    getAttribute(name) {
      if (name === 'class') return this.className;
      return this.attrs.has(name) ? this.attrs.get(name) : null;
    }
    hasAttribute(name) {
      return name === 'class' ? this._classes.size > 0 : this.attrs.has(name);
    }
    removeAttribute(name) {
      if (name === 'class') this._classes.clear();
      else this.attrs.delete(name);
    }
    appendChild(child) {
      if (child.nodeType === 11) {
        const list = child.childNodes.slice();
        child.childNodes.length = 0;
        for (const item of list) this.appendChild(item);
        return child;
      }
      if (child.parentNode) child.parentNode.removeChild(child);
      this.childNodes.push(child);
      child.parentNode = this;
      child.parentElement = this;
      return child;
    }
    insertBefore(child, ref) {
      if (!ref) return this.appendChild(child);
      const idx = this.childNodes.indexOf(ref);
      if (idx < 0) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      this.childNodes.splice(idx, 0, child);
      child.parentNode = this;
      child.parentElement = this;
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
        child.parentElement = null;
      }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    replaceWith(...nodes) {
      if (!this.parentNode) return;
      const parent = this.parentNode;
      const idx = parent.childNodes.indexOf(this);
      if (idx < 0) return;
      parent.childNodes.splice(idx, 1, ...nodes);
      this.parentNode = null;
      this.parentElement = null;
      for (const n of nodes) {
        n.parentNode = parent;
        n.parentElement = parent;
      }
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    matches(selector) {
      const parts = String(selector).split(',');
      for (const part of parts) {
        if (matchSimple(this, part)) return true;
      }
      return false;
    }
    closest(selector) {
      stats.closestCalls += 1;
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(selector) {
      if (selector === 'h1,h2,h3') stats.headingQueries += 1;
      const out = [];
      const walk = node => {
        for (const child of node.childNodes) {
          if (child.nodeType === 1) {
            if (child.matches(selector)) out.push(child);
            walk(child);
          }
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
    getBoundingClientRect() {
      if (this.trackRectAsHeading) stats.headingRectReads += 1;
      if (this.trackRectAsScroller) stats.scrollerRectReads += 1;
      return { ...this.rect };
    }
    getClientRects() { return [this.getBoundingClientRect()]; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    scrollIntoView() {}
    scrollTo(opts) {
      if (opts && typeof opts.top === 'number') this.scrollTop = opts.top;
    }
  }

  const documentElement = new ElementNode('html');
  const body = new ElementNode('body');
  documentElement.appendChild(body);

  const doc = {
    documentElement,
    body,
    activeElement: null,
    createElement: tag => new ElementNode(tag),
    createElementNS: (_ns, tag) => new ElementNode(tag),
    createTextNode: value => new TextNode(value),
    createDocumentFragment: () => new Fragment(),
    contains: node => documentElement.contains(node),
    querySelector: sel => documentElement.querySelector(sel),
    querySelectorAll: sel => documentElement.querySelectorAll(sel),
    getElementById: id => documentElement.querySelector(`[id="${id}"]`),
    addEventListener(type, handler) { recordListener(docListeners, type, handler); },
    removeEventListener(type, handler) { dropListener(docListeners, type, handler); },
    // Spec-compliant TreeWalker implementing SHOW_ELEMENT / SHOW_TEXT and
    // FILTER_ACCEPT / FILTER_REJECT (prune subtree) / FILTER_SKIP (descend).
    createTreeWalker(root, whatToShow, filter) {
      stats.createTreeWalker += 1;
      const showEl = (whatToShow & SPEC_NODE_FILTER.SHOW_ELEMENT) !== 0;
      const showText = (whatToShow & SPEC_NODE_FILTER.SHOW_TEXT) !== 0;
      const accepted = [];
      const walk = node => {
        for (const child of node.childNodes) {
          if (child.nodeType === 1) {
            if (showEl) {
              stats.acceptNodeTotal += 1;
              stats.acceptNodeElement += 1;
              const verdict = filter && typeof filter.acceptNode === 'function' ?
                  filter.acceptNode(child) : SPEC_NODE_FILTER.FILTER_ACCEPT;
              if (verdict === SPEC_NODE_FILTER.FILTER_REJECT) continue; // prune entire subtree
              if (verdict === SPEC_NODE_FILTER.FILTER_ACCEPT) accepted.push(child);
              walk(child);
            } else {
              walk(child);
            }
          } else if (child.nodeType === 3 && showText) {
            stats.acceptNodeTotal += 1;
            stats.acceptNodeText += 1;
            if (child.inSkippedSubtree) stats.acceptNodeInsideSkipped += 1;
            const verdict = filter && typeof filter.acceptNode === 'function' ?
                filter.acceptNode(child) : SPEC_NODE_FILTER.FILTER_ACCEPT;
            if (verdict === SPEC_NODE_FILTER.FILTER_ACCEPT) accepted.push(child);
          }
        }
      };
      walk(root);
      let idx = 0;
      return {
        nextNode() { return idx < accepted.length ? accepted[idx++] : null; }
      };
    },
  };

  let nextTimerId = 1;
  const timers = new Map();
  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    console,
    setTimeout(fn, delay) {
      const id = nextTimerId++;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn, delay) {
      const id = nextTimerId++;
      timers.set(id, { fn, delay, interval: true });
      return id;
    },
    clearInterval(id) { timers.delete(id); },
    requestAnimationFrame(fn) {
      const id = nextTimerId++;
      timers.set(id, { fn, delay: 16 });
      return id;
    },
    cancelAnimationFrame(id) { timers.delete(id); },
    addEventListener(type, handler) { recordListener(winListeners, type, handler); },
    removeEventListener(type, handler) { dropListener(winListeners, type, handler); },
    getComputedStyle() { return { position: 'static' }; },
  };

  const storageMap = new Map();
  const storage = {
    getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: k => storageMap.delete(k),
  };
  const docListeners = new Map();
  const winListeners = new Map();
  function recordListener(bucket, type, handler) {
    if (!bucket.has(type)) bucket.set(type, []);
    bucket.get(type).push(handler);
  }
  function dropListener(bucket, type, handler) {
    const list = bucket.get(type);
    if (!list) return;
    const at = list.indexOf(handler);
    if (at >= 0) list.splice(at, 1);
  }
  function emit(bucket, type, event) {
    for (const handler of [...(bucket.get(type) || [])]) handler(event || {});
  }

  function el(tag, attrs = {}, children = []) {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'className') node.className = v;
      else if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v);
    }
    for (const c of children) node.appendChild(c);
    return node;
  }

  function txt(value, inSkipped = false) {
    const node = doc.createTextNode(value);
    node.inSkippedSubtree = inSkipped;
    return node;
  }

  function makeKatex(formulaText) {
    const base = el('span', { className: 'base' }, [
      el('span', { className: 'mord' }, [txt(formulaText, true)]),
      el('span', { className: 'mbin' }, [txt('+', true)]),
      el('span', { className: 'mord' }, [txt('n!', true)]),
    ]);
    const html = el('span', { className: 'katex-html' }, [base]);
    const math = el('math', {}, [
      el('annotation', { encoding: 'application/x-tex' }, [txt(formulaText, true)]),
    ]);
    return el('span', { className: 'katex' }, [math, html]);
  }

  function fireAllTimers() {
    let guard = 0;
    while (timers.size && guard < 100) {
      guard += 1;
      const entry = [...timers.entries()].find(([, v]) => !v.interval);
      if (!entry) break;
      timers.delete(entry[0]);
      entry[1].fn();
    }
  }

  return {
    document: doc,
    window: win,
    localStorage: storage,
    stats,
    resetStats,
    el,
    txt,
    makeKatex,
    timers,
    fireAllTimers,
    emitDocument: (type, event) => emit(docListeners, type, event),
    emitWindow: (type, event) => emit(winListeners, type, event),
  };
}

// ======================= 1. TreeWalker element-level pruning =======================

test('decoratableTextNodes prunes .katex, math, svg, pre and .dshAnnoOwn subtrees with 0 inner text visits', () => {
  const env = makePerfEnv();
  const api = new Function('document', 'NodeFilter', 'localStorage',
      i18nSource + coreSource + selectionSource + decorationsSource + `
      return { decoratableTextNodes, mergeSplitTokens, decorateTokens, decorateUserRichTags,
        createStore, TOKEN_SHORTCUT_RE, DECORATE_SKIP_SELECTOR };`)(
      env.document, SPEC_NODE_FILTER, env.localStorage);

  const row = env.el('div', { 'data-chat-flow-kind': 'assistant', 'data-chat-node-key': 'a1' });
  const p1 = env.el('p', {}, [
    env.txt('前文 '),
    env.makeKatex('x^2 + !2-1!'),
    env.txt(' 中间 '),
    env.el('pre', {}, [env.el('code', {}, [env.txt('code !2-1! inside pre', true)])]),
    env.el('svg', {}, [env.el('text', {}, [env.txt('svg !2-1!', true)])]),
    env.el('math', {}, [env.el('mi', {}, [env.txt('math !2-1!', true)])]),
    env.el('span', { className: 'dshAnnoOwn dshAnnoReplyTag' }, [env.txt('2-1', true)]),
    env.txt(' 后文 !2-1! 与 !F1-1!'),
  ]);
  row.appendChild(p1);
  env.document.body.appendChild(row);

  env.resetStats();
  const nodes = api.decoratableTextNodes(row);
  assert.equal(env.stats.createTreeWalker, 1);
  assert.equal(env.stats.acceptNodeInsideSkipped, 0,
      'must never descend into .katex / pre / math / svg / .dshAnnoOwn text nodes');
  assert.equal(env.stats.closestCalls, 1,
      'only root.closest() is called once; 0 per-text-node closest() calls');
  assert.deepEqual(nodes.map(n => n.nodeValue), ['前文 ', ' 中间 ', ' 后文 !2-1! 与 !F1-1!']);

  // Calling decoratableTextNodes directly on a node inside .katex short-circuits immediately.
  const katexEl = row.querySelector('.katex');
  env.resetStats();
  assert.deepEqual(api.decoratableTextNodes(katexEl), []);
  assert.equal(env.stats.createTreeWalker, 0, 'root inside skipped subtree must not create TreeWalker');

  // Ordinary tokens & split tokens outside KaTeX are still decorated accurately.
  const store = api.createStore();
  store.load('s-prune');
  store.add({
    id: '2-1', turn: 2, c: 1, type: 'question',
    anchor: { quote: 'q', sourceTurn: 1, messageKey: 'a1' }
  });
  const splitRow = env.el('div', {}, [
    env.makeKatex('n! + !2-1!'),
    env.el('p', {}, [
      env.txt('参考 '),
      env.txt('!2'),
      env.txt('-1'),
      env.txt('! 和 '),
      env.txt('!F1'),
      env.txt('-1! 结束'),
    ]),
  ]);
  env.document.body.appendChild(splitRow);
  env.resetStats();
  api.decorateTokens(splitRow, store, false, id => (id === 'F1-1' ? { id: 'F1-1' } : null));
  assert.equal(env.stats.acceptNodeInsideSkipped, 0, 'decorateTokens must not visit KaTeX text nodes');
  assert.equal(splitRow.querySelectorAll('span.dshAnnoReplyTag[data-dsh-anno-reply="2-1"]').length, 1);
  assert.equal(splitRow.querySelectorAll('span.dshAnnoReplyTag[data-dsh-anno-formula-ref="F1-1"]').length, 1);
  // KaTeX inner text must remain untouched.
  assert.match(splitRow.querySelector('.katex').textContent, /!2-1!/);
});

// ======================= 2. Exact token regex short-circuit =======================

test('93 factorial bangs without canonical !N-M! / !Fn-m! tokens short-circuit with 0 TreeWalker calls', () => {
  const env = makePerfEnv();
  const api = new Function('document', 'NodeFilter', 'localStorage',
      i18nSource + coreSource + selectionSource + decorationsSource + `
      return { mergeSplitTokens, decorateTokens, decorateUserRichTags,
        createStore, TOKEN_SHORTCUT_RE };`)(
      env.document, SPEC_NODE_FILTER, env.localStorage);

  // Verify regex precision.
  assert.equal(api.TOKEN_SHORTCUT_RE.test('!1-1!'), true);
  assert.equal(api.TOKEN_SHORTCUT_RE.test('!F12-3!'), true);
  assert.equal(api.TOKEN_SHORTCUT_RE.test('n! + (k-1)! 重要! !N1-1! !a-1!'), false);

  const store = api.createStore();
  store.load('s-bang');
  const row = env.el('div', { 'data-chat-flow-kind': 'assistant', 'data-chat-node-key': 'a1' });
  const parts = [];
  for (let i = 1; i <= 93; i += 1) {
    parts.push(`第 ${i} 项: (${i}-1)! = ${(i % 5) + 1}! 注意!`);
  }
  const p = env.el('p', {}, [env.txt(parts.join(' '))]);
  for (let k = 0; k < 20; k += 1) row.appendChild(env.makeKatex(`k_${k}!`));
  row.appendChild(p);
  env.document.body.appendChild(row);

  env.resetStats();
  api.mergeSplitTokens(row);
  api.decorateTokens(row, store, false, () => null);
  api.decorateUserRichTags(row, store, () => null);
  assert.equal(env.stats.createTreeWalker, 0,
      'mergeSplitTokens, decorateTokens and decorateUserRichTags must all short-circuit without TreeWalker');
});

// ======================= 3. Steady-state guards (app + session + outline) =======================

// The app under a synthetic host: the real core/decorations/session/outline
// sources, with every sibling surface stubbed. Used by the guard and streaming
// tests below; `hostStub` supplies the transcript rows.
function bootApp(env, hostStub) {
  let mutationCallback = null;
  class MockMutationObserver {
    constructor(cb) { mutationCallback = cb; }
    observe() {}
    disconnect() {}
  }
  const harness = new Function(
      'window', 'document', 'NodeFilter', 'localStorage', 'MutationObserver', 'React', 'h', 'require', 'hostStub',
      i18nSource + '\n' +
      coreSource + '\n' +
      selectionSource + '\n' +
      decorationsSource + '\n' +
      lifetimeSource + '\n' +
      outlineSource + '\n' +
      sessionSource + '\n' +
      `
      function injectStyles() {}
      function createAnnotationReader() { return { hide() {}, toggle() {}, dispose() {} }; }
      function createAnnotationHost() { return hostStub; }
      function createAnnotationOverlays() {
        return { reset() {}, toast() {}, hideTip() {}, hideChooser() {}, closeEditor() {},
          hideToast() {}, positionToast() {}, openEditor() {}, cancelFormulaTip() {},
          closeOutside() {}, hasEditor() { return false; }, onMouseOver() {}, onMouseOut() {},
          anchorRectOf() { return null; }, scheduleItemTip() {}, leaveItemTip() {}, showChooser() {} };
      }
      function createChipDock() { return { start() {}, reset() {}, schedule() {}, stripTitles() {} }; }
      function createComposer() {
        return { register() {}, reset() {}, scan() {}, schedule() {}, onInput() {},
          deleteAnno() {} };
      }
      function createStagingDock() { return { register() {}, refresh() {}, dispose() {} }; }
      function createBangPicker() { return { attach() {}, close() {}, refresh() {}, dispose() {} }; }
      function registerAnnotationHistory() {}
      function registerAnnotationSettings() {}
      function syncUserRichRows() { return 0; }
      function teardownAllUserRich() {}
      function disposeMarkdownRoots() {}
      function isFrozenPhase() { return false; }
      function bodyOverlay() { return document.createElement('div'); }
      ` +
      appSource.replace(
          'return {start: start, dispose: dispose};',
          'return {start: start, dispose: dispose, state: state, store: store, outline: outline, decorateAll: decorateAll, maintainAssistantRows: maintainAssistantRows, hasUntaggedReply: hasUntaggedReply, scheduleDecorate: scheduleDecorate};'
      ) +
      '\nreturn { createApp, updatePluginSettings };'
  )(env.window, env.document, SPEC_NODE_FILTER, env.localStorage, MockMutationObserver, null, null, null, hostStub);
  return { harness, app: harness.createApp({}), mutations: () => mutationCallback };
}

test('steady-state guards skip decorateAll(safety), maintainAssistantRows and outline.refresh, and invalidate on changes', () => {
  const env = makePerfEnv();

  // Build minimal host/composer/overlay stubs so createApp runs end-to-end.
  const root = env.el('div', { 'data-conversation-session': 'sess-1' });
  const scroller = env.el('div', { 'data-conversation-scroll': '' });
  scroller.rect = { left: 40, top: 60, right: 1240, bottom: 800, width: 1200, height: 740 };
  scroller.scrollHeight = 4000;
  scroller.clientHeight = 740;
  scroller.scrollTop = 0;
  scroller.trackRectAsScroller = true;
  root.appendChild(scroller);

  const rows = [];
  const headings = [];
  for (let t = 1; t <= 3; t += 1) {
    const user = env.el('div', {
      'data-chat-flow-kind': 'user',
      'data-chat-turn': String(t),
      'data-chat-node-key': `u${t}`,
    }, [env.el('div', { 'data-message-bubble': '' }, [env.txt(`第 ${t} 轮数学推导`)])]);
    user.rect = { left: 100, top: 100 + t * 400, right: 900, bottom: 140 + t * 400, width: 800, height: 40 };
    scroller.appendChild(user);

    const asst = env.el('div', {
      'data-chat-flow-kind': 'assistant',
      'data-chat-turn': String(t),
      'data-chat-node-key': `a${t}`,
    });
    asst.rect = { left: 100, top: 160 + t * 400, right: 900, bottom: 380 + t * 400, width: 800, height: 220 };
    asst.trackTextReads = true;
    for (let h = 1; h <= 10; h += 1) {
      const h2 = env.el('h2', {}, [env.txt(`推导步骤 ${t}.${h}`)]);
      h2.rect = { left: 100, top: 180 + t * 400 + h * 18, right: 900, bottom: 196 + t * 400 + h * 18, width: 800, height: 16 };
      h2.trackRectAsHeading = true;
      asst.appendChild(h2);
      headings.push(h2);
    }
    asst.appendChild(env.makeKatex('n! = \\prod_{k=1}^n k'));
    asst.appendChild(env.el('p', {}, [env.txt('当 n! 很大时，注意! 这里没有批注 token。')]));
    scroller.appendChild(asst);
    rows.push(asst);
  }
  env.document.body.appendChild(root);

  let formulaListener = null;
  const hostStub = {
    currentSessionId: () => 'sess-1',
    currentSessionRoot: () => root,
    sessionId: () => 'sess-1',
    scrollContainer: () => scroller,
    composerSeat: () => null,
    assistantRows: () => rows.slice(),
    query: sel => root.querySelector(sel),
    queryAll: sel => root.querySelectorAll(sel),
    inSession: el => !!el && root.contains(el),
    isComposerTarget: () => false,
    rowOfNode: () => null,
    lastTurn: () => 3,
    chatSnapshot: () => ({ order: [], nodes: new Map() }),
    pendingSubmissionTexts: () => [],
    shellOf: () => null,
    readSnapshot: () => null,
    sessionService: () => null,
    parentSessionOf: () => '',
    subscribeInput: () => () => {},
    registerSelection: () => false,
    formulaOutline: () => [],
    subscribeFormulaOutline: cb => { formulaListener = cb; return () => { formulaListener = null; }; },
    turnOutline: () => [],
    subscribeTurnOutline: () => () => {},
    loadThrough: () => false,
    consumeOlder: () => false,
  };

  const booted = bootApp(env, hostStub);
  const app = booted.app;
  app.start();
  env.fireAllTimers();

  // Verify a single full outline.refresh({force: true}) measures all 30 headings
  // while caching scroller metrics (only 1 scroller read inside collectTurns,
  // plus <= 4 from positionRail/measureMetrics/readVisibleTurn, far below 30+).
  env.resetStats();
  app.outline.refresh({ force: true });
  assert.ok(env.stats.scrollerRectReads < 10,
      `expected cached scroller metrics (<10 reads), got ${env.stats.scrollerRectReads}`);
  assert.equal(env.stats.headingRectReads, 30, 'single full pass measures all 30 headings once');
  assert.equal(app.state.transcriptDirty, false, 'settled pass clears transcriptDirty');

  // --- Steady-state 1: decorateAll({safety: true}) skips completely ---
  env.resetStats();
  app.decorateAll({ safety: true });
  assert.equal(env.stats.textContentReads, 0, 'safety decorateAll skips row.textContent');
  assert.equal(env.stats.createTreeWalker, 0, 'safety decorateAll skips TreeWalker');
  assert.equal(env.stats.headingRectReads, 0, 'safety decorateAll skips outline.refresh');

  // --- Steady-state 2: maintainAssistantRows() is O(1) ---
  env.resetStats();
  app.maintainAssistantRows();
  assert.equal(env.stats.textContentReads, 0, 'steady maintainAssistantRows skips row.textContent');
  assert.equal(env.stats.createTreeWalker, 0, 'steady maintainAssistantRows skips TreeWalker');

  // --- Steady-state 3: outline.refresh() skips collectTurns() ---
  env.resetStats();
  app.outline.refresh();
  assert.equal(env.stats.headingRectReads, 0, 'steady outline.refresh skips heading getBoundingClientRect');
  assert.equal(env.stats.headingQueries, 0, 'steady outline.refresh skips h1,h2,h3 querySelectorAll');

  // --- Invalidation 1: hasUntaggedReply prunes KaTeX & detects split token ---
  app.store.add({
    id: '2-1', turn: 2, c: 1, type: 'question',
    anchor: { quote: 'q', sourceTurn: 1, messageKey: 'a1' }
  });
  // Adding to store marks transcriptDirty and bumps store.version().
  assert.equal(app.state.transcriptDirty, true, 'store mutation marks transcriptDirty');

  const splitHolder = env.el('p', {}, [env.txt('见 '), env.txt('!2'), env.txt('-1! 处')]);
  rows[2].appendChild(splitHolder);
  env.resetStats();
  assert.equal(app.hasUntaggedReply(rows[2]), true, 'detects split !2-1! outside KaTeX');
  assert.equal(env.stats.acceptNodeInsideSkipped, 0, 'hasUntaggedReply prunes .katex subtrees');

  // Safety decorateAll now runs because transcriptDirty is true and store version changed.
  env.resetStats();
  app.decorateAll({ safety: true });
  assert.ok(env.stats.headingRectReads > 0, 'dirty safety decorateAll refreshes outline');
  assert.equal(rows[2].querySelectorAll('span.dshAnnoReplyTag[data-dsh-anno-reply="2-1"]').length, 1);
  assert.equal(app.state.transcriptDirty, false);

  // --- Invalidation 2: DOM mutation via MutationObserver ---
  assert.ok(typeof booted.mutations() === 'function');
  const addedP = env.el('p', {}, [env.txt('新段落')]);
  rows[2].appendChild(addedP);
  booted.mutations()([{ type: 'childList', target: rows[2], addedNodes: [addedP], removedNodes: [] }]);
  assert.equal(app.state.transcriptDirty, true, 'transcript mutation marks transcriptDirty');
  env.resetStats();
  env.fireAllTimers();
  assert.ok(env.stats.textContentReads > 0, 'mutation triggers full decorateAll');

  // --- Invalidation 3: streaming -> settled transition in maintainAssistantRows ---
  rows[2].setAttribute('data-streaming', 'true');
  app.maintainAssistantRows(); // observes streaming=true
  rows[2].removeAttribute('data-streaming');
  env.resetStats();
  app.maintainAssistantRows(); // observes streaming->settled
  assert.equal(app.state.transcriptDirty, true, 'streaming->settled marks transcriptDirty');
  env.fireAllTimers();
  assert.ok(env.stats.textContentReads > 0, 'streaming->settled re-decorates row');

  // --- Invalidation 4: plugin settings change forces outline.refresh ---
  env.resetStats();
  booted.harness.updatePluginSettings({ outlineResponseLimit: 160 }, env.localStorage);
  assert.equal(env.stats.headingRectReads, 30, 'settings change forces full outline.refresh');

  // --- Invalidation 5: formulaFeed callback marks dirty ---
  assert.equal(app.state.transcriptDirty, false);
  if (formulaListener) formulaListener();
  assert.equal(app.state.transcriptDirty, true, 'formulaFeed marks transcriptDirty');

  // --- Invalidation 6: scrollport geometry changes without window.resize ---
  env.resetStats();
  app.outline.refresh();
  assert.equal(env.stats.headingRectReads, 0, 'steady cache still settles');
  scroller.clientHeight = 600;
  env.resetStats();
  app.outline.refresh();
  assert.equal(env.stats.headingRectReads, 30,
      'a resized scrollport (sidebar toggle, growing composer) invalidates the steady cache');
  scroller.clientHeight = 740;

  // --- Invalidation 7: window.resize forces the pass even when geometry matches ---
  env.emitWindow('resize');
  const resizeJob = [...env.timers.entries()].find(([, job]) => job.delay === 150);
  assert.ok(resizeJob, 'resize schedules the 150ms refresh');
  env.timers.delete(resizeJob[0]);
  env.resetStats();
  resizeJob[1].fn();
  assert.equal(env.stats.headingRectReads, 30,
      'resize forces the pass even before the geometry signature settles');

  // --- P2-17: Enter with keyCode 229 (IME commit) never triggers the chip pass ---
  const keyTargets = [];
  hostStub.isComposerTarget = target => { keyTargets.push(target); return false; };
  const editor = env.el('div', {});
  env.emitDocument('keydown',
      {key: 'Enter', isComposing: false, keyCode: 229, shiftKey: false, target: editor});
  assert.deepEqual(keyTargets, [], 'IME commit Enter is ignored even without isComposing');
  env.emitDocument('keydown',
      {key: 'Enter', isComposing: false, keyCode: 13, shiftKey: false, target: editor});
  assert.equal(keyTargets.length, 1, 'a real Enter still runs the composer chip scan guard');

  app.dispose();
});

// ======================= 4. Streaming rows stay host-owned =======================

test('a streaming row is never re-written: no tag, no node swap, one tag after settle', () => {
  const env = makePerfEnv();
  const root = env.el('div', {'data-conversation-session': 'sess-stream'});
  const scroller = env.el('div', {'data-conversation-scroll': ''});
  scroller.rect = {left: 0, top: 0, right: 1000, bottom: 600, width: 1000, height: 600};
  scroller.scrollHeight = 600;
  scroller.clientHeight = 600;
  scroller.scrollTop = 0;
  scroller.trackRectAsScroller = true;
  root.appendChild(scroller);
  const row = env.el('div', {
    'data-chat-flow-kind': 'assistant',
    'data-chat-turn': '7',
    'data-chat-node-key': 'a7'
  });
  // The first chunk ends inside an unclosed bold run: the host will later swap
  // this Text for a <strong>, so the node the plugin leaves behind matters.
  const chunk = env.txt('!7-1! **开头片段');
  row.appendChild(chunk);
  scroller.appendChild(row);
  env.document.body.appendChild(root);
  env.localStorage.setItem('dsh-annotate/v1/sess-stream', JSON.stringify({
    version: 2,
    counters: {Q7: 1},
    items: [{id: '7-1', turn: 7, c: 1, type: 'question', createdAt: 1, updatedAt: 1,
      sentAt: null, note: '', anchor: {quote: '被引用的回答', messageKey: 'a5'}}]
  }));
  const hostStub = {
    currentSessionId: () => 'sess-stream',
    currentSessionRoot: () => root,
    sessionId: () => 'sess-stream',
    scrollContainer: () => scroller,
    composerSeat: () => null,
    assistantRows: () => [row],
    query: sel => root.querySelector(sel),
    queryAll: sel => root.querySelectorAll(sel),
    inSession: el => !!el && root.contains(el),
    isComposerTarget: () => false,
    rowOfNode: () => null,
    lastTurn: () => 7,
    chatSnapshot: () => ({order: [], nodes: new Map()}),
    pendingSubmissionTexts: () => [],
    shellOf: () => null,
    readSnapshot: () => null,
    sessionService: () => null,
    parentSessionOf: () => '',
    subscribeInput: () => () => {},
    registerSelection: () => false,
    formulaOutline: () => [],
    subscribeFormulaOutline: () => () => {},
    turnOutline: () => [],
    subscribeTurnOutline: () => () => {},
    loadThrough: () => false,
    consumeOlder: () => false
  };
  const tags = () => row.querySelectorAll('span.dshAnnoReplyTag');
  const literal = () => {
    const nodes = row.querySelectorAll('p, div, span.dshAnnoOwn');
    void nodes;
    return row.textContent;
  };

  row.setAttribute('data-streaming', 'true');
  const {app} = bootApp(env, hostStub);
  app.start();
  env.fireAllTimers();
  assert.equal(tags().length, 0, 'a streaming row gets no reply tag');
  assert.equal(row.getAttribute('data-dsh-anno-stamp'), null,
      'and no stamp, so the settle pass cannot skip it');
  assert.equal(row.childNodes[0], chunk, 'the host text node is the same object');
  assert.equal(chunk.nodeValue, '!7-1! **开头片段', 'and its text is untouched');

  // Next chunk arrives on the same node (the host appends in place).
  chunk.nodeValue = '!7-1! **开头片段后续。**';
  app.decorateAll();
  assert.equal(tags().length, 0, 'still no tag while streaming');
  assert.equal(row.childNodes[0], chunk, 'still the same text node');
  assert.equal(row.textContent, '!7-1! **开头片段后续。**', 'no duplicated or dropped prefix');

  // Settle: `data-streaming` disappears and the next pass decorates once.
  row.removeAttribute('data-streaming');
  app.decorateAll();
  assert.equal(tags().length, 1, 'the settled row is decorated exactly once');
  assert.equal(tags()[0].textContent, '7-1');
  assert.doesNotMatch(literal(), /!7-1!/, 'the literal token is replaced');
  assert.equal(row.textContent, '7-1 **开头片段后续。**',
      'the bold markers survive exactly once (no `**` residue, no repeated prefix)');

  // A row that starts streaming again keeps what it already has: the pass must
  // not unwrap marks for a "zero tags" state it cannot re-apply safely.
  row.setAttribute('data-streaming', 'true');
  app.decorateAll();
  assert.equal(tags().length, 1, 'entering streaming does not strip an existing tag');

  // A stream that ends between two ticks still gets its single pass.
  row.removeAttribute('data-streaming');
  app.decorateAll();
  assert.equal(tags().length, 1, 'settle stays idempotent');
  app.dispose();
});
