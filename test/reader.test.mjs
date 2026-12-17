import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

// No host profile, server, credentials or Session I/O. These DOM/React doubles
// verify ownership and raw props, NOT KaTeX/highlighting correctness (GUI fixture
// verification uses the actual official shell modules separately).
const i18nSource = readFileSync(new URL('../src/i18n.js', import.meta.url), 'utf8');
const readerSource = readFileSync(new URL('../src/reader.js', import.meta.url), 'utf8');
const selectionSource = readFileSync(new URL('../src/selection.js', import.meta.url), 'utf8');
class Events {
  listeners = new Map();
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  emit(type, data = {}) {
    const event = {button: 0, preventDefault() {}, stopPropagation() {}, ...data};
    for (const fn of [...(this.listeners.get(type) || [])]) fn(event);
  }
  count(type) { return this.listeners.get(type)?.size || 0; }
}
class TextNode {
  nodeType = 3;
  constructor(text) { this.nodeValue = text; }
  get textContent() { return this.nodeValue; }
  get nextSibling() {
    const siblings = this.parentElement?.children || [];
    return siblings[siblings.indexOf(this) + 1] || null;
  }
}
class Element extends Events {
  nodeType = 1;
  children = [];
  attributes = new Map();
  style = {};
  className = '';
  scrollTop = 0;
  clientHeight = 160;
  constructor(tag) { super(); this.tagName = tag.toUpperCase(); }
  appendChild(child) { this.children.push(child); child.parentElement = this; return child; }
  setAttribute(key, value) { this.attributes.set(key, String(value)); }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  hasAttribute(key) { return this.attributes.has(key); }
  removeAttribute(key) { this.attributes.delete(key); }
  get firstChild() { return this.children[0] || null; }
  get nextSibling() {
    const siblings = this.parentElement?.children || [];
    return siblings[siblings.indexOf(this) + 1] || null;
  }
  get textContent() { return this.children.map(c => c.textContent).join(''); }
  set textContent(value) { this.children = []; if (value) this.appendChild(new TextNode(String(value))); }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1);
    this.parentElement = null;
  }
  matches(selector) {
    return selector.split(',').some(part => {
      part = part.trim();
      if (part.startsWith('.')) return this.className.split(/\s+/).includes(part.slice(1));
      const compound = /^([a-z]+)(\[.*\])$/.exec(part);
      if (compound) return this.tagName.toLowerCase() === compound[1] && this.matches(compound[2]);
      const attr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part);
      if (attr) return this.hasAttribute(attr[1]) && (attr[2] === undefined || this.getAttribute(attr[1]) === attr[2]);
      return this.tagName.toLowerCase() === part;
    });
  }
  closest(selector) { for (let e = this; e; e = e.parentElement) if (e.matches(selector)) return e; return null; }
  querySelectorAll(selector) {
    return this.children.flatMap(child => child.nodeType === 1
      ? [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)] : []);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  getBoundingClientRect() {
    if (this.rect) return this.rect;
    const width = parseFloat(this.style.width) || 300;
    const height = Math.min(200, parseFloat(this.style.maxHeight) || 200);
    const left = parseFloat(this.style.left) || 0, top = parseFloat(this.style.top) || 0;
    return {left, top, width, height, right: left + width, bottom: top + height};
  }
}
function harness({markdown, rendererAvailable = true} = {}) {
  const document = new Events();
  document.head = new Element('head'); document.body = new Element('body');
  document.createElement = tag => new Element(tag);
  document.querySelector = selector => document.body.querySelector(selector);
  const ranges = [];
  // Tests move the selected range inside / outside the reader viewport.
  let rangeRect = {top: 150, height: 20};
  document.createRange = () => {
    const range = {
      setStart(node, offset) { this.start = {node, offset}; },
      setEnd(node, offset) { this.end = {node, offset}; },
      setStartBefore(node) { this.before = node; },
      setEndAfter(node) { this.after = node; },
      getBoundingClientRect() {
        const height = rangeRect.height || 0;
        return {...rangeRect, height, bottom: (rangeRect.top || 0) + height};
      }
    };
    ranges.push(range); return range;
  };
  const store = new Map();
  const observers = [], frames = new Map();
  let frameId = 0;
  class MutationObserver {
    disconnected = false;
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(target, options) { this.target = target; this.options = options; }
    disconnect() { this.disconnected = true; }
    emit() { if (!this.disconnected) this.callback([{type: 'childList', target: this.target}]); }
  }
  const window = Object.assign(new Events(), {
    innerWidth: 900, innerHeight: 700, MutationObserver,
    requestAnimationFrame(callback) { const id = ++frameId; frames.set(id, callback); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
    localStorage: {getItem: key => store.get(key) || null, setItem: (key, value) => store.set(key, value)},
    CSS: {highlights: new Map()},
    Highlight: class { constructor(...ranges) { this.range = ranges[0]; this.ranges = ranges; } }
  });
  const calls = [], renders = [], effects = [];
  const React = {
    Fragment: Symbol('fragment'),
    createElement: (type, props, ...children) => ({type, props: props || {}, children}),
    useLayoutEffect: fn => effects.push(fn)
  };
  function MarkdownText(props) {
    calls.push(props);
    return markdown ? markdown(props, React) : React.createElement('p', null, props.text);
  }
  function mount(vnode, parent) {
    if (vnode === null || vnode === undefined) return;
    if (Array.isArray(vnode)) { vnode.forEach(child => mount(child, parent)); return; }
    if (typeof vnode === 'string') { parent.appendChild(new TextNode(vnode)); return; }
    if (typeof vnode.type === 'function') { mount(vnode.type(vnode.props), parent); return; }
    if (vnode.type === React.Fragment) { mount(vnode.children, parent); return; }
    const element = new Element(vnode.type);
    for (const [key, value] of Object.entries(vnode.props)) {
      if (key === 'className') element.className = value;
      else if (key !== 'key') element.setAttribute(key, value);
    }
    parent.appendChild(element); mount(vnode.children, element);
  }
  const roots = [];
  const require = name => {
    renders.push(name);
    if (name === '@deepseek-ai/dsh-client-ui-primitives/client') return rendererAvailable ? {MarkdownText} : {};
    if (name !== 'react-dom/client') throw new Error('Unexpected module: ' + name);
    return {createRoot(body) {
      const root = {
        unmounts: 0,
        render(vnode) { mount(vnode, body); while (effects.length) effects.shift()(); },
        unmount() { this.unmounts++; body.children = []; }
      };
      roots.push(root); return root;
    }};
  };
  const context = vm.createContext({document, window,
    normalizeText: text => String(text ?? '').replace(/\s+/g, ' ').trim(),
    findAll(text, quote) { const hits = []; let at = 0; while ((at = text.indexOf(quote, at)) >= 0) { hits.push(at); at += quote.length; } return hits; }
  });
  const api = vm.runInContext(i18nSource + '\n' + selectionSource + '\n' + readerSource +
      '\n({createAnnotationReader,annotationReaderContent,setLocale,getLocale,t})', context);
  const sourceText = '开始 $x^2$\n\n```js\nconst a = 1;\n```';
  const nodes = new Map([
    ['source-1', {kind: 'assistant-step', data: {status: 'settled', blocks: [{kind: 'text', text: sourceText}, {kind: 'reasoning', text: 'PRIVATE REASONING'}, {kind: 'text', text: '第二正文块'}]}}],
    ['tool-1', {kind: 'tool', data: {blocks: [{kind: 'text', text: 'TOOL OUTPUT'}]}}],
    ['source-2', {kind: 'assistant-step', data: {status: 'settled', blocks: [{kind: 'text', text: '本轮另一条正文'}]}}]
  ]);
  const chat = {nodes, locations: {getTurn: () => [...nodes.keys()]}};
  const sessions = [];
  const ctx = {uiConversation: {binding(sid) { sessions.push(sid); return {target(name) { assert.equal(name, 'chat'); return {getSnapshot: () => chat}; }}; }}};
  const reader = api.createAnnotationReader({ctx, React, require});
  const trigger = new Element('span'); trigger.rect = {left: 100, top: 100, right: 130, bottom: 120, width: 30, height: 20};
  const anchor = {messageKey: 'source-1', sourceTurn: 1, quote: '开始', offset: 0};
  const show = (extra = {}) => reader.show(anchor, trigger, {sessionId: 'synthetic-A', posKey: 'doc:question:1-1', ...extra});
  const card = () => document.body.querySelector('[data-dsh-anno-reader]');
  const seat = rect => {
    const element = new Element('div');
    element.setAttribute('data-composer-seat', '');
    element.rect = {left: 0, top: 0, right: 900, bottom: 100, width: 900, height: 100, ...rect};
    document.body.appendChild(element);
    return element;
  };
  function flushFrames() {
    const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback());
  }
  return {api, reader, show, card, seat, trigger, anchor, ctx, chat, nodes, calls, roots, document, window, store, ranges, sourceText, sessions, observers, frames, flushFrames,
    setRangeRect(next) { rangeRect = {...next}; }};
}

