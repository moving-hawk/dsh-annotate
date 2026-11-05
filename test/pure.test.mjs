import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';

// These tests load the pure modules directly (the same pattern reader.test.mjs
// uses for selection.js) instead of importing the generated bundle. That keeps
// the core/selection contract testable while app.js/client.js are edited in
// parallel; bundle freshness and syntax are covered by `npm run build --check`
// and `node --check lib/client.js`.
const coreSource = readFileSync(new URL('../src/core.js', import.meta.url), 'utf8');
const selectionSource = readFileSync(new URL('../src/selection.js', import.meta.url), 'utf8');
const decorationsSource = readFileSync(new URL('../src/decorations.js', import.meta.url), 'utf8');
const richSource = readFileSync(new URL('../src/rich.js', import.meta.url), 'utf8');
const userrichSource = readFileSync(new URL('../src/userrich.js', import.meta.url), 'utf8');

const api = new Function([
  coreSource,
  selectionSource,
  decorationsSource,
  richSource,
  userrichSource,
  `return {
    normalizeText, truncate, findAll, isNote, isQuestion, allocateTag, isValidItem,
    annotationRowText, extractSentComment, parseSentComments, byCreation, whitespacePattern,
    locationText, draftEndSpan, userQuestionEntries,
    createStore,
    buildTextMap, normIndexFromRaw, resolveInMap, formulaText, codeBlockContent,
    selectionContent, longestBacktickRun, inlineCodeFence, inlineWraps, blockChain,
    blockPrefix, blockContext, renderSegments, blockSeparator, anchorFromRange,
    visibleAnnotations, markdownKeepBreaks, normalizeLegacyFences,
    planUserRich, userRichHasNativeContent, renderUserRich
  };`
].join('\n'))();

// ---------------------- minimal synthetic DOM ----------------------
class TextNode {
  nodeType = 3;
  constructor(value) { this.nodeValue = String(value); this.parentElement = null; }
  get length() { return this.nodeValue.length; }
  get textContent() { return this.nodeValue; }
  get nextSibling() {
    const siblings = this.parentElement?.children || [];
    return siblings[siblings.indexOf(this) + 1] || null;
  }
}
class Element {
  nodeType = 1;
  children = [];
  parentElement = null;
  attributes = new Map();
  className = '';
  constructor(tag, props = {}, children = []) {
    this.tagName = tag.toUpperCase();
    for (const [key, value] of Object.entries(props)) {
      if (key === 'className') this.className = value;
      else this.setAttribute(key, value);
    }
    for (const child of children) this.appendChild(child);
  }
  appendChild(child) {
    const node = typeof child === 'string' ? new TextNode(child) : child;
    this.children.push(node);
    node.parentElement = this;
    return node;
  }
  setAttribute(key, value) { this.attributes.set(key, String(value)); }
  getAttribute(key) { return this.attributes.has(key) ? this.attributes.get(key) : null; }
  hasAttribute(key) { return this.attributes.has(key); }
  get firstChild() { return this.children[0] || null; }
  get nextSibling() {
    const siblings = this.parentElement?.children || [];
    return siblings[siblings.indexOf(this) + 1] || null;
  }
  get textContent() { return this.children.map(child => child.textContent).join(''); }
  set textContent(value) {
    this.children = [];
    if (value !== '') this.appendChild(new TextNode(value));
  }
  matches(selector) {
    return selector.split(',').some(part => this.matchesPart(part.trim()));
  }
  matchesPart(part) {
    if (!part) return false;
    let rest = part;
    const tag = /^([a-zA-Z][\w-]*)/.exec(rest);
    if (tag) {
      if (this.tagName.toLowerCase() !== tag[1].toLowerCase()) return false;
      rest = rest.slice(tag[0].length);
    }
    while (rest.length) {
      if (rest[0] === '.') {
        const hit = /^\.([\w-]+)/.exec(rest);
        if (!hit || !this.className.split(/\s+/).includes(hit[1])) return false;
        rest = rest.slice(hit[0].length);
      } else if (rest[0] === '[') {
        const hit = /^\[([\w-]+)(?:="([^"]*)")?\]/.exec(rest);
        if (!hit || !this.hasAttribute(hit[1])) return false;
        if (hit[2] !== undefined && this.getAttribute(hit[1]) !== hit[2]) return false;
        rest = rest.slice(hit[0].length);
      } else {
        return false;
      }
    }
    return true;
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement)
      if (node.nodeType === 1 && node.matches(selector)) return node;
    return null;
  }
  contains(other) {
    for (let node = other; node; node = node.parentElement)
      if (node === this) return true;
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
}
const el = (tag, props = {}, children = []) => new Element(tag, props, children);
const text = value => new TextNode(value);

function markdownOf(row) {
  const map = api.buildTextMap(row);
  return api.selectionContent(map, 0, map.raw.length);
}

// ---------------------- storage / record helpers ----------------------
function memoryStorage() {
  const store = new Map();
  return {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key)
  };
}

