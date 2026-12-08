import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const source = name => readFileSync(new URL('../src/' + name + '.js', import.meta.url), 'utf8');
// The build concatenates i18n.js ahead of the fragments; these harnesses get the
// same declarations in scope by listing it explicitly.
const sources = ['"use strict";', ...[
  'i18n', 'core', 'app-composer', 'app-picker', 'app-staging', 'app-session'
].map(source)];
const loadApi = new Function('React', 'h', 'window', 'document', 'localStorage', sources.concat(`return {
  commentAfter, parseDraftScopes, composerDraftScopes, draftDetectText,
  detectBangTrigger, filterPickerCandidates, createStagingDock, createBangPicker, createSessionFlow
};`).join('\n'));
const {
  commentAfter, parseDraftScopes, composerDraftScopes, draftDetectText,
  detectBangTrigger, filterPickerCandidates, createStagingDock
} = loadApi();

const items = [
  {id: '2-10', type: 'question', anchor: {quote: 'Second issue', exact: 'ExactThing'}},
  {id: 'N3-1', type: 'note', note: '这里有私人笔记', anchor: {quote: '笔记的引文'}},
  {id: '2-2', type: 'question', anchor: {quote: '浏览器重绘'}},
  {id: '2-3', type: 'question', sentAt: 32, anchor: {quote: '已发送'}},
  {id: 'N2-1', anchor: {exact: 'alpha beta'}}
];
const itemFor = id => items.find(item => item.id === id);
const entry = (id, comment, type = 'question') => ({id, type, comment});
const scopes = (entries, trailingText = '') => ({entries, trailingText});

test('sent comments skip leading blank padding and stop at the next blank paragraph', () => {
  const prefix = '!2-2! “原文”\r\n';
  assert.equal(commentAfter(prefix + '\r\n\t\r\n  补充\r\n第二行\r\n \t\r\n独立正文', prefix.length),
               '补充\r\n第二行');
  assert.equal(commentAfter('首行\n第二行\n\n第三行', 0), '首行\n第二行');
  assert.equal(commentAfter('\n \n', 0), '');
});

test('sent comments retain the exact hard-break and next-question rules', () => {
  assert.equal(commentAfter('先问  \n正文\n\n后文', 0), '先问');
  assert.equal(commentAfter('先问  ', 0), '先问');
  assert.equal(commentAfter('首行 \n第二行 !2-10! 下个问题', 0), '首行 \n第二行');
  assert.equal(commentAfter('问 !N3-1! 私人笔记不是发出问题的边界', 0), '问 !N3-1! 私人笔记不是发出问题的边界');
  // A whitespace-only hard break at the start remains a legacy stop.
  assert.equal(commentAfter('  \n首行', 0), '');
});

test('draft scopes only bind known IDs, in their occurrence order', () => {
  assert.deepEqual(parseDraftScopes('前文 !99-1! 不是批注', itemFor), scopes([]));
  assert.deepEqual(parseDraftScopes('!2-2! 为什么？', itemFor), scopes([entry('2-2', '为什么？')]));
  assert.deepEqual(parseDraftScopes('!2-2!\n\n 为什么？ !99-1! 保持字面\n!N3-1! !2-10! 最后一个', itemFor), scopes([
    entry('2-2', '为什么？ !99-1! 保持字面'), entry('N3-1', '', 'note'), entry('2-10', '最后一个')
  ]));
  assert.deepEqual(parseDraftScopes('!2-2!!2-2! 重复也保留', itemFor),
                   scopes([entry('2-2', ''), entry('2-2', '重复也保留')]));
});

test('draft scopes split final independent text at blanks and hard breaks', () => {
  assert.deepEqual(parseDraftScopes('!2-2! 绑定\r\n\t\r\n独立正文\n请另答', itemFor),
                   scopes([entry('2-2', '绑定')], '独立正文\n请另答'));
  assert.deepEqual(parseDraftScopes('!2-2! 第一问\n\n独立段\n!2-10! 第二问  \n独立正文', itemFor),
                   scopes([entry('2-2', '第一问'), entry('2-10', '第二问')], '独立正文'));
  assert.deepEqual(parseDraftScopes('!2-2! 一行内  两个空格', itemFor),
                   scopes([entry('2-2', '一行内  两个空格')]));
});