test('official renderer receives exact raw Markdown blocks, never reasoning/tool chrome', () => {
  const h = harness(); h.show();
  assert.equal(h.calls.length, 3);
  assert.equal(h.calls[0].text, h.sourceText);
  assert.deepEqual(h.calls.map(p => p.text), [h.sourceText, '第二正文块', '本轮另一条正文']);
  assert.ok(h.calls.every(p => p.omitHtml === true && p.streaming === false));
  assert.ok(h.calls.every(p => p.labels.code.copyLabel === '复制'));
  assert.equal(h.card().querySelectorAll('[data-dsh-anno-reader-source]').length, 2);
  assert.equal(h.sessions[0], 'synthetic-A');
  h.reader.dispose();
});

test('an open reader retranslates its own chrome without moving card or body scroll', () => {
  const h = harness();
  h.show();
  const card = h.card();
  const close = card.querySelector('[data-dsh-anno-reader-close]');
  const body = card.querySelector('.dshAnnoReaderBody');
  assert.equal(close.getAttribute('aria-label'), '关闭原文预览');
  assert.equal(close.getAttribute('title'), '关闭（Esc 或右键浮窗）');
  const left = card.style.left, top = card.style.top;
  body.scrollTop = 42;

  h.api.setLocale('en');
  h.reader.refreshLocale();

  assert.equal(h.card(), card, 'the same card node stays mounted');
  assert.equal(close.getAttribute('aria-label'), 'Close the source preview');
  assert.equal(close.getAttribute('title'), 'Close (Esc or right-click the card)');
  assert.equal(card.style.left, left);
  assert.equal(card.style.top, top);
  assert.equal(body.scrollTop, 42, 'the reading position is untouched');
  h.reader.dispose();
});