let clock = 1000;
function record(id, type, quote = 'source', extra = {}) {
  const [turn, c] = id.replace(/^N/, '').split('-').map(Number);
  clock += 10;
  return {
    id,
    type,
    turn,
    c,
    createdAt: clock,
    updatedAt: clock,
    sentAt: null,
    note: '',
    previousTags: [],
    anchor: {quote, sourceTurn: 2},
    ...extra
  };
}
function freshStore(sessionId) {
  globalThis.localStorage = memoryStorage();
  const store = api.createStore();
  store.load(sessionId);
  return store;
}
const ids = store => store.list().map(item => item.id);

// ============================ annotation row ============================
test('annotationRowText emits the single-line quote block with its own newline', () => {
  const item = record('3-1', 'question', '装饰器要在重渲染后重新应用。');
  assert.equal(api.annotationRowText(item), '!3-1! “装饰器要在重渲染后重新应用。”\n');
  item.previousTags = ['2-1', '1-3'];
  assert.equal(
      api.annotationRowText(item),
      '!3-1! “装饰器要在重渲染后重新应用。”（历史批注：!2-1!、!1-3!）\n');
});

test('annotationRowText puts history on the id line for multi-line quotes', () => {
  const quote = '$$\na^2+b^2=c^2\n$$';
  const item = record('3-1', 'question', quote);
  assert.equal(api.annotationRowText(item), '!3-1!\n\n' + quote + '\n\n');
  item.previousTags = ['2-1'];
  assert.equal(api.annotationRowText(item), '!3-1! （历史批注：!2-1!）\n\n' + quote + '\n\n');
});

test('annotationRowText is question-only', () => {
  assert.equal(api.annotationRowText(record('N2-1', 'note', 'q')), '');
  assert.equal(api.annotationRowText(null), '');
});

// ============================ comment extraction ============================
test('extractSentComment reads the text right after the row', () => {
  const item = record('3-1', 'question', '原文引用');
  assert.equal(api.extractSentComment('!3-1! “原文引用”\n为什么？', item), '为什么？');
  assert.equal(api.extractSentComment('!3-1! “原文引用”\n  为什么？  ', item), '为什么？');
  assert.equal(api.extractSentComment(api.annotationRowText(item) + '直接追问', item), '直接追问');
  assert.equal(api.extractSentComment(api.annotationRowText(item), item), '');
});

test('extractSentComment stops at a Markdown hard break, not including its spaces', () => {
  const item = record('3-1', 'question', '原文');
  assert.equal(api.extractSentComment('!3-1! “原文”\n第一行  \n第二行', item), '第一行');
  assert.equal(api.extractSentComment('!3-1! “原文”\n问题  ', item), '问题');
});

test('extractSentComment stops before the next reference and works for multi-line quotes', () => {
  const quote = '```python\nx = 1\n```';
  const item = record('3-1', 'question', quote);
  assert.equal(api.extractSentComment(api.annotationRowText(item) + '这段代码为什么？', item),
               '这段代码为什么？');
  const first = record('3-1', 'question', '甲');
  const second = record('3-2', 'question', '乙');
  const message = api.annotationRowText(first) + '第一个问题' +
      api.annotationRowText(second) + '第二个问题';
  assert.equal(api.extractSentComment(message, first), '第一个问题');
  assert.equal(api.extractSentComment(message, second), '第二个问题');
});

test('extractSentComment fails closed for notes and unknown rows', () => {
  const note = record('N2-1', 'note', '原文');
  assert.equal(api.extractSentComment('!N2-1! “原文”\n内容', note), '');
  assert.equal(api.extractSentComment('完全无关的消息', record('3-1', 'question', '原文')), '');
});

test('extractSentComment has a whitespace-tolerant fallback', () => {
  const item = record('3-1', 'question', '第一行\n第二行');
  const message = '!3-1!\n\n第一行 第二行\n\n用户追问';
  assert.equal(api.extractSentComment(message, item), '用户追问');
});

test('parseSentComments maps every located, non-empty question comment', () => {
  const first = record('3-1', 'question', '甲');
  const second = record('3-2', 'question', '乙');
  const silent = record('3-3', 'question', '丙');
  const message = api.annotationRowText(first) + '有追问' +
      api.annotationRowText(second) + api.annotationRowText(silent);
  assert.deepEqual(api.parseSentComments(message, [first, second, silent, record('N2-1', 'note', '丁')]),
                   {'3-1': '有追问'});
});

// ============================ numbering / store ============================
test('isValidItem only accepts canonical ids and no longer migrates tNcM', () => {
  assert.equal(api.isValidItem({id: '4-2', turn: 4, c: 2, anchor: {quote: 'x'}}), true);
  assert.equal(
      api.isValidItem({id: 'N2-1', type: 'note', turn: 2, c: 1, anchor: {quote: 'x'}}), true);
  assert.equal(api.isValidItem({id: 't4c1', turn: 4, c: 1, anchor: {quote: 'x'}}), false);
  assert.equal(api.isValidItem({id: '4-2', turn: 4, c: 2, anchor: {}}), false);
});

test('load drops legacy ids instead of migrating them', () => {
  globalThis.localStorage = memoryStorage();
  globalThis.localStorage.setItem('dsh-annotate/v1/legacy', JSON.stringify({
    items: [
      {id: 't4c1', turn: 4, c: 1, anchor: {quote: 'legacy'}},
      {id: '4-2', turn: 4, c: 2, anchor: {quote: 'kept'}},
      {id: 'N4-1', turn: 4, c: 1, anchor: {quote: 'note'}}
    ]
  }));
  const store = api.createStore();
  store.load('legacy');
  assert.deepEqual(ids(store), ['4-2', 'N4-1']);
  assert.equal(store.get('4-2').type, 'question');
  assert.equal(store.get('N4-1').type, 'note');
});

