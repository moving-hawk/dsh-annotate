import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';

// These tests load the pure modules directly (the same pattern reader.test.mjs
// uses for selection.js) instead of importing the generated bundle. That keeps
// the core/selection contract testable while app.js/client.js are edited in
// parallel; bundle freshness and syntax are covered by `npm run build --check`
// and `node --check lib/client.js`.
const i18nSource = readFileSync(new URL('../src/i18n.js', import.meta.url), 'utf8');
const coreSource = readFileSync(new URL('../src/core.js', import.meta.url), 'utf8');
const selectionSource = readFileSync(new URL('../src/selection.js', import.meta.url), 'utf8');
const decorationsSource = readFileSync(new URL('../src/decorations.js', import.meta.url), 'utf8');
const richSource = readFileSync(new URL('../src/rich.js', import.meta.url), 'utf8');
const userrichSource = readFileSync(new URL('../src/userrich.js', import.meta.url), 'utf8');

const api = new Function([
  i18nSource,
  coreSource,
  selectionSource,
  decorationsSource,
  richSource,
  userrichSource,
  `return {
    normalizeText, truncate, findAll, isNote, isQuestion, allocateTag, isValidItem,
    isValidSentTurn,
    annotationRowText, extractSentComment, parseSentComments, byCreation, whitespacePattern,
    locationText, draftEndSpan, userQuestionEntries, userNodeText,
    createStore,
    buildTextMap, normIndexFromRaw, resolveInMap, formulaText,
    selectionContent, anchorFromRange,
    parseTexAst, collectTexLeaves, markTexLeaves, extractTexSelection, collectKatexTextNodes,
    prepareTexLeaves,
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

test('store removes movePendingTo and renumbers same-turn unsent questions after sent ones', () => {
  const store = freshStore('same-turn-remove');
  assert.equal(store.movePendingTo, undefined);
  store.add(record('2-1', 'question', 'sent one', {sentAt: 7, createdAt: 1}));
  store.add(record('2-2', 'question', 'pending drop', {createdAt: 2}));
  store.add(record('2-3', 'question', 'pending keep', {createdAt: 3}));
  store.add(record('1-1', 'question', 'other turn pending', {createdAt: 4}));

  assert.deepEqual(store.remove('2-2'), {'2-3': '2-2'});
  assert.deepEqual(ids(store), ['2-1', '2-2', '1-1']);
  assert.equal(store.get('2-1').sentAt, 7);
  assert.equal(store.get('2-2').anchor.quote, 'pending keep');
  assert.equal(store.get('2-2').sentAt, null);
  assert.deepEqual(store.nextTag(2, 'question'), {turn: 2, c: 3, id: '2-3'});
  assert.deepEqual(store.nextTag(1, 'question'), {turn: 1, c: 2, id: '1-2'});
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

test('store: a refused write publishes nothing and reports false', () => {
  const store = freshStore('write-failure');
  assert.ok(store.add(record('2-1', 'note', 'kept', {note: 'kept'})));
  const before = store.version();
  const seen = [];
  store.subscribe(() => seen.push(store.version()));
  // Quota exhausted / private mode: setItem throws.
  const original = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
  try {
    assert.equal(store.add(record('2-2', 'note', 'lost')), false,
        'add reports the refused write');
    assert.deepEqual(ids(store), ['2-1'], 'the record is not published in memory');
    assert.equal(store.version(), before, 'the revision does not move');
    assert.deepEqual(seen, [], 'subscribers are not told about a lost write');
    assert.equal(store.updateNote('2-1', 'edited'), false);
    assert.equal(store.get('2-1').note, 'kept', 'the edit is rolled back');
    assert.equal(store.remove('2-1'), false);
    assert.deepEqual(ids(store), ['2-1'], 'the delete is rolled back');
    assert.equal(store.markSent(['2-1']), false);
    assert.equal(store.get('2-1').sentAt, null);
  } finally {
    globalThis.localStorage.setItem = original;
  }
  // The same store still works once storage accepts writes again.
  assert.ok(store.add(record('2-3', 'note', 'after')));
  assert.deepEqual(ids(store), ['2-1', '2-3']);
  assert.equal(store.updateNote('2-1', 'edited'), true);
  const stored = JSON.parse(globalThis.localStorage.getItem('dsh-annotate/v1/write-failure'));
  assert.equal(stored.items.find(item => item.id === '2-1').note, 'edited',
      'a successful write is readable back');
});

test('store: every mutation surfaces its persistence outcome', () => {
  const store = freshStore('outcomes');
  assert.ok(store.add(record('3-1', 'question', 'a')));
  assert.equal(store.updateNote('3-1', 'x'), true);
  assert.equal(store.updateNote('missing', 'x'), false, 'unknown id is not a write');
  assert.deepEqual(store.markSent(['3-1']), true);
  assert.equal(store.markSent(['3-1']), false, 'nothing left to change');
  assert.deepEqual(store.remove('3-1'), {});
  assert.equal(store.renumberTurn(3, 'question'), false);
});

test('isValidSentTurn only accepts 1-based safe integers', () => {
  assert.equal(api.isValidSentTurn(1), true);
  assert.equal(api.isValidSentTurn(12), true);
  assert.equal(api.isValidSentTurn(0), false);
  assert.equal(api.isValidSentTurn(-3), false);
  assert.equal(api.isValidSentTurn(1.5), false);
  assert.equal(api.isValidSentTurn('7'), false);
  assert.equal(api.isValidSentTurn(null), false);
  assert.equal(api.isValidSentTurn(undefined), false);
});

test('markSent writes sentTurn from an id array, a Map and a plain object', () => {
  const store = freshStore('sent-turn');
  store.add(record('7-1', 'question'));
  store.add(record('7-2', 'question'));
  store.add(record('7-3', 'question', 'already sent', {sentAt: 5, sentTurn: 7}));
  store.add(record('N7-1', 'note', 'note'));

  // ids array + one shared turn
  assert.equal(store.markSent(['7-1', 'N7-1'], 7), true);
  assert.equal(typeof store.get('7-1').sentAt, 'number');
  assert.equal(store.get('7-1').sentTurn, 7);
  assert.equal(store.get('N7-1').sentAt, null, 'notes are never sent');
  assert.equal('sentTurn' in store.get('N7-1'), false);

  // Map values win over the shared fallback
  const markedAt = store.get('7-3').sentAt;
  assert.equal(store.markSent(new Map([['7-2', 8]]), 99), true);
  assert.equal(store.get('7-2').sentTurn, 8);
  assert.equal(store.markSent(new Map([['7-3', 9]])), true);
  assert.equal(store.get('7-3').sentTurn, 9, 'a durable receipt corrects the turn');
  assert.equal(store.get('7-3').sentAt, markedAt, 'sentAt never moves');

  // Plain object form, invalid turns leave the field alone
  store.add(record('8-1', 'question', 'invalid turn'));
  assert.equal(store.markSent({'8-1': 0}), true);
  assert.equal(typeof store.get('8-1').sentAt, 'number');
  assert.equal('sentTurn' in store.get('8-1'), false);
  assert.equal(store.markSent([], 6), false);
  assert.equal(store.markSent({'9-9': 4}), false);
});

test('load keeps sentTurn only when it is a positive safe integer', () => {
  const storage = memoryStorage();
  globalThis.localStorage = storage;
  storage.setItem('dsh-annotate/v1/sent-turn-load', JSON.stringify({
    version: 2,
    counters: {Q5: 3},
    items: [
      record('5-1', 'question', 'sent', {sentAt: 3, sentTurn: 7}),
      record('5-2', 'question', 'legacy sent', {sentAt: 4}),
      record('5-3', 'question', 'corrupt turn', {sentAt: 5, sentTurn: 0})
    ]
  }));
  const store = api.createStore();
  store.load('sent-turn-load');
  assert.equal(store.get('5-1').sentTurn, 7);
  assert.equal('sentTurn' in store.get('5-2'), false);
  assert.equal('sentTurn' in store.get('5-3'), false);
  assert.deepEqual(ids(store), ['5-1', '5-2', '5-3']);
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

test('userQuestionEntries and userNodeText accept steering rows and TurnLocation', () => {
  const nodes = new Map([
    ['s', {
      kind: 'steering',
      data: {content: [{type: 'text', text: '!5-1! steering prompt'}]},
      location: {turn: {turn: 5}}
    }],
    ['u', {
      kind: 'user',
      data: {content: [{type: 'text', text: '!5-1! ordinary prompt'}]},
      location: {turn: {turn: 5}}
    }],
    ['a', {
      kind: 'assistant',
      data: {content: [{type: 'text', text: '!5-1! assistant reply'}]},
      location: {turn: {turn: 5}}
    }]
  ]);
  const snapshot = {order: ['s', 'u', 'a'], nodes};
  assert.deepEqual(api.userQuestionEntries(snapshot, '5-1'), [
    {key: 's', text: '!5-1! steering prompt', turn: 5},
    {key: 'u', text: '!5-1! ordinary prompt', turn: 5}
  ]);
  assert.equal(api.userNodeText(snapshot, 's'), '!5-1! steering prompt');
  assert.equal(api.userNodeText(snapshot, 'a'), '');
  assert.equal(api.userNodeText(snapshot, 'missing'), '');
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

test('non-formula Markdown decorators copy as plain text', () => {
  const row = el('div', {}, [el('p', {}, [
    el('strong', {}, ['粗体']),
    ' 与 ',
    el('em', {}, ['斜体']),
    ' 与 ',
    el('del', {}, ['删除']),
    ' 与 ',
    el('code', {}, ['行内']),
    ' 与 ',
    el('a', {href: '/docs'}, ['链接'])
  ])]);
  assert.equal(markdownOf(row), '粗体 与 斜体 与 删除 与 行内 与 链接');
  // A partial selection is plain too: no marker ever opens or closes.
  assert.equal(api.selectionContent(api.buildTextMap(row), 0, 2), '粗体');
});

test('block prefixes are dropped and blocks keep their newline separation', () => {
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
      '标题\n\n第一段\n\n第二段\n\n一\n二\n\n甲\n\n引用\n\n深');
  const nested = el('div', {}, [el('blockquote', {}, [el('ul', {}, [el('li', {}, ['项'])])])]);
  assert.equal(markdownOf(nested), '项');
});

test('code projects verbatim plain text without a fence, language or prefix', () => {
  const row = el('div', {}, [el('pre', {'data-language': 'js'},
                                  [el('code', {}, ['const a = 1;\nconst b = 2;'])])]);
  assert.equal(markdownOf(row), 'const a = 1;\nconst b = 2;');
  const map = api.buildTextMap(row);
  assert.equal(api.selectionContent(map, 13, 25), 'const b = 2;');
  const listed = el('div', {}, [
    el('ol', {}, [el('li', {}, [el('pre', {}, [el('code', {}, ['a\nb'])])])])
  ]);
  assert.equal(markdownOf(listed), 'a\nb');
  const quoted = el('div', {}, [
    el('blockquote', {}, [el('pre', {}, [el('code', {}, ['one\ntwo'])])])
  ]);
  assert.equal(markdownOf(quoted), 'one\ntwo');
});

test('anchorFromRange keeps exact canonical text while quote drops decorators', () => {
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
  assert.equal(anchor.quote, '半句');
  assert.equal(anchor.exact, '半句');
  assert.equal(anchor.kind, 'text');
  assert.equal(anchor.messageKey, 'source-1');
  assert.equal(anchor.sourceTurn, 4);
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

test('markdownKeepBreaks: indented code outranks $$ and a same-line $$ block closes', () => {
  // An indented `$$` line is a code sample, not a math opener: the next prose
  // line still gets its hard break and the indented lines stay literal.
  assert.equal(
      api.markdownKeepBreaks('    $$\ncode line\n    $$\nafter'),
      '    $$\ncode line  \n    $$\nafter');
  // `$$...$$` closed on its own line must not open a math block, so the rest of
  // that line and every following line are ordinary prose again: `<Tag>` is
  // escaped and hard breaks are restored.
  assert.equal(
      api.markdownKeepBreaks('$$E=mc^2$$ 已知 <T>\n下一行 <U>\n末行'),
      '$$E=mc^2$$ 已知 \\<T>  \n下一行 \\<U>  \n末行');
  // Text inside the same-line `$$...$$` run is math content, never escaped.
  assert.equal(api.markdownKeepBreaks('$$a < b$$ 与 <C>'), '$$a < b$$ 与 \\<C>');
  // A bare `$$` line is still the conservative open block (no later hard break).
  assert.equal(api.markdownKeepBreaks('$$\n$x < y$\n末行'), '$$\n$x < y$\n末行');
});

test('markdownKeepBreaks: an unmatched backtick run does not hide <Tag> escaping', () => {
  assert.equal(api.markdownKeepBreaks('用 ` 未配对 <Tag>'), '用 ` 未配对 \\<Tag>');
  assert.equal(api.markdownKeepBreaks('``未配对 <Tag>'), '``未配对 \\<Tag>');
  // Only a run of exactly the opener's length closes a code span.
  assert.equal(api.markdownKeepBreaks('`a`` <B>'), '`a`` \\<B>');
  // A properly paired span keeps `<` literal.
  assert.equal(api.markdownKeepBreaks('`<Tag>` 与 <C>'), '`<Tag>` 与 \\<C>');
});

test('normalizeLegacyFences: a legal fence keeps its code sample byte-for-byte', () => {
  const sample = '```md\n- ```js\n```\n尾注';
  assert.equal(api.normalizeLegacyFences(sample), sample);
  const tilde = '~~~\n1. ```\n~~~';
  assert.equal(api.normalizeLegacyFences(tilde), tilde);
  // The malformed shape outside a fence is still repaired.
  assert.equal(api.normalizeLegacyFences('1. ```\ncode\n```'), '1.\n   ```\n   code\n   ```');
});