test('an open unavailable reader repaints its message in place', () => {
  const h = harness({rendererAvailable: false});
  h.show();
  assert.match(h.card().textContent, /官方正文渲染器不可用/);
  h.api.setLocale('en');
  h.reader.refreshLocale();
  assert.match(h.card().textContent,
      /The official Markdown renderer is unavailable, so preview is not possible\./);
  // A closed reader has nothing to repaint and must not throw.
  h.reader.hide();
  assert.doesNotThrow(() => h.reader.refreshLocale());
  h.reader.dispose();
});

test('missing source is honest even if legacy rendered/plain text is available', () => {
  const h = harness(); h.nodes.delete('source-1');
  h.anchor.turnText = 'LOST TEX plain text'; h.anchor.sourceMarkdown = 'not a trusted snapshot';
  h.show();
  assert.match(h.card().textContent, /正文尚未加载/);
  assert.ok(h.card().querySelector('[data-dsh-anno-reader-unavailable]'));
  assert.equal(h.calls.length, 0);
  h.reader.dispose();
});

test('missing official renderer does not fall back to unicode/plain text', () => {
  const h = harness({rendererAvailable: false}); h.show();
  assert.match(h.card().textContent, /官方正文渲染器不可用/);
  assert.equal(h.card().textContent.includes(h.sourceText), false);
  h.reader.dispose();
});

