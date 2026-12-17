import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';

// Formula clips (!Fn-m!) end-to-end contract: the shared Markdown extractor,
// the host session projection + dynamic system-prompt context, the client
// source badge/capsule decoration, the 350ms hover preview, jump paging,
// reader fallback, ! completion and composer chip codec.
//
// Like the other suites, every browser fragment is loaded from source into a
// small synthetic scope; no host profile, server or browser is involved.
// Harness helper: every evaluated module body gets the i18n declarations in
// scope, exactly like the build's single `i18n` -> `core` concatenation.
const readSource = name => readFileSync(new URL(`../src/${name}.js`, import.meta.url), 'utf8');
const i18nSource = readSource('i18n');
const source = name => (name === 'i18n' ? i18nSource : i18nSource + '\n' + readSource(name));
const coreSource = source('core');
const selectionSource = source('selection');
const decorationsSource = source('decorations');
const pickerSource = source('app-picker');
const overlaysSource = source('app-overlays');
const composerSource = source('app-composer');
const readerSource = source('reader');
const appSource = source('app');
const chipDockSource = source('app-chip-dock');

const hostModule = await import('../index.mjs');

// ============================ synthetic DOM ============================
let activeDocument = null;

function parseSelector(selector) {
  return String(selector).split(',').map(part => part.trim()).filter(Boolean);
}

function matchesCompound(element, part) {
  let rest = part;
  const tag = /^([a-zA-Z][\w-]*)/.exec(rest);
  if (tag) {
    if (element.tagName.toLowerCase() !== tag[1].toLowerCase()) return false;
    rest = rest.slice(tag[0].length);
  }
  while (rest.length) {
    if (rest[0] === '.') {
      const hit = /^\.([\w-]+)/.exec(rest);
      if (!hit || !element.className.split(/\s+/).includes(hit[1])) return false;
      rest = rest.slice(hit[0].length);
      continue;
    }
    if (rest[0] === '[') {
      const hit = /^\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\]/.exec(rest);
      if (!hit) return false;
      if (!element.hasAttribute(hit[1])) return false;
      const wanted = hit[2] !== undefined ? hit[2] : hit[3] !== undefined ? hit[3] : hit[4];
      if (wanted !== undefined && element.getAttribute(hit[1]) !== wanted) return false;
      rest = rest.slice(hit[0].length);
      continue;
    }
    return false;
  }
  return true;
}

class FakeText {
  nodeType = 3;
  parentElement = null;
  parentNode = null;
  constructor(value) {
    this.nodeValue = String(value);
  }
  get length() { return this.nodeValue.length; }
  get textContent() { return this.nodeValue; }
  set textContent(value) { this.nodeValue = String(value); }
  get nextSibling() {
    const siblings = this.parentNode ? this.parentNode.children : [];
    return siblings[siblings.indexOf(this) + 1] || null;
  }
  appendData(value) { this.nodeValue += String(value); }
  remove() {
    if (!this.parentNode) return;
    const at = this.parentNode.children.indexOf(this);
    if (at >= 0) this.parentNode.children.splice(at, 1);
    this.parentNode = null;
    this.parentElement = null;
  }
  replaceWith(...nodes) {
    replaceNode(this, nodes);
  }
}

class FakeFragment {
  nodeType = 11;
  parentNode = null;
  parentElement = null;
  children = [];
  constructor() { this.children = []; }
  get firstChild() { return this.children[0] || null; }
  appendChild(node) {
    const child = typeof node === 'string' ? new FakeText(node) : node;
    child.parentNode = this;
    child.parentElement = null;
    this.children.push(child);
    return child;
  }
  get textContent() { return this.children.map(child => child.textContent).join(''); }
}

function replaceNode(node, replacements) {
  const parent = node.parentNode;
  if (!parent) return;
  const at = parent.children.indexOf(node);
  if (at < 0) return;
  const expanded = [];
  for (const replacement of replacements) {
    if (replacement == null) continue;
    if (replacement.nodeType === 11) expanded.push(...replacement.children);
    else expanded.push(replacement);
  }
  for (const child of expanded) {
    child.parentNode = parent;
    child.parentElement = parent.nodeType === 1 ? parent : null;
  }
  parent.children.splice(at, 1, ...expanded);
}

class FakeElement {
  nodeType = 1;
  children = [];
  attributes = new Map();
  style = {};
  parentNode = null;
  parentElement = null;
  className = '';
  rect = null;
  offsetWidth = 120;
  offsetHeight = 40;
  scrollTop = 0;
  clientHeight = 200;
  scrolled = false;
  listeners = new Map();
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = activeDocument;
  }
  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(handler);
  }
  removeEventListener(type, handler) {
    const set = this.listeners.get(type);
    if (set) set.delete(handler);
  }
  emit(type, data = {}) {
    let prevented = false, stopped = false;
    const event = {
      button: 0,
      preventDefault() { prevented = true; },
      stopPropagation() { stopped = true; },
      ...data
    };
    for (const handler of [...(this.listeners.get(type) || [])]) handler(event);
    event.defaultPrevented = prevented;
    event.propagationStopped = stopped;
    return event;
  }
  get classList() {
    const element = this;
    return {
      add(...names) {
        const current = new Set(element.className.split(/\s+/).filter(Boolean));
        names.forEach(name => current.add(name));
        element.className = [...current].join(' ');
      },
      remove(...names) {
        const drop = new Set(names);
        element.className =
            element.className.split(/\s+/).filter(name => name && !drop.has(name)).join(' ');
      },
      contains(name) { return element.className.split(/\s+/).includes(name); },
      toggle(name, force) {
        const present = element.className.split(/\s+/).includes(name);
        const wanted = force === undefined ? !present : !!force;
        if (wanted && !present) this.add(name);
        if (!wanted && present) this.remove(name);
        return wanted;
      }
    };
  }
  get firstChild() { return this.children[0] || null; }
  get childNodes() { return this.children; }
  get isConnected() {
    let node = this;
    while (node.parentNode) node = node.parentNode;
    return !!activeDocument && node === activeDocument.documentElement;
  }
  appendChild(node) {
    const child = typeof node === 'string' ? new FakeText(node) : node;
    this.children.push(child);
    child.parentNode = this;
    child.parentElement = this;
    return child;
  }
  append(...nodes) { nodes.forEach(node => this.appendChild(node)); }
  insertBefore(node, reference) {
    const at = reference ? this.children.indexOf(reference) : -1;
    if (at < 0) return this.appendChild(node);
    this.children.splice(at, 0, node);
    node.parentNode = this;
    node.parentElement = this;
    return node;
  }
  removeChild(node) {
    const at = this.children.indexOf(node);
    if (at >= 0) this.children.splice(at, 1);
    node.parentNode = null;
    node.parentElement = null;
    return node;
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  replaceWith(...nodes) { replaceNode(this, nodes); }
  after(node) {
    const parent = this.parentNode;
    if (!parent) return;
    parent.insertBefore(node, this.nextSibling);
  }
  get nextSibling() {
    const siblings = this.parentNode ? this.parentNode.children : [];
    return siblings[siblings.indexOf(this) + 1] || null;
  }
  setAttribute(key, value) {
    this.attributes.set(key, String(value));
    if (key === 'class') this.className = String(value);
  }
  getAttribute(key) { return this.attributes.has(key) ? this.attributes.get(key) : null; }
  hasAttribute(key) { return this.attributes.has(key); }
  removeAttribute(key) { this.attributes.delete(key); }
  get textContent() { return this.children.map(child => child.textContent).join(''); }
  set textContent(value) {
    this.children = [];
    if (value !== '') this.appendChild(new FakeText(value));
  }
  matches(selector) {
    return parseSelector(selector).some(part => matchesCompound(this, part));
  }
  closest(selector) {
    for (let node = this; node; node = node.parentNode) {
      if (node.nodeType === 1 && node.matches(selector)) return node;
    }
    return null;
  }
  contains(node) {
    for (let current = node; current; current = current.parentNode) {
      if (current === this) return true;
    }
    return false;
  }
  querySelectorAll(selector) {
    const hits = [];
    const walk = node => {
      for (const child of node.children) {
        if (child.nodeType !== 1) continue;
        if (child.matches(selector)) hits.push(child);
        walk(child);
      }
    };
    walk(this);
    return hits;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  getBoundingClientRect() {
    if (this.rect) return this.rect;
    const width = this.offsetWidth || 0;
    const height = this.offsetHeight || 0;
    return {left: 100, top: 100, right: 100 + width, bottom: 100 + height, width, height};
  }
  scrollIntoView() { this.scrolled = true; }
  focus() {}
  setSelectionRange() {}
}

function createDocument() {
  const documentElement = new FakeElement('html');
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  documentElement.appendChild(head);
  documentElement.appendChild(body);
  const documentListeners = new Map();
  const document = {
    documentElement,
    head,
    body,
    activeElement: null,
    addEventListener(type, handler) {
      if (!documentListeners.has(type)) documentListeners.set(type, new Set());
      documentListeners.get(type).add(handler);
    },
    removeEventListener(type, handler) {
      const set = documentListeners.get(type);
      if (set) set.delete(handler);
    },
    emit(type, data = {}) {
      let prevented = false, stopped = false;
      const event = {
        preventDefault() { prevented = true; },
        stopPropagation() { stopped = true; },
        ...data
      };
      for (const handler of [...(documentListeners.get(type) || [])]) handler(event);
      event.defaultPrevented = prevented;
      event.propagationStopped = stopped;
      return event;
    },
    createElement: tag => new FakeElement(tag),
    createTextNode: value => new FakeText(value),
    createDocumentFragment: () => new FakeFragment(),
    createRange() {
      return {
        startContainer: null,
        endContainer: null,
        startOffset: 0,
        endOffset: 0,
        setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
        setEnd(node, offset) { this.endContainer = node; this.endOffset = offset; },
        setStartBefore(node) { this.startContainer = node; this.startOffset = 0; },
        setEndAfter(node) { this.endContainer = node; this.endOffset = 0; },
        getBoundingClientRect() {
          return {left: 100, top: 100, right: 300, bottom: 140, width: 200, height: 40};
        }
      };
    },
    querySelector: selector => documentElement.querySelector(selector),
    querySelectorAll: selector => documentElement.querySelectorAll(selector),
    getElementById: id => documentElement.querySelectorAll(`[id="${id}"]`)[0] || null,
    createTreeWalker(root, _whatToShow, filter) {
      const nodes = [];
      const walk = node => {
        for (const child of node.children) {
          if (child.nodeType === 3) {
            const verdict = filter && typeof filter.acceptNode === 'function' ?
                filter.acceptNode(child) : 1;
            if (verdict === 1) nodes.push(child);
          } else if (child.nodeType === 1) {
            walk(child);
          }
        }
      };
      walk(root);
      let index = 0;
      return {
        nextNode() { return index < nodes.length ? nodes[index++] : null; }
      };
    }
  };
  documentElement.ownerDocument = document;
  head.ownerDocument = document;
  body.ownerDocument = document;
  activeDocument = document;
  return document;
}

function element(tag, props = {}, children = []) {
  const node = new FakeElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'className') node.className = value;
    else if (key === 'text') node.textContent = value;
    else node.setAttribute(key, value);
  }
  children.forEach(child => node.appendChild(child));
  return node;
}

function text(value) { return new FakeText(value); }

function katexDisplay(tex, extra = []) {
  const display = element('div', {className: 'katex-display'});
  const mathml = element('math');
  const annotation = element('annotation', {encoding: 'application/x-tex', text: tex});
  mathml.appendChild(annotation);
  display.appendChild(mathml);
  extra.forEach(child => display.appendChild(child));
  return display;
}

function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key)
  };
}

// Decorations only need Window globals for the global `document` binding.
const decorationDocument = createDocument();
const decorationApi = new Function(
    'document', 'NodeFilter', 'localStorage',
    coreSource + selectionSource + decorationsSource + `
    return {
      extractDisplayFormulas, isFormulaId, formulaChipId, formulaReaderItem,
      collectDomFormulas, buildFormulaMap, formulaDisplayUnambiguous, formulaListOf, createStore, isNote, isQuestion,
      decorateRowFormulas, decorateTokens, decorateReplyTags, unwrapRow,
      mergeSplitTokens, buildTextMap, resolveInMap, normalizeText,
      formulaDisplayUnambiguous,
      mergeUnderlineRects, syncUnifiedUnderlines,
      composerDraftScopes, draftDetectText,
      FORMULA_LEAD_LIMIT, truncateMathSafe, readHoverContextLimit, writeHoverContextLimit,
      HOVER_CONTEXT_LIMIT_KEY, HOVER_CONTEXT_PRESETS, HOVER_CONTEXT_DEFAULT
    };`)(decorationDocument, {SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2},
        memoryStorage());

const {
  extractDisplayFormulas, isFormulaId, formulaChipId, formulaReaderItem,
  collectDomFormulas, buildFormulaMap, formulaDisplayUnambiguous, formulaListOf,
  createStore, isNote, isQuestion,
  decorateRowFormulas, decorateTokens, unwrapRow, normalizeText,
  mergeUnderlineRects, syncUnifiedUnderlines,
  composerDraftScopes, draftDetectText,
  FORMULA_LEAD_LIMIT, truncateMathSafe, readHoverContextLimit, writeHoverContextLimit,
  HOVER_CONTEXT_LIMIT_KEY, HOVER_CONTEXT_PRESETS, HOVER_CONTEXT_DEFAULT
} = decorationApi;

// ======================= 1. Markdown extraction =======================
test('formula extraction: $$ single-line and multi-line blocks in document order', () => {
  const found = extractDisplayFormulas([
    '从牛顿第二定律出发',
    '',
    '$$',
    'F = ma',
    '$$',
    '',
    '再代入',
    '',
    '$$v = at$$',
    '',
    '以及',
    '\\[',
    'x = \\frac{1}{2}at^2',
    '\\]',
    '结束'
  ].join('\n'));
  assert.deepEqual(found.map(item => item.tex),
      ['F = ma', 'v = at', 'x = \\frac{1}{2}at^2']);
  assert.deepEqual(found.map(item => item.lead), ['从牛顿第二定律出发', '再代入', '以及']);
});

test('formula extraction: inline math, \\(...\\) and both code forms never contribute', () => {
  const markdown = [
    '行内 $x^2$ 与 \\(y^2\\) 不算行间公式',
    '行内代码 `$$fake$$` 也不算',
    '',
    '```python',
    'value = "$$not a formula$$"',
    '```',
    '',
    '~~~',
    '\\[also not\\]',
    '~~~',
    '',
    '```math',
    'E = mc^2',
    '```',
    '',
    '~~~math',
    '\\nabla \\cdot E = 0',
    '~~~'
  ].join('\n');
  assert.deepEqual(extractDisplayFormulas(markdown).map(item => item.tex),
      ['E = mc^2', '\\nabla \\cdot E = 0']);
});

test('formula extraction: escaped delimiters, empty bodies and unbalanced openers are ignored', () => {
  assert.deepEqual(extractDisplayFormulas('a \\$$not$$ b'), []);
  assert.deepEqual(extractDisplayFormulas('a \\(not\\) b'), []);
  assert.deepEqual(extractDisplayFormulas('$$\n$$'), []);
  assert.deepEqual(extractDisplayFormulas('$$'), []);
  assert.deepEqual(extractDisplayFormulas('未闭合\n\\[\nx + y'), []);
  // Two formulas on one line both count; the first one is never the second's lead.
  assert.deepEqual(extractDisplayFormulas('前面 $$x$$ 中间 $$y$$ 后面'),
      [{tex: 'x', lead: '前面'}, {tex: 'y', lead: '前面 中间'}]);
});

test('formula extraction: lead strips Markdown marks and is bounded at 360 chars', () => {
  assert.equal(FORMULA_LEAD_LIMIT, 360);
  assert.equal(hostModule.__internals.FORMULA_LEAD_LIMIT, 360);
  const [heading] = extractDisplayFormulas('## **重要** 结论\n\n$$x$$');
  assert.equal(heading.lead, '重要 结论');
  const [list] = extractDisplayFormulas('- 第一项 [链接](https://example.com)\n\n$$y$$');
  assert.equal(list.lead, '第一项 链接');
  const long = '很长的说明文字'.repeat(80);
  const [bounded] = extractDisplayFormulas(long + '\n\n$$z$$');
  assert.ok(bounded.lead.length <= 360, `lead is ${bounded.lead.length} chars`);
  assert.ok(bounded.lead.length > 80, 'lead preserves >80 chars up to 360');
  assert.ok(bounded.lead.endsWith('…'));
  const [longTex] = extractDisplayFormulas('$$\n' + 'x'.repeat(5000) + '\n$$');
  assert.equal(longTex.tex.length, 4000);
});

test('P1-4: inline code containing $$ never closes a display math block', () => {
  const md = ['$$', 'E = mc^2', '用 `$$` 收尾', '$$'].join('\n');
  const clientFound = extractDisplayFormulas(md);
  const hostFound = hostModule.__internals.extractDisplayFormulas(md);
  assert.deepEqual(hostFound, clientFound);
  assert.deepEqual(clientFound.map(item => item.tex), ['E = mc^2\n用 `$$` 收尾']);
});

test('P1-4: prose-prefixed \\[ never opens a multi-line block', () => {
  const md = ['说明文字 \\[ 不是公式', '', '$$x$$'].join('\n');
  const clientFound = extractDisplayFormulas(md);
  const hostFound = hostModule.__internals.extractDisplayFormulas(md);
  assert.deepEqual(hostFound, clientFound);
  assert.deepEqual(clientFound.map(item => item.tex), ['x']);
  // The same-line `\[...\]` form still works anywhere on the line.
  const inline = extractDisplayFormulas('以及 \\[x\\] 结尾');
  assert.deepEqual(hostModule.__internals.extractDisplayFormulas('以及 \\[x\\] 结尾'), inline);
  assert.deepEqual(inline.map(item => item.tex), ['x']);
  // A line-start `\[` still opens a block (only prose before it is rejected).
  const block = extractDisplayFormulas('以及\n\\[\nx = 1\n\\]');
  assert.deepEqual(block.map(item => item.tex), ['x = 1']);
  assert.deepEqual(block.map(item => item.lead), ['以及']);
});

test('P1-4: a bare \\[ or $$ is abandoned at a blank line and later formulas survive', () => {
  const bracket = ['\\[', '', '$$y$$'].join('\n');
  const bracketFound = extractDisplayFormulas(bracket);
  assert.deepEqual(hostModule.__internals.extractDisplayFormulas(bracket), bracketFound);
  assert.deepEqual(bracketFound.map(item => item.tex), ['y']);

  const dollar = ['前文 $$ 未闭合', '', '$$z$$'].join('\n');
  const dollarFound = extractDisplayFormulas(dollar);
  assert.deepEqual(hostModule.__internals.extractDisplayFormulas(dollar), dollarFound);
  assert.deepEqual(dollarFound.map(item => item.tex), ['z']);

  // A standalone `$$` line keeps its original multi-line semantics, blank
  // lines included.
  const standalone = extractDisplayFormulas(['$$', 'a', '', 'b', '$$'].join('\n'));
  assert.deepEqual(standalone.map(item => item.tex), ['a\n\nb']);
});

test('P1-4: a bare $$ is abandoned at a code fence and later formulas survive', () => {
  const md = ['前文 $$ 未闭合', '```js', 'const a = 1;', '```', '', '$$w$$'].join('\n');
  const clientFound = extractDisplayFormulas(md);
  const hostFound = hostModule.__internals.extractDisplayFormulas(md);
  assert.deepEqual(hostFound, clientFound);
  assert.deepEqual(clientFound.map(item => item.tex), ['w']);
});

test('formula ids: only F<turn>-<index> qualifies', () => {
  for (const id of ['F1-1', 'F2-10', 'F10-3']) assert.equal(isFormulaId(id), true, id);
  for (const id of ['1-1', 'N2-1', 'F0-1', 'F2-0', 'f2-1', 'F2-1x', '', null, undefined, 21])
    assert.equal(isFormulaId(id), false, String(id));
});

test('formula extraction: client and host implementations agree byte-for-byte', () => {
  const corpus = [
    'plain text',
    '$$x$$',
    'a $$x$$ b $$y$$ c',
    '$$\nF=ma\n$$',
    '\\[\nE=mc^2\n\\]',
    '```math\n\\frac{1}{2}\n```',
    '```js\n$$fake$$\n```',
    '`$$fake$$`',
    '$x$ and \\(y\\)',
    'a \\$$x$$ b',
    '```',
    'unclosed fence',
    '$$\n$$',
    '## 标题\n\n$$x^2$$',
    '$$\n' + 'z'.repeat(5000) + '\n$$'
  ];
  for (const markdown of corpus)
    assert.deepEqual(hostModule.__internals.extractDisplayFormulas(markdown),
        extractDisplayFormulas(markdown), markdown);
  for (const id of ['F1-1', 'F2-10', '1-1', 'N1-1', 'F0-2', null])
    assert.equal(hostModule.__internals.isFormulaId(id), isFormulaId(id), String(id));
});

// ====================== 2. host projection + prompt ======================
function foldEvents(events) {
  let state = hostModule.__internals.initFormulaState();
  for (const event of events) state = hostModule.__internals.foldFormulaState(state, event);
  return state;
}

test('host projection: turn/start records the paging seq without replacing formulas', () => {
  const initial = hostModule.__internals.initFormulaState();
  const started = hostModule.__internals.foldFormulaState(
      initial, {type: 'turn/start', seq: 7, data: {turn: 2}});
  assert.equal(started.formulas, initial.formulas);
  assert.equal(started.currentTurn, 2);
  assert.equal(started.turnSeq, 7);
  // An unrelated assistant event (reasoning only) keeps the SAME state reference.
  const reasoning = {
    type: 'assistant/message', seq: 8,
    data: {turn: 2, message: {content: [{type: 'reasoning', text: '$$fake$$'}]}}
  };
  assert.equal(hostModule.__internals.foldFormulaState(started, reasoning), started);
});

test('host projection: text blocks are numbered per turn and carry turn-seq/message-seq', () => {
  const state = foldEvents([
    {type: 'turn/start', seq: 4, data: {turn: 1}},
    {type: 'assistant/message', seq: 5, data: {turn: 1, message: {content: [
      {type: 'text', text: '引入\n\n$$a + b$$'},
      {type: 'tool-call', text: '$$ignored$$'}
    ]}}},
    {type: 'turn/start', seq: 9, data: {turn: 2}},
    {type: 'assistant/message', seq: 10, data: {turn: 2, message: {content: [
      {type: 'text', text: '结论\n\n$$c$$'}
    ]}}},
    {type: 'assistant/message', seq: 11, data: {turn: 2, message: {content: [
      {type: 'text', text: '补充\n\n$$d$$'}
    ]}}}
  ]);
  assert.deepEqual(state.formulas.map(item =>
    [item.id, item.turn, item.index, item.seq, item.messageSeq, item.tex]),
    [['F1-1', 1, 1, 4, 5, 'a + b'], ['F2-1', 2, 1, 9, 10, 'c'], ['F2-2', 2, 2, 9, 11, 'd']]);
  assert.deepEqual(state.formulas.map(item => item.lead), ['引入', '结论', '补充']);
});

test('host projection: stateSchema/wire validate structure and reuse the formulas array', () => {
  const projection = hostModule.__internals.annotateFormulasProjection;
  assert.equal(projection.key, 'annotateFormulas');
  assert.equal(projection.stateVersion, 3);
  assert.equal(projection.wire.summary, false);
  const state = foldEvents([
    {type: 'turn/start', seq: 1, data: {turn: 1}},
    {type: 'assistant/message', seq: 2, data: {turn: 1, message: {content: [
      {type: 'text', text: '$$x$$'}
    ]}}}
  ]);
  assert.equal(projection.stateSchema.parse(state), state);
  assert.equal(projection.wire.view(state), state.formulas);
  assert.equal(projection.wire.viewSchema.parse(state.formulas), state.formulas);
  assert.throws(() => projection.stateSchema.parse({formulas: [{id: '2-1'}]}));
  assert.throws(() => projection.wire.viewSchema.parse([{id: 'F1-1'}]));
});