test('allocateTag keeps per-turn/per-type order', () => {
  const items = [
    {id: '4-1', type: 'question', turn: 4, c: 1},
    {id: 'N4-2', type: 'note', turn: 4, c: 2}
  ];
  assert.deepEqual(api.allocateTag(items, 4, 'question', {}), {turn: 4, c: 2, id: '4-2'});
  assert.deepEqual(api.allocateTag(items, 4, 'note', {}), {turn: 4, c: 3, id: 'N4-3'});
});

test('deleting a note renumbers that source turn and keeps allocation consecutive', () => {
  const store = freshStore('notes');
  store.add(record('N2-1', 'note', 'a'));
  store.add(record('N2-2', 'note', 'b'));
  store.add(record('N2-3', 'note', 'c'));
  const changes = store.remove('N2-2');
  assert.deepEqual(changes, {'N2-3': 'N2-2'});
  assert.deepEqual(ids(store), ['N2-1', 'N2-2']);
  assert.equal(store.get('N2-2').c, 2);
  assert.deepEqual(store.nextTag(2, 'note'), {turn: 2, c: 3, id: 'N2-3'});
  assert.equal(store.remove('missing'), false);
});

test('deleting an unsent question renumbers only that turn; sent numbers stay fixed', () => {
  const store = freshStore('questions');
  store.add(record('5-1', 'question', 'sent', {sentAt: 11}));
  store.add(record('5-2', 'question', 'middle'));
  store.add(record('5-3', 'question', 'last'));
  const changes = store.remove('5-2');
  assert.deepEqual(changes, {'5-3': '5-2'});
  assert.deepEqual(ids(store), ['5-1', '5-2']);
  assert.equal(store.get('5-1').sentAt, 11);
  assert.equal(store.get('5-1').c, 1);
  assert.equal(store.nextTag(5, 'question').id, '5-3');
  // Deleting a sent question never renumbers and never releases its number.
  assert.deepEqual(store.remove('5-1'), {});
  assert.deepEqual(store.nextTag(5, 'question').id, '5-3');
});

test('renumberTurn closes gaps per type and reports changes once', () => {
  const store = freshStore('renumber');
  store.add(record('6-1', 'question', 'sent', {sentAt: 3}));
  store.add(record('6-3', 'question', 'y'));
  store.add(record('6-4', 'question', 'z'));
  assert.deepEqual(store.renumberTurn(6, 'question'), {'6-3': '6-2', '6-4': '6-3'});
  assert.equal(store.renumberTurn(6, 'question'), false);
  assert.equal(store.get('6-1').sentAt, 3);
  store.add(record('N2-1', 'note', 'a'));
  store.add(record('N2-3', 'note', 'b'));
  assert.deepEqual(store.renumberTurn(2, 'note'), {'N2-3': 'N2-2'});
});

test('movePendingTo migrates unsent questions after sent ones and is idempotent', () => {
  const store = freshStore('move');
  store.add(record('5-1', 'question', 'pending one'));
  store.add(record('5-2', 'question', 'pending two'));
  store.add(record('4-1', 'question', 'sent', {sentAt: 7}));
  const changes = store.movePendingTo(6);
  assert.deepEqual(changes, {'5-1': '6-1', '5-2': '6-2'});
  assert.deepEqual(ids(store), ['6-1', '6-2', '4-1']);
  assert.equal(store.movePendingTo(6), false);

  // A target turn that already contains a sent question starts numbering after it.
  const target = freshStore('move-sent');
  target.add(record('6-1', 'question', 'already sent', {sentAt: 9}));
  target.add(record('5-1', 'question', 'move me'));
  assert.deepEqual(target.movePendingTo(6), {'5-1': '6-2'});
  assert.deepEqual(ids(target), ['6-1', '6-2']);
});

test('question renumber keeps notes, pending(), sentAt and counters coherent', () => {
  const store = freshStore('coherent');
  store.add(record('N2-1', 'note', 'a'));
  store.add(record('5-1', 'question', 'sent', {sentAt: 1}));
  store.add(record('5-2', 'question', 'pending'));
  assert.deepEqual(store.pending().map(item => item.id), ['5-2']);
  store.markSent(['N2-1', '5-2']);
  assert.equal(store.get('N2-1').sentAt, null);
  assert.equal(typeof store.get('5-2').sentAt, 'number');
  assert.equal(typeof store.get('5-1').sentAt, 'number');
  assert.deepEqual(store.renumberTurn(5, 'question'), false);
});