test('duplicate passage locates by original message and context/exact offset', () => {
  const h = harness();
  h.nodes.get('source-1').data.blocks = [{kind: 'text', text: '甲 相同句 乙 相同句 丙'}];
  h.nodes.get('source-2').data.blocks = [{kind: 'text', text: '甲 相同句 丙'}];
  Object.assign(h.anchor, {quote: '相同句', exact: '相同句', prefix: '乙 ', suffix: ' 丙', offset: 8});
  h.show();
  assert.equal(h.ranges.length, 1);
  assert.equal(h.ranges[0].start.offset, 8);
  assert.equal(h.ranges[0].end.offset, 11);
  assert.equal(h.window.CSS.highlights.get('dsh-annotate-reader').range, h.ranges[0]);
  h.reader.hide();
  assert.equal(h.window.CSS.highlights.size, 0);
});

test('formula selection marks the whole formula and never underlines it', () => {
  const h = harness({markdown: (props, React) => React.createElement('p', null,
    React.createElement('span', {className: 'katex'},
      React.createElement('span', {className: 'katex-mathml'},
        React.createElement('annotation', {encoding: 'application/x-tex'}, 'x^2')),
      React.createElement('span', {className: 'katex-html'}, 'x²')))});
  h.nodes.get('source-1').data.blocks = [{kind: 'text', text: '$x^2$'}];
  Object.assign(h.anchor, {quote: '$x^2$', exact: '$x^2$', offset: 0});
  h.show();
  const katex = h.card().querySelector('.katex');
  assert.equal(katex.getAttribute('data-dsh-anno-reader-math'), '');
  // A formula must never enter the dashed-underline Highlight.
  assert.equal(h.window.CSS.highlights.has('dsh-annotate-reader'), false);
  assert.equal(h.ranges.length, 0);
  assert.equal(h.card().querySelector('.katex-mathml').textContent, 'x^2');
  h.reader.hide();
  assert.equal(katex.getAttribute('data-dsh-anno-reader-math'), null);
});

test('prose + inline fraction + prose underlines only prose and boxes the formula', () => {
  const h = harness({markdown: (props, React) => React.createElement('p', null,
    '令 ',
    React.createElement('span', {className: 'katex'},
      React.createElement('span', {className: 'katex-mathml'},
        React.createElement('annotation', {encoding: 'application/x-tex'}, '\\frac{a}{b}')),
      React.createElement('span', {className: 'katex-html'}, 'ab')),
    ' 为比值')});
  const text = '令 $\\frac{a}{b}$ 为比值';
  h.nodes.get('source-1').data.blocks = [{kind: 'text', text}];
  Object.assign(h.anchor, {quote: text, exact: text, offset: 0});
  h.show();
  const highlight = h.window.CSS.highlights.get('dsh-annotate-reader');
  assert.ok(highlight);
  // Two prose runs around one formula, merged into one Highlight.
  assert.equal(highlight.ranges.length, 2);
  assert.equal(h.ranges.length, 2);
  assert.ok(highlight.ranges.every(range =>
    range.start.node.nodeType === 3 && range.end.node.nodeType === 3));
  const katex = h.card().querySelector('.katex');
  assert.equal(katex.getAttribute('data-dsh-anno-reader-math'), '');
  assert.equal(h.card().querySelector('.katex-mathml').textContent, '\\frac{a}{b}');
  h.reader.hide();
  assert.equal(katex.getAttribute('data-dsh-anno-reader-math'), null);
  assert.equal(h.window.CSS.highlights.size, 0);
  h.reader.dispose();
});