test('markdownKeepBreaks: a list-nested fence closes at its own content indent', () => {
  assert.equal(
      api.markdownKeepBreaks('   ```js\n   code\n      ```\n说明行\n结尾行'),
      '   ```js\n   code\n      ```\n说明行  \n结尾行');
  // Farther right than opener indent + 3 is not a closing fence.
  assert.equal(
      api.markdownKeepBreaks('```js\ncode\n      ```\n说明行\n结尾行'),
      '```js\ncode\n      ```\n说明行\n结尾行');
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

test('only display math maps partial selections back to executable TeX source', () => {
  const visible = text('∫01x2dx=31');
  const tex = '\\int_0^1 x^2\\,dx=\\frac{1}{3}';
  const display = el('div', {className: 'katex-display'}, [
    el('annotation', {encoding: 'application/x-tex'}, [tex]),
    el('span', {className: 'katex-html'}, [visible])
  ]);
  const row = el('div', {}, [display]);
  const map = api.buildTextMap(row);
  const range = (from, to) => ({
    startContainer: visible, startOffset: from,
    endContainer: visible, endOffset: to,
    intersectsNode: node => node === visible,
    cloneRange() { return this; }
  });
  // Complete subtrees keep their slice; the unselected thin space is gone but
  // the result is still valid TeX.
  assert.equal(api.selectionContent(map, 0, map.raw.length, range(0, 7)),
               '\\int_0^1 x^2dx');
  const anchor = api.anchorFromRange(row, range(0, 7));
  assert.equal(anchor.quote, '\\int_0^1 x^2dx');
  assert.equal(anchor.exact, '$$\n' + tex + '\n$$');
  // Selecting both fraction leaves rebuilds the command.
  assert.equal(api.selectionContent(map, 0, map.raw.length, range(8, 10)),
               '\\frac{1}{3}');
  // Selecting the denominator only yields its own source.
  assert.equal(api.selectionContent(map, 0, map.raw.length, range(8, 9)), '3');
  // Whole formula keeps the full $$ block.
  assert.equal(api.selectionContent(map, 0, map.raw.length, range(0, 10)),
               '$$\n' + tex + '\n$$');
  // Inline math stays atomic: the one-glyph drag selects the whole `$...$`.
  const inlineVisible = text('x2');
  const inline = el('div', {}, [el('p', {}, [
    '前 ',
    el('span', {className: 'katex'}, [
      el('annotation', {encoding: 'application/x-tex'}, ['x^2']),
      el('span', {className: 'katex-html'}, [inlineVisible])
    ]),
    ' 后'
  ])]);
  const inlineMap = api.buildTextMap(inline);
  assert.equal(api.selectionContent(inlineMap, 0, inlineMap.raw.length, {
    startContainer: inlineVisible, startOffset: 0,
    endContainer: inlineVisible, endOffset: 1,
    intersectsNode: node => node === inlineVisible,
    cloneRange() { return this; }
  }), '前 $x^2$ 后');
});

test('partial display copy rebuilds only selected cells and flags unmappable ones', () => {
  // Real KaTeX 0.16.47 visible order for an aligned table is row-major after
  // the column-major DOM is re-walked: a2+b2, =c2, x+y, =z.
  const tex = '\\begin{aligned} a^2+b^2&=c^2 \\\\ x+y&=z \\end{aligned}';
  const parts = ['a', '2', '+', 'b', '2', '=', 'c', '2', 'x', '+', 'y', '=', 'z'];
  const nodes = parts.map(value => text(value));
  const html = el('span', {className: 'katex-html'}, nodes);
  const display = el('div', {className: 'katex-display'}, [
    el('annotation', {encoding: 'application/x-tex'}, [tex]), html
  ]);
  const row = el('div', {}, [display]);
  const map = api.buildTextMap(row);
  const selected = new Set([0, 1, 2, 3, 4, 8, 9, 10]);
  const range = {
    startContainer: nodes[0], startOffset: 0,
    endContainer: nodes[10], endOffset: 1,
    intersectsNode: node => selected.has(nodes.indexOf(node)),
    cloneRange() { return this; }
  };
  assert.equal(api.selectionContent(map, 0, map.raw.length, range),
               '\\begin{aligned} a^2+b^2 \\\\ x+y \\end{aligned}');
  // A whole first row keeps both cells and the alignment point, still as a
  // standalone renderable environment.
  const rowRange = {
    startContainer: nodes[0], startOffset: 0,
    endContainer: nodes[7], endOffset: 1,
    intersectsNode: node => nodes.indexOf(node) <= 7,
    cloneRange() { return this; }
  };
  assert.equal(api.selectionContent(map, 0, map.raw.length, rowRange),
               '\\begin{aligned} a^2+b^2 & =c^2 \\end{aligned}');

  // A visible order that does not match the annotation is refused, not mapped
  // by character count. The copy entry gets the whole formula plus a notice.
  const wrong = text('a2+b2=c2x+y=z'.replace('=c2', 'c=2'));
  const badDisplay = el('div', {className: 'katex-display'}, [
    el('annotation', {encoding: 'application/x-tex'}, [tex]),
    el('span', {className: 'katex-html'}, [wrong])
  ]);
  const badRow = el('div', {}, [badDisplay]);
  const badMap = api.buildTextMap(badRow);
  const badRange = {
    startContainer: wrong, startOffset: 0, endContainer: wrong, endOffset: 4,
    intersectsNode: node => node === wrong,
    cloneRange() { return this; }
  };
  const meta = {};
  assert.equal(api.selectionContent(badMap, 0, badMap.raw.length, badRange, meta),
               '$$\n' + tex + '\n$$');
  assert.equal(meta.mathUnsupported, true);
});

test('column-major aligned selection is rebuilt from the selected cells', () => {
  const tex = '\\begin{aligned} a^2+b^2&=c^2 \\\\ x+y&=z \\end{aligned}';
  const nodes = [];
  const cell = value => el('span', {}, value.split('').map(ch => {
    const node = text(ch);
    nodes.push(node);
    return node;
  }));
  // KaTeX keeps one vlist per table column, so the left column of both rows is
  // contiguous in the DOM while the right columns sit between them in source.
  const column = (align, cells) => el('span', {className: 'col-align-' + align}, [
    el('span', {className: 'vlist'}, cells.map(value => el('span', {}, [cell(value)])))
  ]);
  const html = el('span', {className: 'katex-html'}, [
    el('span', {className: 'mtable'}, [
      column('r', ['a2+b2', 'x+y']),
      column('l', ['=c2', '=z'])
    ])
  ]);
  const display = el('div', {className: 'katex-display'}, [
    el('annotation', {encoding: 'application/x-tex'}, [tex]), html
  ]);
  const row = el('div', {}, [display]);
  const map = api.buildTextMap(row);
  // The left column of row 1 plus the left column of row 2 are highlighted.
  const highlighted = new Set(nodes.slice(0, 8));
  const range = {
    startContainer: nodes[0], startOffset: 0,
    endContainer: nodes[7], endOffset: 1,
    intersectsNode: node => highlighted.has(node),
    cloneRange() { return this; }
  };
  assert.equal(api.selectionContent(map, 0, map.raw.length, range),
               '\\begin{aligned} a^2+b^2 \\\\ x+y \\end{aligned}');
});

test('tag numbers stay outside the selected math and styled wrappers survive', () => {
  const tex = '\\mathbb{R}+x^2=y^2\\tag{1}';
  // KaTeX <0.18 used `tag`; 0.18 (the host's renderer) uses `katex-tag`.
  for (const tagClass of ['tag', 'katex-tag']) {
    const glyphs = ['R', '+', 'x', '2', '=', 'y', '2'].map(value => text(value));
    const tag = el('span', {className: tagClass}, [text('(1)')]);
    const display = el('div', {className: 'katex-display'}, [
      el('annotation', {encoding: 'application/x-tex'}, [tex]),
      el('span', {className: 'katex-html'}, glyphs.concat([tag]))
    ]);
    const row = el('div', {}, [display]);
    const map = api.buildTextMap(row);
    const select = node => ({
      startContainer: node, startOffset: 0, endContainer: node, endOffset: 1,
      intersectsNode: candidate => candidate === node,
      cloneRange() { return this; }
    });
    const label = ' (' + tagClass + ')';
    // Blackboard-bold R: the font wrapper is part of the copied math.
    assert.equal(api.selectionContent(map, 0, map.raw.length, select(glyphs[0])),
                 '\\mathbb{R}', 'R' + label);
    // A plain x inside x^2 copies as itself, without the tag.
    assert.equal(api.selectionContent(map, 0, map.raw.length, select(glyphs[2])), 'x',
                 'x' + label);
    const meta = {};
    assert.equal(api.selectionContent(map, 0, map.raw.length, select(tag.firstChild), meta),
                 '$$\n' + tex + '\n$$', 'tag body' + label);
    assert.equal(meta.mathUnsupported, true, 'tag body unsupported' + label);
  }
});

test('TeX leaf mapping rebuilds cells and keeps control word boundaries', () => {
  function extract(tex, charIndexes) {
    const ast = api.parseTexAst(tex);
    const leaves = [];
    api.collectTexLeaves(ast, leaves);
    assert.equal(api.prepareTexLeaves(tex, leaves), true);
    const selected = [];
    for (const index of charIndexes) selected[index] = true;
    return api.extractTexSelection(ast, leaves, tex,
                                   api.markTexLeaves(leaves, selected));
  }
  // aligned = row-major a,=,b,c,=,d; a single row is still wrapped as a valid
  // aligned environment instead of emitting a bare `&`.
  const aligned = '\\begin{aligned} a&=b\\\\ c&=d \\end{aligned}';
  assert.equal(extract(aligned, [0, 1, 2]),
               '\\begin{aligned} a & =b \\end{aligned}');
  assert.equal(extract(aligned, [3, 4, 5]),
               '\\begin{aligned} c & =d \\end{aligned}');
  // cases = generated "{", then row-major a,b,c,d.
  const cases = '\\begin{cases} a & b \\\\ c & d \\end{cases}';
  assert.equal(extract(cases, [1, 2]), '\\begin{cases} a & b \\end{cases}');
  assert.equal(extract(cases, [3, 4]), '\\begin{cases} c & d \\end{cases}');
  // Two control words separated by an unselected operator must not fuse into
  // one command name.
  assert.equal(extract('\\alpha+\\beta', [0, 2]), '\\alpha \\beta');
});

test('KaTeX table text nodes are walked row-major', () => {
  const column = (align, rows) => el('span', {className: 'col-align-' + align}, [
    el('span', {className: 'vlist'}, rows.map(value => el('span', {}, [value])))
  ]);
  const table = el('span', {className: 'mtable'}, [
    column('r', ['a', 'c']),
    column('l', ['=b', '=d'])
  ]);
  const nodes = [];
  api.collectKatexTextNodes(table, nodes);
  assert.equal(nodes.map(node => node.nodeValue).join(''), 'a=bc=d');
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

// ---------------------- question quote blocks ----------------------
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

test('planUserRich handles a trimmed multi-annotation tail without comments', () => {
  const first = questionItem('4-1', 'Alpha');
  const second = questionItem('4-2', '$$\nx^2\n$$');
  // The host serializer trims the whole message, so the final row loses its
  // canonical trailing newlines and no comment follows it.
  const raw = ('开头  \n' + api.annotationRowText(first) +
               api.annotationRowText(second)).trimEnd();
  assert.equal(api.extractSentComment(raw, first), '');
  assert.equal(api.extractSentComment(raw, second), '');
  const plan = planFor(raw, [first, second]);
  assert.equal(plan.quoted, true);
  const blocks = quoteSegments(plan);
  assert.deepEqual(blocks.map(block => block.id), ['4-1', '4-2']);
  assert.deepEqual(blocks.map(block => block.origin),
                   ['!4-1! “Alpha”', '!4-2!\n\n$$\nx^2\n$$']);
  assert.deepEqual(blocks.map(block => block.comment), ['', '']);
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
// or everything around an unknown token is swallowed. One table covers the
// before/glued/between/after and repeated-row positions of that invariant.
test('planUserRich keeps the scanner in step with unknown reference tokens', () => {
  const item = questionItem('4-1', 'Alpha');
  const row = api.annotationRowText(item);
  const cases = [
    {raw: 'PREFIX  \n !9-9! ' + row + 'CMT', at: 0, text: 'PREFIX  \n !9-9! ',
     comments: ['CMT']},
    {raw: 'PREFIX !8-8! !9-9! ' + row + 'CMT', at: 0,
     text: 'PREFIX !8-8! !9-9! ', comments: ['CMT']},
    {raw: 'HEAD !9-9!' + row + 'CMT', at: 0, text: 'HEAD !9-9!',
     comments: ['CMT']},
    {raw: 'A ' + row + 'C1 中间 !9-9! ' + row + 'C2', at: 2, text: ' !9-9! ',
     comments: ['C1 中间', 'C2']},
    {raw: row + 'CMT TAIL !9-9! END', at: 1, text: ' !9-9! END',
     comments: ['CMT TAIL']},
    {raw: row + 'C1 !9-9! ' + row + 'C2', at: 1, text: ' !9-9! ',
     comments: ['C1', 'C2']}
  ];
  for (const entry of cases) {
    const plan = planFor(entry.raw, [item]);
    assert.deepEqual(quoteSegments(plan).map(block => block.comment),
                     entry.comments, entry.raw);
    assert.equal(plan.segments[entry.at].kind, 'text', entry.raw);
    assert.equal(plan.segments[entry.at].text, entry.text, entry.raw);
  }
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