test('host prompt: the static section retains annotation rules and adds formula rules', () => {
  const registered = {sections: [], contexts: [], effects: []};
  const ctx = {
    effect(register) { registered.effects.push(register()); },
    systemPrompt: {
      section(def) { registered.sections.push(def); },
      context(def) { registered.contexts.push(def); }
    }
  };
  assert.doesNotThrow(() => hostModule.apply(ctx));
  assert.equal(registered.effects.length, 2);
  const section = registered.sections[0];
  assert.equal(section.name, 'dsh-annotate:annotation-reference');
  assert.equal(section.order, 9000);
  assert.equal(section.interpolate, false);
  const lines = section.text.split('\n');
  assert.equal(lines.length, 2);
  assert.doesNotMatch(section.text, /\p{Script=Han}/u);
  const [annotations, formulas] = lines;
  assert.match(annotations, /^Annotations:.*!3-1!.*Answer the comment/);
  assert.match(annotations, /Start each contiguous answer with the current ID, not a history ID/);
  assert.match(annotations, /Do not repeat it in later paragraphs/);
  assert.match(annotations, /without brackets, backticks, or links\. Never invent IDs/);
  assert.match(formulas, /^Formula clips: The plugin numbers display equations; do not assign IDs yourself/);
  assert.match(formulas, /unindented block, with each \$\$ on its own line/);
  assert.match(formulas, /exact plain-text IDs.*Substitute !F2-1! into !F1-2!/);
  assert.match(formulas, /If no ID is known, describe the equation instead of guessing/);
  const context = registered.contexts[0];
  assert.equal(context.name, 'dsh-annotate:formula-clips');
  assert.equal(context.order, 9050);
  assert.equal(context.interpolate, false);
});

test('host prompt context: no session, no formulas or a throwing provider yields empty text', () => {
  const ctx = {
    effect(register) { register(); },
    systemPrompt: {section() {}, context(def) { ctx.registered = def; }}
  };
  hostModule.apply(ctx);
  const text = ctx.registered.text;
  assert.equal(text({}), '');
  assert.equal(text({session: {snapshotEvents: () => []}}), '');
  const throwing = {snapshotEvents() { throw new Error('cold'); }};
  assert.equal(text({session: throwing}), '');
});

test('host prompt context: projection state lists clips with flattened TeX', () => {
  const sessions = [];
  const ctx = {
    effect(register) { register(); },
    systemPrompt: {section() {}, context(def) { ctx.registered = def; }},
    inject(deps, callback) {
      assert.deepEqual(deps, ['sessionProjections']);
      return callback({
        sessionProjections: {
          register() {
            return Promise.resolve({
              stateOf(session) { return session.projectionState; },
              dispose() { return Promise.resolve(); }
            });
          }
        }
      });
    }
  };
  hostModule.apply(ctx);
  return new Promise(resolve => setImmediate(resolve)).then(() => {
    const session = {
      projectionState: {formulas: [
        {id: 'F2-1', turn: 2, index: 1, tex: 'x^2 +\n  y^2', lead: ''},
        {id: 'F2-2', turn: 2, index: 2, tex: 'z'.repeat(200), lead: ''}
      ]},
      snapshotEvents: () => []
    };
    sessions.push(session);
    const text = ctx.registered.text({agent: {session}});
    assert.match(text, /^Available formula clips from earlier replies/);
    assert.match(text, /- !F2-1! \(Turn 2\): x\^2 \+ y\^2/);
    assert.ok(text.includes('z'.repeat(139) + '…'));
    assert.ok(!text.includes('\n\n'), 'one compact line per clip');
  });
});

test('host prompt context: a log fallback covers a cold projection and keeps explicit old refs', () => {
  const formulas = [];
  for (let index = 1; index <= 62; index += 1)
    formulas.push({id: 'F1-' + index, turn: 1, index, tex: 't' + index, lead: ''});
  const events = [{type: 'turn/start', seq: 1, data: {turn: 1}}];
  for (let index = 1; index <= 62; index += 1) {
    events.push({type: 'assistant/message', seq: 2 + index, data: {turn: 1, message: {content: [
      {type: 'text', text: '$$t' + index + '$$'}
    ]}}});
  }
  // The user explicitly cites the oldest clip, which is outside the 60-row window.
  events.push({type: 'user/message', seq: 70, data: {content: [
    {type: 'text', text: '把 !F1-1! 和 !F1-3! 代入'}
  ]}});
  const ctx = {
    effect(register) { register(); },
    systemPrompt: {section() {}, context(def) { ctx.registered = def; }}
  };
  hostModule.apply(ctx);
  const text = ctx.registered.text({session: {snapshotEvents: () => events}});
  const lines = text.split('\n');
  // Last 60 rows are F1-3..F1-62; the explicit F1-1/F1-3 add only F1-1.
  assert.equal(lines.length, 1 + 61);
  assert.ok(text.includes('- !F1-1! (Turn 1): t1'));
  assert.ok(text.includes('- !F1-3! (Turn 1): t3'));
  // Original order: F1-1 precedes F1-4 which precedes F1-62.
  assert.ok(text.indexOf('!F1-1!') < text.indexOf('!F1-4!'));
  assert.ok(text.indexOf('!F1-4!') < text.indexOf('!F1-62!'));
});


// ==================== 3. two-source formula registry ====================
test('registry: matching TeX binds the projection entry to its DOM element', () => {
  const firstDisplay = katexDisplay('x^2 + y^2');
  const secondDisplay = katexDisplay('z');
  const row = element('div', {
    'data-chat-turn': '2', 'data-chat-node-key': 'row-2'
  }, [firstDisplay, secondDisplay]);
  decorationDocument.body.appendChild(row);
  const built = buildFormulaMap(
      [{id: 'F2-1', turn: 2, index: 1, seq: 11, messageSeq: 12, tex: 'x^2 + y^2', lead: '由勾股定理'},
        {id: 'F2-2', turn: 2, index: 2, seq: 13, messageSeq: 12, tex: 'z', lead: ''}],
      [{id: 'F2-1', turn: 2, index: 1, sourceTurn: 2, messageKey: 'row-2', messageSeq: 12,
        messageText: '$$x^2 + y^2$$\n\n$$z$$', tex: 'x^2 + y^2', element: firstDisplay},
        {id: 'F2-2', turn: 2, index: 2, sourceTurn: 2, messageKey: 'row-2', messageSeq: 12,
          messageText: '$$x^2 + y^2$$\n\n$$z$$', tex: 'z', element: secondDisplay}]);
  const first = built.map.get('F2-1');
  assert.equal(first.seq, 11, 'projection seq survives');
  assert.equal(first.lead, '由勾股定理', 'projection lead survives');
  assert.equal(first.tex, 'x^2 + y^2');
  assert.equal(first.element, firstDisplay, 'the same TeX at the same position binds');
  assert.equal(first.messageKey, 'row-2');
  assert.equal(built.rows.get('row-2')[0], first);
  assert.equal(built.map.get('F2-2').element, secondDisplay);
  // A turn with no DOM row at all keeps its projection entries, unbound.
  const lonely = buildFormulaMap(
      [{id: 'F2-1', turn: 2, index: 1, seq: 11, messageSeq: 12, tex: 'x^2 + y^2', lead: ''}],
      []);
  assert.equal(lonely.map.get('F2-1').element, null);
  assert.equal(lonely.map.get('F2-1').turn, 2);
  assert.deepEqual(formulaListOf(built.map).map(entry => entry.id), ['F2-1', 'F2-2']);
});

test('registry: a stale projection slot is never rebound by number alone', () => {
  // The turn's two halves disagree (2 projected, 1 rendered), so nothing binds.
  // The host counted an inline `$$b$$` the renderer renders as inline math, so
  // the DOM numbers the following display formula one lower than the host. The
  // ID must keep pointing at its projected formula (the reader still shows the
  // right TeX), and the DOM element must not be stamped with an ID it is not.
  const display = katexDisplay('c');
  const row = element('div', {'data-chat-turn': '1', 'data-chat-node-key': 'row-1'}, [display]);
  decorationDocument.body.appendChild(row);
  const built = buildFormulaMap(
      [{id: 'F1-1', turn: 1, index: 1, seq: 5, tex: 'b', lead: ''},
        {id: 'F1-2', turn: 1, index: 2, seq: 6, tex: 'c', lead: ''}],
      [{id: 'F1-1', turn: 1, index: 1, sourceTurn: 1, messageKey: 'row-1',
        tex: 'c', element: display}]);
  const first = built.map.get('F1-1');
  assert.equal(first.tex, 'b', 'the projected formula is not overwritten by the DOM');
  assert.equal(first.element, null, 'the mismatching element is not bound to this ID');
  assert.equal(built.rows.size, 0, 'and it is not reachable as a row badge');
  // The displacement shifts every later ID of the turn, so nothing after the
  // first disagreement binds either - no fallback number is invented.
  const second = built.map.get('F1-2');
  assert.equal(second.element, null, 'a later projected ID stays unbound');
  assert.equal(second.tex, 'c');
});

test('registry: repeated identical TeX binds by ordered position, not by value', () => {
  const first = katexDisplay('x');
  const second = katexDisplay('x');
  const row = element('div', {'data-chat-turn': '4', 'data-chat-node-key': 'row-4'}, [first, second]);
  decorationDocument.body.appendChild(row);
  const projected = [
    {id: 'F4-1', turn: 4, index: 1, seq: 1, messageSeq: 9, tex: 'x', lead: ''},
    {id: 'F4-2', turn: 4, index: 2, seq: 2, messageSeq: 9, tex: 'x', lead: ''}
  ];
  const source = '$$x$$\n\n$$x$$';
  const dom = [
    {id: 'F4-1', turn: 4, index: 1, sourceTurn: 4, messageKey: 'row-4', messageSeq: 9,
      messageText: source, tex: 'x', element: first},
    {id: 'F4-2', turn: 4, index: 2, sourceTurn: 4, messageKey: 'row-4', messageSeq: 9,
      messageText: source, tex: 'x', element: second}
  ];
  const built = buildFormulaMap(projected, dom);
  assert.equal(built.map.get('F4-1').element, first);
  assert.equal(built.map.get('F4-2').element, second);
  // A partially mounted turn cannot be aligned: two projected formulas but one
  // DOM element leaves the occurrence ambiguous, so nothing binds - a repeated
  // formula is never matched by value.
  const partial = buildFormulaMap(projected,
      [{id: 'F4-1', turn: 4, index: 1, sourceTurn: 4, messageKey: 'row-4', messageSeq: 9,
        messageText: source, tex: 'x', element: second}]);
  assert.equal(partial.map.get('F4-1').element, null);
  assert.equal(partial.map.get('F4-2').element, null);
  // A shifted/absent occurrence changes the list, so the turn stays unbound.
  const shifted = buildFormulaMap(projected,
      [{id: 'F4-1', turn: 4, index: 1, sourceTurn: 4, messageKey: 'row-4', messageSeq: 9,
        messageText: source, tex: 'y', element: second},
        {id: 'F4-2', turn: 4, index: 2, sourceTurn: 4, messageKey: 'row-4', messageSeq: 9,
          messageText: source, tex: 'x', element: first}]);
  assert.equal(shifted.map.get('F4-1').element, null);
  assert.equal(shifted.map.get('F4-2').element, null);
});

test('registry: a message whose display forms are not provable stays unbound', () => {
  // The reviewer's sample: an inline `$$x$$` in prose plus a quoted math fence
  // the extractor does not see. Projection and DOM both end up with one `x`,
  // but not the same one, so no badge may be attached.
  const inline = katexDisplay('x');
  const row = element('div', {'data-chat-turn': '1', 'data-chat-node-key': 'row-mixed'}, [inline]);
  decorationDocument.body.appendChild(row);
  const source = '说明 $$x$$ 是行内。\n\n> ```math\n> x\n> ```';
  const projected = [{id: 'F1-1', turn: 1, index: 1, seq: 4, messageSeq: 4, tex: 'x', lead: '说明'}];
  const dom = [{id: 'F1-1', turn: 1, index: 1, sourceTurn: 1, messageKey: 'row-mixed',
    messageSeq: 4, messageText: source, tex: 'x', element: inline}];
  const built = buildFormulaMap(projected, dom);
  assert.equal(built.map.get('F1-1').element, null,
      'inline/contained forms cannot be paired by count and TeX alone');
  assert.equal(built.rows.size, 0);
  // The same message with clean standalone forms does bind.
  const cleanSource = '说明如下。\n\n$$x$$';
  const clean = buildFormulaMap(
      [{id: 'F1-1', turn: 1, index: 1, seq: 4, messageSeq: 4, tex: 'x', lead: '说明如下。'}],
      [{id: 'F1-1', turn: 1, index: 1, sourceTurn: 1, messageKey: 'row-mixed',
        messageSeq: 4, messageText: cleanSource, tex: 'x', element: inline}]);
  assert.equal(clean.map.get('F1-1').element, inline);
});

test('registry: standalone formulas keep their badges alongside prose and file links', () => {
  const source = [
    '## Result', '',
    '- See [source](</workspace/example notes.tex#L4-L7>).',
    '  Continuation with $a$ inline.', '',
    '> Background only.', '',
    '    Ordinary indented code', '',
    '$$', 'x', '$$', '', '### More', '', '$$y$$'
  ].join('\n');
  const [first, second] = ['x', 'y'].map(tex => katexDisplay(tex));
  const row = element('div', {'data-chat-turn': '1', 'data-chat-node-key': 'row-prose'}, [first, second]);
  decorationDocument.body.appendChild(row);
  const projected = hostModule.__internals.foldFormulaEvents([
    {type: 'turn/start', seq: 1, data: {turn: 1}},
    {type: 'assistant/message', seq: 2, data: {turn: 1, step: 1,
      message: {content: [{type: 'text', text: source}]}}}
  ]).formulas;
  assert.deepEqual(projected.map(entry => [entry.id, entry.tex]), [['F1-1', 'x'], ['F1-2', 'y']]);
  const built = buildFormulaMap(projected, collectDomFormulas([row], undefined, () => ({seq: 2, text: source})));
  const entries = built.rows.get('row-prose');
  assert.ok(built.map.get('F1-1').element === first, 'F1-1 binds to the first formula');
  assert.ok(built.map.get('F1-2').element === second, 'F1-2 binds to the second formula');
  decorateRowFormulas(row, entries);
  assert.equal(first.getAttribute('data-dsh-anno-formula-id'), 'F1-1');
  assert.equal(second.getAttribute('data-dsh-anno-formula-id'), 'F1-2');
});

test('registry: top-level and aligned list formulas bind in Host order', () => {
  const source = [
    '$$', 'a', '$$', '',
    '- Unordered item', '  $$', '  b', '  $$', '  After the formula.', '',
    '1. **Ordered item**', '   First paragraph.', '', '   Second paragraph.',
    '   $$', '   c', '   $$', '   $$', '   d', '   $$',
    '2. Next item', '   $$', '   e', '   $$', '',
    '$$f$$'
  ].join('\n');
  const expected = ['a', 'b', 'c', 'd', 'e', 'f'];
  const displays = expected.map(tex => katexDisplay(tex));
  const row = element('div', {'data-chat-turn': '1', 'data-chat-node-key': 'row-list'}, displays);
  decorationDocument.body.appendChild(row);
  const projected = hostModule.__internals.foldFormulaEvents([
    {type: 'turn/start', seq: 3, data: {turn: 1}},
    {type: 'assistant/message', seq: 4, data: {turn: 1, step: 1,
      message: {content: [{type: 'text', text: source}]}}}
  ]).formulas;
  const ids = expected.map((_, i) => 'F1-' + (i + 1));
  assert.deepEqual(projected.map(entry => [entry.id, entry.tex]), ids.map((id, i) => [id, expected[i]]));
  const registry = buildFormulaMap(projected, collectDomFormulas([row], undefined, () => ({seq: 4, text: source})));
  decorateRowFormulas(row, registry.rows.get('row-list'));
  assert.deepEqual(displays.map(display => display.getAttribute('data-dsh-anno-formula-id')), ids);
});

test('registry: one row without a message seq never degrades its siblings', () => {
  const first = katexDisplay('a');
  const second = katexDisplay('b');
  const rowA = element('div', {'data-chat-turn': '1', 'data-chat-node-key': 'row-a'}, [first]);
  const rowB = element('div', {'data-chat-turn': '1', 'data-chat-node-key': 'row-b'}, [second]);
  decorationDocument.body.appendChild(rowA);
  decorationDocument.body.appendChild(rowB);
  const projected = [
    {id: 'F1-1', turn: 1, index: 1, seq: 10, messageSeq: 10, tex: 'a', lead: ''},
    {id: 'F1-2', turn: 1, index: 2, seq: 20, messageSeq: 20, tex: 'b', lead: ''}
  ];
  const dom = [
    // The first row's node has no finalNode: no provenance.
    {id: 'F1-1', turn: 1, index: 1, sourceTurn: 1, messageKey: 'row-a',
      tex: 'a', element: first},
    {id: 'F1-2', turn: 1, index: 2, sourceTurn: 1, messageKey: 'row-b', messageSeq: 20,
      messageText: '$$b$$', tex: 'b', element: second}
  ];
  const built = buildFormulaMap(projected, dom);
  assert.equal(built.map.get('F1-1').element, null, 'the row without evidence stays unbound');
  assert.equal(built.map.get('F1-2').element, second,
      'the row with evidence still binds its own formula');
  assert.deepEqual([...built.rows.keys()], ['row-b']);
});

test('registry: the display-form ambiguity detector is a conservative whitelist', () => {
  const clean = [
    '文本\n\n$$x$$',
    '文本\n\n$$\nx\n$$',
    '文本\n\n$$\nx\n\n y\n$$',
    '行内 \\(a+b\\) 与行内 $c$ 都不算行间公式',
    '## heading\n\n$$x$$',
    '- list item\n  continuation\n\n$$x$$',
    '> quote\n\n$$x$$',
    '    indented code without math\n\n$$x$$',
    '[source](</workspace/example.tex#L1>)\n\n$$x$$',
    '```js\nconst x = 1\n```\n\n$$x$$',
    // A list formula whose aligned TeX body starts like a list marker.
    '- Item\n  $$\n  \\begin{aligned}\n  a &= b \\\\\n  - 1 &= c\n  \\end{aligned}\n  $$',
    // A one-line `$$…$$` aligned to a column-0 list item's content column.
    '- Item\n  $$x$$',
    '1. Ordered item\n   $$x$$',
    '* Unordered item\n  $$y$$'
  ];
  clean.forEach(text => assert.equal(formulaDisplayUnambiguous(text), true, text));
  const ambiguous = [
    '',
    '   ',
    '前面 $$x$$ 中间',
    '**$$x$$**',
    '$$x$$ 尾巴',
    '> $$x$$',
    '- $$x$$',
    '- Item\n  $$\n  x\n $$',
    '- Item\n  $$\n   x\n  $$',
    '- Item\n  $$\n  x\n   $$',
    '- Item\n      $$\n      x\n      $$',
    '- Item\n\t$$\n\tx\n\t$$',
    '- Item\n  $$\n  ```math\n  $$',
    '- Item\n  $$\n  x\n- Another item\n  $$',
    '- Item\n\n  $$\n  x\n  $$',
    '- Item\n\nOutside paragraph\n  $$\n  x\n  $$',
    '- Item\n  - Nested item\n  $$\n  x\n  $$',
    'Paragraph\n2. Non-interrupting marker\n   $$\n   x\n   $$',
    '- - -\n  $$\n  x\n  $$',
    '    $$\n    x\n    $$',
    '## $$x$$',
    '> ```math\n> x\n> ```',
    '    $$x$$',
    '说明 $$x$$ 是行内。\n\n> ```math\n> x\n> ```',
    // A list continuation fence indented past the code threshold.
    '100. 条目\n\n     ```math\n     x\n     ```',
    '- 条目\n\n  ```math\n  x\n  ```',
    '- > 1. ~~~js\n  >    x\n  >    ~~~\n\n$$x$$',
    '```js\nx\n ```\n\n$$x$$\n\n```\n\n$$x$$',
    '$$\nx\n  $$',
    // A tab-only opener is indented code, not a top-level display block.
    '\t$$\nx\n$$',
    // A one-line list formula obeys the same guard as a block: no blank line
    // before it, exact content-column alignment, no tab, real list context.
    '1. Ordered item\n\n   $$x$$',
    '- Item\n   $$x$$',
    '- Item\n  \t$$x$$',
    '\t$$x$$',
    '- Item\n\t$$x$$',
    'Paragraph\n  $$x$$',
    'foo $$x$$',
    // Raw HTML renders as literal text, so its `$$` is not a block.
    '<div>\n$$x$$\n</div>',
    '[<span>source](</workspace/example.tex#L1>)\n\n$$x$$',
    '<div>\n[source](</workspace/example.tex#L1>)\n$$x$$\n</div>',
    '[source](</workspace/$$x$$.tex#L1>)\n\n$$x$$',
    // An unclosed display block or fence cannot be counted reliably either.
    '$$\nx',
    '```js',
    // A backtick fence whose info carries a backtick is text for the renderer
    // and a fence for the extractor: the two split the message differently.
    '```js`\n\n$$x$$\n\n```\n\n$$x$$',
    // A second `$$` run on one line has no proven pairing.
    '$$x$$ $$x$$',
    '$$a$$ $$b$$',
    // The backslash-bracket family and math fences are a different grammar;
    // mixing them lets two formulas swap source positions.
    '\\[\nx\n\\]',
    '前面 \\[x\\] 后面',
    '```math\nx\n```',
    // Two blocks separated by a blank-line block of another family.
    '$$x$$ $$x$$\n\n\\[\nx\n\n\\]\n\n\\[\nx\n\n\\]'
  ];
  ambiguous.forEach(text => assert.equal(formulaDisplayUnambiguous(text), false, text));
});

test('registry: without a projection the DOM keeps its historical numbering', () => {
  const display = katexDisplay('only');
  const row = element('div', {'data-chat-turn': '3', 'data-chat-node-key': 'row-3'}, [display]);
  decorationDocument.body.appendChild(row);
  const dom = [{id: 'F3-1', turn: 3, index: 1, sourceTurn: 3, messageKey: 'row-3',
    tex: 'only', element: display}];
  const absent = buildFormulaMap(null, dom);
  assert.equal(absent.map.get('F3-1').element, display);
  assert.equal(absent.rows.get('row-3')[0].id, 'F3-1');
  // An authoritative empty projection is not "unavailable": the host numbered
  // nothing, so no element may receive a number of its own.
  const empty = buildFormulaMap([], dom);
  assert.equal(empty.map.has('F3-1'), false);
  assert.equal(empty.rows.size, 0);
});