test('draft projection preserves atomic coordinates and hides foreign literal tags from scope matching', () => {
  const draft = '!2-2! !N3-1! !中文';
  const units = [{source: 'quote', offset: 6, length: 6}, {source: 'annotate', ref: '2-2', offset: 0, length: 5}];
  const detect = draftDetectText(draft, units);
  assert.equal(detect, '\uFFFC \uFFFC !中文');
  assert.deepEqual(detectBangTrigger(detect, detect.length), {start: 4, end: 7, query: '中文'});
  assert.deepEqual(composerDraftScopes(draft, itemFor, units).entries.map(entry => entry.id), ['2-2']);
  assert.equal(draftDetectText(draft, [{offset: 10, length: 50}]), null);
  assert.equal(draftDetectText(draft, units.concat({offset: 4, length: 2})), null);
});

test('bang detection allows an empty, numeric or Chinese filter after whitespace or at the start', () => {
  assert.deepEqual(detectBangTrigger('!', 1), {start: 0, end: 1, query: ''});
  assert.deepEqual(detectBangTrigger('a !2-', 5), {start: 2, end: 5, query: '2-'});
  assert.deepEqual(detectBangTrigger('上一行\n!笔记 后缀', 7), {start: 4, end: 7, query: '笔记'});
  assert.deepEqual(detectBangTrigger('a\t!x', 4), {start: 2, end: 4, query: 'x'});
});

test('bang detection needs whitespace after a chip and never includes the placeholder in the hit', () => {
  assert.equal(detectBangTrigger('\uFFFC!', 2), null);
  assert.equal(detectBangTrigger('a\uFFFC!2-', 5), null);
  assert.deepEqual(detectBangTrigger('\uFFFC !', 3), {start: 2, end: 3, query: ''});
  assert.deepEqual(detectBangTrigger('\uFFFC !2-', 5), {start: 2, end: 5, query: '2-'});
  assert.equal(detectBangTrigger('!ab\uFFFC', 4), null);
  assert.equal(detectBangTrigger('\uFFFC!2-2!', 6), null);
});

test('bang detection also needs real whitespace, not punctuation, before an off-line-start bang', () => {
  assert.equal(detectBangTrigger('a!2', 3), null);
  assert.equal(detectBangTrigger('。!2', 3), null);
  assert.deepEqual(detectBangTrigger(' \n!2', 4), {start: 2, end: 4, query: '2'});
});

test('bang detection ignores word-internal bangs, closed tags and invalid carets', () => {
  for (const text of ['foo!2', '!!', '!2-1!', '!N2-1!', '!词\n', '!foo bar'])
    assert.equal(detectBangTrigger(text, text.length), null, text);
  assert.equal(detectBangTrigger('!2-1!', 4), null, 'closed token even before its last bang');
  assert.equal(detectBangTrigger('!中', -1), null);
  assert.equal(detectBangTrigger('!中', 1.5), null);
  assert.equal(detectBangTrigger('!中', 3), null);
});

test('picker groups pending questions, optional batch, then private notes in numeric order', () => {
  const entries = filterPickerCandidates(items, '', {draft: '!2-10! !N3-1!'});
  assert.deepEqual(entries.map(({kind, token, inDraft}) => [kind, token, inDraft]), [
    ['pending', '!2-2!', false], ['pending', '!2-10!', true], ['batch', '!all!', undefined],
    ['note', '!N2-1!', false], ['note', '!N3-1!', true]
  ]);
  assert.deepEqual(entries[2], {kind: 'batch', token: '!all!', label: '全部待发送追问'});
  assert.match(entries[3].hint, /转为追问/);
  assert.equal(filterPickerCandidates(items.slice(0, 2), '').some(entry => entry.kind === 'batch'), false);
});