test('code quote fences do not prevent canonical exact body location', () => {
  const h = harness({markdown: (_, React) => React.createElement('pre', null,
    React.createElement('code', null, 'const a = 1;\nconst b = 2;'))});
  h.nodes.get('source-1').data.blocks = [{kind: 'text', text: '```js\nconst a = 1;\nconst b = 2;\n```'}];
  Object.assign(h.anchor, {quote: '```js\nconst b = 2;\n```', exact: 'const b = 2;', offset: 13});
  h.show();
  assert.equal(h.ranges[0].start.offset, 13);
  assert.equal(h.ranges[0].end.offset, 25);
  h.reader.dispose();
});

test('mouseleave stays open, Escape closes, unmounts and clears listeners', () => {
  const h = harness(); h.show();
  h.card().emit('mouseleave'); assert.ok(h.card());
  assert.equal(h.window.count('resize'), 1);
  h.document.emit('keydown', {key: 'Escape'});
  assert.equal(h.card(), null);
  assert.equal(h.roots[0].unmounts, 1);
  assert.equal(h.window.count('resize'), 0);
  assert.equal(h.document.count('keydown'), 0);
  h.reader.dispose(); assert.equal(h.roots[0].unmounts, 1);
  assert.equal(h.document.head.children.length, 0);
});

test('closing during drag removes document handlers; right click and toggle close', () => {
  const h = harness(); h.show();
  h.card().querySelector('.dshAnnoReaderGrip').emit('mousedown', {clientX: 110, clientY: 130});
  assert.equal(h.document.count('mousemove'), 1);
  assert.equal(h.document.count('mouseup'), 1);
  h.reader.hide();
  assert.equal(h.document.count('mousemove'), 0); assert.equal(h.document.count('mouseup'), 0);
  h.show(); h.card().emit('contextmenu'); assert.equal(h.card(), null);
  h.show(); h.reader.toggle(h.anchor, h.trigger, {sessionId: 'synthetic-A', posKey: 'doc:question:1-1'});
  assert.equal(h.card(), null);
  h.reader.dispose();
});

test('drag positions separate sessions and call sites; resizing stays clear of the composer', () => {
  const h = harness(); h.show();
  // Auto placement puts the 640x200 card right of the marker at (138,100).
  assert.equal(h.card().style.left, '138px'); assert.equal(h.card().style.top, '100px');
  h.card().querySelector('.dshAnnoReaderGrip').emit('mousedown', {clientX: 110, clientY: 138});
  h.document.emit('mousemove', {clientX: 250, clientY: 300}); h.document.emit('mouseup');
  const remembered = {...h.card().style};
  assert.equal(remembered.left, '252px'); assert.equal(remembered.top, '262px');
  h.show({sessionId: 'synthetic-B'}); assert.notEqual(h.card().style.left, remembered.left);
  h.show({posKey: 'side:question:1-1'}); assert.notEqual(h.card().style.left, remembered.left);
  h.show(); assert.equal(h.card().style.left, remembered.left); assert.equal(h.card().style.top, remembered.top);
  h.seat({top: 260, height: 100, bottom: 360});
  h.window.innerWidth = 320; h.window.innerHeight = 400; h.window.emit('resize');
  const rect = h.card().getBoundingClientRect();
  assert.ok(rect.left >= 8 && rect.right <= 312);
  assert.ok(rect.top >= 8 && rect.bottom <= 252);
  h.reader.dispose(); h.show(); assert.equal(h.card(), null);
});