test('registry: step-process reply formulas number like the host; reasoning stays out', () => {
  function row(turn, key, displays, props = {}) {
    const node = element('div', {
      'data-chat-turn': String(turn), 'data-chat-node-key': key, ...props
    });
    displays.forEach(display => node.appendChild(display));
    return node;
  }
  const firstTurn = row(1, 'm1', [katexDisplay('c')]);
  const second = row(2, 'm2', [katexDisplay('a')]);
  // Folded "final answer only" layout: an assistant step's reply text and the
  // reasoning row share one `[data-step-process]`. The host numbers every
  // assistant/message text block, so the reply formula must be counted here;
  // the nested reasoning formula must still be dropped.
  const stepReasoning = element('div', {'data-chat-group-part': 'reasoning'},
      [katexDisplay('bad-reason')]);
  const stepBody = element('div', {'data-step-process-body': ''},
      [katexDisplay('step-answer'), stepReasoning]);
  const step = element('div', {'data-step-process': ''}, [stepBody]);
  const think = element('div', {'data-variant': 'think'}, [katexDisplay('bad-think')]);
  const tool = element('div', {'data-chat-flow-kind': 'tool'}, [katexDisplay('bad-tool')]);
  const quote = element('div', {className: 'dshAnnoQuoteBlock'}, [katexDisplay('bad-quote')]);
  const tip = element('div', {className: 'dshAnnoTip'}, [katexDisplay('bad-tip')]);
  second.append(think, step, tool, quote, tip);
  const secondMore = row(2, 'm3', [katexDisplay('b')]);
  const streaming = row(3, 'm4', [katexDisplay('d')], {'data-streaming': ''});
  [firstTurn, second, secondMore, streaming].forEach(node => decorationDocument.body.appendChild(node));
  const entries = collectDomFormulas([firstTurn, second, secondMore, streaming]);
  assert.deepEqual(entries.map(entry => [entry.id, entry.tex, entry.messageKey]),
      [['F1-1', 'c', 'm1'], ['F2-1', 'a', 'm2'], ['F2-2', 'step-answer', 'm2'],
        ['F2-3', 'b', 'm3']]);
});

test('registry: the folded step reply keeps the host projection ids', () => {
  const reply = katexDisplay('E = mc^2');
  const stepBody = element('div', {'data-step-process-body': ''}, [reply]);
  const step = element('div', {'data-step-process': ''}, [stepBody]);
  const row = element('div', {
    'data-chat-turn': '1', 'data-chat-node-key': 'm1', 'data-chat-flow-kind': 'assistant-step'
  }, [step]);
  decorationDocument.body.appendChild(row);
  const events = [
    {type: 'turn/start', seq: 1, data: {turn: 1}},
    {type: 'assistant/message', seq: 2, data: {turn: 1, step: 1,
      message: {content: [{type: 'text', text: '推导：\n\n$$\nE = mc^2\n$$'}]}}},
    {type: 'assistant/message', seq: 3, data: {turn: 1, step: 2,
      message: {content: [{type: 'text', text: '所以结论成立。'}]}}}
  ];
  const projected = hostModule.__internals.foldFormulaEvents(events).formulas;
  // The row's own message evidence: the assistant/message event seq plus the
  // message source text, exactly what the app resolver reads off the node.
  const built = buildFormulaMap(projected, collectDomFormulas([row], undefined, () => ({
    seq: 2, text: '推导：\n\n$$\nE = mc^2\n$$'
  })));
  assert.deepEqual(projected.map(entry => entry.id), ['F1-1'],
      'the host projection numbers the step reply formula');
  assert.deepEqual([...built.map.keys()], ['F1-1'],
      'the DOM numbering does not shift the host id');
  assert.equal(built.map.get('F1-1').element, reply);
  assert.equal(built.map.get('F1-1').messageKey, 'm1');
});

test('reader payload: a formula anchor carries fenced TeX and a lead fallback', () => {
  const item = formulaReaderItem({
    id: 'F2-1', turn: 2, tex: 'x^2', lead: '由上式', messageKey: 'm2'
  });
  assert.equal(item.id, 'F2-1');
  assert.equal(item.anchor.messageKey, 'm2');
  assert.equal(item.anchor.sourceTurn, 2);
  assert.equal(item.anchor.role, 'assistant');
  assert.equal(item.anchor.quote, '$$\nx^2\n$$');
  assert.equal(item.anchor.exact, '$$\nx^2\n$$');
  assert.equal(item.anchor.kind, 'math');
  assert.equal(item.anchor.formula, true);
  assert.equal(item.anchor.fallbackMarkdown, '由上式\n\n$$\nx^2\n$$');
  const bare = formulaReaderItem({id: 'F3-1', turn: 3, tex: 'y'});
  assert.equal(bare.anchor.fallbackMarkdown, '$$\ny\n$$');
});

// ================== 4. source badge + capsule decoration ==================
test('badge: a display formula gets a reversible Fn-m sup without a note mark', () => {
  const display = katexDisplay('x^2', [element('span', {className: 'katex-tag', text: '(1)'})]);
  const row = element('div', {
    'data-chat-turn': '2', 'data-chat-node-key': 'row-2'
  }, [display]);
  decorationDocument.body.appendChild(row);
  const entries = [{id: 'F2-1', turn: 2, index: 1, element: display, messageKey: 'row-2'}];

  decorateRowFormulas(row, entries);
  assert.equal(display.getAttribute('data-dsh-anno-formula-id'), 'F2-1');
  assert.equal(display.classList.contains('dshAnnoFormulaHost'), true);
  assert.equal(display.classList.contains('dshAnnoMark'), false);
  const group = display.querySelector('.dshAnnoDisplayTags');
  assert.ok(group);
  assert.equal(group.classList.contains('has-katex-tag'), true);
  const tags = display.querySelectorAll('sup.dshAnnoFormulaTag');
  assert.equal(tags.length, 1);
  const badge = tags[0];
  assert.equal(badge.textContent, 'F2-1');
  assert.equal(badge.getAttribute('data-dsh-anno-tag'), 'F2-1');
  assert.equal(badge.getAttribute('data-dsh-anno-type'), 'formula');
  assert.equal(badge.hasAttribute('data-dsh-anno-marker'), true);
  assert.equal(badge.classList.contains('dshAnnoMark'), false);

  // Running the pass again is idempotent: no duplicated badge.
  decorateRowFormulas(row, entries);
  assert.equal(display.querySelectorAll('sup.dshAnnoFormulaTag').length, 1);

  // A mixed row keeps the manual annotation tag and puts the formula first.
  const manual = element('sup', {className: 'dshAnnoOwn dshAnnoTag', text: '2-1'});
  const mixedGroup = element('span', {className: 'dshAnnoOwn dshAnnoDisplayTags'}, [manual]);
  display.appendChild(mixedGroup);
  decorateRowFormulas(row, entries);
  const mixed = display.querySelector('.dshAnnoDisplayTags');
  assert.deepEqual(mixed.children.map(child => child.textContent), ['F2-1', '2-1']);

  // Fully reversible: attributes, classes, tags and containers go away while
  // the formula internals remain byte-identical.
  unwrapRow(row);
  assert.equal(display.getAttribute('data-dsh-anno-formula-id'), null);
  assert.equal(display.classList.contains('dshAnnoFormulaHost'), false);
  assert.equal(display.querySelectorAll('sup.dshAnnoFormulaTag').length, 0);
  assert.equal(row.querySelector('.dshAnnoDisplayTags'), null);
  assert.equal(row.textContent, 'x^2(1)', 'the KaTeX content is untouched');
});

test('badge: a formula without a KaTeX tag keeps the default corner and drops the flag', () => {
  const display = katexDisplay('y');
  const row = element('div', {'data-chat-turn': '1', 'data-chat-node-key': 'r1'}, [display]);
  decorationDocument.body.appendChild(row);
  const group = element('span', {className: 'dshAnnoOwn dshAnnoDisplayTags has-katex-tag'});
  display.appendChild(group);
  decorateRowFormulas(row, [{id: 'F1-1', turn: 1, index: 1, element: display, messageKey: 'r1'}]);
  assert.equal(display.querySelector('.dshAnnoDisplayTags').classList.contains('has-katex-tag'),
      false);
});

test('capsule: valid formula refs become linked chips and unknown ones stay literal', () => {
  const store = createStore();
  store.load('formula-capsules');
  store.add({id: '2-1', turn: 2, c: 1, type: 'question', createdAt: 1,
    anchor: {quote: '问题'}});
  const row = element('p');
  row.appendChild(text('将 !F2-1! 代入 !F1-2!，另见 !2-1!。'));
  decorationDocument.body.appendChild(row);
  const lookup = id => (id === 'F2-1' ? {id: 'F2-1', tex: 'x^2'} : null);
  decorateTokens(row, store, false, lookup);
  const capsules = row.querySelectorAll('.dshAnnoFormulaRef');
  assert.equal(capsules.length, 1);
  const capsule = capsules[0];
  assert.equal(capsule.getAttribute('data-dsh-anno-formula-ref'), 'F2-1');
  assert.equal(capsule.getAttribute('data-dsh-anno-reply'), 'F2-1');
  assert.equal(capsule.getAttribute('data-dsh-anno-tag'), 'F2-1');
  assert.equal(capsule.classList.contains('dshAnnoReplyTag'), true);
  assert.equal(capsule.textContent, 'F2-1');
  assert.match(row.textContent, /!F1-2!/, 'an unknown F ref stays literal');
  assert.equal(row.querySelectorAll('[data-dsh-anno-reply="2-1"]').length, 1);
  assert.equal(row.querySelector('[data-dsh-anno-reply="2-1"]')
      .classList.contains('dshAnnoFormulaRef'), false);
});

test('capsule: a token split across text nodes is merged and decorated', () => {
  const row = element('p');
  row.appendChild(text('将 !F2'));
  row.appendChild(text('-1! 代入'));
  decorationDocument.body.appendChild(row);
  decorateReplyTagsForTest(row);
  function decorateReplyTagsForTest(target) {
    decorateTokens(target, createStore(), false,
        id => (id === 'F2-1' ? {id: 'F2-1'} : null));
  }
  const capsules = row.querySelectorAll('.dshAnnoFormulaRef');
  assert.equal(capsules.length, 1);
  assert.equal(capsules[0].getAttribute('data-dsh-anno-formula-ref'), 'F2-1');
  assert.equal(row.textContent, '将 F2-1 代入');
});

test('capsule: a sent user bubble uses the user variant with the same formula attributes', () => {
  const row = element('p');
  row.appendChild(text('参见 !F3-2! 的推导'));
  decorationDocument.body.appendChild(row);
  decorateTokens(row, createStore(), true, id => (id === 'F3-2' ? {id: 'F3-2'} : null));
  const capsule = row.querySelector('.dshAnnoFormulaRef');
  assert.ok(capsule);
  assert.equal(capsule.classList.contains('dshAnnoUserTag'), true);
  assert.equal(capsule.getAttribute('data-dsh-anno-user-tag'), 'F3-2');
  assert.equal(capsule.getAttribute('data-dsh-anno-formula-ref'), 'F3-2');
});

// ===================== 5. 350ms formula hover preview =====================
function overlayHarness(formulas = {}) {
  const document = createDocument();
  const window = {innerWidth: 1200, innerHeight: 800};
  const timers = new Map();
  const lifetime = {
    later(callback, delay, key) { timers.set(key, {callback, delay}); return key; },
    cancel(key) { timers.delete(key); },
    listen() { return () => {}; },
    frame(key, callback) { callback(); },
    add(disposer) { return disposer; },
    has(key) { return timers.has(key); },
    observe() {}, interval() {}, dispose() {}
  };
  const mounts = [];
  const unmounts = [];
  const api = new Function(
      'document', 'window', 'isNote', 'locationText', 'truncate', 'normalizeText',
      'truncateMathSafe', 'readHoverContextLimit',
      'isFormulaId', 'formulaChipId', 'markdownMount', 'markdownUnmount',
      overlaysSource + '\nreturn {createAnnotationOverlays};')(
      document, window, id => !!id && id.charAt(0) === 'N', () => '第1轮 · 助手',
      () => 'quote', normalizeText, truncateMathSafe, () => 180,
      isFormulaId, formulaChipId,
      (container, text, options) => { mounts.push({container, text, options}); return false; },
      container => { unmounts.push(container); });
  const store = {get: () => null};
  const actions = {
    getFormula(id) { return formulas[id] || null; },
    hideBar() {}, addAnnotation() {}, decorateAll() {}, deleteAnno() {},
    onPickChanged() {}
  };
  const host = {
    queryAll: () => [], composerSeat: () => null,
    inSession: () => true, isComposerTarget: () => true
  };
  const overlays = api.createAnnotationOverlays(host, lifetime, store, actions);
  const body = document.body;
  function fire(key) {
    const job = timers.get(key);
    if (!job) return false;
    timers.delete(key);
    job.callback();
    return true;
  }
  return {document, body, overlays, timers, fire, mounts, unmounts};
}

const formulaEntry = {id: 'F2-1', turn: 2, index: 1, tex: 'x^2 + y^2', lead: '由勾股定理'};

test('hover: a capsule opens its formula preview only after the 350ms dwell', () => {
  const harness = overlayHarness({'F2-1': formulaEntry});
  const capsule = element('span', {
    'data-dsh-anno-formula-ref': 'F2-1', 'data-dsh-anno-reply': 'F2-1',
    text: 'F2-1'
  });
  harness.body.appendChild(capsule);
  harness.overlays.onMouseOver({target: capsule, relatedTarget: null});
  // Nothing appears immediately: a fast sweep must not flash a card.
  assert.equal(harness.body.querySelector('.dshAnnoTip'), null);
  assert.equal(harness.timers.get('formulaTipShow').delay, 350);
  assert.equal(harness.fire('formulaTipShow'), true);

  const tip = harness.body.querySelector('.dshAnnoTip');
  assert.ok(tip);
  assert.equal(tip.classList.contains('is-formula'), true);
  assert.equal(tip.querySelector('.dshAnnoTipHead'), null, 'redundant head removed');
  assert.equal(tip.querySelector('.dshAnnoTipTitle'), null, 'redundant title removed');
  assert.equal(tip.textContent.includes('公式 F2-1'), false, 'no redundant id/turn heading');
  assert.equal(tip.querySelector('.dshAnnoTipLead').textContent, '由勾股定理');
  assert.equal(tip.querySelector('.dshAnnoTipFormula').textContent, 'x^2 + y^2');
  assert.equal(harness.mounts.length, 1);
  assert.equal(harness.mounts[0].text, '$$\nx^2 + y^2\n$$');
  assert.equal(harness.mounts[0].options.variant, 'compact');
  assert.equal(harness.overlays.formulaTipId(), 'F2-1');

  // Hovering the same capsule again keeps one card and cancels a pending hide.
  harness.overlays.onMouseOver({target: capsule, relatedTarget: null});
  assert.equal(harness.body.querySelectorAll('.dshAnnoTip').length, 1);
  assert.equal(harness.timers.has('formulaTipShow'), false);

  // Moving into the card keeps it; leaving it closes after 140ms.
  tip.emit('mouseenter');
  assert.equal(harness.timers.has('tipHide'), false);
  tip.emit('mouseleave');
  assert.equal(harness.timers.get('tipHide').delay, 140);
  harness.fire('tipHide');
  assert.equal(harness.body.querySelector('.dshAnnoTip'), null);
  assert.equal(harness.unmounts.length, 1, 'the tip React root is unmounted');
});

test('hover: leaving the capsule early or cancelling (click/scroll) never opens the card', () => {
  const harness = overlayHarness({'F2-1': formulaEntry});
  const capsule = element('span', {'data-dsh-anno-formula-ref': 'F2-1', text: 'F2-1'});
  const outside = element('div');
  harness.body.append(capsule, outside);

  harness.overlays.onMouseOver({target: capsule, relatedTarget: null});
  harness.overlays.onMouseOut({target: capsule, relatedTarget: outside});
  assert.equal(harness.timers.has('formulaTipShow'), false);
  assert.equal(harness.fire('formulaTipShow'), false);
  assert.equal(harness.body.querySelector('.dshAnnoTip'), null);

  harness.overlays.onMouseOver({target: capsule, relatedTarget: null});
  harness.overlays.cancelFormulaTip();
  assert.equal(harness.fire('formulaTipShow'), false);
  assert.equal(harness.body.querySelector('.dshAnnoTip'), null);
});

test('hover: composer chips preview their formula and unknown refs stay inert', () => {
  const harness = overlayHarness({'F2-3': {
    id: 'F2-3', turn: 2, index: 3, tex: '\\frac{1}{2}at^2', lead: ''
  }});
  const chip = element('span', {'data-composer-chip': 'annotate'}, [text('!F2-3!')]);
  const unknownChip = element('span', {'data-composer-chip': 'annotate'}, [text('!F9-9!')]);
  const unknownCapsule = element('span', {'data-dsh-anno-formula-ref': 'F9-9'});
  harness.body.append(chip, unknownChip, unknownCapsule);
  assert.equal(harness.overlays.onMouseOver({target: unknownChip}), undefined);
  assert.equal(harness.timers.has('formulaTipShow'), false);
  harness.overlays.onMouseOver({target: unknownCapsule});
  assert.equal(harness.timers.has('formulaTipShow'), false);
  harness.overlays.onMouseOver({target: chip});
  assert.equal(harness.timers.get('formulaTipShow').delay, 350);
  harness.fire('formulaTipShow');
  const tip = harness.body.querySelector('.dshAnnoTip');
  assert.equal(tip.querySelector('.dshAnnoTipHead'), null, 'no empty header when lead is empty');
  assert.equal(tip.querySelector('.dshAnnoTipLead'), null, 'no lead block when lead is empty');
  assert.equal(tip.textContent.includes('公式 F2-3'), false, 'no redundant title');
  assert.equal(tip.querySelector('.dshAnnoTipFormula').textContent, '\\frac{1}{2}at^2');
});

test('hover: moving from a capsule into its card keeps it open, another capsule swaps it', () => {
  const harness = overlayHarness({
    'F2-1': formulaEntry,
    'F2-2': {id: 'F2-2', turn: 2, index: 2, tex: 'z', lead: ''}
  });
  const first = element('span', {'data-dsh-anno-formula-ref': 'F2-1', text: 'F2-1'});
  const second = element('span', {'data-dsh-anno-formula-ref': 'F2-2', text: 'F2-2'});
  harness.body.append(first, second);
  harness.overlays.onMouseOver({target: first});
  harness.fire('formulaTipShow');
  const tip = harness.body.querySelector('.dshAnnoTip');
  const rich = tip.querySelector('.dshAnnoTipFormula');
  harness.overlays.onMouseOut({target: first, relatedTarget: rich});
  assert.equal(harness.timers.has('tipHide'), false, 'entering the card cancels the hide');
  assert.ok(harness.body.querySelector('.dshAnnoTip'));

  // Sweeping onto a different capsule immediately drops the old card and
  // re-arms the dwell for the new one.
  harness.overlays.onMouseOver({target: second});
  assert.equal(harness.body.querySelector('.dshAnnoTip'), null);
  assert.equal(harness.timers.get('formulaTipShow').delay, 350);
  harness.fire('formulaTipShow');
  assert.equal(harness.overlays.formulaTipId(), 'F2-2');
});

test('overlays: the composition root passes getFormula into the preview actions', () => {
  const call = /createAnnotationOverlays\(host, lifetime, store, \{([\s\S]*?)\}\);/
      .exec(appSource);
  assert.ok(call, 'createAnnotationOverlays call found');
  assert.match(call[1], /getFormula:\s*getFormula/,
      'without getFormula the 350ms hover preview resolves nothing and stays inert');
});

// ========================== 6. formula jump ==========================
const appApi = new Function('isFormulaId', 'formulaChipId',
    appSource + '\nreturn {createFormulaJump, formulaInteractionTarget};')(
    isFormulaId, formulaChipId);

function jumpHarness(entry, lookup) {
  const calls = {load: [], flash: [], decorate: 0, toast: []};
  const timers = [];
  const lifetime = {
    later(callback, delay, key) {
      if (key !== undefined) {
        const existing = timers.findIndex(item => item.key === key);
        if (existing >= 0) timers.splice(existing, 1);
      }
      timers.push({callback, delay, key});
      return key;
    },
    cancel(key) {
      const existing = timers.findIndex(item => item.key === key);
      if (existing >= 0) timers.splice(existing, 1);
    }
  };
  let target = null;
  const host = {
    query(selector) {
      const found = typeof lookup === 'function' ? lookup(selector) : null;
      return found || target;
    },
    loadThrough(seq) {
      calls.load.push(seq);
      if (entry && entry.__mounted) target = entry.__mounted;
      return Promise.resolve(true);
    }
  };
  const actions = {
    getFormula(id) { return entry && entry.id === id ? entry : null; },
    decorateAll() { calls.decorate += 1; },
    flash(node) { calls.flash.push(node); },
    toast(message) { calls.toast.push(message); },
    load(item) {
      if (item && Number.isSafeInteger(item.seq)) return host.loadThrough(item.seq);
      return false;
    }
  };
  return {
    jump: appApi.createFormulaJump(host, lifetime, actions),
    calls, timers, setTarget(node) { target = node; }
  };
}

test('jump: a live formula target scrolls and flashes without paging', () => {
  const document = createDocument();
  const harness = jumpHarness({id: 'F2-1', turn: 2, seq: 9});
  const display = element('div', {'data-dsh-anno-formula-id': 'F2-1'});
  document.body.appendChild(display);
  display.scrollIntoView = function() { this.scrolled = true; };
  harness.setTarget(display);
  assert.equal(harness.jump.jump('F2-1'), true);
  assert.equal(display.scrolled, true);
  assert.deepEqual(harness.calls.flash, [display]);
  assert.deepEqual(harness.calls.load, []);
});