test('draftEndSpan and userQuestionEntries keep their contracts', () => {
  assert.deepEqual(api.draftEndSpan({draft: '', draftRev: 3}), {start: 0, end: 0, draftRev: 3});
  assert.deepEqual(api.draftEndSpan({
    draft: '!5-1! and !5-2! ',
    draftRev: 8,
    occurrences: [{offset: 0, length: 5}, {offset: 10, length: 5}]
  }), {start: 8, end: 8, draftRev: 8});
  const nodes = new Map([
    ['q', {
      kind: 'user',
      data: {content: [{type: 'text', text: '!5-1! !5-2! actual whole question'}]},
      location: {turn: 5}
    }],
    ['a', {kind: 'assistant', data: {content: [{type: 'text', text: '!5-1! assistant reply'}]}}],
    ['other', {kind: 'user', data: {content: [{type: 'text', text: '!5-10! other'}]}}]
  ]);
  assert.deepEqual(api.userQuestionEntries({order: [...nodes.keys()], nodes}, '5-1'), [
    {key: 'q', turn: 5, text: '!5-1! !5-2! actual whole question'}
  ]);
});

// ============================ canonical map ============================
test('buildTextMap keeps its canonical text/offsets (whitespace collapse)', () => {
  const row = el('div', {}, [el('p', {}, ['a  b\n c'])]);
  const map = api.buildTextMap(row);
  assert.equal(map.raw, 'a  b\n c');
  assert.equal(map.text, 'a b c');
  assert.deepEqual(map.map, [0, 1, 3, 4, 6]);
  assert.equal(api.normIndexFromRaw(map, 5), 4);
});

test('canonical boundary uses exclusive EOF and repeat anchors fail ambiguous', () => {
  const map = {text: 'abc', map: [0, 1, 2]};
  assert.equal(api.normIndexFromRaw(map, 3), 3);
  assert.deepEqual(api.resolveInMap(map, {quote: 'abc'}), {start: 0, end: 3});
  assert.equal(api.resolveInMap({text: 'same same'}, {quote: 'same'}), null);
  assert.deepEqual(
      api.resolveInMap({text: 'same same'}, {quote: 'same', offset: 5}), {start: 5, end: 9});
});

test('code selections project verbatim plain text, never a fence or language', () => {
  // `codeBlockContent` is the container-aware projection: no fence, no language,
  // and a valid list/quote prefix on every line (prefixes only, bytes verbatim).
  assert.equal(api.codeBlockContent([], 'const a = 1;'), 'const a = 1;');
  assert.equal(api.codeBlockContent([{kind: 'li', ordered: true}], 'a\nb'), '1. a\n   b');
  assert.equal(api.codeBlockContent([{kind: 'li', ordered: false}], 'a\nb'), '- a\n  b');
  assert.equal(api.codeBlockContent([{kind: 'quote'}], '> a\nb'), '> > a\n> b');
  assert.equal(
      api.codeBlockContent([{kind: 'quote'}, {kind: 'li', ordered: true}], 'one\ntwo'),
      '> 1. one\n>    two');
});

test('inline code uses one more backtick than its longest run', () => {
  assert.equal(api.longestBacktickRun('a``b`c'), 2);
  assert.equal(api.inlineCodeFence('a``b`c'), '```');
  assert.equal(api.inlineCodeFence('plain'), '`');
});

test('block prefixes compose blockquote, list and heading markers outer-first', () => {
  assert.equal(api.blockPrefix([{kind: 'quote'}, {kind: 'li', ordered: false}]), '> - ');
  assert.equal(api.blockPrefix([{kind: 'heading', level: 3}]), '### ');
  assert.equal(api.blockPrefix([{kind: 'li', ordered: true}]), '1. ');
});

// ============================ DOM -> Markdown ============================
test('inline elements serialize to Markdown and adjacent runs merge', () => {
  const row = el('div', {}, [el('p', {}, [
    el('strong', {}, ['粗体']),
    ' 与 ',
    el('em', {}, ['斜体']),
    ' 与 ',
    el('del', {}, ['删除'])
  ])]);
  assert.equal(markdownOf(row), '**粗体** 与 *斜体* 与 ~~删除~~');
});

test('a partially selected inline element still closes its markers', () => {
  const strongText = text('半句粗体');
  const row = el('div', {}, [el('p', {}, [el('strong', {}, [strongText])])]);
  const map = api.buildTextMap(row);
  assert.equal(api.selectionContent(map, 0, 2), '**半句**');
});

test('anchorFromRange keeps exact as plain canonical text while quote is Markdown', () => {
  const strongText = text('半句粗体');
  const row = el('div', {'data-chat-node-key': 'source-1', 'data-chat-turn': '4'},
                 [el('p', {}, [el('strong', {}, [strongText])])]);
  const range = {
    startContainer: strongText,
    startOffset: 0,
    endContainer: strongText,
    endOffset: 2,
    intersectsNode: () => false
  };
  const anchor = api.anchorFromRange(row, range);
  assert.equal(anchor.quote, '**半句**');
  assert.equal(anchor.exact, '半句');
  assert.equal(anchor.kind, 'text');
  assert.equal(anchor.messageKey, 'source-1');
  assert.equal(anchor.sourceTurn, 4);
});

test('links and inline code serialize to their Markdown forms', () => {
  const row = el('div', {}, [el('p', {}, [
    el('a', {href: '/docs'}, ['链接']),
    ' ',
    el('code', {}, ['a`b'])
  ])]);
  assert.equal(markdownOf(row), '[链接](/docs) ``a`b``');
});