test('picker matches ID case-insensitively and substrings of quote, exact and note', () => {
  const tokens = query => filterPickerCandidates(items, query).map(entry => entry.token);
  assert.deepEqual(tokens('!n3-1!'), ['!N3-1!']);
  assert.deepEqual(tokens('重绘'), ['!2-2!']);
  assert.deepEqual(tokens('ACTTH'), ['!2-10!']);
  assert.deepEqual(tokens('私人'), ['!N3-1!']);
  assert.deepEqual(tokens('全'), ['!all!']);
  assert.deepEqual(tokens('AL'), ['!all!', '!N2-1!']);
  assert.deepEqual(tokens('已发送'), []);
  assert.deepEqual(tokens('missing'), []);
});

test('the session input publication recovers an early DOM event without replacing the adjacent chip', () => {
  const listeners = new Map(), jobs = new Map(), writes = [];
  const window = {innerWidth: 900, innerHeight: 800};
  function element() {
    return {
      children: [], style: {setProperty() {}}, classList: {toggle() {}}, offsetWidth: 300,
      append(...nodes) { nodes.forEach(node => this.appendChild(node)); },
      appendChild(node) { node.parentNode = this; this.children.push(node); },
      removeChild(node) { this.children = this.children.filter(other => other !== node); node.parentNode = null; },
      replaceChildren(...nodes) { this.children = nodes; },
      setAttribute() {}, addEventListener() {}
    };
  }
  const editor = {isContentEditable: true, closest() { return this; },
    getBoundingClientRect: () => ({left: 100, top: 600, bottom: 640})};
  const document = {activeElement: editor, createElement: element, body: element()};
  const lifetime = {
    listen(_, event, fn) { listeners.set(event, fn); return () => listeners.delete(event); },
    frame(key, fn) { jobs.set(key, fn); }, cancel(key) { jobs.delete(key); },
    add: fn => fn, resetSession() { jobs.clear(); }, observe() {}, interval() {}
  };
  const flush = () => { const queued = [...jobs.values()]; jobs.clear(); queued.forEach(fn => fn()); };
  const emitKey = (type, key) => listeners.get(type)({key, target: editor, preventDefault() {}, stopImmediatePropagation() {}});
  let inputListener, sid = null, caret = 1, snapshot = {draft: '!2-2!', draftRev: 4, phase: 'idle'};
  const shell = {caretSpan: () => ({start: caret, end: caret})};
  const host = {
    currentSessionId: () => 's1', currentSessionRoot: () => null, sessionService: () => null,
    lastTurn: () => 1, parentSessionOf: () => '', subscribeInput(fn) { inputListener = fn; },
    isComposerTarget: target => target === editor, shellOf: () => shell, readSnapshot: () => snapshot,
    chatSnapshot: () => null, queryAll: () => [], pendingSubmissionTexts: () => [],
    draftProjection: () => [{source: 'annotate', ref: '2-2', offset: 0, length: 5}],
    insertText(_, text, span) { writes.push({text, span}); return true; }
  };
  const store = {sessionId: () => sid, load: id => { sid = id; }, pending: () => [],
    subscribe: () => () => {}, get: itemFor, list: () => items};
  const {createBangPicker, createSessionFlow} = loadApi(null, null, window, document, {getItem: () => null});
  const picker = createBangPicker(host, lifetime, store, {}, {});
  const flow = createSessionFlow(host, lifetime, store, {sessionId: null}, {
    resetSessionUI: picker.close, refreshPicker: picker.refresh,
    scheduleChipScan() {}, scheduleChipDock() {}, decorateAll() {}
  });
  picker.attach();
  flow.start();
  listeners.get('input')({target: editor});
  emitKey('keyup', '!');
  flush();
  assert.equal(picker.isOpen(), false, 'DOM capture still sees the previous draft before Lexical publishes');

  snapshot = {...snapshot, draft: '!2-2! !', draftRev: 5};
  caret = 3;
  inputListener();
  flush();
  assert.equal(picker.isOpen(), true, 'the host publication opens completion without another DOM event');
  emitKey('keydown', 'Escape');
  inputListener();
  flush();
  assert.equal(picker.isOpen(), false, 'unrelated shell updates cannot reopen the dismissed trigger');

  snapshot = {...snapshot, draft: '!2-2! !2-10', draftRev: 6};
  caret = 7;
  inputListener();
  flush();
  assert.equal(picker.isOpen(), true);
  emitKey('keydown', 'Enter');
  assert.deepEqual(writes, [{text: '!2-10! ', span: {start: 2, end: 7, draftRev: 6}}]);
  picker.dispose();
  inputListener();
  flush();
  assert.equal(picker.isOpen(), false);
});