test('jump: a formula on an unloaded turn pages through loadThrough(seq) then lands', async () => {
  const document = createDocument();
  const display = element('div', {'data-dsh-anno-formula-id': 'F2-1'});
  document.body.appendChild(display);
  display.scrollIntoView = function() { this.scrolled = true; };
  const harness = jumpHarness({id: 'F2-1', turn: 2, seq: 21, __mounted: display});
  harness.jump.jump('F2-1');
  assert.deepEqual(harness.calls.load, [21]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(harness.calls.decorate, 1, 'the newly mounted row is decorated');
  assert.deepEqual(harness.calls.flash, [display]);
  assert.equal(display.scrolled, true);
});

test('jump: an unknown formula reports it; a never-loading one stops after eight retries', () => {
  const unknown = jumpHarness(null);
  assert.equal(unknown.jump.jump('F9-9'), false);
  assert.match(unknown.calls.toast[0], /未找到公式 !F9-9!/);
  assert.deepEqual(unknown.calls.load, []);

  const never = jumpHarness({id: 'F2-1', turn: 2});
  never.jump.jump('F2-1');
  assert.equal(never.calls.load.length, 0, 'no seq means the caller tries no loader');
  assert.equal(never.timers.length, 1);
  for (let round = 0; round < 12 && never.timers.length; round += 1) {
    const job = never.timers.shift();
    job.callback();
  }
  assert.ok(never.calls.toast.some(message => /目标公式尚未加载/.test(message)));
});

test('jump: a formula inside a collapsed step group is expanded before landing', () => {
  const document = createDocument();
  const group = element('div', {'data-step-process': ''});
  const header = element('button', {'aria-expanded': 'false'});
  const body = element('div', {'data-step-process-body': ''});
  body.offsetHeight = 0;
  const display = element('div', {'data-dsh-anno-formula-id': 'F1-1'});
  display.offsetHeight = 0;
  body.appendChild(display);
  group.append(header, body);
  document.body.appendChild(group);
  const harness = jumpHarness({id: 'F1-1', turn: 1, seq: 3});
  harness.setTarget(display);
  let expanded = 0;
  header.click = function() {
    expanded += 1;
    header.setAttribute('aria-expanded', 'true');
    body.offsetHeight = 120;
    display.offsetHeight = 40;
  };

  assert.equal(harness.jump.jump('F1-1'), false, 'the first pass only opens the fold');
  assert.equal(expanded, 1);
  assert.equal(display.scrolled, false);
  assert.deepEqual(harness.calls.flash, []);
  assert.equal(harness.calls.load.length, 0, 'a mounted target never pages history');
  assert.equal(harness.timers.length, 1);
  assert.equal(harness.timers[0].delay, 300);

  harness.timers.shift().callback();
  assert.equal(expanded, 1, 'an already open group is never toggled again');
  assert.equal(display.scrolled, true);
  assert.deepEqual(harness.calls.flash, [display]);
});

test('jump: a reply row folded by the Turn process header is revealed first', () => {
  const document = createDocument();
  const control = element('button', {'data-turn-process': '2', 'aria-expanded': 'false'});
  const row = element('div', {'data-turn-process-hidden': '', 'data-chat-turn': '2'});
  row.offsetHeight = 0;
  const display = element('div', {'data-dsh-anno-formula-id': 'F2-2'});
  display.offsetHeight = 0;
  row.appendChild(display);
  document.body.append(control, row);
  const harness = jumpHarness({id: 'F2-2', turn: 2, seq: 5},
      selector => (selector === 'button[data-turn-process="2"]' ? control : null));
  harness.setTarget(display);
  let expanded = 0;
  control.click = function() {
    expanded += 1;
    control.setAttribute('aria-expanded', 'true');
    row.offsetHeight = 0;
    display.offsetHeight = 36;
  };

  assert.equal(harness.jump.jump('F2-2'), false);
  assert.equal(expanded, 1);
  assert.equal(display.scrolled, false);
  harness.timers.shift().callback();
  assert.equal(expanded, 1);
  assert.equal(display.scrolled, true);
  assert.deepEqual(harness.calls.flash, [display]);
});

test('formula target classification: capsule, source badge and composer chip', () => {
  const capsule = element('span', {'data-dsh-anno-formula-ref': 'F2-1'});
  const badge = element('sup', {className: 'dshAnnoTag dshAnnoFormulaTag',
    'data-dsh-anno-tag': 'F3-2'});
  const chip = element('span', {'data-composer-chip': 'annotate'}, [text('!F4-3!')]);
  const plain = element('span', {text: '!F2-1!'});
  const nested = element('em');
  capsule.appendChild(nested);
  assert.deepEqual(appApi.formulaInteractionTarget(nested),
      {id: 'F2-1', element: capsule});
  assert.deepEqual(appApi.formulaInteractionTarget(badge),
      {id: 'F3-2', element: badge});
  assert.deepEqual(appApi.formulaInteractionTarget(chip),
      {id: 'F4-3', element: chip});
  assert.equal(appApi.formulaInteractionTarget(plain), null);
});

// ====================== 7. reader fallback ======================
function readerHarness(chat) {
  const document = createDocument();
  const window = {
    innerWidth: 1200,
    innerHeight: 800,
    localStorage: memoryStorage(),
    CSS: {highlights: new Map()},
    Highlight: class { constructor(...ranges) { this.range = ranges[0]; this.ranges = ranges; } },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe() {}
      disconnect() {}
      takeRecords() { return []; }
    },
    addEventListener() {},
    removeEventListener() {}
  };
  const effects = [];
  const textProps = [];
  const React = {
    Fragment: Symbol('fragment'),
    createElement(type, props, ...children) {
      return {type, props: props || {}, children};
    },
    useLayoutEffect(effect) { effects.push(effect); }
  };
  function MarkdownText(props) {
    textProps.push(props.text);
    return {type: 'div', props: {className: 'md-text'},
      children: markdownParts(String(props.text))};
  }
  // Minimal official-like KaTeX DOM: a display formula is one atomic
  // .katex-display container with its TeX in the MathML annotation.
  function katexDisplay(tex) {
    return {
      type: 'div', props: {className: 'katex-display'},
      children: [{
        type: 'span', props: {className: 'katex'},
        children: [
          {type: 'span', props: {className: 'katex-mathml'},
            children: [{type: 'annotation', props: {encoding: 'application/x-tex'},
              children: [tex]}]},
          {type: 'span', props: {className: 'katex-html'}, children: ['x²']}
        ]
      }]
    };
  }
  function markdownParts(value) {
    const parts = [];
    const pattern = /\$\$([\s\S]+?)\$\$/g;
    let last = 0, hit;
    while ((hit = pattern.exec(value))) {
      if (hit.index > last) parts.push(value.slice(last, hit.index));
      parts.push(katexDisplay(hit[1].trim()));
      last = hit.index + hit[0].length;
    }
    if (last < value.length) parts.push(value.slice(last));
    return parts;
  }
  function renderNode(vnode, parent) {
    if (vnode == null || typeof vnode === 'boolean') return;
    if (Array.isArray(vnode)) { vnode.forEach(child => renderNode(child, parent)); return; }
    if (typeof vnode === 'string' || typeof vnode === 'number') {
      parent.appendChild(document.createTextNode(String(vnode)));
      return;
    }
    if (typeof vnode.type === 'function') { renderNode(vnode.type(vnode.props), parent); return; }
    if (typeof vnode.type !== 'string') { renderNode(vnode.children, parent); return; }
    const node = document.createElement(vnode.type);
    for (const [key, value] of Object.entries(vnode.props || {})) {
      if (key === 'className') node.className = value;
      else if (key === 'key' || key === 'children') continue;
      else node.setAttribute(key, value);
    }
    renderNode(vnode.children, node);
    parent.appendChild(node);
  }
  const roots = [];
  const require = name => {
    if (name === '@deepseek-ai/dsh-client-ui-primitives/client') return {MarkdownText};
    if (name === 'react-dom/client') {
      return {
        createRoot(body) {
          const root = {
            unmounts: 0,
            render(element) {
              body.children = [];
              renderNode(element, body);
              while (effects.length) effects.shift()();
            },
            unmount() { root.unmounts += 1; body.children = []; }
          };
          roots.push(root);
          return root;
        }
      };
    }
    throw new Error('Unexpected module: ' + name);
  };
  const ctx = {
    uiConversation: {
      binding() {
        return {target(name) { assert.equal(name, 'chat'); return {getSnapshot: () => chat}; }};
      }
    }
  };
  const api = new Function(
      'document', 'window', 'ctx', 'React', 'require',
      coreSource + '\n' + selectionSource + '\n' + readerSource +
          '\nreturn {createAnnotationReader};')(
      document, window, ctx, React, require);
  const reader = api.createAnnotationReader({ctx, React, require, document, window});
  const trigger = element('span');
  return {document, window, reader, trigger, roots, textProps,
    card: () => document.body.querySelector('.dshAnnoReader')};
}

test('reader: an unloaded formula turn renders the projection TeX fallback', () => {
  const chat = {nodes: new Map(), locations: {getTurn: () => []}};
  const harness = readerHarness(chat);
  const anchor = {
    messageKey: 'gone', sourceTurn: 2, role: 'assistant', kind: 'math',
    quote: '$$\nx^2\n$$', exact: '$$\nx^2\n$$', tex: 'x^2', formula: true,
    fallbackMarkdown: '由勾股定理\n\n$$\nx^2\n$$'
  };
  harness.reader.show(anchor, harness.trigger, {sessionId: 's1'});
  const card = harness.card();
  assert.ok(card);
  const body = card.querySelector('.dshAnnoReaderBody');
  assert.equal(body.hasAttribute('data-dsh-anno-reader-unavailable'), false,
      'reader body: ' + body.textContent);
  assert.ok(body.querySelector('[data-dsh-anno-reader-source="gone"]'));
  assert.ok(body.textContent.includes('由勾股定理'));
  assert.ok(body.textContent.includes('x^2'));
});

test('reader: a loaded turn renders its context and highlights the formula', () => {
  const text = '推导过程\n\n$$\nx^2\n$$\n';
  const chat = {
    nodes: new Map([['m2', {
      kind: 'assistant-step',
      data: {status: 'settled', blocks: [{kind: 'text', text}]}
    }]]),
    locations: {getTurn: () => ['m2']}
  };
  const harness = readerHarness(chat);
  const anchor = {
    messageKey: 'm2', sourceTurn: 2, role: 'assistant', kind: 'math',
    quote: '$$\nx^2\n$$', exact: '$$\nx^2\n$$', tex: 'x^2', formula: true,
    fallbackMarkdown: '$$\nx^2\n$$'
  };
  harness.reader.show(anchor, harness.trigger, {sessionId: 's1'});
  assert.ok(harness.card().querySelector('[data-dsh-anno-reader-source="m2"]'));
  assert.ok(harness.textProps.some(value => String(value).includes('推导过程')));
  // The whole display formula is marked for the block highlight and stays out
  // of the dashed-underline CSS Highlight (KaTeX glyph runs would break it up).
  const display = harness.card().querySelector('.katex-display');
  assert.equal(display.getAttribute('data-dsh-anno-reader-math'), '');
  assert.equal(harness.window.CSS.highlights.has('dsh-annotate-reader'), false,
      'the formula must not enter the underline Highlight');
});

test('formula annotation styles draw one dashed underline at the lowest edge', () => {
  const css = source('styles');
  const block = selector => {
    const pattern = new RegExp(
        selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}');
    const hit = pattern.exec(css);
    assert.ok(hit, 'missing style rule: ' + selector);
    return hit[1];
  };
  // Inline math: no fill / outline block, the outer .katex is an inline-block
  // whose ::after paints one line under the whole formula box.
  const inline = block('.dshAnnoMark.dshAnnoAtomic.katex');
  assert.match(inline, /display:\s*inline-block;/);
  assert.match(inline, /position:\s*relative;/);
  assert.match(inline, /border-bottom:\s*0;/);
  assert.match(inline, /text-decoration:\s*none;/);
  assert.match(inline, /background:\s*transparent;/);
  assert.match(inline, /outline:\s*none;/);
  const inlineLine = block('.dshAnnoMark.dshAnnoAtomic.katex::after');
  assert.match(inlineLine, /content:\s*''/);
  assert.match(inlineLine, /left:\s*0;\s*right:\s*0;/);
  assert.match(inlineLine, /bottom:\s*-2px;/);
  assert.match(inlineLine, /border-bottom:\s*1\.5px dashed var\(--dshAnnoAccent\)/);
  // Display math: the block keeps position:relative for the tag group and the
  // line respects the native \tag layout split.
  const display = block('.dshAnnoMark.dshAnnoAtomic.katex-display');
  assert.match(display, /border-bottom:\s*0;/);
  assert.match(display, /background:\s*transparent;/);
  assert.match(display, /box-shadow:\s*none;/);
  assert.match(display, /padding-bottom:\s*3px;/);
  const displayInner = block('.dshAnnoMark.dshAnnoAtomic.katex-display:not(:has(.tag)) > .katex');
  assert.match(displayInner, /display:\s*inline-block;/);
  assert.match(displayInner, /max-width:\s*100%;/);
  const displayInnerLine =
      block('.dshAnnoMark.dshAnnoAtomic.katex-display:not(:has(.tag)) > .katex::after');
  assert.match(displayInnerLine, /left:\s*0;\s*right:\s*0;/);
  assert.match(displayInnerLine, /bottom:\s*0;/);
  assert.match(displayInnerLine, /border-bottom:\s*1\.5px dashed var\(--dshAnnoAccent\)/);
  const taggedLine = block('.dshAnnoMark.dshAnnoAtomic.katex-display:has(.tag)::after');
  assert.match(taggedLine, /left:\s*0;\s*right:\s*0;/);
  assert.match(taggedLine, /bottom:\s*0;/);
  assert.match(taggedLine, /border-bottom:\s*1\.5px dashed var\(--dshAnnoAccent\)/);
  // KaTeX 0.18's native tag class is .katex-tag: keep the inner .katex block
  // (so the number stays right-aligned) and move the line to the outer block.
  assert.match(block('.dshAnnoMark.dshAnnoAtomic.katex-display:has(.katex-tag) > .katex'),
      /display:\s*block;/);
  assert.match(block('.dshAnnoMark.dshAnnoAtomic.katex-display:has(.katex-tag) > .katex::after'),
      /content:\s*none;/);
  const tagged18Line = block('.dshAnnoMark.dshAnnoAtomic.katex-display:has(.katex-tag)::after');
  assert.match(tagged18Line, /bottom:\s*0;/);
  assert.match(tagged18Line, /border-bottom:\s*1\.5px dashed var\(--dshAnnoAccent\)/);
  // No formula annotation may reintroduce a block fill, outline or left bar.
  assert.doesNotMatch(css, /dshAnnoMark\.dshAnnoAtomic\.katex[^{]*\{[^}]*outline:\s*1px solid/);
  assert.doesNotMatch(css, /dshAnnoAtomic[^{]*\{[^}]*inset 2\.5px/);
  // And no atomic formula rule may reintroduce a per-glyph baseline border.
  assert.doesNotMatch(inline, /border-bottom:\s*1\.5px dashed/);
  assert.doesNotMatch(display, /border-bottom:\s*1\.5px dashed/);
});

test('reader formula styles use the same lowest-edge dashed underline', () => {
  const start = readerSource.indexOf('style.textContent = [');
  assert.ok(start >= 0, 'missing reader style sheet');
  const end = readerSource.indexOf('].join("");', start);
  assert.ok(end > start, 'missing reader style sheet end');
  const readerCss = readerSource.slice(start, end).split('\n')
      .map(line => line.trim())
      .filter(line => line.startsWith("'"))
      .map(line => {
        const hit = /^'((?:[^'\\]|\\.)*)'/.exec(line);
        return hit ? hit[1] : '';
      }).join('');
  assert.match(readerCss,
      /\.dshAnnoReaderBody \.katex\[data-dsh-anno-reader-math\]\s*\{[^}]*display:\s*inline-block;[^}]*position:\s*relative;/);
  assert.match(readerCss,
      /\.dshAnnoReaderBody \.katex\[data-dsh-anno-reader-math\]::after\s*\{[^}]*left:\s*0;[^}]*right:\s*0;[^}]*bottom:\s*-2px;[^}]*border-bottom:\s*1\.5px dashed var\(--dsw-alias-state-business-primary,#5686fe\)/);
  assert.match(readerCss,
      /\.dshAnnoReaderBody \.katex-display\[data-dsh-anno-reader-math\]\s*\{[^}]*position:\s*relative;[^}]*padding-bottom:\s*3px;/);
  assert.match(readerCss,
      /\.dshAnnoReaderBody \.katex-display\[data-dsh-anno-reader-math\]:not\(:has\(\.tag\)\)>\.katex\s*\{[^}]*display:\s*inline-block;[^}]*max-width:\s*100%;/);
  assert.match(readerCss,
      /:not\(:has\(\.tag\)\)>\.katex::after,\s*\.dshAnnoReaderBody \.katex-display\[data-dsh-anno-reader-math\]:has\(\.tag\)::after\s*\{[^}]*left:\s*0;[^}]*right:\s*0;[^}]*bottom:\s*0;[^}]*border-bottom:\s*1\.5px dashed var\(--dsw-alias-state-business-primary,#5686fe\)/);
  // KaTeX 0.18's .katex-tag gets the same treatment: inner block preserved,
  // one line on the outer .katex-display.
  assert.match(readerCss,
      /:has\(\.katex-tag\)>\.katex\{display:block;\}/);
  assert.match(readerCss,
      /:has\(\.katex-tag\)>\.katex::after\{content:none;\}/);
  assert.match(readerCss,
      /:has\(\.katex-tag\)::after\{[^}]*bottom:0;[^}]*border-bottom:1\.5px dashed var\(--dsw-alias-state-business-primary,#5686fe\)/);
  // The reader formula container must not paint a fill, outline or box bar.
  assert.doesNotMatch(readerCss,
      /data-dsh-anno-reader-math\][^{]*\{[^}]*(?:background|outline|box-shadow):/);
});

// ================= 8. bang completion + composer codec =================
const pickerApi = new Function('isNote', 'isQuestion', 'isFormulaId', 'normalizeText',
    pickerSource + '\nreturn {filterPickerCandidates};')(
    isNote, id => !!id && id.charAt(0) !== 'F', isFormulaId, normalizeText);

const pickerFormulas = [
  {id: 'F2-1', turn: 2, index: 1, tex: 'x^2 + y^2', lead: '平方和'},
  {id: 'F2-2', turn: 2, index: 2, tex: '\\frac{1}{2}', lead: ''},
  {id: 'F10-3', turn: 10, index: 3, tex: '\\nabla \\cdot E', lead: '高斯定理'}
];

test('picker: formula clips are offered after notes and match id/turn/lead/tex', () => {
  const names = query => pickerApi.filterPickerCandidates([], query, {formulas: pickerFormulas})
      .map(candidate => candidate.token);
  assert.deepEqual(names(''), ['!F2-1!', '!F2-2!', '!F10-3!']);
  assert.deepEqual(names('!f2!'), ['!F2-1!', '!F2-2!']);
  assert.deepEqual(names('2-1'), ['!F2-1!']);
  assert.deepEqual(names('平方'), ['!F2-1!']);
  assert.deepEqual(names('nabla'), ['!F10-3!']);
  assert.deepEqual(names('10'), ['!F10-3!']);
  assert.deepEqual(names('没有'), []);
  const [first] = pickerApi.filterPickerCandidates([], 'f2-1', {formulas: pickerFormulas});
  assert.equal(first.kind, 'formula');
  assert.equal(first.hint, '行间公式');
  assert.equal(first.label, '平方和 · x^2 + y^2');
  assert.equal(first.inDraft, false);
  const [draft] = pickerApi.filterPickerCandidates([], 'f2-1', {
    formulas: pickerFormulas, draft: '!F2-1!'
  });
  assert.equal(draft.inDraft, true);

  // Formula clips stay after pending questions, the batch entry and notes.
  const mixed = pickerApi.filterPickerCandidates([
    {id: '2-1', type: 'question', anchor: {quote: '问题'}},
    {id: 'N2-1', type: 'note', note: '笔记', anchor: {quote: '引文'}}
  ], '', {formulas: pickerFormulas});
  assert.deepEqual(mixed.map(candidate => candidate.kind),
      ['pending', 'note', 'formula', 'formula', 'formula']);
});

// A formula-id prefix must never fall back to fuzzy text matching: otherwise a
// TeX body or note that merely contains `f` and `3` stays in the popup.
const prefixFormulas = [
  {id: 'F1-1', turn: 1, index: 1, tex: '\\frac{1}{3}', lead: ''},
  {id: 'F1-3', turn: 1, index: 3, tex: 'x^3', lead: ''},
  {id: 'F3-1', turn: 3, index: 1, tex: 'f(x_3)', lead: 'mc² 动能'},
  {id: 'F3-2', turn: 3, index: 2, tex: 'f = 3', lead: ''},
  {id: 'F30-1', turn: 30, index: 1, tex: 'v_3', lead: '第三十个'}
];
const prefixItems = [
  {id: '1-1', type: 'question', anchor: {quote: 'f 与 3 的普通追问'}},
  {id: '2-1', type: 'question', anchor: {quote: '无关追问'}},
  {id: 'N1-1', type: 'note', note: 'f3 私人笔记'}
];

test('picker: a formula-id prefix matches IDs only, never TeX or note text', () => {
  const candidates = query => pickerApi.filterPickerCandidates(prefixItems, query, {formulas: prefixFormulas});
  const tokens = query => candidates(query).map(candidate => candidate.token);

  // `!F` offers every formula clip and nothing else.
  assert.deepEqual(tokens('!F'), ['!F1-1!', '!F1-3!', '!F3-1!', '!F3-2!', '!F30-1!']);
  assert.deepEqual(tokens('!f'), tokens('!F'));
  assert.ok(candidates('!F').every(candidate => candidate.kind === 'formula'),
      'pending questions, the batch entry and notes are all filtered out');

  // `!F3` keeps F3-*/F30-* but must drop F1-1 (\frac{1}{3}) and F1-3 (x^3).
  assert.deepEqual(tokens('!F3'), ['!F3-1!', '!F3-2!', '!F30-1!']);
  assert.deepEqual(tokens('!f3'), ['!F3-1!', '!F3-2!', '!F30-1!']);
  // `!F3-` narrows to the third turn, dropping F30-1.
  assert.deepEqual(tokens('!F3-'), ['!F3-1!', '!F3-2!']);
  // `!F3-2` narrows to one exact ID prefix.
  assert.deepEqual(tokens('!F3-2'), ['!F3-2!']);

  // Keyword queries keep the existing fuzzy behaviour over lead/tex/id.
  assert.deepEqual(tokens('mc'), ['!F3-1!']);
  assert.deepEqual(tokens('动能'), ['!F3-1!']);
  assert.deepEqual(tokens('frac'), ['!F1-1!']);
  assert.deepEqual(tokens('第三十'), ['!F30-1!']);
  // An empty query still lists every candidate family.
  assert.deepEqual(pickerApi.filterPickerCandidates(prefixItems, '!', {formulas: prefixFormulas})
      .map(candidate => candidate.kind), ['pending', 'pending', 'batch', 'note',
    'formula', 'formula', 'formula', 'formula', 'formula']);
});

function composerHarness(entry) {
  const store = createStore();
  store.load('formula-composer');
  const calls = {insertReference: [], insertText: [], deleted: 0, toasts: []};
  let snapshot = {draft: '', draftRev: 1, phase: 'idle', occurrences: []};
  const shell = {
    state: {getSnapshot: () => snapshot},
    insertText(value, span) {
      calls.insertText.push({value, span});
      const start = span && span.start, end = span && span.end;
      snapshot = {
        ...snapshot,
        draft: snapshot.draft.slice(0, start) + value + snapshot.draft.slice(end),
        draftRev: snapshot.draftRev + 1
      };
      return true;
    },
    insertReference(reference, span) {
      calls.insertReference.push({reference, span});
      return true;
    },
    setDraft(value) {
      snapshot = {...snapshot, draft: value, draftRev: snapshot.draftRev + 1};
    }
  };
  const host = {
    shellOf: () => shell,
    readSnapshot: () => snapshot,
    lastTurn: () => 2,
    draftProjection: () => [],
    insertText(target, value, span) {
      return target.insertText(value, span) === true;
    },
    registerSource(source) { host.source = source; }
  };
  const timers = new Map();
  const lifetime = {
    later(callback, delay, key) { timers.set(key, {callback, delay}); return key; },
    cancel(key) { timers.delete(key); }
  };
  const actions = {
    getFormula(id) { return entry && entry.id === id ? entry : null; },
    detectSent() {},
    anchorRectOf() { return null; },
    toast(message) { calls.toasts.push(message); },
    onDeleted() { calls.deleted += 1; },
    scheduleChipDock() {},
    stripTitles() {},
    jumpTo() {}
  };
  const api = new Function(
      'isNote', 'isQuestion', 'isFormulaId', 'annotationRowText', 'scheduleComposerUxScan',
      composerSource + '\nreturn {createComposer};')(
      isNote, isQuestion, isFormulaId, id => id, composer => composer.schedule());
  const composer = api.createComposer(host, lifetime, store, actions);
  return {composer, calls, shell, host, timers,
    snapshot: () => snapshot, setDraft(value) {
      snapshot = {...snapshot, draft: value, draftRev: snapshot.draftRev + 1};
    }};
}

test('composer: a typed formula token becomes a native chip and the codec sends !Fn-m!', async () => {
  const entry = {id: 'F2-1', turn: 2, index: 1, tex: 'x^2', lead: ''};
  const harness = composerHarness(entry);
  harness.composer.register();
  assert.equal(typeof harness.host.source.codec.serialize, 'function');
  assert.equal(harness.host.source.codec.clipboardText('F2-1'), '!F2-1!');
  assert.equal(await harness.host.source.codec.serialize('F2-1'), ' !F2-1! ');
  // Valid formula IDs serialize/copy even before getFormula() resolves.
  assert.equal(harness.host.source.codec.clipboardText('F9-9'), '!F9-9!');
  assert.equal(await harness.host.source.codec.serialize('F9-9'), ' !F9-9! ');
  // Unknown non-formula IDs still serialize/copy to empty string.
  assert.equal(harness.host.source.codec.clipboardText('9-9'), '');
  assert.equal(await harness.host.source.codec.serialize('9-9'), '');

  harness.setDraft('将 !F2-1! 代入');
  harness.composer.scan();
  assert.equal(harness.calls.insertReference.length, 1);
  assert.deepEqual(harness.calls.insertReference[0].reference, {
    source: 'annotate', ref: 'F2-1', label: 'F2-1', appearance: 'session',
    clipboardText: '!F2-1!'
  });

  // A stale formula id is left as literal text.
  harness.setDraft('!F9-9!');
  harness.composer.scan();
  assert.equal(harness.calls.insertReference.length, 1);
});