test('headings, paragraphs, lists and nested blockquotes get block prefixes', () => {
  const row = el('div', {}, [
    el('h2', {}, ['标题']),
    el('p', {}, ['第一段']),
    el('p', {}, ['第二段']),
    el('ul', {}, [el('li', {}, ['一']), el('li', {}, ['二'])]),
    el('ol', {}, [el('li', {}, ['甲'])]),
    el('blockquote', {}, [el('p', {}, ['引用'])]),
    el('blockquote', {}, [el('blockquote', {}, [el('p', {}, ['深'])])])
  ]);
  assert.equal(
      markdownOf(row),
      '## 标题\n\n第一段\n\n第二段\n\n- 一\n- 二\n\n1. 甲\n\n> 引用\n\n> > 深');
});

test('blockquote list items compose quote and list prefixes', () => {
  const row = el('div', {}, [el('blockquote', {}, [el('ul', {}, [el('li', {}, ['项'])])])]);
  assert.equal(markdownOf(row), '> - 项');
});

test('code blocks project verbatim text without a fence or language marker', () => {
  const row = el('div', {}, [el('pre', {'data-language': 'js'},
                                  [el('code', {}, ['const a = 1;\nconst b = 2;'])])]);
  // Copy and annotation quotes share this projection, so copying a code block
  // also yields plain text.
  assert.equal(markdownOf(row), 'const a = 1;\nconst b = 2;');
  const map = api.buildTextMap(row);
  assert.equal(api.selectionContent(map, 13, 25), 'const b = 2;');
});

test('code inside a list item keeps the marker prefix on every line', () => {
  const row = el('div', {}, [
    el('ol', {}, [el('li', {}, [
      el('pre', {}, [el('code', {}, ['scroll-factor 5.0 \nnext line'])])
    ])])
  ]);
  // No fence: `1. ` for the first line, marker-width indentation for the rest.
  assert.equal(markdownOf(row), '1. scroll-factor 5.0 \n   next line');
  const unordered = el('div', {}, [
    el('ul', {}, [el('li', {}, [el('pre', {}, [el('code', {}, ['a\nb'])])])])
  ]);
  assert.equal(markdownOf(unordered), '- a\n  b');
});

test('code inside a blockquote repeats the quote prefix on every line', () => {
  const row = el('div', {}, [
    el('blockquote', {}, [el('pre', {}, [el('code', {}, ['one\ntwo'])])])
  ]);
  assert.equal(markdownOf(row), '> one\n> two');
});