test('staging registration degrades without a slot and disposes its own registrations', () => {
  assert.equal(createStagingDock({}, {}, {}, {}, {}).register(), false);
  let registered = 0, unregistered = 0, unsubscribed = 0;
  const lifetime = {add: fn => fn};
  const dock = createStagingDock({registerInputDock(options, component) {
    registered++;
    assert.deepEqual(options, {id: 'dsh-annotate.staging', order: 25});
    assert.equal(typeof component, 'function');
    return () => { unregistered++; };
  }}, lifetime, {subscribe: () => () => { unsubscribed++; }}, {}, {});
  assert.equal(dock.register(), true);
  assert.equal(dock.register(), true);
  dock.dispose();
  dock.dispose();
  assert.deepEqual([registered, unregistered, unsubscribed], [1, 1, 1]);
});

function renderStagingHarness(pendingIds = ['2-2', '2-10']) {
  const h = (tag, props, ...nodes) => ({tag, props, children: nodes.flat().filter(Boolean)});
  const state = [];
  let cursor, component;
  const React = {
    useEffect() {},
    useState(initial) {
      const index = cursor++;
      state[index] ??= initial;
      return [state[index], update => { state[index] = update(state[index]); }];
    }
  };
  const snapshot = {draft: '', draftRev: 1, phase: 'idle'};
  const pending = pendingIds.map(id => ({...itemFor(id), turn: 2, createdAt: Number(id.split('-')[1])}));
  const calls = [];
  const dock = loadApi(React, h).createStagingDock({
    registerInputDock(_, render) { component = render; },
    lastTurn: () => 1, shellOf: () => ({}), readSnapshot: () => snapshot,
    draftProjection: () => [], insertText(_, text) { calls.push(['insert', text]); return true; }
  }, {add: fn => fn}, {
    sessionId: () => 's1', pending: () => pending, get: id => pending.find(item => item.id === id),
    subscribe: () => () => {}
  }, {
    deleteAnno: (id, target) => calls.push(['delete', id, target])
  }, {openReader: (item, target) => calls.push(['reader', item.id, target])});
  assert.equal(dock.register(), true);
  return {calls, snapshot, pending, render() { cursor = 0; return component(); }};
}

function stagingNodes(node, className) {
  if (!node || typeof node === 'string') return [];
  return ((node.props.className || '').split(' ').includes(className) ? [node] : [])
      .concat(node.children.flatMap(child => stagingNodes(child, className)));
}

function stagingText(node) {
  return typeof node === 'string' ? node : node.children.map(stagingText).join('');
}