test('composer: deleting a formula chip unbinds the occurrence without toasting', () => {
  const entry = {id: 'F2-1', turn: 2, index: 1, tex: 'x^2', lead: ''};
  const harness = composerHarness(entry);
  harness.setDraft('!F2-1! ');
  assert.equal(harness.composer.deleteAnno('F2-1', null), true);
  assert.equal(harness.snapshot().draft, '');
  assert.deepEqual(harness.calls.toasts, []);
  assert.equal(harness.calls.deleted, 1);

  // With a host occurrence id the unlink is occurrence-targeted.
  const occurrence = {source: 'annotate', ref: 'F2-2', offset: 0, length: 7, occurrenceId: 3};
  const entryTwo = {id: 'F2-2', turn: 2, index: 2, tex: 'y', lead: ''};
  const second = composerHarness(entryTwo);
  second.setDraft('!F2-2! ');
  second.snapshot().occurrences.push(occurrence);
  assert.equal(second.composer.deleteAnno('F2-2', null, occurrence), true);
  assert.equal(second.snapshot().draft, '');
  assert.deepEqual(second.calls.toasts, []);

  // A plain annotation record still goes through the store path.
  const third = composerHarness(null);
  assert.equal(third.composer.deleteAnno('F2-1', null), false);
  assert.deepEqual(third.calls.toasts, []);
});

// ==================== 9. visual contract + hardening ====================
test('styles: formula colour, capsule, CSS Grid left-gutter and preview rules are shipped', () => {
  const css = source('styles');
  // Theme tokens live on body (not :root) so the formula colour can inherit host
  // --dsw-* variables; --dshAnnoAccent stays the fixed brand blue because the host
  // --dsw-alias-brand-primary reads neutral grey in dark themes, and
  // --dshAnnoFormula drops the nonexistent --dsw-alias-state-info token.
  assert.doesNotMatch(css, /:root\s*\{[^}]*--dshAnno(?:Accent|Formula)/);
  assert.doesNotMatch(css, /--dsw-alias-state-info/);
  assert.match(css,
      /body\s*\{\s*--dshAnnoAccent:\s*#2d99ff;\s*--dshAnnoFormula:\s*#0891b2;\s*\}/);
  assert.match(css,
      /@supports\s*\(color:\s*light-dark\(#000,\s*#fff\)\)\s*\{\s*body\s*\{\s*--dshAnnoFormula:\s*light-dark\(#0891b2,\s*#38bdf8\);\s*\}\s*\}/);
  assert.match(css, /body\[data-ds-dark-theme\]\s*\{\s*--dshAnnoFormula:\s*#38bdf8;\s*\}/);

  // The formula tag is a plain cyan label: no box, no fill, no capsule padding.
  const tagRule = /sup\.dshAnnoTag\.dshAnnoFormulaTag\s*\{([^}]*)\}/.exec(css);
  assert.ok(tagRule, 'missing sup.dshAnnoTag.dshAnnoFormulaTag rule');
  assert.doesNotMatch(tagRule[1], /opacity:\s*\.58/);
  assert.match(tagRule[1], /color:\s*var\(--dshAnnoFormula\);/);
  assert.match(tagRule[1], /opacity:\s*\.92;/);
  assert.match(tagRule[1], /font-size:\s*10\.5px;/);
  assert.match(tagRule[1], /padding:\s*0;/);
  assert.match(tagRule[1], /background:\s*none;/);
  assert.match(tagRule[1], /border:\s*0;/);
  assert.doesNotMatch(tagRule[1], /border-radius/);
  assert.doesNotMatch(tagRule[1], /color-mix/);
  const tagHoverRule =
      /\.katex-display\.dshAnnoFormulaHost:hover sup\.dshAnnoTag\.dshAnnoFormulaTag,\s*sup\.dshAnnoTag\.dshAnnoFormulaTag:hover\s*\{([^}]*)\}/.exec(css);
  assert.ok(tagHoverRule, 'missing formula tag hover rule');
  assert.match(tagHoverRule[1], /opacity:\s*1;/);
  assert.match(tagHoverRule[1], /text-decoration:\s*underline/);
  assert.doesNotMatch(tagHoverRule[1], /background/);
  assert.doesNotMatch(tagHoverRule[1], /border/);

  // Plan 3b: pure CSS Grid left gutter separated only by column-gap (no divider border).
  const gridHostRule =
      /\.katex-display\.dshAnnoFormulaHost,\s*\.dshAnnoAtomic\.katex-display:has\(> \.dshAnnoDisplayTags\)\s*\{([^}]*)\}/.exec(css);
  assert.ok(gridHostRule, 'missing CSS Grid formula host rule');
  assert.match(gridHostRule[1], /display:\s*grid;/);
  assert.match(gridHostRule[1], /grid-template-columns:\s*auto minmax\(0, 1fr\);/);
  assert.match(gridHostRule[1], /align-items:\s*center;/);
  assert.match(gridHostRule[1], /column-gap:\s*8px;/);
  assert.match(gridHostRule[1], /overflow-x:\s*visible;/);
  assert.match(gridHostRule[1], /overflow-y:\s*visible;/);
  assert.doesNotMatch(gridHostRule[1], /border/);

  const displayTagsRule = /\.dshAnnoDisplayTags\s*\{([^}]*)\}/.exec(css);
  assert.ok(displayTagsRule, 'missing .dshAnnoDisplayTags rule');
  assert.match(displayTagsRule[1], /grid-column:\s*1;/);
  assert.match(displayTagsRule[1], /grid-row:\s*1;/);
  assert.match(displayTagsRule[1], /position:\s*static;/);
  assert.match(displayTagsRule[1], /display:\s*inline-flex;/);
  assert.match(displayTagsRule[1], /flex-direction:\s*column;/);
  assert.match(displayTagsRule[1], /align-items:\s*flex-start;/);
  assert.match(displayTagsRule[1], /gap:\s*3px;/);
  assert.doesNotMatch(displayTagsRule[1], /position:\s*absolute/);
  assert.doesNotMatch(displayTagsRule[1], /right:\s*0;/);
  assert.doesNotMatch(displayTagsRule[1], /border/);
  assert.match(css, /\.dshAnnoDisplayTags > sup\.dshAnnoTag\s*\{[^}]*margin-left:\s*0;/);

  const gridMathRule =
      /\.katex-display\.dshAnnoFormulaHost > \.katex,\s*\.dshAnnoAtomic\.katex-display:has\(> \.dshAnnoDisplayTags\) > \.katex\s*\{([^}]*)\}/.exec(css);
  assert.ok(gridMathRule, 'missing right-column > .katex rule');
  assert.match(gridMathRule[1], /grid-column:\s*2;/);
  assert.match(gridMathRule[1], /grid-row:\s*1;/);
  assert.match(gridMathRule[1], /min-width:\s*0;/);
  assert.match(gridMathRule[1], /overflow-x:\s*auto;/);
  assert.match(gridMathRule[1], /overflow-y:\s*hidden;/);
  assert.match(gridMathRule[1], /text-align:\s*center;/);
  assert.doesNotMatch(gridMathRule[1], /border/);
  assert.match(css,
      /\.dshAnnoMark\.dshAnnoAtomic\.katex-display\.dshAnnoFormulaHost:has\(\.tag, \.katex-tag\)::after,\s*\.dshAnnoMark\.dshAnnoAtomic\.katex-display:has\(> \.dshAnnoDisplayTags\):has\(\.tag, \.katex-tag\)::after\s*\{\s*grid-column:\s*2 \/ 3;\s*\}/);

  // A prose reference is the same plain cyan text, with no capsule fill or frame.
  const refRule =
      /\.dshAnnoFormulaRef,\s*\.dshAnnoUserTag\.dshAnnoFormulaRef,\s*\.dshAnnoReplyTag\.dshAnnoFormulaRef\s*\{([^}]*)\}/.exec(css);
  assert.ok(refRule, 'missing .dshAnnoFormulaRef rule');
  assert.match(refRule[1], /color:\s*var\(--dshAnnoFormula\);/);
  assert.match(refRule[1], /padding:\s*0;/);
  assert.match(refRule[1], /background:\s*none;/);
  assert.match(refRule[1], /border:\s*0;/);
  assert.doesNotMatch(refRule[1], /border-radius/);
  const refHoverRule =
      /\.dshAnnoFormulaRef:hover,\s*\.dshAnnoUserTag\.dshAnnoFormulaRef:hover,\s*\n\.dshAnnoReplyTag\.dshAnnoFormulaRef:hover\s*\{([^}]*)\}/.exec(css);
  assert.ok(refHoverRule, 'missing .dshAnnoFormulaRef hover rule');
  assert.match(refHoverRule[1], /text-decoration:\s*underline/);
  assert.doesNotMatch(refHoverRule[1], /background/);
  assert.match(css, /\.dshAnnoTipFormula\s*\{[^}]*overflow-x:\s*auto/);
  assert.match(css, /\.dshAnnoBangPickerOption\.is-formula \.dshAnnoBangPickerToken\s*\{[^}]*var\(--dshAnnoFormula\)/);
});

test('styles: hover previews paint prose and formulas with the body ink', () => {
  const css = source('styles');
  // The preview card keeps the host's primary label colour as its base ink.
  assert.match(css,
      /\.dshAnnoBar, \.dshAnnoEditor, \.dshAnnoTip,[^{]*\{[^}]*color:\s*var\(--dsw-alias-label-primary, #e6e6e6\)/);
  // Every prose block and the KaTeX formula inside a preview inherits that
  // primary ink; the rule never dims opacity or falls back to a secondary tone.
  const tipInk = new RegExp('\\.dshAnnoTip, \\.dshAnnoTipLead, \\.dshAnnoTipQuote, ' +
      '\\.dshAnnoTipNote, \\.dshAnnoTipContext,\\s*\\n' +
      '\\.dshAnnoTipFormula, \\.dshAnnoTip \\.dshAnnoTipFormula \\.katex,\\s*\\n' +
      '\\.dshAnnoTip \\.dshAnnoTipFormula \\.katex-display\\s*\\{([^}]*)\\}').exec(css);
  assert.ok(tipInk, 'missing hover-preview ink rule');
  assert.match(tipInk[1], /color:\s*var\(--dsw-alias-label-primary, inherit\);/);
  assert.doesNotMatch(tipInk[1], /opacity/);
  assert.doesNotMatch(tipInk[1], /label-secondary/);
  const leadRule = /\.dshAnnoTipLead\s*\{([^}]*)\}/.exec(css);
  assert.ok(leadRule, 'missing .dshAnnoTipLead rule');
  assert.doesNotMatch(leadRule[1], /label-secondary/);
  const contextRule = /\.dshAnnoTipContext\s*\{([^}]*)\}/.exec(css);
  assert.ok(contextRule, 'missing .dshAnnoTipContext rule');
  assert.doesNotMatch(contextRule[1], /label-secondary/);
  // Host MarkdownText roots mounted inside a preview declare their own ink; the
  // compact root's tertiary tone would beat the card's inherited colour on the
  // child element. The preview therefore recolours them to the card ink, and the
  // doubled attribute keeps the rule ahead of the host's `.markdown.compact`.
  const compactRootRule = new RegExp('\\.dshAnnoTip \\[data-markdown-variant="compact"\\]' +
      '\\[data-markdown-variant="compact"\\]\\s*\\{([^}]*)\\}').exec(css);
  assert.ok(compactRootRule, 'missing rule for the official compact Markdown root in a preview');
  assert.match(compactRootRule[1], /color:\s*inherit;/);
  assert.doesNotMatch(compactRootRule[1], /label-(secondary|tertiary)|opacity/);
});

test('styles: picker excerpts and formulas share the popup primary ink', () => {
  const css = source('styles');
  // The excerpt under a token is reading text, not secondary chrome.
  const hintRule = /\n\.dshAnnoBangPickerHint \{([^}]*)\}/.exec(css);
  assert.ok(hintRule, 'missing .dshAnnoBangPickerHint rule');
  assert.match(hintRule[1], /color:\s*var\(--dshAnnoUiInk\);/);
  assert.doesNotMatch(hintRule[1], /--dshAnnoUiMuted|label-(secondary|tertiary)|opacity/);
  // The official compact Markdown root declares a tertiary ink on the mounted
  // child; inside the picker it inherits the popup ink instead. The doubled
  // attribute outranks the host's `.markdown.compact` pair.
  const compactRootRule = new RegExp('\\.dshAnnoBangPicker \\[data-markdown-variant="compact"\\]' +
      '\\[data-markdown-variant="compact"\\]\\s*\\{([^}]*)\\}').exec(css);
  assert.ok(compactRootRule, 'missing rule for the official compact Markdown root in the picker');
  assert.match(compactRootRule[1], /color:\s*inherit;/);
  assert.doesNotMatch(compactRootRule[1], /label-(secondary|tertiary)|opacity/);
  // KaTeX (inline in a label/excerpt or a display preview) uses that same ink.
  const katexInk = new RegExp('\\.dshAnnoBangPickerFormula \\.katex, ' +
      '\\.dshAnnoBangPickerFormula \\.katex-display,\\s*\\n' +
      '\\.dshAnnoBangPickerLabel \\.katex, \\.dshAnnoBangPickerHint \\.katex\\s*\\{([^}]*)\\}').exec(css);
  assert.ok(katexInk, 'missing picker KaTeX ink rule');
  assert.match(katexInk[1], /color:\s*var\(--dshAnnoUiInk\);/);
  assert.doesNotMatch(katexInk[1], /opacity|label-(secondary|tertiary)/);
});

test('styles: the picker flows display tags inline instead of over the formula', () => {
  const css = source('styles');
  assert.match(css,
      /\.dshAnnoBangPickerFormula \.katex-display > \.katex > \.katex-html > \.tag,\s*\n\.dshAnnoBangPickerFormula \.katex-tag\s*\{[^}]*position:\s*static !important;/);
  assert.match(css, /\.dshAnnoBangPickerFormula \.katex-tag\s*\{[^}]*float:\s*none !important;/);
  assert.match(css, /\.dshAnnoBangPickerFormula \.katex-tag\s*\{[^}]*display:\s*inline-block;/);
  assert.match(css, /\.dshAnnoBangPickerFormula \.katex-tag\s*\{[^}]*margin-left:\s*1\.2em;/);
});

test('badge: streaming rows are skipped and stale ids are cleaned on the next pass', () => {
  activeDocument = decorationDocument;
  const display = katexDisplay('x');
  const streaming = element('div', {'data-chat-turn': '1', 'data-chat-node-key': 'r1',
    'data-streaming': ''}, [display]);
  decorationDocument.body.appendChild(streaming);
  decorateRowFormulas(streaming, [{id: 'F1-1', turn: 1, index: 1, element: display}]);
  assert.equal(display.getAttribute('data-dsh-anno-formula-id'), null);
  assert.equal(display.querySelectorAll('sup.dshAnnoFormulaTag').length, 0);

  const live = katexDisplay('x');
  const settled = element('div', {'data-chat-turn': '1', 'data-chat-node-key': 'r2'}, [live]);
  decorationDocument.body.appendChild(settled);
  decorateRowFormulas(settled, [{id: 'F1-1', turn: 1, index: 1, element: live}]);
  assert.equal(live.getAttribute('data-dsh-anno-formula-id'), 'F1-1');
  // A host re-render / new pass with no formula entry clears the stale id.
  decorateRowFormulas(settled, []);
  assert.equal(live.getAttribute('data-dsh-anno-formula-id'), null);
  assert.equal(live.classList.contains('dshAnnoFormulaHost'), false);
});

test('hover: crossing child nodes of one capsule keeps the same 350ms dwell', () => {
  const harness = overlayHarness({'F2-1': formulaEntry});
  const inner = element('span', {text: 'F2-1'});
  const capsule = element('span', {'data-dsh-anno-formula-ref': 'F2-1'}, [inner]);
  harness.body.appendChild(capsule);
  harness.overlays.onMouseOver({target: capsule});
  const firstTimer = harness.timers.get('formulaTipShow');
  assert.ok(firstTimer);
  harness.overlays.onMouseOver({target: inner});
  assert.equal(harness.timers.get('formulaTipShow'), firstTimer,
      'the dwell is not restarted while the pointer stays inside');
  harness.fire('formulaTipShow');
  assert.ok(harness.body.querySelector('.dshAnnoTip'));
});

// ============== 9b. composer chip dock: native chips only ==============
function chipDockHarness(opts = {}) {
  const document = createDocument();
  const window = {innerWidth: 1200, innerHeight: 800};
  const seat = element('div', {'data-composer-seat': ''});
  document.body.appendChild(seat);
  const chips = [];
  let snapshot = {phase: 'idle', occurrences: []};
  document.elementFromPoint = () => chips[0] || null;
  const timers = new Map();
  const lifetime = {
    later(callback, delay, key) { timers.set(key, {callback, delay}); return key; },
    cancel(key) { timers.delete(key); },
    observe() {},
    add(disposer) { return disposer; }
  };
  const host = {
    sessionId: () => 's1',
    shellOf: () => ({}),
    readSnapshot: () => snapshot,
    composerChips: () => chips.slice(),
    composerSeat: () => seat,
    isComposerTarget: () => true
  };
  const api = new Function(
      'document', 'window', 'isFormulaId', 'isFrozenPhase',
      chipDockSource + '\nreturn {createChipDock};')(
      document, window, isFormulaId, () => false);
  const dock = api.createChipDock(host, lifetime, opts.remove || (() => {}));

  function fire(key) {
    const job = timers.get(key);
    if (!job) return false;
    timers.delete(key);
    job.callback();
    return true;
  }

  return {
    document, seat, chips, dock, timers,
    refresh() { dock.schedule(0); return fire('chipDock'); },
    setOccurrences(refs) {
      snapshot = {
        ...snapshot,
        occurrences: refs.map((ref, index) => ({
          source: 'annotate', ref, occurrenceId: index + 1
        }))
      };
    },
    attach(ref, content = [text('!' + ref + '!')]) {
      const chip = element('span', {'data-composer-chip': 'annotate'}, content);
      seat.appendChild(chip);
      chips.push(chip);
      snapshot = {...snapshot, occurrences: snapshot.occurrences.concat([
        {source: 'annotate', ref, occurrenceId: 1}
      ])};
      return chip;
    }
  };
}

test('composer chip: a formula reference keeps the native text chip and its × overlay', () => {
  const harness = chipDockHarness();
  const hostLabel = element('span', {className: 'chip-label'}, [text('!F2-1!')]);
  const chip = harness.attach('F2-1', [hostLabel]);
  harness.refresh();

  // Nothing is mounted inside the host chip: no marker, no plugin container.
  assert.equal(chip.hasAttribute('data-dsh-anno-formula-chip'), false);
  assert.equal(chip.querySelector('.dshAnnoChipFormula'), null);
  assert.equal(chip.children.length, 1);
  assert.equal(hostLabel.parentNode, chip);
  assert.equal(hostLabel.textContent, '!F2-1!');

  // The positive improvements survive: F-ids pair and the wording is formula-specific.
  const button = harness.document.body.querySelector('.dshAnnoChipDel');
  assert.ok(button, 'the chip is paired with its occurrence');
  assert.equal(button.getAttribute('data-dsh-anno-chip-del'), 'F2-1');
  assert.equal(button.getAttribute('aria-label'), '移除这条公式引用');
});

test('composer chip: the dock reads F-ids from native chip text, not stray digits', () => {
  // A host child may still contain digits like `1-2`; the F-id must win.
  const harness = chipDockHarness();
  harness.attach('F2-1',
      [text('!F2-1!'), element('span', {className: 'katex', text: '1-2'})]);
  harness.refresh();
  const button = harness.document.body.querySelector('.dshAnnoChipDel');
  assert.ok(button);
  assert.equal(button.getAttribute('data-dsh-anno-chip-del'), 'F2-1');

  // A plain annotation chip keeps the question wording.
  const plain = chipDockHarness();
  plain.attach('2-1', [text('!2-1!')]);
  plain.refresh();
  assert.equal(plain.document.body.querySelector('.dshAnnoChipDel').getAttribute('aria-label'),
      '删除这条追问引用');
});

test('composer chip: formula chips get data-dsh-anno-chip-kind without touching host children', () => {
  const harness = chipDockHarness();
  const svg = element('svg');
  const label = element('span', {}, [text('F2-1')]);
  const inner = element('span', {className: 'chip'}, [svg, label]);
  const formulaChip = harness.attach('F2-1', [inner]);

  const plainSvg = element('svg');
  const plainLabel = element('span', {}, [text('2-1')]);
  const plainInner = element('span', {className: 'chip'}, [plainSvg, plainLabel]);
  const plainChip = harness.attach('2-1', [plainInner]);
  // Simulate a stale attribute from an earlier formula chip reuse.
  plainChip.setAttribute('data-dsh-anno-chip-kind', 'formula');

  let writes = 0;
  const origSetAttribute = formulaChip.setAttribute.bind(formulaChip);
  formulaChip.setAttribute = (key, value) => {
    writes += 1;
    origSetAttribute(key, value);
  };

  harness.refresh();
  assert.equal(formulaChip.getAttribute('data-dsh-anno-chip-kind'), 'formula');
  assert.equal(writes, 1);
  assert.equal(formulaChip.children.length, 1);
  assert.equal(formulaChip.children[0], inner);
  assert.deepEqual(inner.children, [svg, label]);

  assert.equal(plainChip.hasAttribute('data-dsh-anno-chip-kind'), false);
  assert.equal(plainChip.children.length, 1);
  assert.deepEqual(plainInner.children, [plainSvg, plainLabel]);

  // A second pass must not rewrite the identical attribute value.
  harness.refresh();
  assert.equal(writes, 1);
});

test('composer chip: a transient id mismatch never pairs chips by position', () => {
  const harness = chipDockHarness();
  harness.attach('2-1');
  harness.attach('2-2');
  harness.refresh();
  assert.ok(harness.document.body.querySelector('.dshAnnoChipDel'),
      'matching ids paint both close buttons');

  // A React/Lexical commit briefly publishes the next ids for the same chips.
  harness.setOccurrences(['2-2', '2-3']);
  harness.refresh();
  assert.equal(harness.document.body.querySelector('.dshAnnoChipDel'), null,
      'mismatched text ids tear the dock down instead of deleting the wrong occurrence');

  // Id-less fixture/compat chips still pair by document order.
  const bare = chipDockHarness();
  bare.attach('2-1', [text('无编号占位')]);
  bare.attach('2-2', [text('另一个占位')]);
  bare.refresh();
  const button = bare.document.body.querySelector('.dshAnnoChipDel');
  assert.ok(button, 'id-less equal-count chips keep the positional fallback');
  assert.equal(button.getAttribute('data-dsh-anno-chip-del'), '2-1');
});