test('prose preview tries anchor right, left, below, above and never covers the composer', () => {
  const h = harness();
  // Right of the anchor.
  h.trigger.rect = {left: 100, top: 100, right: 130, bottom: 120, width: 30, height: 20};
  h.show();
  assert.equal(h.card().style.left, '138px'); assert.equal(h.card().style.top, '100px');
  assert.equal(h.card().style.width, '640px'); assert.equal(h.card().style.maxHeight, '210px');
  // Right would leave the viewport; the left side is next.
  h.trigger.rect = {left: 700, top: 300, right: 730, bottom: 320, width: 30, height: 20};
  h.show();
  assert.equal(h.card().style.left, '52px'); assert.equal(h.card().style.top, '300px');
  // Only the band under a centered anchor leaves the card fully visible.
  h.trigger.rect = {left: 220, top: 400, right: 250, bottom: 420, width: 30, height: 20};
  h.show();
  assert.equal(h.card().style.left, '220px'); assert.equal(h.card().style.top, '428px');
  // A composer in that band flips the card above the anchor.
  const composer = h.seat({top: 500, height: 100, bottom: 600});
  h.show();
  assert.equal(h.card().style.left, '220px'); assert.equal(h.card().style.top, '192px');
  // Nothing fits: the card is clamped above the composer instead of covering it.
  h.trigger.rect = {left: 500, top: 300, right: 530, bottom: 320, width: 30, height: 20};
  h.show();
  const rect = h.card().getBoundingClientRect();
  assert.equal(rect.left + rect.width, 892);
  assert.ok(rect.bottom <= 500, rect);
  assert.ok(rect.top >= 8, rect);
  // When even that band is too short, shrink rather than overlap the input.
  composer.rect = {left: 0, top: 150, right: 900, bottom: 350, width: 900, height: 200};
  h.show();
  assert.equal(h.card().style.maxHeight, '134px');
  assert.equal(h.card().getBoundingClientRect().bottom, 142);
  h.reader.dispose();
});

test('sidebar preview is centered, follows the row and ignores the composer', () => {
  const h = harness();
  const container = new Element('aside');
  container.rect = {left: 500, top: 0, right: 780, bottom: 700, width: 280, height: 700};
  h.trigger.rect = {left: 600, top: 200, right: 760, bottom: 230, width: 160, height: 30};
  h.show({container});
  assert.equal(h.card().style.width, '264px');
  assert.equal(h.card().style.left, '508px');
  assert.equal(h.card().style.top, '238px');
  assert.equal(h.card().style.maxHeight, '210px');
  // A tall composer in the viewport must not move or shrink the panel card.
  h.seat({top: 300, height: 100, bottom: 400});
  h.show({container});
  assert.equal(h.card().style.left, '508px');
  assert.equal(h.card().style.top, '238px');
  assert.equal(h.card().style.maxHeight, '210px');
  // Near the panel bottom the card flips above the row.
  h.trigger.rect = {left: 600, top: 600, right: 760, bottom: 630, width: 160, height: 30};
  h.show({container});
  assert.equal(h.card().style.top, '392px');
  // Too short to sit above the row: clamp inside the panel, height 30vh -> panel budget.
  container.rect = {left: 500, top: 0, right: 780, bottom: 120, width: 280, height: 120};
  h.trigger.rect = {left: 600, top: 60, right: 760, bottom: 90, width: 160, height: 30};
  h.show({container});
  assert.equal(h.card().style.maxHeight, '104px');
  assert.equal(h.card().style.top, '8px');
  // Narrow panel: still centered, width capped at panel-width - 16.
  container.rect = {left: 500, top: 0, right: 700, bottom: 700, width: 200, height: 700};
  h.trigger.rect = {left: 600, top: 200, right: 660, bottom: 230, width: 60, height: 30};
  h.show({container});
  assert.equal(h.card().style.width, '184px');
  assert.equal(h.card().style.left, '508px');
  assert.equal(h.card().style.top, '238px');
  h.reader.dispose();
});

test('remembered sidebar positions reopen unchanged but are re-clamped into the panel', () => {
  const h = harness();
  const container = new Element('aside');
  container.rect = {left: 0, top: 0, right: 900, bottom: 700, width: 900, height: 700};
  h.trigger.rect = {left: 400, top: 200, right: 600, bottom: 230, width: 200, height: 30};
  h.show({container});
  assert.equal(h.card().style.left, '130px'); assert.equal(h.card().style.top, '238px');
  h.card().querySelector('.dshAnnoReaderGrip').emit('mousedown', {clientX: 140, clientY: 250});
  h.document.emit('mousemove', {clientX: 180, clientY: 300}); h.document.emit('mouseup');
  assert.equal(h.card().style.left, '170px'); assert.equal(h.card().style.top, '288px');
  h.show({container});
  assert.equal(h.card().style.left, '170px'); assert.equal(h.card().style.top, '288px');
  container.rect = {left: 0, top: 0, right: 700, bottom: 700, width: 700, height: 700};
  h.window.emit('resize');
  assert.equal(h.card().style.left, '52px');
  assert.equal(h.card().style.top, '288px');
  h.reader.dispose();
});