test('legacy "list marker + fence on one line" is normalized before rendering', () => {
  const raw = '!3-1!\n\n1. ```\nscroll-factor 5.0 \n```\n\n很好, 我采用了这个.';
  const normalized = api.normalizeLegacyFences(raw);
  assert.equal(
      normalized,
      '!3-1!\n\n1.\n   ```\n   scroll-factor 5.0 \n   ```\n\n很好, 我采用了这个.');
  // The normalized text no longer contains a top-level standalone fence that
  // could open an unclosed block and swallow the following comment.
  const fenceLines = normalized.split('\n').filter(line => /^ {0,3}(`{3,}|~{3,})\s*$/.test(line));
  assert.ok(fenceLines.every(line => /^ {3}/.test(line)), fenceLines);
  // A standalone legal fence (historical whole-code quote) is left untouched.
  const legal = '```javascript\nconst a = 1;\n```\n\ncomment';
  assert.equal(api.normalizeLegacyFences(legal), legal);
  // The old projection kept the fence language; it moves to the indented fence.
  assert.equal(
      api.normalizeLegacyFences('1. ```js\ncode\n```'),
      '1.\n   ```js\n   code\n   ```');
  // A prose line that only looks like the malformed shape is left alone.
  assert.equal(
      api.normalizeLegacyFences('1. ``` is the fence marker'),
      '1. ``` is the fence marker');
  // No closing fence: only the malformed opener goes away, prose is untouched.
  assert.equal(
      api.normalizeLegacyFences('1. ```\ncode line\n\ncomment'),
      '1.\ncode line\n\ncomment');
  // markdownKeepBreaks runs the normalizer before its line state machine: the
  // kept text has no column-0 fence that could swallow the following prose.
  const kept = api.markdownKeepBreaks(raw);
  assert.ok(kept.indexOf('很好, 我采用了这个.') >= 0, kept);
  assert.ok(!/^(`{3,}|~{3,})/m.test(kept), kept);
  assert.ok(kept.indexOf('1.') >= 0 && kept.indexOf('```') > kept.indexOf('1.'), kept);
});

test('display formulas become their own block, inline formulas stay inline', () => {
  const display = el('div', {}, [
    el('p', {}, ['前文']),
    el('div', {className: 'katex-display'},
       [el('annotation', {encoding: 'application/x-tex'}, ['x^2'])])
  ]);
  assert.equal(markdownOf(display), '前文\n\n$$\nx^2\n$$');
  const inline = el('div', {}, [el('p', {}, [
    '前 ',
    el('span', {className: 'katex'},
       [el('annotation', {encoding: 'application/x-tex'}, ['x^2'])]),
    ' 后'
  ])]);
  assert.equal(markdownOf(inline), '前 $x^2$ 后');
});

test('same passage keeps both note and question visible within separate clusters', () => {
  const entries = [
    {anno: record('N2-1', 'note'), start: 0, end: 5},
    {anno: record('5-1', 'question'), start: 0, end: 5}
  ];
  assert.deepEqual(
      api.visibleAnnotations(entries, 'source').map(entry => entry.anno.id).sort(),
      ['5-1', 'N2-1']);
});

// ---------------------- v0.17.3 question quote blocks ----------------------
function questionItem(id, quote, extra) {
  return Object.assign({
    id,
    type: 'question',
    turn: Number(String(id).split('-')[0]) || 1,
    c: 1,
    anchor: {quote, messageKey: 'source-1', sourceTurn: 1, role: 'assistant'}
  }, extra || {});
}

function planFor(raw, items) {
  const store = new Map((items || []).map(item => [item.id, item]));
  return api.planUserRich(raw, id => store.get(id));
}

function quoteSegments(plan) {
  return plan.segments.filter(segment => segment.kind === 'quote');
}

test('planUserRich renders one single-line question row as a quote block', () => {
  const item = questionItem('4-1', 'Alpha beta');
  const row = api.annotationRowText(item);
  assert.equal(row, '!4-1! “Alpha beta”\n');
  const plan = planFor(' ' + row + ' COMMENT', [item]);
  assert.equal(plan.quoted, true);
  assert.deepEqual(plan.segments.map(segment => segment.kind),
                   ['text', 'quote']);
  assert.equal(plan.segments[0].text, ' ');
  const quote = plan.segments[1];
  assert.equal(quote.id, '4-1');
  assert.equal(quote.origin, '!4-1! “Alpha beta”');
  assert.equal(quote.comment, 'COMMENT');
  assert.ok(!quote.origin.endsWith('\n'), 'origin drops the row newline');
  assert.match(plan.signature, /^quote:/);
});

test('planUserRich keeps the history marker inside the quote origin', () => {
  const item = questionItem('4-1', 'Alpha', {previousTags: ['2-1', '3-2']});
  const row = api.annotationRowText(item);
  assert.equal(row, '!4-1! “Alpha”（历史批注：!2-1!、!3-2!）\n');
  const plan = planFor(' ' + row + ' WITH_HISTORY', [item]);
  const quote = quoteSegments(plan)[0];
  assert.equal(plan.quoted, true);
  assert.ok(quote.origin.indexOf('（历史批注：!2-1!、!3-2!）') >= 0, quote.origin);
  assert.equal(quote.comment, 'WITH_HISTORY');
});

test('planUserRich keeps a multi-line quote with code/math verbatim', () => {
  const quote = '```js\nconst a = 1;\n```\n\n$E=mc^2$';
  const item = questionItem('4-1', quote);
  const row = api.annotationRowText(item);
  assert.ok(row.indexOf('\n\n') >= 0, row);
  const plan = planFor(' ' + row + '多行 COMMENT', [item]);
  const block = quoteSegments(plan)[0];
  assert.equal(plan.quoted, true);
  assert.equal(block.origin, '!4-1!\n\n' + quote);
  assert.equal(block.comment, '多行 COMMENT');
  assert.ok(block.origin.indexOf('```js') >= 0, block.origin);
  assert.ok(!/\n$/.test(block.origin), block.origin);
});

test('planUserRich omits the comment for a reference sent without one', () => {
  const item = questionItem('4-1', 'Alpha');
  const plan = planFor(' ' + api.annotationRowText(item), [item]);
  const block = quoteSegments(plan)[0];
  assert.equal(plan.quoted, true);
  assert.equal(block.comment, '');
  assert.equal(block.origin, '!4-1! “Alpha”');
});

test('planUserRich splits a message with two references into two blocks', () => {
  const first = questionItem('4-1', 'Alpha');
  const second = questionItem('5-1', 'Beta');
  const raw = 'INTRO  \n ' + api.annotationRowText(first) + 'CM_A  \n ' +
      api.annotationRowText(second) + 'CM_B';
  const plan = planFor(raw, [first, second]);
  assert.equal(plan.quoted, true);
  assert.deepEqual(plan.segments.map(segment => segment.kind),
                   ['text', 'quote', 'text', 'quote']);
  assert.deepEqual(quoteSegments(plan).map(block => block.id),
                   ['4-1', '5-1']);
  assert.deepEqual(quoteSegments(plan).map(block => block.comment),
                   ['CM_A', 'CM_B']);
  assert.equal(plan.segments[0].text, 'INTRO  \n ');
  assert.equal(plan.segments[2].text, '  \n ');
});

test('planUserRich keeps prose before and after a quote block', () => {
  const item = questionItem('4-1', 'Alpha');
  const raw = 'BEFORE  \n ' + api.annotationRowText(item) + 'CMT  \nAFTER';
  const plan = planFor(raw, [item]);
  assert.equal(plan.segments[0].kind, 'text');
  assert.equal(plan.segments[0].text, 'BEFORE  \n ');
  const block = quoteSegments(plan)[0];
  assert.equal(block.comment, 'CMT');
  const tail = plan.segments[plan.segments.length - 1];
  assert.equal(tail.kind, 'text');
  assert.equal(tail.text, '  \nAFTER');
});

test('planUserRich locates a whitespace-normalised (loose) row', () => {
  const item = questionItem('4-1', 'alpha beta gamma');
  const raw = ' !4-1! “alpha   beta\ngamma”\nCMT';
  const plan = planFor(raw, [item]);
  const block = quoteSegments(plan)[0];
  assert.equal(plan.quoted, true);
  assert.equal(block.origin, '!4-1! “alpha beta gamma”');
  assert.equal(block.comment, 'CMT');
});

test('planUserRich keeps an unknown reference id as literal text', () => {
  const raw = ' !9-9! “x”\nCMT';
  const plan = planFor(raw, []);
  assert.equal(plan.quoted, false);
  assert.equal(plan.signature, 'plain');
  assert.deepEqual(plan.segments, [{kind: 'text', text: raw}]);
});

test('planUserRich only quotes questions (a note id stays literal)', () => {
  const note = {id: 'N1-1', type: 'note', turn: 1, c: 1,
                anchor: {quote: 'Alpha', messageKey: 'source-1'}};
  const raw = ' !N1-1! “Alpha”\nCMT';
  const plan = planFor(raw, [note]);
  assert.equal(plan.quoted, false);
  assert.deepEqual(plan.segments, [{kind: 'text', text: raw}]);
});

test('planUserRich returns an empty plain plan for empty text', () => {
  const plan = planFor('', []);
  assert.equal(plan.quoted, false);
  assert.equal(plan.signature, 'empty');
  assert.deepEqual(plan.segments, [{kind: 'text', text: ''}]);
});

test('planUserRich leaves a message without references as one text segment', () => {
  const raw = '纯文本 **bold** $x$ !not-a-ref!';
  const plan = planFor(raw, []);
  assert.equal(plan.quoted, false);
  assert.equal(plan.signature, 'plain');
  assert.deepEqual(plan.segments, [{kind: 'text', text: raw}]);
});

test('planUserRich signature changes with content and store state', () => {
  const item = questionItem('4-1', 'Alpha');
  const row = api.annotationRowText(item);
  const base = planFor(' ' + row + ' CMT', [item]);
  assert.equal(base.signature, planFor(' ' + row + ' CMT', [item]).signature);
  assert.notEqual(base.signature, planFor(' ' + row + ' OTHER', [item]).signature);
  assert.notEqual(base.signature, planFor(' ' + row + ' CMT', []).signature);
  const other = questionItem('4-1', 'Alpha two');
  assert.notEqual(base.signature,
                  planFor(' ' + api.annotationRowText(other) + ' CMT',
                          [other]).signature);
  const withHistory = questionItem('4-1', 'Alpha', {previousTags: ['2-1']});
  assert.notEqual(base.signature,
                  planFor(' ' + api.annotationRowText(withHistory) + ' CMT',
                          [withHistory]).signature);
  assert.equal(planFor(' ' + row + ' CMT', []).signature, 'plain');
});

test('planUserRich handles a second reference without a comment', () => {
  const first = questionItem('4-1', 'Alpha');
  const second = questionItem('5-1', 'Beta');
  const raw = ' ' + api.annotationRowText(first) + 'A_CM\n ' +
      api.annotationRowText(second);
  const plan = planFor(raw, [first, second]);
  assert.deepEqual(quoteSegments(plan).map(block => block.id),
                   ['4-1', '5-1']);
  assert.deepEqual(quoteSegments(plan).map(block => block.comment),
                   ['A_CM', '']);
});

// Unknown reference tokens are not resolved rows, but they are still literal
// message text: the scanner must advance separately from the output boundary,
// or everything before the unknown token is swallowed once a later known row
// renders. Regression for the confirmed v0.17.3 field bug.
test('planUserRich keeps text and an unknown token before a known row', () => {
  const item = questionItem('4-1', 'Alpha');
  const raw = 'PREFIX  \n !9-9! ' + api.annotationRowText(item) + 'CMT';
  const plan = planFor(raw, [item]);
  assert.equal(plan.quoted, true);
  assert.deepEqual(plan.segments.map(segment => segment.kind), ['text', 'quote']);
  assert.equal(plan.segments[0].text, 'PREFIX  \n !9-9! ');
  assert.equal(quoteSegments(plan)[0].comment, 'CMT');
});

test('planUserRich keeps several unknown tokens before a known row', () => {
  const item = questionItem('4-1', 'Alpha');
  const raw = 'PREFIX !8-8! !9-9! ' + api.annotationRowText(item) + 'CMT';
  const plan = planFor(raw, [item]);
  assert.equal(plan.segments[0].kind, 'text');
  assert.equal(plan.segments[0].text, 'PREFIX !8-8! !9-9! ');
  assert.equal(quoteSegments(plan).length, 1);
});

test('planUserRich keeps an unknown token glued to a known row', () => {
  const item = questionItem('4-1', 'Alpha');
  const raw = 'HEAD !9-9!' + api.annotationRowText(item) + 'CMT';
  const plan = planFor(raw, [item]);
  assert.deepEqual(plan.segments.map(segment => segment.kind), ['text', 'quote']);
  assert.equal(plan.segments[0].text, 'HEAD !9-9!');
});

test('planUserRich keeps an unknown token between two known rows', () => {
  const item = questionItem('4-1', 'Alpha');
  const row = api.annotationRowText(item);
  const plan = planFor('A ' + row + 'C1 中间 !9-9! ' + row + 'C2', [item]);
  assert.deepEqual(plan.segments.map(segment => segment.kind),
                   ['text', 'quote', 'text', 'quote']);
  assert.equal(plan.segments[0].text, 'A ');
  assert.equal(plan.segments[2].text, ' !9-9! ');
  assert.deepEqual(quoteSegments(plan).map(block => block.comment), ['C1 中间', 'C2']);
});

test('planUserRich keeps an unknown token after a known row as tail text', () => {
  const item = questionItem('4-1', 'Alpha');
  const row = api.annotationRowText(item);
  const plan = planFor(row + 'CMT TAIL !9-9! END', [item]);
  assert.deepEqual(plan.segments.map(segment => segment.kind), ['quote', 'text']);
  assert.equal(quoteSegments(plan)[0].comment, 'CMT TAIL');
  assert.equal(plan.segments[1].text, ' !9-9! END');
});

test('planUserRich keeps unknown tokens across repeated known rows', () => {
  const item = questionItem('4-1', 'Alpha');
  const row = api.annotationRowText(item);
  const plan = planFor(row + 'C1 !9-9! ' + row + 'C2', [item]);
  assert.deepEqual(plan.segments.map(segment => segment.kind),
                   ['quote', 'text', 'quote']);
  assert.equal(plan.segments[1].text, ' !9-9! ');
});

// The host bubble can own native controls; the Markdown sibling must skip such
// messages instead of hiding the bubble, otherwise reference chips/extraBlocks
// lose their interaction. The attachment row is a bubble sibling and is not
// part of this decision.
test('userRichHasNativeContent detects reference chips and extra-block toggles', () => {
  const chip = el('button', {'data-ref-chip': 'session'}, ['合成会话']);
  assert.equal(api.userRichHasNativeContent(el('div', {}, [chip])), true);
  const extra = el('div', {}, [el('button', {}, ['extra block']), el('pre', {}, ['{}'])]);
  assert.equal(api.userRichHasNativeContent(el('div', {}, [extra])), true);
  assert.equal(api.userRichHasNativeContent(el('div', {}, [el('span', {}, ['plain'])])), false);
  assert.equal(api.userRichHasNativeContent(null), false);
});

// The loose fallback must stay anchored to the token it was invoked for: a
// plain mention of the same id must not reach a later real row and swallow the
// text between them (same content-preservation class as the unknown-token bug).
test('planUserRich does not let an ordinary id mention swallow a later row', () => {
  const item = questionItem('2-1', 'Alpha');
  const raw = 'PRE !2-1! ordinary mention KEEP\n' + api.annotationRowText(item) + 'comment';
  const plan = planFor(raw, [item]);
  assert.deepEqual(plan.segments.map(segment => segment.kind), ['text', 'quote']);
  assert.equal(plan.segments[0].text, 'PRE !2-1! ordinary mention KEEP\n');
  assert.equal(quoteSegments(plan)[0].comment, 'comment');
});

test('planUserRich does not let a wrong quote swallow a later same-id row', () => {
  const item = questionItem('2-1', 'Alpha');
  const raw = 'PRE !2-1! “Beta”\n' + api.annotationRowText(item) + 'comment';
  const plan = planFor(raw, [item]);
  assert.deepEqual(plan.segments.map(segment => segment.kind), ['text', 'quote']);
  assert.equal(plan.segments[0].text, 'PRE !2-1! “Beta”\n');
  assert.equal(quoteSegments(plan)[0].origin, '!2-1! “Alpha”');
});

test('planUserRich still accepts a whitespace-normalised adjacent row', () => {
  const item = questionItem('4-1', 'alpha beta gamma');
  const plan = planFor(' !4-1! “alpha   beta\ngamma”\nCMT', [item]);
  assert.equal(plan.quoted, true);
  assert.equal(quoteSegments(plan)[0].origin, '!4-1! “alpha beta gamma”');
  assert.equal(quoteSegments(plan)[0].comment, 'CMT');
});

test('planUserRich still accepts a loose multi-line row with a history marker', () => {
  const item = questionItem('4-1', '```js\nconst a = 1;\n```\n\n$E=mc^2$',
                            {previousTags: ['2-1']});
  const row = api.annotationRowText(item).replace('const a = 1;', 'const   a = 1;');
  const plan = planFor(' ' + row + 'CMT', [item]);
  assert.equal(plan.quoted, true);
  const block = quoteSegments(plan)[0];
  assert.match(block.origin, /^!4-1! （历史批注：!2-1!）\n\n/);
  assert.equal(block.comment, 'CMT');
});

test('renderUserRich leaves a bubble with native controls visible and untouched', () => {
  const chip = el('button', {'data-ref-chip': 'session'}, ['合成会话']);
  const bubble = el('div', {'data-message-bubble': ''}, [chip, el('span', {}, ['正文'])]);
  const row = el('div', {}, [bubble]);
  // Element.appendChild only links parentElement; renderUserRich's first guard
  // reads parentNode, so without this the test would return false before the
  // native-content check ever runs.
  bubble.parentNode = row;
  const plan = {segments: [{kind: 'text', text: '正文'}], signature: 'plain', quoted: false};
  assert.equal(api.renderUserRich(row, bubble, 'session|user-1', 'user-1', '正文', plan), false);
  assert.equal(bubble.getAttribute('style'), null);
  assert.equal(bubble.getAttribute('data-dsh-anno-rich-hidden'), null);
  assert.equal(row.querySelector('[data-dsh-anno-rich]'), null);
});