test('composer chip: stripTitles marks formula chips on first paint before refresh', () => {
  const harness = chipDockHarness();
  const formulaInner = element('span', {className: 'chip', title: 'F2-1'}, [element('svg'), element('span', {}, [text('F2-1')])]);
  const formulaChip = harness.attach('F2-1', [formulaInner]);
  formulaChip.setAttribute('title', 'F2-1');

  const plainInner = element('span', {className: 'chip', title: '2-1'}, [element('svg'), element('span', {}, [text('2-1')])]);
  const plainChip = harness.attach('2-1', [plainInner]);
  plainChip.setAttribute('title', '2-1');
  plainChip.setAttribute('data-dsh-anno-chip-kind', 'formula');

  harness.dock.stripTitles();

  assert.equal(formulaChip.hasAttribute('title'), false);
  assert.equal(formulaInner.hasAttribute('title'), false);
  assert.equal(formulaChip.getAttribute('data-dsh-anno-chip-kind'), 'formula');
  assert.equal(formulaChip.children.length, 1);

  assert.equal(plainChip.hasAttribute('title'), false);
  assert.equal(plainInner.hasAttribute('title'), false);
  assert.equal(plainChip.hasAttribute('data-dsh-anno-chip-kind'), false);
  assert.equal(plainChip.children.length, 1);
});

test('styles: formula composer chips swap the SVG icon for a cyan ∑ via CSS', () => {
  const css = source('styles');
  assert.match(css,
      /\[data-composer-chip="annotate"\]\[data-dsh-anno-chip-kind="formula"\]\s*>\s*span\s*\{[^}]*color:\s*var\(--dshAnnoFormula\)\s*!important;/);
  assert.match(css,
      /\[data-composer-chip="annotate"\]\[data-dsh-anno-chip-kind="formula"\]\s+svg\s*\{\s*display:\s*none\s*!important;\s*\}/);
  assert.match(css,
      /\[data-composer-chip="annotate"\]\[data-dsh-anno-chip-kind="formula"\]\s*>\s*span::before\s*\{[^}]*content:\s*'∑';[^}]*color:\s*var\(--dshAnnoFormula\);/);
});

test('formula chip id: native text is authoritative after the in-place renderer is gone', () => {
  assert.equal(formulaChipId(element('span', {text: '!F2-1!'})), 'F2-1');
  // The retired plugin marker no longer exists; `1-2` must not become an id.
  assert.equal(formulaChipId(element('span', {'data-dsh-anno-formula-chip': 'F2-1', text: '1-2'})), '');
  assert.equal(formulaChipId(element('span', {text: '!2-1!'})), '');
});

// ============== 9c. bang picker: display math formula candidates ==============
function pickerHarness(opts = {}) {
  const document = createDocument();
  const window = {innerWidth: 1200, innerHeight: 800};
  const rawCreate = document.createElement;
  document.createElement = tag => {
    const node = rawCreate(tag);
    node.style.setProperty = () => {};
    node.replaceChildren = (...nodes) => {
      node.children = [];
      nodes.forEach(child => node.appendChild(child));
    };
    return node;
  };
  const editor = element('div', {contenteditable: 'true'});
  editor.isContentEditable = true;
  document.body.appendChild(editor);
  document.activeElement = editor;
  // Optional caret geometry so tests can simulate the caret moving inside one
  // `!` trigger cycle and prove the popup anchor stays put.
  if (opts.selection) {
    window.getSelection = () => opts.selection(editor);
  }
  const draft = opts.draft == null ? '!' : opts.draft;
  let snapshot = {draft, draftRev: 1, phase: 'idle'};
  const shell = {caretSpan: () => ({start: snapshot.draft.length, end: snapshot.draft.length})};
  const mounts = [], unmounts = [], writes = [];
  const jobs = new Map(), listeners = new Map();
  const lifetime = {
    frame(key, callback) { jobs.set(key, callback); return key; },
    cancel(key) { jobs.delete(key); },
    listen(target, type, callback) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(callback);
      return () => {};
    },
    add(disposer) { return disposer; }
  };
  const host = {
    isComposerTarget: target => target === editor,
    currentSessionId: () => 's1',
    shellOf: () => shell,
    readSnapshot: () => snapshot,
    draftProjection: () => [],
    insertText(_, value, span) { writes.push({value, span}); return true; }
  };
  const store = {
    sessionId: () => 's1',
    list: () => opts.items || [],
    get: () => null,
    subscribe: () => () => {}
  };
  const fallbackMount = (container, markdown, options) => {
    mounts.push({container, markdown, options});
    return true;
  };
  const fallbackUnmount = container => { unmounts.push(container); };
  const api = new Function(
      'document', 'window', 'isNote', 'isFormulaId', 'isFrozenPhase', 'normalizeText',
      'draftDetectText', 'composerDraftScopes', 'markdownMount', 'markdownUnmount',
      'scheduleComposerUxScan',
      pickerSource + '\nreturn {createBangPicker};')(
      document, window, isNote, isFormulaId, () => false, normalizeText,
      draftDetectText, composerDraftScopes,
      opts.noRenderer ? undefined : (opts.markdownMount || fallbackMount),
      opts.noRenderer ? undefined : (opts.markdownUnmount || fallbackUnmount),
      () => {});
  const picker = api.createBangPicker(host, lifetime, store, {}, {
    formulas: () => (typeof opts.formulas === 'function' ?
      opts.formulas() : (opts.formulas || pickerFormulas))
  });
  return {
    document, editor, picker, mounts, unmounts, writes,
    setDraft(value) { snapshot = {...snapshot, draft: value, draftRev: snapshot.draftRev + 1}; },
    flush() {
      const queued = [...jobs.values()];
      jobs.clear();
      queued.forEach(callback => callback());
    },
    popup() { return document.body.querySelector('.dshAnnoBangPicker'); },
    fire(type, event) { (listeners.get(type) || []).forEach(callback => callback(event)); }
  };
}

test('picker: formula rows render display math and widen the popup', () => {
  const harness = pickerHarness();
  harness.picker.refresh();
  harness.flush();

  const popup = harness.popup();
  assert.ok(popup);
  assert.match(popup.className, /has-formula/);
  const rows = popup.children;
  assert.equal(rows.length, 3);
  const row = rows[0];
  assert.match(row.className, /is-formula/);
  assert.equal(row.querySelector('.dshAnnoBangPickerToken').textContent, '!F2-1!');
  const formula = row.querySelector('.dshAnnoBangPickerFormula');
  assert.ok(formula);
  assert.equal(formula.getAttribute('data-dsh-anno-picker-formula'), '1');

  assert.equal(harness.mounts.length, 3);
  assert.equal(harness.mounts[0].container, formula);
  assert.equal(harness.mounts[0].markdown, '$$\nx^2 + y^2\n$$');
  assert.equal(harness.mounts[0].options.variant, 'compact');

  // The hint row carries the lead, or the generic display-math label.
  assert.equal(row.querySelector('.dshAnnoBangPickerHint').textContent, '平方和');
  assert.equal(rows[1].querySelector('.dshAnnoBangPickerHint').textContent, '行间公式');
  assert.equal(rows[2].querySelector('.dshAnnoBangPickerHint').textContent, '高斯定理');
});

test('picker: a formula already in the draft says so and keeps its lead', () => {
  const harness = pickerHarness({draft: '!F2-1! !'});
  harness.picker.refresh();
  harness.flush();
  const row = harness.popup().children[0];
  assert.match(row.className, /is-used/);
  assert.equal(row.querySelector('.dshAnnoBangPickerHint').textContent, '✓ 已在草稿中 · 平方和');
});

test('picker: a failed or absent renderer falls back to the readable label', () => {
  const failed = pickerHarness({markdownMount: () => false});
  failed.picker.refresh();
  failed.flush();
  const formula = failed.popup().children[0].querySelector('.dshAnnoBangPickerFormula');
  assert.equal(formula.textContent, '平方和 · x^2 + y^2');
  assert.equal(failed.mounts.length, 0);
  assert.equal(failed.unmounts.length, 0);

  const absent = pickerHarness({noRenderer: true});
  absent.picker.refresh();
  absent.flush();
  assert.equal(absent.popup().children[0]
      .querySelector('.dshAnnoBangPickerFormula').textContent, '平方和 · x^2 + y^2');
});

test('picker: refreshing, closing and disposing unmount only roots that really leave', () => {
  const harness = pickerHarness();
  harness.picker.refresh();
  harness.flush();
  const firstRoots = harness.mounts.map(entry => entry.container);
  const firstRows = harness.popup().children.slice();
  assert.equal(firstRoots.length, 3);

  // An unchanged trigger is a no-op: no rebuild, no remount, no unmount.
  harness.picker.refresh();
  harness.flush();
  assert.equal(harness.mounts.length, 3);
  assert.equal(harness.unmounts.length, 0);
  firstRows.forEach((row, index) => assert.equal(harness.popup().children[index], row));

  // Narrowing the filter keeps every merged formula row and its KaTeX root.
  harness.setDraft('!F');
  harness.picker.refresh();
  harness.flush();
  assert.equal(harness.mounts.length, 3);
  assert.equal(harness.unmounts.length, 0);
  firstRows.forEach((row, index) => assert.equal(harness.popup().children[index], row));

  harness.setDraft('!F2');
  harness.picker.refresh();
  harness.flush();
  assert.equal(harness.mounts.length, 3);
  assert.deepEqual(harness.unmounts, [firstRoots[2]]);

  // Closing unmounts every root still cached for the open popup.
  harness.picker.close();
  assert.equal(harness.unmounts.length, 3);
  firstRoots.forEach(root => assert.ok(harness.unmounts.includes(root)));
  assert.equal(harness.popup(), null);

  // Reopening mounts fresh roots; disposing tears them all down.
  harness.setDraft('!');
  harness.picker.refresh();
  harness.flush();
  const secondRoots = harness.mounts.slice(3).map(entry => entry.container);
  assert.equal(secondRoots.length, 3);
  harness.picker.dispose();
  assert.equal(harness.unmounts.length, 6);
  firstRoots.concat(secondRoots).forEach(root => assert.ok(harness.unmounts.includes(root)));
});

test('picker: clicking a formula row inserts its token and closes the popup', () => {
  const harness = pickerHarness();
  harness.picker.refresh();
  harness.flush();
  harness.popup().children[0].emit('click', {button: 0});
  assert.deepEqual(harness.writes,
      [{value: '!F2-1! ', span: {start: 0, end: 1, draftRev: 1}}]);
  assert.equal(harness.popup(), null);
});

test('picker: arrow keys move the formula selection and Enter inserts it', () => {
  const harness = pickerHarness();
  harness.picker.attach();
  harness.picker.refresh();
  harness.flush();
  const send = key => harness.fire('keydown', {
    key, target: harness.editor, isComposing: false,
    preventDefault() { this.defaultPrevented = true; },
    stopImmediatePropagation() {}
  });
  send('ArrowDown');
  assert.equal(harness.popup().children[1].getAttribute('aria-selected'), 'true');
  send('Enter');
  assert.deepEqual(harness.writes,
      [{value: '!F2-2! ', span: {start: 0, end: 1, draftRev: 1}}]);
});

test('picker: repeated update/keyup for one trigger is a zero-redraw no-op', () => {
  const harness = pickerHarness({draft: '!'});
  harness.picker.attach();
  harness.picker.refresh();
  harness.flush();
  const popup = harness.popup();
  const rows = popup.children.slice();
  assert.equal(harness.mounts.length, 3);
  assert.equal(harness.unmounts.length, 0);

  // The host republishes the same draft snapshot and both the input and keyup
  // paths ask for another refresh: nothing may be rebuilt or remounted.
  harness.fire('keyup', {key: 'a', target: harness.editor, isComposing: false});
  harness.picker.refresh();
  harness.flush();
  assert.equal(harness.popup(), popup);
  assert.equal(harness.mounts.length, 3);
  assert.equal(harness.unmounts.length, 0);
  rows.forEach((row, index) => assert.equal(popup.children[index], row));
});

test('picker: typing ! -> !F -> !F3 -> !F3-2 recycles surviving rows instead of remounting', () => {
  // Start empty, then feed each keystroke through `keyup` only: the snapshot is
  // already published but no `input` event arrives, so this exercises the
  // keyup refresh fallback as well as the live formula-prefix filtering.
  const harness = pickerHarness({draft: '', formulas: prefixFormulas, items: prefixItems});
  harness.picker.attach();
  harness.picker.refresh();
  harness.flush();
  assert.equal(harness.popup(), null);

  const type = (value, key) => {
    harness.setDraft(value);
    harness.fire('keyup', {key, target: harness.editor, isComposing: false});
    harness.flush();
  };
  const rows = () => harness.popup().children;
  const rowFor = token => rows().find(row =>
    row.querySelector('.dshAnnoBangPickerToken').textContent === token);
  const tokens = () => rows().map(row =>
    row.querySelector('.dshAnnoBangPickerToken').textContent);

  // `!` still offers pending questions, the batch entry and notes.
  type('!', '!');
  assert.deepEqual(tokens(), ['!1-1!', '!2-1!', '!all!', '!N1-1!',
    '!F1-1!', '!F1-3!', '!F3-1!', '!F3-2!', '!F30-1!']);
  assert.equal(harness.mounts.length, 5);
  const f32Row = rowFor('!F3-2!');

  // `!F` drops every non-formula row but keeps all formula clips untouched.
  type('!F', 'F');
  assert.deepEqual(tokens(), ['!F1-1!', '!F1-3!', '!F3-1!', '!F3-2!', '!F30-1!']);
  assert.equal(harness.mounts.length, 5, 'surviving formula rows are not remounted');
  assert.equal(harness.unmounts.length, 0);
  assert.equal(rowFor('!F3-2!'), f32Row, 'the same DOM node survives the filter');
  const rootFor = token => rowFor(token).querySelector('.dshAnnoBangPickerFormula');
  const f11Root = rootFor('!F1-1!'), f13Root = rootFor('!F1-3!');
  const f31Root = rootFor('!F3-1!'), f30Root = rootFor('!F30-1!');
  const f32Root = rootFor('!F3-2!');

  // `!F3` drops F1-1/F1-3 even though their TeX contains 3.
  type('!F3', '3');
  assert.deepEqual(tokens(), ['!F3-1!', '!F3-2!', '!F30-1!']);
  assert.equal(harness.mounts.length, 5);
  assert.deepEqual(harness.unmounts, [f11Root, f13Root], 'only filtered-out roots are unmounted');
  assert.equal(rowFor('!F3-2!'), f32Row);

  // `!F3-2` narrows to one row; the retained row keeps its KaTeX subtree.
  type('!F3-2', '2');
  assert.deepEqual(tokens(), ['!F3-2!']);
  assert.equal(harness.mounts.length, 5);
  assert.deepEqual(harness.unmounts, [f11Root, f13Root, f31Root, f30Root]);
  assert.equal(rowFor('!F3-2!'), f32Row);
  assert.equal(harness.unmounts.includes(f32Root), false);

  harness.picker.close();
  assert.equal(harness.unmounts.length, 5);
  assert.equal(harness.unmounts.includes(f32Root), true);
  assert.equal(harness.popup(), null);
});

test('picker: the popup stays anchored at the opening bang while the query grows', () => {
  let caretLeft = 300;
  const harness = pickerHarness({
    draft: '',
    formulas: prefixFormulas,
    items: prefixItems,
    selection: editor => ({
      rangeCount: 1,
      isCollapsed: true,
      anchorNode: editor,
      getRangeAt: () => ({
        getBoundingClientRect: () => ({
          left: caretLeft, right: caretLeft + 1, top: 600, bottom: 640, width: 1, height: 20
        })
      })
    })
  });
  harness.picker.attach();
  const type = (value, key) => {
    harness.setDraft(value);
    harness.fire('keyup', {key, target: harness.editor, isComposing: false});
    harness.flush();
  };
  const left = () => harness.popup().style.left;

  type('!', '!');
  assert.equal(left(), '300px');
  // The caret moves right as the query grows: the anchor must not follow it.
  caretLeft = 430;
  type('!F', 'F');
  assert.equal(left(), '300px');
  caretLeft = 470;
  type('!F3', '3');
  assert.equal(left(), '300px');

  // A new `!` is a new trigger cycle, so the anchor is measured again.
  caretLeft = 520;
  type('x !', '!');
  assert.equal(left(), '520px');
  // Scroll/resize invalidate the locked coordinates and remeasure.
  caretLeft = 560;
  harness.fire('scroll', {});
  assert.equal(left(), '560px');
});

test('picker: !F3 ranks the exact turn before longer prefixes and !3 stays numeric', () => {
  // Deliberately shuffle the formula source order: only prefix + exact-turn
  // ranking may decide the popup order.
  const shuffled = [prefixFormulas[4], prefixFormulas[0], prefixFormulas[2],
    prefixFormulas[1], prefixFormulas[3]];
  const tokens = query => pickerApi.filterPickerCandidates(prefixItems, query, {formulas: shuffled})
      .map(candidate => candidate.token);
  assert.deepEqual(tokens('!F3'), ['!F3-1!', '!F3-2!', '!F30-1!']);
  assert.deepEqual(tokens('!3'), ['!F3-1!', '!F3-2!', '!F30-1!']);
  assert.deepEqual(tokens('!1'), ['!1-1!', '!N1-1!', '!F1-1!', '!F1-3!']);
  // Neither the TeX body `\frac{1}{3}` nor a question whose text contains 3
  // may leak into a numeric prefix query.
  assert.equal(tokens('!3').includes('!F1-1!'), false);
  assert.equal(tokens('!3').includes('!1-1!'), false);
});