test('reader defaults to 640px wide and a 30vh height cap', () => {
  const h = harness(); h.show();
  assert.equal(h.card().style.width, '640px');
  assert.equal(h.card().style.maxHeight, '210px');
  const container = new Element('aside');
  container.rect = {left: 500, top: 0, bottom: 700, width: 280, height: 700};
  h.show({container}); assert.equal(h.card().style.width, '264px');
  container.rect.width = 200;
  h.show({container}); assert.equal(h.card().style.width, '184px');
  h.window.innerWidth = 160; h.window.emit('resize');
  assert.equal(h.card().style.width, '144px');
  h.reader.dispose();
});

test('async code DOM replacement rebuilds ranges in one frame without moving reader scroll', () => {
  const h = harness({markdown: (_, React) => React.createElement('pre', null,
    React.createElement('code', null, 'const a = 1;\nconst b = 2;'))});
  h.nodes.get('source-1').data.blocks = [{kind: 'text', text: '```js\nconst a = 1;\nconst b = 2;\n```'}];
  Object.assign(h.anchor, {quote: '```js\nconst b = 2;\n```', exact: 'const b = 2;', offset: 13});
  h.show();
  const oldRange = h.window.CSS.highlights.get('dsh-annotate-reader').range;
  const body = h.card().querySelector('.dshAnnoReaderBody'); body.scrollTop = 77;
  const source = h.card().querySelector('[data-dsh-anno-reader-source]');
  assert.equal(h.observers.length, 1);
  assert.equal(h.observers[0].target, source);
  assert.equal(h.observers[0].options.attributes, undefined);
  const code = source.querySelector('code');
  code.textContent = '';
  const span = new Element('span'); span.textContent = 'const a = 1;\nconst b = 2;'; code.appendChild(span);
  h.observers[0].emit(); h.observers[0].emit();
  assert.equal(h.frames.size, 1);
  h.flushFrames();
  const newRange = h.window.CSS.highlights.get('dsh-annotate-reader').range;
  assert.notEqual(newRange, oldRange);
  assert.equal(newRange.start.node, span.firstChild);
  assert.equal(newRange.start.offset, 13); assert.equal(newRange.end.offset, 25);
  assert.equal(body.scrollTop, 77);
  assert.equal(h.frames.size, 0);
  h.observers[0].emit(); assert.equal(h.frames.size, 1);
  h.reader.hide();
  assert.equal(h.observers[0].disconnected, true);
  assert.equal(h.frames.size, 0);
  h.observers[0].emit(); assert.equal(h.frames.size, 0);
  assert.equal(h.window.CSS.highlights.size, 0);
  h.reader.dispose();
});

test('an already visible reader target keeps the opening scroll instead of re-centering', () => {
  const visible = harness();
  visible.setRangeRect({top: 40, height: 20});
  visible.show();
  const body = visible.card().querySelector('.dshAnnoReaderBody');
  assert.equal(body.scrollTop, 0,
      'a target fully inside the reader must not push the first-line heading out');
  visible.reader.dispose();

  const hidden = harness();
  hidden.setRangeRect({top: 400, height: 20});
  hidden.show();
  const scrolled = hidden.card().querySelector('.dshAnnoReaderBody');
  // target center 410 - body top 0 - clientHeight 160 / 2 = 330.
  assert.equal(scrolled.scrollTop, 330, 'an off-screen target is still centered');
  hidden.reader.dispose();
});
