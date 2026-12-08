/**
 * Reproducible microbenchmark comparing pre-fix vs post-fix performance on a
 * synthetic math-heavy conversation matching the reported bottleneck scale:
 *   - 10 assistant rows, ~232 KB total text (largest row ~83 KB)
 *   - 3,894 KaTeX subtrees (nested .katex-html / .base / .mord spans + mathml)
 *   - 93 factorial/exclamation bangs (`n!`, `(k-1)!`, `重要!`) and 0 `!N-M!` tokens
 *   - 84 h1/h2/h3 headings across the 10 rows
 *
 * Run with: node test/perf-bench.mjs
 */
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');
const loadSrc = name => readFileSync(join(rootDir, 'src', `${name}.js`), 'utf8');

const SPEC_NODE_FILTER = {
  SHOW_ELEMENT: 1,
  SHOW_TEXT: 4,
  FILTER_ACCEPT: 1,
  FILTER_REJECT: 2,
  FILTER_SKIP: 3,
};

function createBenchDOM() {
  const counters = {
    createTreeWalker: 0,
    acceptNode: 0,
    closest: 0,
    textContent: 0,
    headingRect: 0,
    scrollerRect: 0,
  };
  const resetCounters = () => {
    for (const k of Object.keys(counters)) counters[k] = 0;
  };

  class TextNode {
    constructor(val) {
      this.nodeType = 3;
      this.nodeValue = String(val);
      this.parentNode = null;
      this.parentElement = null;
    }
    get textContent() { return this.nodeValue; }
    get nextSibling() {
      if (!this.parentNode) return null;
      const list = this.parentNode.childNodes;
      const idx = list.indexOf(this);
      return idx >= 0 && idx + 1 < list.length ? list[idx + 1] : null;
    }
    appendData(s) { this.nodeValue += String(s); }
    replaceWith() {}
  }

  function matchPart(el, part) {
    const trimmed = part.trim();
    if (!trimmed) return false;
    const attrMatches = [...trimmed.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
    let base = trimmed.replace(/\[[^\]]+\]/g, '');
    const classes = [];
    base = base.replace(/\.([A-Za-z0-9_-]+)/g, (_, cls) => {
      classes.push(cls);
      return '';
    });
    const tag = base.trim();
    if (tag && el.tagName !== tag.toUpperCase()) return false;
    for (const cls of classes) if (!el._classes.has(cls)) return false;
    for (const m of attrMatches) {
      if (!el.attrs.has(m[1])) return false;
      if (m[2] !== undefined && el.attrs.get(m[1]) !== m[2]) return false;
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
      this.isRow = false;
      this.isHeading = false;
      this.isScroller = false;
      this.classList = {
        add: (...names) => { names.forEach(n => n && this._classes.add(n)); },
        remove: (...names) => { names.forEach(n => this._classes.delete(n)); },
        contains: name => this._classes.has(name),
      };
    }
    get isConnected() { return true; }
    get children() { return this.childNodes.filter(c => c.nodeType === 1); }
    get firstChild() { return this.childNodes[0] || null; }
    get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
    get className() { return Array.from(this._classes).join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get textContent() {
      if (this.isRow) counters.textContent += 1;
      return this._collectText();
    }
    _collectText() {
      let out = '';
      for (let i = 0; i < this.childNodes.length; i++) {
        const c = this.childNodes[i];
        out += c.nodeType === 3 ? c.nodeValue : c._collectText();
      }
      return out;
    }
    set textContent(v) {
      this.childNodes = [];
      if (v) this.appendChild(new TextNode(v));
    }
    setAttribute(k, v) {
      if (k === 'class') this.className = v;
      else this.attrs.set(k, String(v));
    }
    getAttribute(k) {
      if (k === 'class') return this.className;
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    hasAttribute(k) { return k === 'class' ? this._classes.size > 0 : this.attrs.has(k); }
    removeAttribute(k) {
      if (k === 'class') this._classes.clear();
      else this.attrs.delete(k);
    }
    appendChild(child) {
      this.childNodes.push(child);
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
      for (let i = 0; i < parts.length; i++) {
        if (matchPart(this, parts[i])) return true;
      }
      return false;
    }
    closest(selector) {
      counters.closest += 1;
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = node => {
        for (let i = 0; i < node.childNodes.length; i++) {
          const c = node.childNodes[i];
          if (c.nodeType === 1) {
            if (c.matches(selector)) out.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    getBoundingClientRect() {
      if (this.isHeading) counters.headingRect += 1;
      if (this.isScroller) counters.scrollerRect += 1;
      return { ...this.rect };
    }
    addEventListener() {}
    removeEventListener() {}
  }

  const documentElement = new ElementNode('html');
  const body = new ElementNode('body');
  documentElement.appendChild(body);
  const document = {
    documentElement,
    body,
    createElement: tag => new ElementNode(tag),
    createElementNS: (_ns, tag) => new ElementNode(tag),
    createTextNode: v => new TextNode(v),
    createDocumentFragment: () => ({ nodeType: 11, childNodes: [], appendChild(c) { this.childNodes.push(c); } }),
    contains: node => documentElement.contains(node),
    querySelector: sel => documentElement.querySelector(sel),
    querySelectorAll: sel => documentElement.querySelectorAll(sel),
    getElementById: id => documentElement.querySelector(`[id="${id}"]`),
    addEventListener() {},
    removeEventListener() {},
    createTreeWalker(root, whatToShow, filter) {
      counters.createTreeWalker += 1;
      const showEl = (whatToShow & SPEC_NODE_FILTER.SHOW_ELEMENT) !== 0;
      const showText = (whatToShow & SPEC_NODE_FILTER.SHOW_TEXT) !== 0;
      const accepted = [];
      const walk = node => {
        for (let i = 0; i < node.childNodes.length; i++) {
          const child = node.childNodes[i];
          if (child.nodeType === 1) {
            if (showEl) {
              counters.acceptNode += 1;
              const verdict = filter.acceptNode(child);
              if (verdict === SPEC_NODE_FILTER.FILTER_REJECT) continue;
              if (verdict === SPEC_NODE_FILTER.FILTER_ACCEPT) accepted.push(child);
            }
            walk(child);
          } else if (child.nodeType === 3 && showText) {
            counters.acceptNode += 1;
            if (filter.acceptNode(child) === SPEC_NODE_FILTER.FILTER_ACCEPT) accepted.push(child);
          }
        }
      };
      walk(root);
      let idx = 0;
      return { nextNode: () => (idx < accepted.length ? accepted[idx++] : null) };
    },
  };

  // Build 10 turns matching exact scale: 3,894 KaTeX, 93 `!`, 84 headings, ~232 KB text.
  const root = document.createElement('div');
  root.setAttribute('data-conversation-session', 'math-heavy');
  const scroller = document.createElement('div');
  scroller.setAttribute('data-conversation-scroll', '');
  scroller.isScroller = true;
  scroller.rect = { left: 40, top: 60, right: 1240, bottom: 860, width: 1200, height: 800 };
  scroller.scrollHeight = 48000;
  scroller.clientHeight = 800;
  scroller.scrollTop = 12000;
  root.appendChild(scroller);
  body.appendChild(root);

  const katexPerRow = [300, 300, 300, 300, 300, 300, 300, 300, 300, 1194]; // sum = 3894
  const bangsPerRow = [8, 8, 8, 8, 8, 8, 8, 8, 8, 21]; // sum = 93
  const headingsPerRow = [8, 8, 8, 8, 8, 8, 8, 8, 8, 12]; // sum = 84
  const proseChunk = '推导可得 ';

  const assistantRows = [];
  let totalTextBytes = 0;
  let totalKatex = 0;
  let totalHeadings = 0;
  let totalBangs = 0;

  for (let r = 0; r < 10; r++) {
    const turn = r + 1;
    const user = document.createElement('div');
    user.setAttribute('data-chat-flow-kind', 'user');
    user.setAttribute('data-chat-turn', String(turn));
    user.setAttribute('data-chat-node-key', `u${turn}`);
    user.rect = { left: 100, top: turn * 4000, right: 900, bottom: turn * 4000 + 40, width: 800, height: 40 };
    const bubble = document.createElement('div');
    bubble.setAttribute('data-message-bubble', '');
    bubble.textContent = `第 ${turn} 轮：请继续推导收敛速率与阶乘估计`;
    user.appendChild(bubble);
    scroller.appendChild(user);

    const row = document.createElement('div');
    row.setAttribute('data-chat-flow-kind', 'assistant');
    row.setAttribute('data-chat-turn', String(turn));
    row.setAttribute('data-chat-node-key', `a${turn}`);
    row.isRow = true;
    row.rect = { left: 100, top: turn * 4000 + 60, right: 900, bottom: turn * 4000 + 3900, width: 800, height: 3840 };

    const hCount = headingsPerRow[r];
    const kCount = katexPerRow[r];
    const bCount = bangsPerRow[r];
    const kPerSection = Math.floor(kCount / hCount);
    let kMade = 0;
    let bMade = 0;

    for (let h = 0; h < hCount; h++) {
      const hEl = document.createElement(h % 2 === 0 ? 'h2' : 'h3');
      hEl.isHeading = true;
      hEl.rect = { left: 100, top: turn * 4000 + 100 + h * 300, right: 900, bottom: turn * 4000 + 124 + h * 300, width: 800, height: 24 };
      hEl.textContent = `定理 ${turn}.${h + 1}：渐近展开与误差界`;
      row.appendChild(hEl);
      totalHeadings += 1;

      const p = document.createElement('p');
      const targetK = h === hCount - 1 ? kCount - kMade : kPerSection;
      for (let k = 0; k < targetK; k++) {
        p.appendChild(document.createTextNode(proseChunk));
        if (bMade < bCount && (k % Math.max(1, Math.floor(targetK / Math.max(1, bCount - bMade))) === 0)) {
          p.appendChild(document.createTextNode(` (n-${bMade})! `));
          bMade += 1;
          totalBangs += 1;
        }
        const katex = document.createElement('span');
        katex.className = 'katex';
        const math = document.createElement('math');
        const ann = document.createElement('annotation');
        ann.setAttribute('encoding', 'application/x-tex');
        ann.textContent = `\\sum_{j=0}^{n} \\frac{x^j}{j!}`;
        math.appendChild(ann);
        katex.appendChild(math);
        const khtml = document.createElement('span');
        khtml.className = 'katex-html';
        const base = document.createElement('span');
        base.className = 'base';
        for (const sym of ['∑', 'x', 'j', '/', 'j', '!']) {
          const s = document.createElement('span');
          s.className = 'mord';
          s.textContent = sym;
          base.appendChild(s);
        }
        khtml.appendChild(base);
        katex.appendChild(khtml);
        p.appendChild(katex);
        kMade += 1;
        totalKatex += 1;
      }
      row.appendChild(p);
    }
    scroller.appendChild(row);
    assistantRows.push(row);
    totalTextBytes += Buffer.byteLength(row._collectText(), 'utf8');
  }

  return {
    document, root, scroller, assistantRows, counters, resetCounters,
    summary: { rows: assistantRows.length, totalKatex, totalHeadings, totalBangs, totalTextKB: +(totalTextBytes / 1024).toFixed(1) },
  };
}

function measure(fn, runs = 5) {
  let total = 0;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    total += performance.now() - t0;
  }
  return +(total / runs).toFixed(2);
}

const dom = createBenchDOM();
console.log('Synthetic workload:', JSON.stringify(dom.summary));

// --- BEFORE algorithms (exact pre-fix implementations) ---
const coreApi = new Function('localStorage',
    loadSrc('i18n') + '\n' + loadSrc('core') + '\nreturn { textDigest, OWN_CLASS };')({
  getItem: () => null, setItem() {}, removeItem() {}
});

function beforeDecoratableTextNodes(root) {
  const walker = dom.document.createTreeWalker(root, SPEC_NODE_FILTER.SHOW_TEXT, {
    acceptNode(node) {
      return node.nodeValue && !node.parentElement.closest('pre,.katex,math,svg,.' + coreApi.OWN_CLASS) ?
          SPEC_NODE_FILTER.FILTER_ACCEPT : SPEC_NODE_FILTER.FILTER_REJECT;
    }
  });
  const nodes = [];
  let n;
  while ((n = walker.nextNode())) nodes.push(n);
  return nodes;
}

function beforeHasUntaggedReply(row) {
  const text = row.textContent || '';
  if (text.indexOf('!') < 0) return false;
  const walker = dom.document.createTreeWalker(row, SPEC_NODE_FILTER.SHOW_TEXT, {
    acceptNode(node) {
      return node && node.nodeValue &&
          !(node.parentElement && node.parentElement.closest('pre,.katex,math,svg,.' + coreApi.OWN_CLASS)) ?
          SPEC_NODE_FILTER.FILTER_ACCEPT : SPEC_NODE_FILTER.FILTER_REJECT;
    }
  });
  const pattern = /!(F?\d+)-(\d+)!/;
  let node;
  while ((node = walker.nextNode())) {
    let probe = node.nodeValue;
    let sibling = node.nextSibling, guard = 0;
    while (sibling && sibling.nodeType === 3 && guard < 4) {
      probe += sibling.nodeValue;
      guard += 1;
      if (pattern.exec(probe)) return true;
      sibling = sibling.nextSibling;
    }
    if (pattern.exec(probe)) return true;
  }
  return false;
}

function beforeOutlineRefresh() {
  // Exact pre-fix outline.refresh() DOM queries & layout measurements:
  // 1) applyOfficialHide -> findOfficialTurnRail(root/scroller/document)
  dom.root.querySelectorAll('nav');
  dom.scroller.querySelectorAll('nav');
  dom.document.querySelectorAll('nav');
  // 2) collectTurns -> flowNodes + per-row h1,h2,h3 + per-heading contentRatio + rowsAll
  const flowNodes = dom.root.querySelectorAll(
      '[data-chat-flow-kind="user"],[data-chat-flow-kind="steering"],' +
      '[data-chat-flow-kind="turn-trigger"],[data-chat-flow-kind="context"],' +
      '[data-chat-flow-kind="system"],[data-chat-flow-kind="assistant"],' +
      '[data-chat-flow-kind="assistant-step"]');
  for (let i = 0; i < flowNodes.length; i++) {
    const node = flowNodes[i];
    const kind = node.getAttribute('data-chat-flow-kind');
    if (kind === 'assistant' || kind === 'assistant-step') {
      const headings = node.querySelectorAll('h1,h2,h3');
      for (let j = 0; j < headings.length; j++) {
        headings[j].getBoundingClientRect();
        dom.scroller.getBoundingClientRect();
      }
    }
  }
  dom.root.querySelectorAll('[data-chat-turn]');
  dom.scroller.getBoundingClientRect();
}

function beforeSteadyCycle() {
  // 1) maintainAssistantRows (last 3 rows)
  for (let i = dom.assistantRows.length - 1; i >= dom.assistantRows.length - 3; i--) {
    const row = dom.assistantRows[i];
    const text = row.textContent || '';
    if (text.indexOf('!') >= 0) {
      coreApi.textDigest(text);
      beforeHasUntaggedReply(row);
    }
  }
  // 2) decorateAll (all 10 rows + outline.refresh)
  for (let i = 0; i < dom.assistantRows.length; i++) {
    const row = dom.assistantRows[i];
    coreApi.textDigest(row.textContent || '');
    beforeHasUntaggedReply(row);
  }
  beforeOutlineRefresh();
}

// --- AFTER algorithms (loaded live from src/*.js) ---
const winStub = {
  innerWidth: 1440, innerHeight: 900, console,
  setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
  requestAnimationFrame: () => 1, cancelAnimationFrame() {},
  addEventListener() {}, removeEventListener() {},
  getComputedStyle: () => ({ position: 'static' }),
};
const memStore = { getItem: () => null, setItem() {}, removeItem() {} };
const hostStub = {
  currentSessionId: () => 'math-heavy',
  currentSessionRoot: () => dom.root,
  sessionId: () => 'math-heavy',
  scrollContainer: () => dom.scroller,
  composerSeat: () => null,
  assistantRows: () => dom.assistantRows,
  query: sel => dom.root.querySelector(sel),
  queryAll: sel => dom.root.querySelectorAll(sel),
  inSession: el => !!el && dom.root.contains(el),
  isComposerTarget: () => false,
  rowOfNode: () => null,
  lastTurn: () => 10,
  chatSnapshot: () => ({ order: [], nodes: new Map() }),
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
  consumeOlder: () => false,
};

const afterBundle = new Function(
    'window', 'document', 'NodeFilter', 'localStorage', 'MutationObserver', 'React', 'h', 'require', 'hostStub',
    loadSrc('i18n') + '\n' +
    loadSrc('core') + '\n' +
    loadSrc('selection') + '\n' +
    loadSrc('decorations') + '\n' +
    loadSrc('app-lifetime') + '\n' +
    loadSrc('app-outline') + '\n' +
    loadSrc('app-session') + '\n' +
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
    loadSrc('app').replace(
        'return {start: start, dispose: dispose};',
        'return {start: start, dispose: dispose, outline: outline, decorateAll: decorateAll, maintainAssistantRows: maintainAssistantRows, hasUntaggedReply: hasUntaggedReply};'
    ) +
    '\nreturn { createApp, decoratableTextNodes };'
)(winStub, dom.document, SPEC_NODE_FILTER, memStore, class { observe() {} disconnect() {} }, null, null, null, hostStub);

const app = afterBundle.createApp({});
app.start(); // initial pass settles all rows

function report(label, beforeFn, afterFn, runs = 5) {
  dom.resetCounters();
  beforeFn();
  const beforeCounts = { ...dom.counters };
  const beforeMs = measure(beforeFn, runs);

  dom.resetCounters();
  afterFn();
  const afterCounts = { ...dom.counters };
  const afterMs = measure(afterFn, runs);

  const speedup = afterMs > 0 ? `${(beforeMs / afterMs).toFixed(1)}x` : '∞';
  console.log(`\n=== ${label} ===`);
  console.log(`  BEFORE: ${beforeMs} ms |`, JSON.stringify(beforeCounts));
  console.log(`  AFTER : ${afterMs} ms |`, JSON.stringify(afterCounts));
  console.log(`  SPEEDUP: ${speedup}`);
}

report(
    '1. decoratableTextNodes (10 rows, 3,894 KaTeX)',
    () => { for (const r of dom.assistantRows) beforeDecoratableTextNodes(r); },
    () => { for (const r of dom.assistantRows) afterBundle.decoratableTextNodes(r); },
    3
);

report(
    '2. hasUntaggedReply (10 rows, 93 factorial bangs)',
    () => { for (const r of dom.assistantRows) beforeHasUntaggedReply(r); },
    () => { for (const r of dom.assistantRows) app.hasUntaggedReply(r); },
    3
);

report(
    '3. outline.refresh() (84 headings, steady state)',
    () => beforeOutlineRefresh(),
    () => app.outline.refresh(),
    3
);

report(
    '4. Steady-state periodic sweep (maintainAssistantRows + decorateAll({safety: true}))',
    () => beforeSteadyCycle(),
    () => {
      app.maintainAssistantRows();
      app.decorateAll({ safety: true });
    },
    3
);

app.dispose();