test('styles: the picker formula row is left-aligned, scrollable display math', () => {
  const css = source('styles');
  const rule = /\.dshAnnoBangPickerFormula\s*\{([^}]*)\}/.exec(css);
  assert.ok(rule, 'the picker formula container rule is shipped');
  const body = rule[1];
  assert.match(body, /min-width:\s*0/);
  assert.match(body, /overflow-x:\s*auto/);
  assert.match(body, /overflow-y:\s*hidden/);
  assert.match(body, /scrollbar-width:\s*thin/);
  assert.match(body, /text-align:\s*left/);
  assert.match(css, /\.dshAnnoBangPicker\.has-formula\s*\{[^}]*width:\s*420px/);
  assert.match(css, /\.dshAnnoBangPickerOption\.is-formula\s*\{[^}]*align-items:\s*center/);
  assert.match(css, /\.dshAnnoBangPickerFormula p\s*\{\s*margin:\s*0 !important/);
  assert.match(css, /\.dshAnnoBangPickerHint p,\s*\.dshAnnoBangPickerLabel p\s*\{\s*display:\s*inline;\s*margin:\s*0;/);
  assert.match(css, /\.dshAnnoBangPickerHint \.katex,\s*\.dshAnnoBangPickerLabel \.katex\s*\{\s*font-size:\s*1em;/);
  assert.match(css, /\.dshAnnoBangPickerFormula \.katex-display\s*\{[^}]*margin:\s*0 !important/);
  assert.match(css, /\.dshAnnoBangPickerFormula \.katex-display\s*\{[^}]*text-align:\s*left !important/);
  assert.match(css,
      /\.dshAnnoBangPickerFormula \.katex-display > \.katex > \.katex-html\s*\{[^}]*text-align:\s*left !important/);
  assert.match(css, /\.dshAnnoBangPickerFormula::-webkit-scrollbar\s*\{\s*height:\s*4px/);
  // The in-place composer chip renderer is gone for good.
  assert.doesNotMatch(css, /dshAnnoChipFormula/);
  assert.doesNotMatch(css, /data-dsh-anno-formula-chip/);
});

test('picker: clicking a formula row succeeds even after formulas() rebuilds new object references', () => {
  const harness = pickerHarness({
    draft: '!F',
    formulas: () => pickerFormulas.map(entry => ({...entry}))
  });
  harness.picker.refresh();
  harness.flush();
  const popup = harness.popup();
  assert.ok(popup);
  // Click fires readContext() -> formulas() which returns fresh objects.
  popup.children[1].emit('click', {button: 0});
  assert.deepEqual(harness.writes,
      [{value: '!F2-2! ', span: {start: 0, end: 2, draftRev: 1}}]);
  assert.equal(harness.popup(), null);
});

test('picker: mousedown on a non-overflowing formula edge still calls preventDefault; only real scrollbar drags skip it', () => {
  const harness = pickerHarness({draft: '!F'});
  harness.picker.attach();
  harness.picker.refresh();
  harness.flush();
  const popup = harness.popup();
  const row0 = popup.children[0];
  const formula0 = row0.querySelector('.dshAnnoBangPickerFormula');
  // No horizontal scrollbar: subpixel/bottom-edge mousedown must still call preventDefault().
  formula0.scrollWidth = 360;
  formula0.clientWidth = 360;
  formula0.clientHeight = 32;
  formula0.offsetHeight = 32;
  formula0.rect = {left: 100, top: 200, right: 460, bottom: 232, width: 360, height: 32};
  const nonOverflowEvt = popup.emit('mousedown', {target: formula0, clientY: 232.5, button: 0});
  assert.equal(nonOverflowEvt.defaultPrevented, true);
  row0.emit('click', {button: 0});
  assert.deepEqual(harness.writes,
      [{value: '!F2-1! ', span: {start: 0, end: 2, draftRev: 1}}]);

  // Reopen with a genuinely overflowing formula (horizontal scrollbar present).
  harness.setDraft('!F');
  harness.picker.refresh();
  harness.flush();
  const popup2 = harness.popup();
  const row1 = popup2.children[1];
  const formula1 = row1.querySelector('.dshAnnoBangPickerFormula');
  formula1.scrollWidth = 600;
  formula1.clientWidth = 360;
  formula1.clientHeight = 32;
  formula1.offsetHeight = 36;
  formula1.rect = {left: 100, top: 200, right: 460, bottom: 236, width: 360, height: 36};
  const dragEvt = popup2.emit('mousedown', {target: formula1, clientY: 234, button: 0});
  assert.equal(dragEvt.defaultPrevented, false);
  // Dragging the scrollbar suppresses focusout close and suppresses accidental click selection.
  harness.fire('focusout', {target: harness.editor});
  assert.ok(harness.popup());
  harness.fire('mouseup', {});
  row1.emit('click', {button: 0});
  assert.equal(harness.writes.length, 1);
  assert.ok(harness.popup());
});

test('picker: inline math in formula lead and non-formula labels mounts compact markdown and unmounts cleanly', () => {
  const mathFormulas = [
    {id: 'F2-1', turn: 2, index: 1, tex: 'x^2', lead: '当 $x > 0$ 时'},
    {id: 'F2-2', turn: 2, index: 2, tex: 'y^2', lead: '纯文本导语'}
  ];
  const mathItems = [
    {id: '1-1', turn: 1, c: 1, type: 'question', anchor: {quote: '已知 \\(a > 0\\) 成立'}}
  ];
  const harness = pickerHarness({draft: '!', formulas: mathFormulas, items: mathItems});
  harness.picker.refresh();
  harness.flush();
  const popup = harness.popup();
  assert.ok(popup);
  // Mounts: 1-1 label (inline math), F2-1 formula, F2-1 hint (inline math), F2-2 formula.
  assert.equal(harness.mounts.length, 4);
  const labelMount = harness.mounts[0];
  assert.equal(labelMount.container, popup.children[0].querySelector('.dshAnnoBangPickerLabel'));
  assert.equal(labelMount.markdown, '已知 \\(a > 0\\) 成立');
  assert.equal(labelMount.options.variant, 'compact');
  const f1Hint = popup.children[1].querySelector('.dshAnnoBangPickerHint');
  const hintMount = harness.mounts[2];
  assert.equal(hintMount.container, f1Hint);
  assert.equal(hintMount.markdown, '当 $x > 0$ 时');
  assert.equal(hintMount.options.variant, 'compact');
  const f1Formula = popup.children[1].querySelector('.dshAnnoBangPickerFormula');
  const f2Formula = popup.children[2].querySelector('.dshAnnoBangPickerFormula');
  assert.equal(popup.children[2].querySelector('.dshAnnoBangPickerHint').textContent, '纯文本导语');

  // Filtering to !F2-2 drops 1-1 label and F2-1 (both formula + hint must unmount).
  harness.setDraft('!F2-2');
  harness.picker.refresh();
  harness.flush();
  assert.equal(harness.unmounts.includes(labelMount.container), true);
  assert.equal(harness.unmounts.includes(f1Formula), true);
  assert.equal(harness.unmounts.includes(f1Hint), true);
  assert.equal(harness.unmounts.includes(f2Formula), false);

  // Closing unmounts the remaining F2-2 formula container.
  harness.picker.close();
  assert.equal(harness.unmounts.includes(f2Formula), true);
  assert.equal(harness.unmounts.length, 4);
});

// ================== 10. host adapter projection feed ==================
const hostAdapterApi = new Function(
    'document', 'window', 'localStorage',
    coreSource + source('app-host') + '\nreturn {createAnnotationHost};')(
    decorationDocument, {innerWidth: 1200, innerHeight: 800}, memoryStorage());

test('host adapter: formulaOutline/subscribeFormulaOutline read annotateFormulas safely', () => {
  const faces = new Map();
  const subscribed = [];
  const ctx = {
    sessions: {
      binding() {
        return {
          session: {
            projections: {
              faceOf(key) { return key === 'annotateFormulas' ? faces.get(key) || null : null; }
            }
          }
        };
      }
    }
  };
  const lifetime = {add(disposer) { return disposer || (() => {}); }};
  const host = hostAdapterApi.createAnnotationHost(ctx, {sessionId: 's1'}, lifetime);
  assert.equal(host.formulaOutline(), null);

  const formulas = [{id: 'F2-1', turn: 2, index: 1, tex: 'x', lead: ''}];
  faces.set('annotateFormulas', {
    getSnapshot: () => formulas,
    subscribe(listener) { subscribed.push(listener); return () => {}; }
  });
  assert.deepEqual(host.formulaOutline(), formulas);
  let redraws = 0;
  host.subscribeFormulaOutline(() => { redraws += 1; });
  assert.equal(subscribed.length, 1);
  subscribed[0]();
  assert.equal(redraws, 1);

  faces.set('annotateFormulas', {getSnapshot: () => ({value: 'not-an-array'})});
  assert.equal(host.formulaOutline(), null);
  faces.set('annotateFormulas', {getSnapshot() { throw new Error('gone'); }});
  assert.equal(host.formulaOutline(), null);
});

// ==================== 11. P1 / P2 regression tests ====================
test('P1-1: formulaLeadSummary preserves inline math underscores and inequalities', () => {
  const md = [
    '## **特征值** $\\lambda_1$ 与 $v_{i,j}$ 满足 $a < b \\text{ and } c > d$',
    '',
    '$$',
    'A v_{i,j} = \\lambda_1 v_{i,j}',
    '$$',
    '',
    '设 \\(f_1(x) < g_2(x)\\) 且 [说明](https://example.com) <span>标签</span>',
    '',
    '$$',
    'f_1(x) - g_2(x) < 0',
    '$$'
  ].join('\n');
  const clientFound = extractDisplayFormulas(md);
  const hostFound = hostModule.__internals.extractDisplayFormulas(md);
  assert.deepEqual(hostFound, clientFound);
  assert.equal(clientFound[0].lead, '特征值 $\\lambda_1$ 与 $v_{i,j}$ 满足 $a < b \\text{ and } c > d$');
  assert.equal(clientFound[1].lead, '设 \\(f_1(x) < g_2(x)\\) 且 说明 标签');
});

test('P1-2: multi-line display math blocks with LaTeX backticks do not swallow closers', () => {
  const md = [
    '第一式',
    '$$',
    '\\text{``quoted\'\'} = x_1',
    '$$',
    '第二式',
    '\\[',
    '\\text{`left\'} = x_2',
    '\\]',
    '第三式',
    '$$x_3$$'
  ].join('\n');
  const clientFound = extractDisplayFormulas(md);
  const hostFound = hostModule.__internals.extractDisplayFormulas(md);
  assert.deepEqual(hostFound, clientFound);
  assert.deepEqual(clientFound.map(item => item.tex), [
    '\\text{``quoted\'\'} = x_1',
    '\\text{`left\'} = x_2',
    'x_3'
  ]);
  assert.deepEqual(clientFound.map(item => item.lead), ['第一式', '第二式', '第三式']);
});

test('P1-3: picker hasInlineMath mounts \\(...\\) containing parentheses', () => {
  const mathFormulas = [
    {id: 'F2-1', turn: 2, index: 1, tex: 'x^2', lead: '当 \\(f(x) = x^2\\) 时'}
  ];
  const mathItems = [
    {id: '1-1', turn: 1, c: 1, type: 'question', anchor: {quote: '函数 \\(g(x) = f(x) + 1\\) 连续'}}
  ];
  const harness = pickerHarness({draft: '!', formulas: mathFormulas, items: mathItems});
  harness.picker.refresh();
  harness.flush();
  // 1-1 label + F2-1 display formula + F2-1 hint lead = 3 mounts.
  assert.equal(harness.mounts.length, 3);
  assert.equal(harness.mounts[0].markdown, '函数 \\(g(x) = f(x) + 1\\) 连续');
  assert.equal(harness.mounts[2].markdown, '当 \\(f(x) = x^2\\) 时');
});

test('P1-4: formulaCandidates sorts before truncating to 20 and keeps recent 20 for !F and !', () => {
  const many = [];
  for (let t = 1; t <= 25; t += 1) {
    many.push({id: `F${t}-1`, turn: t, index: 1, tex: `x_${t}`, lead: ''});
  }
  const bareF = pickerApi.filterPickerCandidates([], '!F', {formulas: many}).map(c => c.token);
  assert.equal(bareF.length, 20);
  assert.equal(bareF[0], '!F6-1!');
  assert.equal(bareF[19], '!F25-1!');

  const emptyQ = pickerApi.filterPickerCandidates([], '!', {formulas: many}).map(c => c.token);
  assert.equal(emptyQ.length, 20);
  assert.equal(emptyQ[0], '!F6-1!');
  assert.equal(emptyQ[19], '!F25-1!');

  // Prefix !F3 with >20 matches where F30-* appear before F3-* in input:
  // exact turn F3-1 / F3-2 must sort first and survive truncation to 20.
  const manyThree = [];
  for (let i = 1; i <= 22; i += 1) {
    manyThree.push({id: `F30-${i}`, turn: 30, index: i, tex: `y_${i}`, lead: ''});
  }
  manyThree.push({id: 'F3-1', turn: 3, index: 1, tex: 'a', lead: ''});
  manyThree.push({id: 'F3-2', turn: 3, index: 2, tex: 'b', lead: ''});
  const prefixThree = pickerApi.filterPickerCandidates([], '!F3', {formulas: manyThree})
      .map(c => c.token);
  assert.equal(prefixThree.length, 20);
  assert.equal(prefixThree[0], '!F3-1!');
  assert.equal(prefixThree[1], '!F3-2!');
  assert.equal(prefixThree[2], '!F30-1!');
});

test('P1-5: picker update() refreshes popup when candidates change under the same trigger', () => {
  let currentFormulas = [
    {id: 'F2-1', turn: 2, index: 1, tex: 'x^2', lead: '旧导语'}
  ];
  const harness = pickerHarness({draft: '!F', formulas: () => currentFormulas});
  harness.picker.refresh();
  harness.flush();
  assert.equal(harness.popup().children.length, 1);
  assert.equal(harness.popup().children[0].querySelector('.dshAnnoBangPickerHint').textContent, '旧导语');

  // Same draftRev / draft / query, but formula projection updates with a new formula and updated lead.
  currentFormulas = [
    {id: 'F2-1', turn: 2, index: 1, tex: 'x^2', lead: '新导语'},
    {id: 'F2-2', turn: 2, index: 2, tex: 'y^2', lead: '新增公式'}
  ];
  harness.picker.refresh();
  harness.flush();
  assert.equal(harness.popup().children.length, 2);
  assert.equal(harness.popup().children[0].querySelector('.dshAnnoBangPickerHint').textContent, '新导语');
  assert.equal(harness.popup().children[1].querySelector('.dshAnnoBangPickerToken').textContent, '!F2-2!');
});

test('P2-7: formulaJump cancels fallback timer after load, reveals collapsed target, and guards concurrent jumps', async () => {
  // 1) After loadThrough resolves and lands, no fallback timer remains (no double flash).
  const doc1 = createDocument();
  const display1 = element('div', {'data-dsh-anno-formula-id': 'F2-1'});
  doc1.body.appendChild(display1);
  display1.scrollIntoView = function() { this.scrolled = true; };
  const h1 = jumpHarness({id: 'F2-1', turn: 2, seq: 21, __mounted: display1});
  h1.jump.jump('F2-1');
  assert.equal(h1.timers.length, 1);
  assert.equal(h1.timers[0].key, 'formulaJump');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h1.timers.length, 0, 'fallback timer cancelled after landing');
  assert.equal(h1.calls.flash.length, 1, 'flashed exactly once');

  // 2) After loadThrough mounts a collapsed step target, revealTarget opens it instead of bypassing.
  const doc2 = createDocument();
  const group = element('div', {'data-step-process': ''});
  const header = element('button', {'aria-expanded': 'false'});
  const body = element('div', {'data-step-process-body': ''});
  body.offsetHeight = 0;
  const display2 = element('div', {'data-dsh-anno-formula-id': 'F2-2'});
  display2.offsetHeight = 0;
  body.appendChild(display2);
  group.append(header, body);
  doc2.body.appendChild(group);
  let expanded = 0;
  header.click = function() {
    expanded += 1;
    header.setAttribute('aria-expanded', 'true');
    body.offsetHeight = 100;
    display2.offsetHeight = 40;
  };
  const h2 = jumpHarness({id: 'F2-2', turn: 2, seq: 22, __mounted: display2});
  h2.jump.jump('F2-2');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(expanded, 1, 'collapsed step opened via revealTarget after paging');
  assert.equal(h2.calls.flash.length, 0, 'not flashed while still expanding');
  assert.equal(h2.timers.length, 1);
  h2.timers.shift().callback();
  assert.equal(h2.calls.flash.length, 1);
  assert.equal(display2.scrolled, true);

  // 3) Concurrent jump: a stale load promise from jump(F1-1) cannot hijack jump(F2-1).
  const doc3 = createDocument();
  const target1 = element('div', {'data-dsh-anno-formula-id': 'F1-1'});
  const target2 = element('div', {'data-dsh-anno-formula-id': 'F2-1'});
  doc3.body.append(target1, target2);
  let resolveFirst;
  const timers = [];
  const calls = {flash: [], decorate: 0};
  const mounted = new Map();
  const lifetime = {
    later(callback, delay, key) {
      const idx = timers.findIndex(item => item.key === key);
      if (idx >= 0) timers.splice(idx, 1);
      timers.push({callback, delay, key});
      return key;
    },
    cancel(key) {
      const idx = timers.findIndex(item => item.key === key);
      if (idx >= 0) timers.splice(idx, 1);
    }
  };
  const jump = appApi.createFormulaJump(
      {query(sel) {
        const hit = /"([^"]+)"/.exec(sel);
        return hit ? mounted.get(hit[1]) || null : null;
      }},
      lifetime,
      {
        getFormula(id) { return {id, turn: id === 'F1-1' ? 1 : 2, seq: id === 'F1-1' ? 10 : 20}; },
        decorateAll() { calls.decorate += 1; },
        flash(el) { calls.flash.push(el); },
        toast() {},
        load(entry) {
          if (entry.id === 'F1-1') {
            return new Promise(resolve => { resolveFirst = resolve; });
          }
          mounted.set('F2-1', target2);
          return Promise.resolve(true);
        }
      });
  jump.jump('F1-1');
  jump.jump('F2-1');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.flash, [target2]);
  // Now the stale F1-1 promise resolves; it must be ignored completely.
  mounted.set('F1-1', target1);
  resolveFirst(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.flash, [target2], 'stale jump must not steal focus or flash');
  assert.equal(calls.decorate, 1, 'stale jump must not trigger decorateAll');
});

test('P2-8: onMouseOut clears pending state and formula tip lead renders inline math', () => {
  // Build an overlay harness whose markdownMount succeeds so we can verify rich lead mount/unmount.
  const document = createDocument();
  const window = {innerWidth: 1200, innerHeight: 800};
  const timers = new Map();
  const lifetime = {
    later(callback, delay, key) { timers.set(key, {callback, delay}); return key; },
    cancel(key) { timers.delete(key); },
    listen() { return () => {}; },
    frame(key, callback) { callback(); },
    add(disposer) { return disposer; },
    has(key) { return timers.has(key); },
    observe() {}, interval() {}, dispose() {}
  };
  const mounts = [];
  const unmounts = [];
  const api = new Function(
      'document', 'window', 'isNote', 'locationText', 'truncate', 'normalizeText',
      'truncateMathSafe', 'readHoverContextLimit',
      'isFormulaId', 'formulaChipId', 'markdownMount', 'markdownUnmount',
      overlaysSource + '\nreturn {createAnnotationOverlays};')(
      document, window, id => !!id && id.charAt(0) === 'N', () => '第1轮 · 助手',
      () => 'quote', normalizeText, truncateMathSafe, () => 180,
      isFormulaId, formulaChipId,
      (container, text, options) => { mounts.push({container, text, options}); return true; },
      container => { unmounts.push(container); });
  const formulas = {
    'F2-1': {id: 'F2-1', turn: 2, index: 1, tex: 'x^2', lead: '当 \\(f(x) > 0\\) 且 $\\lambda_1$ 成立'}
  };
  const overlays = api.createAnnotationOverlays(
      {queryAll: () => [], composerSeat: () => null, inSession: () => true, isComposerTarget: () => true},
      lifetime, {get: () => null},
      {getFormula: id => formulas[id] || null, hideBar() {}, addAnnotation() {}, decorateAll() {},
        deleteAnno() {}, onPickChanged() {}});
  const capsule = element('span', {'data-dsh-anno-formula-ref': 'F2-1', text: 'F2-1'});
  const outside = element('div');
  document.body.append(capsule, outside);

  // Hover -> mouseout cancels timer AND clears formulaTipPending; re-hover re-arms cleanly.
  overlays.onMouseOver({target: capsule});
  assert.equal(timers.has('formulaTipShow'), true);
  overlays.onMouseOut({target: capsule, relatedTarget: outside});
  assert.equal(timers.has('formulaTipShow'), false);
  overlays.onMouseOver({target: capsule});
  assert.equal(timers.has('formulaTipShow'), true);

  // Fire dwell: both lead (inline math) and body (display math) mount via markdownMount.
  const job = timers.get('formulaTipShow');
  timers.delete('formulaTipShow');
  job.callback();
  const tip = document.body.querySelector('.dshAnnoTip');
  const leadEl = tip.querySelector('.dshAnnoTipLead');
  assert.ok(leadEl.hasAttribute('data-dsh-anno-tip-rich'));
  assert.equal(mounts.length, 2);
  assert.equal(mounts[0].container, leadEl);
  assert.equal(mounts[0].text, '当 \\(f(x) > 0\\) 且 $\\lambda_1$ 成立');
  assert.equal(mounts[0].options.variant, 'compact');

  // Closing unmounts both rich roots.
  overlays.hideTip();
  assert.equal(unmounts.length, 2);
  assert.ok(unmounts.includes(leadEl));
});

test('P2-9: formulaContextText skips snapshotEvents() when projected formulas <= 60', async () => {
  const ctx = {
    effect(register) { register(); },
    systemPrompt: {section() {}, context(def) { ctx.registered = def; }},
    inject(_deps, callback) {
      return callback({
        sessionProjections: {
          register() {
            return Promise.resolve({
              stateOf(session) { return session.projectionState; },
              dispose() { return Promise.resolve(); }
            });
          }
        }
      });
    }
  };
  hostModule.apply(ctx);
  await new Promise(resolve => setImmediate(resolve));

  let snapshotCalls = 0;
  const smallSession = {
    projectionState: {formulas: [{id: 'F1-1', turn: 1, index: 1, tex: 'x', lead: ''}]},
    snapshotEvents() { snapshotCalls += 1; return []; }
  };
  const smallText = ctx.registered.text({agent: {session: smallSession}});
  assert.match(smallText, /- !F1-1! \(Turn 1\): x/);
  assert.equal(snapshotCalls, 0, 'snapshotEvents must not be called for <= 60 formulas');

  const bigFormulas = [];
  for (let i = 1; i <= 61; i += 1) {
    bigFormulas.push({id: `F1-${i}`, turn: 1, index: i, tex: `x_${i}`, lead: ''});
  }
  const bigSession = {
    projectionState: {formulas: bigFormulas},
    snapshotEvents() {
      snapshotCalls += 1;
      return [{type: 'user/message', seq: 99, data: {content: [{type: 'text', text: '!F1-1!'}]}}];
    }
  };
  const bigText = ctx.registered.text({agent: {session: bigSession}});
  assert.equal(snapshotCalls, 1, 'snapshotEvents is called only when formulas > 60');
  assert.ok(bigText.includes('- !F1-1! (Turn 1): x_1'));
});

test('P2-10: contextMenu fallback regex preserves N-prefixed note ids', () => {
  const hit = /var match = \/\(N\?\\d\+\\-\\d\+\)\/\.exec\(tag\.textContent \|\| ''\);\s*if \(match\) id = match\[1\];/.test(appSource) ||
      /var match = \/\(N\?\\d\+-\\d\+\)\/\.exec\(tag\.textContent \|\| ''\);\s*if \(match\) id = match\[1\];/.test(appSource);
  assert.equal(hit, true, 'contextMenu fallback regex must match N-prefixed note ids');
});

test('regression: truncateMathSafe and formulaLeadSummary never split inline $...$ or \\(...\\) and degrade leading long math', () => {
  // 1) Cut at 79 via truncateMathSafe(text, 80) lands inside $...$: must roll back before formula.
  const dollarLead80 = '前缀说明文字：'.repeat(10) + ' $a_1 + a_2 + a_3 + a_4 + a_5 = 0$ 后文';
  assert.equal(truncateMathSafe(dollarLead80, 80), '前缀说明文字：'.repeat(10) + '…');
  assert.equal(hostModule.__internals.truncateMathSafe(dollarLead80, 80), truncateMathSafe(dollarLead80, 80));

  // 2) Cut at 359 via extractDisplayFormulas (FORMULA_LEAD_LIMIT = 360) lands inside $...$.
  const dollarLead = '前缀说明文字：'.repeat(50) + ' $a_1 + a_2 + a_3 + a_4 + a_5 = 0$ 后文';
  const dollarMd = dollarLead + '\n\n$$x = 1$$';
  const dollarClient = extractDisplayFormulas(dollarMd);
  const dollarHost = hostModule.__internals.extractDisplayFormulas(dollarMd);
  assert.deepEqual(dollarHost, dollarClient);
  assert.equal(dollarClient[0].lead, '前缀说明文字：'.repeat(50) + '…');
  assert.equal(dollarClient[0].lead.includes('$'), false);

  // 3) Cut at 359 lands inside \(...\): must roll back before the formula and append ellipsis.
  const parenLead = '已知条件如下：'.repeat(50) + ' \\(f_1(x) + f_2(x) + f_3(x) = g(x)\\) 成立';
  const parenMd = parenLead + '\n\n$$y = 2$$';
  const parenClient = extractDisplayFormulas(parenMd);
  const parenHost = hostModule.__internals.extractDisplayFormulas(parenMd);
  assert.deepEqual(parenHost, parenClient);
  assert.equal(parenClient[0].lead, '已知条件如下：'.repeat(50) + '…');
  assert.equal(parenClient[0].lead.includes('\\('), false);

  // 4) Leading inline formula alone exceeds limit: must degrade to '' (no broken $ or \().
  const longDollar = '$' + 'x_i + '.repeat(80) + 'y = 0$';
  const longParen = '\\(' + 'a_k + '.repeat(80) + 'b = 0\\)';
  for (const lead of [longDollar, longParen]) {
    const md = lead + '\n\n$$z = 3$$';
    const c = extractDisplayFormulas(md);
    const h = hostModule.__internals.extractDisplayFormulas(md);
    assert.deepEqual(h, c);
    assert.equal(c[0].lead, '');
  }
});

test('hover context limit: defaults to 180, clamps 40..600, and dynamically adjusts showFormulaTip lead truncation', () => {
  const storage = memoryStorage();
  assert.equal(HOVER_CONTEXT_LIMIT_KEY, 'dsh-annotate/v1/hover-context-limit');
  assert.deepEqual(HOVER_CONTEXT_PRESETS, [80, 180, 360]);
  assert.equal(HOVER_CONTEXT_DEFAULT, 180);
  assert.equal(readHoverContextLimit(storage), 180);
  // Out-of-range or invalid stored values fall back to 180.
  storage.setItem(HOVER_CONTEXT_LIMIT_KEY, '10');
  assert.equal(readHoverContextLimit(storage), 180);
  storage.setItem(HOVER_CONTEXT_LIMIT_KEY, '999');
  assert.equal(readHoverContextLimit(storage), 180);
  storage.setItem(HOVER_CONTEXT_LIMIT_KEY, 'abc');
  assert.equal(readHoverContextLimit(storage), 180);
  // writeHoverContextLimit clamps into 40..600 and persists.
  assert.equal(writeHoverContextLimit(10, storage), 40);
  assert.equal(readHoverContextLimit(storage), 40);
  assert.equal(writeHoverContextLimit(999, storage), 600);
  assert.equal(readHoverContextLimit(storage), 600);
  assert.equal(writeHoverContextLimit(180, storage), 180);

  // Live effect on showFormulaTip when switching 80 / 180 / 360.
  const doc = createDocument();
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
      coreSource + overlaysSource + '\nreturn {createAnnotationOverlays, writeHoverContextLimit, readHoverContextLimit};')(
      doc, win, storage, () => false, () => {});
  const longLead = '推导步骤说明：'.repeat(50); // 350 chars
  const overlays = api.createAnnotationOverlays(
      {queryAll: () => [], composerSeat: () => null, inSession: () => true, isComposerTarget: () => true},
      lifetime, {get: () => null},
      {getFormula: () => ({id: 'F2-1', turn: 2, index: 1, tex: 'x^2', lead: longLead}),
        hideBar() {}, addAnnotation() {}, decorateAll() {}, deleteAnno() {}, onPickChanged() {}});
  const capsule = element('span', {'data-dsh-anno-formula-ref': 'F2-1', text: 'F2-1'});
  doc.body.appendChild(capsule);

  function showAndReadLead() {
    overlays.hideTip();
    overlays.onMouseOver({target: capsule});
    const job = timers.get('formulaTipShow');
    timers.delete('formulaTipShow');
    job.callback();
    return doc.body.querySelector('.dshAnnoTipLead').textContent;
  }

  api.writeHoverContextLimit(80);
  const lead80 = showAndReadLead();
  assert.equal(lead80.length, 80);
  assert.ok(lead80.endsWith('…'));

  api.writeHoverContextLimit(180);
  const lead180 = showAndReadLead();
  assert.equal(lead180.length, 180);
  assert.ok(lead180.endsWith('…'));

  api.writeHoverContextLimit(360);
  const lead360 = showAndReadLead();
  assert.equal(lead360, longLead);
});