test('staging renders only bare chips without controls or preview and turns green when inserted', () => {
  const {calls, snapshot, render} = renderStagingHarness();
  const pending = render();
  assert.equal(pending.props.className, 'dshAnnoStaging');
  assert.equal(stagingText(pending), '2-2×2-10×');
  assert.doesNotMatch(stagingText(pending), /待发送|待引用|浏览器重绘|\+全部|✓/);
  assert.equal(stagingNodes(pending, 'dshAnnoStagingAll').length, 0);
  assert.equal(stagingNodes(pending, 'dshAnnoStagingToggle').length, 0);
  assert.equal(stagingNodes(pending, 'dshAnnoStagingPreview').length, 0);
  assert.equal(stagingNodes(pending, 'dshAnnoStagingCheck').length, 0);
  const [first, second] = stagingNodes(pending, 'dshAnnoStagingCapsule');
  assert.match(first.props.className, /\bis-pending\b/);
  assert.doesNotMatch(first.props.className, /\bis-used\b/);
  assert.equal(first.props.title, '浏览器重绘');
  assert.equal(second.props.title, 'Second issue');

  // Left-click inserts !id! , right-click opens reader, × deletes.
  stagingNodes(first, 'dshAnnoStagingInsert')[0].props.onClick();
  assert.deepEqual(calls[0], ['insert', '!2-2! ']);
  first.props.onContextMenu({currentTarget: first, preventDefault() {}, stopPropagation() {}});
  assert.deepEqual(calls[1], ['reader', '2-2', first]);
  stagingNodes(second, 'dshAnnoStagingDelete')[0].props.onClick({currentTarget: second});
  assert.deepEqual(calls[2], ['delete', '2-10', second]);

  // Once !2-2! is in the draft, the original blue chip turns green with no checkmark or preview row.
  snapshot.draft = '!2-2! 为什么？';
  const used = render();
  const [usedFirst, pendingSecond] = stagingNodes(used, 'dshAnnoStagingCapsule');
  assert.match(usedFirst.props.className, /\bis-used\b/);
  assert.doesNotMatch(usedFirst.props.className, /\bis-pending\b/);
  assert.match(pendingSecond.props.className, /\bis-pending\b/);
  assert.equal(stagingText(usedFirst), '2-2×');
  assert.equal(stagingNodes(used, 'dshAnnoStagingPreview').length, 0);
  assert.equal(stagingNodes(used, 'dshAnnoStagingCheck').length, 0);

  // Zero pending items renders null (zero footprint) even if the draft has text.
  const empty = renderStagingHarness([]);
  empty.snapshot.draft = '!2-2! 为什么？';
  assert.equal(empty.render(), null);
});

test('bang picker composites the official menu tint while staging is a bare transparent strip', () => {
  const css = source('styles');
  assert.match(css, /--dshAnnoUiPanelTint:\s*var\(--dsw-specific-menu, transparent\)/);
  assert.match(css, /--dshAnnoUiPanelBase:\s*var\(--dsw-alias-bg-base, light-dark\(#fff, #1e222b\)\)/);
  assert.match(css, /\.dshAnnoBangPicker\s*\{[^}]*background: linear-gradient\(var\(--dshAnnoUiPanelTint\), var\(--dshAnnoUiPanelTint\)\), var\(--dshAnnoUiPanelBase\);/);
  assert.doesNotMatch(css, /\.dshAnnoStaging[^{]*\{[^}]*linear-gradient/);
});

test('staging aligns to the composer card with zero chrome and independent blue/green chips', () => {
  const css = source('styles');
  const staging = /\.dshAnnoStaging\s*\{([^}]+)\}/.exec(css)[1];
  assert.match(staging, /width: calc\(100% - var\(--dsh-composer-side-clearance, 16px\) \* 2\);/);
  assert.match(staging, /max-width: var\(--dsh-composer-card-max-width, 760px\);/);
  assert.match(staging, /margin: 0 auto -2px;/);
  assert.match(staging, /display: flex;\s*flex-wrap: wrap;/);
  assert.match(staging, /padding: 0 var\(--dsw-radius-xl, 14px\) 0;/);
  assert.doesNotMatch(staging, /padding:\s*0\s+2px\b/);
  assert.match(staging, /background: transparent;/);
  assert.match(staging, /border: 0;/);
  assert.match(staging, /box-shadow: none;/);
  assert.doesNotMatch(staging, /--dsh-composer-dock-inset/);
  assert.doesNotMatch(css, /\.dshAnnoStaging(?:All|Toggle|Preview|Check)\b/);
  assert.match(css, /\.dshAnnoStagingCapsule\.is-pending\s*\{[^}]*var\(--dshAnnoUiBlue\)[^}]*--dsw-alias-state-business-tertiary/);
  assert.match(css, /\.dshAnnoStagingCapsule\.is-used\s*\{[^}]*var\(--dshAnnoUiGreen\)[^}]*--dsw-alias-state-success-tertiary/);
});