function adaptiveOverlayHarness(opts = {}) {
  const document = createDocument();
  const observers = [];
  class FakeResizeObserver {
    constructor(callback) {
      this.callback = callback;
      this.observed = [];
      this.disconnected = false;
      observers.push(this);
    }
    observe(el) { this.observed.push(el); }
    disconnect() { this.disconnected = true; }
    trigger() {
      if (!this.disconnected) this.callback([{target: this.observed[0]}]);
    }
  }
  const window = {
    innerWidth: opts.innerWidth || 1200,
    innerHeight: opts.innerHeight || 800
  };
  if (opts.withResizeObserver !== false) window.ResizeObserver = FakeResizeObserver;
  const timers = new Map();
  const frames = new Map();
  const cancelled = [];
  const lifetime = {
    later(callback, delay, key) { timers.set(key, {callback, delay}); return key; },
    cancel(key) {
      cancelled.push(key);
      timers.delete(key);
      frames.delete(key);
    },
    listen() { return () => {}; },
    frame(key, callback) { frames.set(key, callback); return key; },
    add(disposer) { return disposer; },
    has(key) { return timers.has(key); },
    observe() {}, interval() {}, dispose() {}
  };
  const seat = opts.seat || null;
  const api = new Function(
      'document', 'window', 'isNote', 'locationText', 'truncate', 'normalizeText',
      'isFormulaId', 'formulaChipId', 'markdownMount', 'markdownUnmount',
      overlaysSource + '\nreturn {createAnnotationOverlays};')(
      document, window, id => !!id && id.charAt(0) === 'N', () => '第1轮 · 助手',
      () => 'quote', normalizeText, isFormulaId, formulaChipId,
      () => true, () => {});
  const formulas = opts.formulas || {'F2-1': formulaEntry};
  const overlays = api.createAnnotationOverlays(
      {queryAll: () => [], composerSeat: () => seat, inSession: () => true, isComposerTarget: () => true},
      lifetime, {get: () => null},
      {getFormula: id => formulas[id] || null, hideBar() {}, addAnnotation() {}, decorateAll() {},
        deleteAnno() {}, onPickChanged() {}});
  function fire(key) {
    const job = timers.get(key);
    if (!job) return false;
    timers.delete(key);
    job.callback();
    return true;
  }
  function flushFrame(key) {
    const cb = frames.get(key);
    if (!cb) return false;
    frames.delete(key);
    cb();
    return true;
  }
  return {document, body: document.body, overlays, observers, frames, cancelled, fire, flushFrame};
}

test('regression: showFormulaTip repositions on async ResizeObserver and rAF height growth without covering clip', () => {
  // 1) ResizeObserver path: tip starts at 28px tall, grows asynchronously to 140px.
  const h1 = adaptiveOverlayHarness({innerWidth: 1000, innerHeight: 800, withResizeObserver: true});
  const capsule1 = element('span', {'data-dsh-anno-formula-ref': 'F2-1', text: 'F2-1'});
  capsule1.rect = {left: 400, top: 300, right: 440, bottom: 320, width: 40, height: 20};
  h1.body.appendChild(capsule1);
  const rawCreate1 = h1.document.createElement;
  h1.document.createElement = tag => {
    const node = rawCreate1(tag);
    node.offsetWidth = 220;
    node.offsetHeight = 28;
    return node;
  };
  h1.overlays.onMouseOver({target: capsule1});
  assert.equal(h1.fire('formulaTipShow'), true);
  const tip1 = h1.body.querySelector('.dshAnnoTip');
  assert.equal(parseInt(tip1.style.top, 10), 300 - 8 - 28);
  assert.equal(h1.observers.length, 1);
  assert.equal(h1.observers[0].observed[0], tip1);

  // Async KaTeX render expands the card from 28px to 140px.
  tip1.offsetHeight = 140;
  h1.observers[0].trigger();
  const topAfterResize = parseInt(tip1.style.top, 10);
  assert.equal(topAfterResize, 300 - 8 - 140);
  assert.ok(topAfterResize + 140 <= capsule1.rect.top - 8, 'must stay clear above the clip');

  // hideTip disconnects ResizeObserver and cancels tipReposition frame.
  h1.overlays.hideTip();
  assert.equal(h1.observers[0].disconnected, true);
  assert.ok(h1.cancelled.includes('tipReposition'));

  // 2) rAF fallback path (environment without ResizeObserver).
  const h2 = adaptiveOverlayHarness({innerWidth: 1000, innerHeight: 800, withResizeObserver: false});
  const capsule2 = element('span', {'data-dsh-anno-formula-ref': 'F2-1', text: 'F2-1'});
  capsule2.rect = {left: 400, top: 300, right: 440, bottom: 320, width: 40, height: 20};
  h2.body.appendChild(capsule2);
  const rawCreate2 = h2.document.createElement;
  h2.document.createElement = tag => {
    const node = rawCreate2(tag);
    node.offsetWidth = 220;
    node.offsetHeight = 28;
    return node;
  };
  h2.overlays.onMouseOver({target: capsule2});
  h2.fire('formulaTipShow');
  const tip2 = h2.body.querySelector('.dshAnnoTip');
  assert.equal(parseInt(tip2.style.top, 10), 300 - 8 - 28);
  tip2.offsetHeight = 140;
  assert.equal(h2.flushFrame('tipReposition'), true);
  assert.equal(parseInt(tip2.style.top, 10), 300 - 8 - 140);
  assert.ok(parseInt(tip2.style.top, 10) + 140 <= capsule2.rect.top - 8);
});

test('regression: placeTip falls back to right, left, and maxHeight scroll without overlapping clip', () => {
  // 1) Above and below both lack vertical room -> chooses Right side with zero overlap.
  const hRight = adaptiveOverlayHarness({innerWidth: 900, innerHeight: 300});
  const capRight = element('span', {'data-dsh-anno-formula-ref': 'F2-1', text: 'F2-1'});
  capRight.rect = {left: 200, top: 140, right: 250, bottom: 160, width: 50, height: 20};
  hRight.body.appendChild(capRight);
  const rawR = hRight.document.createElement;
  hRight.document.createElement = tag => {
    const node = rawR(tag);
    node.offsetWidth = 200;
    node.offsetHeight = 180;
    return node;
  };
  hRight.overlays.onMouseOver({target: capRight});
  hRight.fire('formulaTipShow');
  const tipR = hRight.body.querySelector('.dshAnnoTip');
  assert.equal(parseInt(tipR.style.left, 10), capRight.rect.right + 8);
  assert.ok(parseInt(tipR.style.left, 10) >= capRight.rect.right + 8);

  // 2) Above, below and right lack room -> chooses Left side with zero overlap.
  const hLeft = adaptiveOverlayHarness({innerWidth: 900, innerHeight: 300});
  const capLeft = element('span', {'data-dsh-anno-formula-ref': 'F2-1', text: 'F2-1'});
  capLeft.rect = {left: 720, top: 140, right: 770, bottom: 160, width: 50, height: 20};
  hLeft.body.appendChild(capLeft);
  const rawL = hLeft.document.createElement;
  hLeft.document.createElement = tag => {
    const node = rawL(tag);
    node.offsetWidth = 200;
    node.offsetHeight = 180;
    return node;
  };
  hLeft.overlays.onMouseOver({target: capLeft});
  hLeft.fire('formulaTipShow');
  const tipL = hLeft.body.querySelector('.dshAnnoTip');
  assert.equal(parseInt(tipL.style.left, 10), capLeft.rect.left - 8 - 200);
  assert.ok(parseInt(tipL.style.left, 10) + 200 <= capLeft.rect.left - 8);

  // 3) All four sides lack room -> shrinks maxHeight to taller vertical side and stays clear of clip.
  const hCap = adaptiveOverlayHarness({innerWidth: 320, innerHeight: 280});
  const capTight = element('span', {'data-dsh-anno-formula-ref': 'F2-1', text: 'F2-1'});
  // aboveAvail = floor(150 - 16) = 134; belowAvail = floor(272 - 170 - 8) = 94 -> picks above (134px).
  capTight.rect = {left: 120, top: 150, right: 200, bottom: 170, width: 80, height: 20};
  hCap.body.appendChild(capTight);
  const rawC = hCap.document.createElement;
  hCap.document.createElement = tag => {
    const node = rawC(tag);
    node.offsetWidth = 240;
    node.offsetHeight = 240;
    return node;
  };
  hCap.overlays.onMouseOver({target: capTight});
  hCap.fire('formulaTipShow');
  const tipC = hCap.body.querySelector('.dshAnnoTip');
  assert.equal(tipC.style.maxHeight, '134px');
  const topC = parseInt(tipC.style.top, 10);
  assert.equal(topC, 150 - 8 - 134);
  assert.ok(topC + 134 <= capTight.rect.top - 8, 'capped tip must not cover the clip');
});

test('regression: the capped tip keeps one stable maxHeight across ResizeObserver callbacks', () => {
  const h = adaptiveOverlayHarness({innerWidth: 320, innerHeight: 280, withResizeObserver: true});
  const capsule = element('span', {'data-dsh-anno-formula-ref': 'F2-1', text: 'F2-1'});
  capsule.rect = {left: 120, top: 150, right: 200, bottom: 170, width: 80, height: 20};
  h.body.appendChild(capsule);
  const rawCreate = h.document.createElement;
  h.document.createElement = tag => {
    const node = rawCreate(tag);
    node.offsetWidth = 240;
    node.offsetHeight = 240;
    return node;
  };
  h.overlays.onMouseOver({target: capsule});
  h.fire('formulaTipShow');
  const tip = h.body.querySelector('.dshAnnoTip');
  assert.equal(tip.style.maxHeight, '134px');
  assert.equal(parseInt(tip.style.top, 10), 8);

  // Record every maxHeight write from here on: a ResizeObserver callback must
  // never clear and re-apply the same cap (that forces layout and can retrigger
  // the observer forever).
  const capWrites = [];
  const styleTarget = tip.style;
  tip.style = new Proxy(styleTarget, {
    set(target, prop, value) {
      if (prop === 'maxHeight') capWrites.push(value);
      target[prop] = value;
      return true;
    }
  });

  // The browser applies the cap: the border box shrinks to the clamped height.
  tip.offsetHeight = 134;
  h.observers[0].trigger();
  assert.equal(tip.style.maxHeight, '134px');
  assert.equal(parseInt(tip.style.top, 10), 8);
  assert.deepEqual(capWrites, [], 'a stable cap must not be rewritten');

  // An identical-size callback is a no-op and never re-runs placement.
  const left = tip.style.left, top = tip.style.top, cap = tip.style.maxHeight;
  h.observers[0].trigger();
  h.observers[0].trigger();
  assert.equal(tip.style.left, left);
  assert.equal(tip.style.top, top);
  assert.equal(tip.style.maxHeight, cap);
  assert.deepEqual(capWrites, []);
});

// ================= 12. unified dashed underlines (math & code blocks) =================
test('mergeUnderlineRects: prose + tall inline fraction on one visual line merge at max(bottom)', () => {
  const segments = mergeUnderlineRects([
    {left: 20, right: 80, top: 110, bottom: 126},
    {left: 80, right: 130, top: 100, bottom: 138},
    {left: 130, right: 200, top: 110, bottom: 126},
    // Second visual line stays separate.
    {left: 20, right: 110, top: 146, bottom: 162}
  ]);
  assert.deepEqual(segments, [
    {left: 20, right: 200, bottom: 138},
    {left: 20, right: 110, bottom: 162}
  ]);
});

test('mergeUnderlineRects: multi-line code block tokens in one blockGroup collapse to one bottom segment', () => {
  const segments = mergeUnderlineRects([
    {left: 30, right: 90, top: 200, bottom: 218, blockGroup: 'block-1'},
    {left: 90, right: 220, top: 200, bottom: 218, blockGroup: 'block-1'},
    {left: 30, right: 150, top: 220, bottom: 238, blockGroup: 'block-1'},
    {left: 30, right: 110, top: 240, bottom: 258, blockGroup: 'block-1'}
  ]);
  assert.deepEqual(segments, [
    {left: 30, right: 220, bottom: 258}
  ]);
});

test('syncUnifiedUnderlines: inline math + prose draws one continuous segment at max(bottom) and unwraps cleanly', () => {
  const row = element('div', {'data-chat-node-key': 'row-math'});
  row.rect = {left: 10, top: 50, right: 310, bottom: 170, width: 300, height: 120};
  const p = element('p');
  const before = element('span', {
    className: 'dshAnnoOwn dshAnnoMark',
    'data-dsh-anno-id': '2-1',
    'data-dsh-anno-cluster': 'row-math|2-1',
    text: '前面文字'
  });
  before.rect = {left: 20, top: 70, right: 80, bottom: 86, width: 60, height: 16};
  const formula = element('span', {
    className: 'katex dshAnnoMark dshAnnoAtomic',
    'data-dsh-anno-id': '2-1',
    'data-dsh-anno-cluster': 'row-math|2-1'
  });
  formula.rect = {left: 80, top: 62, right: 130, bottom: 98, width: 50, height: 36};
  const after = element('span', {
    className: 'dshAnnoOwn dshAnnoMark',
    'data-dsh-anno-id': '2-1',
    'data-dsh-anno-cluster': 'row-math|2-1',
    text: '后面文字'
  });
  after.rect = {left: 130, top: 70, right: 200, bottom: 86, width: 70, height: 16};
  p.append(before, formula, after);
  row.appendChild(p);
  decorationDocument.body.appendChild(row);

  syncUnifiedUnderlines(row);

  assert.equal(row.classList.contains('dshAnnoHasUnifiedLayer'), true);
  assert.equal(before.classList.contains('dshAnnoMarkUnified'), true);
  assert.equal(formula.classList.contains('dshAnnoMarkUnified'), true);
  assert.equal(after.classList.contains('dshAnnoMarkUnified'), true);
  const layer = row.querySelector('.dshAnnoUnderlineLayer');
  assert.ok(layer, 'unified underline overlay layer must be mounted');
  assert.equal(layer.getAttribute('aria-hidden'), 'true');
  const segs = layer.querySelectorAll('.dshAnnoUnderlineSeg');
  assert.equal(segs.length, 1);
  assert.equal(segs[0].style.left, '10px');
  assert.equal(segs[0].style.top, '49px');
  assert.equal(segs[0].style.width, '180px');

  unwrapRow(row);
  assert.equal(row.querySelector('.dshAnnoUnderlineLayer'), null);
  assert.equal(row.classList.contains('dshAnnoHasUnifiedLayer'), false);
  assert.equal(formula.classList.contains('dshAnnoMarkUnified'), false);
});

test('syncUnifiedUnderlines: multi-line pre code block tokens merge into one bottom segment', () => {
  const row = element('div', {'data-chat-node-key': 'row-code'});
  row.rect = {left: 0, top: 100, right: 400, bottom: 300, width: 400, height: 200};
  const pre = element('pre');
  const code = element('code');
  const tok1 = element('span', {
    className: 'dshAnnoOwn dshAnnoMark',
    'data-dsh-anno-id': '3-1',
    'data-dsh-anno-cluster': 'row-code|3-1',
    text: 'const'
  });
  tok1.rect = {left: 24, top: 120, right: 70, bottom: 138, width: 46, height: 18};
  const tok2 = element('span', {
    className: 'dshAnnoOwn dshAnnoMark',
    'data-dsh-anno-id': '3-1',
    'data-dsh-anno-cluster': 'row-code|3-1',
    text: ' value = 42;'
  });
  tok2.rect = {left: 70, top: 120, right: 210, bottom: 138, width: 140, height: 18};
  const tok3 = element('span', {
    className: 'dshAnnoOwn dshAnnoMark',
    'data-dsh-anno-id': '3-1',
    'data-dsh-anno-cluster': 'row-code|3-1',
    text: 'return value;'
  });
  tok3.rect = {left: 24, top: 142, right: 160, bottom: 160, width: 136, height: 18};
  code.append(tok1, tok2, tok3);
  pre.appendChild(code);
  row.appendChild(pre);
  decorationDocument.body.appendChild(row);

  syncUnifiedUnderlines(row);

  assert.equal(row.classList.contains('dshAnnoHasUnifiedLayer'), true);
  assert.equal(tok1.classList.contains('dshAnnoMarkUnified'), true);
  assert.equal(tok2.classList.contains('dshAnnoMarkUnified'), true);
  assert.equal(tok3.classList.contains('dshAnnoMarkUnified'), true);
  const segs = row.querySelectorAll('.dshAnnoUnderlineSeg');
  assert.equal(segs.length, 1);
  assert.equal(segs[0].style.left, '24px');
  assert.equal(segs[0].style.top, '61px');
  assert.equal(segs[0].style.width, '186px');

  unwrapRow(row);
  assert.equal(row.querySelector('.dshAnnoUnderlineLayer'), null);
  assert.equal(row.classList.contains('dshAnnoHasUnifiedLayer'), false);
});

test('syncUnifiedUnderlines: falls back cleanly on zero-box synthetic DOM and skips plain prose', () => {
  const zeroRow = element('div', {'data-chat-node-key': 'row-zero'});
  zeroRow.rect = {left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0};
  const formula = element('span', {
    className: 'katex dshAnnoMark dshAnnoAtomic',
    'data-dsh-anno-id': '4-1',
    'data-dsh-anno-cluster': 'row-zero|4-1'
  });
  formula.rect = {left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0};
  zeroRow.appendChild(formula);
  syncUnifiedUnderlines(zeroRow);
  assert.equal(zeroRow.querySelector('.dshAnnoUnderlineLayer'), null);
  assert.equal(formula.classList.contains('dshAnnoMarkUnified'), false);

  const proseRow = element('div', {'data-chat-node-key': 'row-prose'});
  proseRow.rect = {left: 0, top: 0, right: 300, bottom: 80, width: 300, height: 80};
  const plain = element('span', {
    className: 'dshAnnoOwn dshAnnoMark',
    'data-dsh-anno-id': '4-2',
    'data-dsh-anno-cluster': 'row-prose|4-2',
    text: '纯文本批注'
  });
  plain.rect = {left: 10, top: 10, right: 90, bottom: 26, width: 80, height: 16};
  proseRow.appendChild(plain);
  syncUnifiedUnderlines(proseRow);
  assert.equal(proseRow.querySelector('.dshAnnoUnderlineLayer'), null);
  assert.equal(plain.classList.contains('dshAnnoMarkUnified'), false);
});

test('syncUnifiedUnderlines: Plan 3b grid display formula measures right-column > .katex and never spans left gutter', () => {
  // 1) Formula clip + annotation on display math (with left-gutter .dshAnnoDisplayTags).
  const row = element('div', {'data-chat-node-key': 'row-grid-math'});
  row.rect = {left: 10, top: 40, right: 410, bottom: 260, width: 400, height: 220};

  const display = element('span', {
    className: 'katex-display dshAnnoFormulaHost dshAnnoMark dshAnnoAtomic',
    'data-dsh-anno-id': '2-1',
    'data-dsh-anno-cluster': 'row-grid-math|2-1',
    'data-dsh-anno-formula-id': 'F2-1'
  });
  // Full grid box spans column 1 ([F2-1] at x=20..64) + gap + column 2 (x=72..400).
  display.rect = {left: 20, top: 60, right: 400, bottom: 112, width: 380, height: 52};
  const innerKatex = element('span', {className: 'katex'});
  // Column 2 centered formula hugs x=160..312.
  innerKatex.rect = {left: 160, top: 62, right: 312, bottom: 106, width: 152, height: 44};
  const tags = element('span', {className: 'dshAnnoOwn dshAnnoDisplayTags'});
  tags.rect = {left: 20, top: 70, right: 64, bottom: 104, width: 44, height: 34};
  display.append(innerKatex, tags);

  // 2) Tagged display math (\tag{}) with .dshAnnoDisplayTags only (no dshAnnoFormulaHost):
  // right column > .katex spans full column 2 width (x=72..400) including .katex-tag.
  const taggedDisplay = element('span', {
    className: 'katex-display dshAnnoMark dshAnnoAtomic',
    'data-dsh-anno-id': '2-2',
    'data-dsh-anno-cluster': 'row-grid-math|2-2'
  });
  taggedDisplay.rect = {left: 20, top: 130, right: 400, bottom: 180, width: 380, height: 50};
  const taggedInner = element('span', {className: 'katex'});
  taggedInner.rect = {left: 72, top: 132, right: 400, bottom: 174, width: 328, height: 42};
  taggedInner.appendChild(element('span', {className: 'katex-tag', text: '(1)'}));
  const taggedGroup = element('span', {className: 'dshAnnoOwn dshAnnoDisplayTags'});
  taggedDisplay.append(taggedInner, taggedGroup);

  // 3) Plain non-grid display math (no .dshAnnoFormulaHost and no .dshAnnoDisplayTags):
  // preserves existing outer-box measurement.
  const plainDisplay = element('span', {
    className: 'katex-display dshAnnoMark dshAnnoAtomic',
    'data-dsh-anno-id': '2-3',
    'data-dsh-anno-cluster': 'row-grid-math|2-3'
  });
  plainDisplay.rect = {left: 20, top: 196, right: 400, bottom: 236, width: 380, height: 40};
  const plainInner = element('span', {className: 'katex'});
  plainInner.rect = {left: 150, top: 198, right: 270, bottom: 232, width: 120, height: 34};
  plainDisplay.appendChild(plainInner);

  row.append(display, taggedDisplay, plainDisplay);
  decorationDocument.body.appendChild(row);

  syncUnifiedUnderlines(row);

  const segs = Array.from(row.querySelectorAll('.dshAnnoUnderlineSeg'));
  assert.equal(segs.length, 3);
  // First segment: right-column centered formula only (left = 160 - 10 = 150px, width = 152px).
  assert.equal(segs[0].style.left, '150px');
  assert.equal(segs[0].style.width, '152px');
  assert.equal(segs[0].style.top, '67px');
  // Second segment: right-column tagged formula only (left = 72 - 10 = 62px, width = 328px).
  assert.equal(segs[1].style.left, '62px');
  assert.equal(segs[1].style.width, '328px');
  assert.equal(segs[1].style.top, '135px');
  // Third segment: non-grid display math keeps outer rect (left = 20 - 10 = 10px, width = 380px).
  assert.equal(segs[2].style.left, '10px');
  assert.equal(segs[2].style.width, '380px');
});

test('decorateRowFormulas: re-syncs unified underline after mounting grid left gutter on a marked display formula', () => {
  activeDocument = decorationDocument;
  const row = element('div', {'data-chat-turn': '2', 'data-chat-node-key': 'row-grid-resync'});
  row.rect = {left: 10, top: 50, right: 410, bottom: 180, width: 400, height: 130};
  const display = element('span', {
    className: 'katex-display dshAnnoMark dshAnnoAtomic',
    'data-dsh-anno-id': '2-1',
    'data-dsh-anno-cluster': 'row-grid-resync|2-1'
  });
  display.rect = {left: 20, top: 70, right: 400, bottom: 120, width: 380, height: 50};
  const innerKatex = element('span', {className: 'katex'});
  innerKatex.rect = {left: 140, top: 72, right: 320, bottom: 114, width: 180, height: 42};
  display.appendChild(innerKatex);
  row.appendChild(display);
  decorationDocument.body.appendChild(row);

  // Before decorateRowFormulas runs, display has no left gutter so underline spans full outer box.
  syncUnifiedUnderlines(row);
  let segs = row.querySelectorAll('.dshAnnoUnderlineSeg');
  assert.equal(segs.length, 1);
  assert.equal(segs[0].style.left, '10px');
  assert.equal(segs[0].style.width, '380px');

  // After decorateRowFormulas mounts .dshAnnoFormulaHost + .dshAnnoDisplayTags, the underline
  // must immediately re-sync to column 2 (> .katex) without waiting for resize.
  decorateRowFormulas(row, [{id: 'F2-1', turn: 2, index: 1, element: display, messageKey: 'row-grid-resync'}]);
  segs = row.querySelectorAll('.dshAnnoUnderlineSeg');
  assert.equal(segs.length, 1);
  assert.equal(segs[0].style.left, '130px');
  assert.equal(segs[0].style.width, '180px');
});
