import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

// Phase 1 refactor + Phase 2 interaction tests. Every module is loaded from
// source with small synthetic doubles, exactly like pure.test.mjs /
// reader.test.mjs: no host profile, server, Session I/O, or browser.
const source = name => readFileSync(new URL(`../src/${name}.js`, import.meta.url), 'utf8');
const coreSource = source('core');
const lifetimeSource = source('app-lifetime');
const composerSource = source('app-composer');
const sessionSource = source('app-session');
const historySource = source('app-history');
const appSource = source('app');
const overlaysSource = source('app-overlays');
const readerSource = source('reader');
const selectionSource = source('selection');
const clientSource = source('client');

function memoryStorage() {
  const map = new Map();
  return {
    map,
    localStorage: {
      getItem: key => (map.has(key) ? map.get(key) : null),
      setItem: (key, value) => map.set(key, String(value)),
      removeItem: key => map.delete(key)
    }
  };
}

function coreHarness() {
  const storage = memoryStorage();
  const api = new Function('localStorage', coreSource + `
    return {
      createStore, isNote, isQuestion, annotationRowText, annotationRowExact, allocateTag,
      normalizeText, truncate, locationText, isValidItem, isFormulaId
    };`)(storage.localStorage);
  return {api, localStorage: storage.localStorage, map: storage.map};
}

// ---------------------------------------------------------------------------
// Phase 1 P0: lifetime epoch cancellation and timer sentinel bookkeeping
// ---------------------------------------------------------------------------
function lifetimeHarness() {
  const raw = [];
  const timers = new Map();
  let seq = 0;
  const window = {
    setTimeout(fn) {
      const id = ++seq;
      raw.push(fn);
      timers.set(id, fn);
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(fn) {
      const id = ++seq;
      raw.push(fn);
      timers.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) { timers.delete(id); }
  };
  const api = new Function('window', lifetimeSource + '\nreturn {createLifetime};')(window);
  const harness = {lifetime: api.createLifetime(), raw, timers};
  harness.fire = id => {
    const fn = timers.get(id);
    if (!fn) return false;
    timers.delete(id);
    fn();
    return true;
  };
  harness.lastId = () => [...timers.keys()].pop();
  harness.fireAll = () => {
    let fired = 0;
    while (timers.size) {
      harness.fire([...timers.keys()][0]);
      fired += 1;
      if (fired > 100) break;
    }
    return fired;
  };
  return harness;
}

test('lifetime: a stale timer from a cancelled epoch cannot fire after rebinding', () => {
  const h = lifetimeHarness();
  const seen = [];
  h.lifetime.later(() => seen.push('stale'), 10, 'job');
  const stale = h.raw[0];
  h.lifetime.cancel('job');
  assert.equal(h.lifetime.has('job'), false);
  h.lifetime.later(() => seen.push('fresh'), 10, 'job');
  stale();
  assert.deepEqual(seen, []);
  h.fire(h.lastId());
  assert.deepEqual(seen, ['fresh']);
  assert.equal(h.lifetime.has('job'), false);
});

test('lifetime: a fired timer resets its sentinel so the key can run again', () => {
  const h = lifetimeHarness();
  const seen = [];
  h.lifetime.later(() => seen.push('first'), 10, 'tick');
  assert.equal(h.lifetime.has('tick'), true);
  h.fire(h.lastId());
  assert.deepEqual(seen, ['first']);
  assert.equal(h.lifetime.has('tick'), false);
  h.lifetime.later(() => seen.push('second'), 10, 'tick');
  assert.equal(h.lifetime.has('tick'), true);
  h.fire(h.lastId());
  assert.deepEqual(seen, ['first', 'second']);
  assert.equal(h.lifetime.has('tick'), false);
});

test('lifetime: resetSession releases session work, drops sentinels, keeps mounts', () => {
  const h = lifetimeHarness();
  let scoped = 0, mounted = 0;
  h.lifetime.add(() => scoped++, true);
  h.lifetime.add(() => mounted++);
  h.lifetime.later(() => scoped += 100, 10, 'job');
  const stale = h.raw[0];
  h.lifetime.resetSession();
  assert.equal(scoped, 1);
  assert.equal(mounted, 0);
  assert.equal(h.lifetime.has('job'), false);
  stale();
  assert.equal(scoped, 1);
  h.lifetime.dispose();
  assert.equal(mounted, 1);
  h.lifetime.dispose();
  assert.equal(mounted, 1);
  h.lifetime.add(() => mounted++);
  assert.equal(mounted, 2);
});

// ---------------------------------------------------------------------------
// Phase 1 P0: composer batch expressions, precise occurrence removal, notes
// ---------------------------------------------------------------------------
function composerHarness(options = {}) {
  const core = coreHarness();
  const store = core.api.createStore();
  store.load('synthetic');
  for (const item of options.items || []) store.add(JSON.parse(JSON.stringify(item)));

  let snapshot = {
    draft: options.draft || '',
    draftRev: 1,
    phase: 'idle',
    occurrences: (options.occurrences || []).map(occurrence => ({...occurrence}))
  };
  let occurrenceSeq = 0;
  const calls = {insertText: [], insertReference: [], setDraft: 0};

  function rawIndexFromDetect(position) {
    const units = (snapshot.occurrences || []).slice().sort((a, b) => a.offset - b.offset);
    let raw = 0, detect = 0, index = 0;
    while (raw < snapshot.draft.length || index < units.length) {
      if (index < units.length && units[index].offset === raw) {
        if (detect === position) return raw;
        detect += 1;
        raw += units[index].length;
        index += 1;
        continue;
      }
      if (raw >= snapshot.draft.length) break;
      if (detect === position) return raw;
      detect += 1;
      raw += 1;
    }
    return raw;
  }

  function applyRaw(start, end, text) {
    snapshot = {
      ...snapshot,
      draft: snapshot.draft.slice(0, start) + text + snapshot.draft.slice(end),
      draftRev: snapshot.draftRev + 1
    };
  }

  function shiftOccurrences(start, end, replacementLength) {
    const delta = replacementLength - (end - start);
    const next = [];
    for (const occurrence of snapshot.occurrences) {
      const occurrenceEnd = occurrence.offset + occurrence.length;
      if (occurrenceEnd <= start) next.push(occurrence);
      else if (occurrence.offset >= end) next.push({...occurrence, offset: occurrence.offset + delta});
    }
    snapshot = {...snapshot, occurrences: next};
  }

  const shell = {
    state: {getSnapshot: () => snapshot},
    insertText(text, span) {
      calls.insertText.push({text, span});
      if (options.insertText) return options.insertText(text, span) === true;
      const start = rawIndexFromDetect(span.start);
      const end = rawIndexFromDetect(span.end);
      applyRaw(start, end, text);
      shiftOccurrences(start, end, text.length);
      return true;
    },
    insertReference(reference, span) {
      calls.insertReference.push({reference, span});
      if (options.insertReference) return options.insertReference(reference, span) === true;
      const start = rawIndexFromDetect(span.start);
      const end = rawIndexFromDetect(span.end);
      const token = '!' + reference.ref + '!';
      applyRaw(start, end, token);
      shiftOccurrences(start, end, token.length);
      snapshot = {
        ...snapshot,
        occurrences: snapshot.occurrences.concat([{
          source: 'annotate',
          ref: reference.ref,
          occurrenceId: 'occ-' + (++occurrenceSeq),
          offset: start,
          length: token.length
        }])
      };
      return true;
    },
    setDraft(text) {
      calls.setDraft += 1;
      snapshot = {...snapshot, draft: String(text), draftRev: snapshot.draftRev + 1};
      return true;
    }
  };
  const host = {
    shellOf: () => shell,
    readSnapshot: () => snapshot,
    draftProjection: () => (snapshot.occurrences || []).slice(),
    insertText: (target, text, span) => target.insertText(text, span)
  };
  const timers = new Map();
  let timerSeq = 0;
  const lifetime = {
    later(fn, delay, key) {
      const id = key === undefined ? 'auto-' + (++timerSeq) : key;
      timers.set(id, fn);
      return id;
    },
    cancel(key) { timers.delete(key); },
    has(key) { return timers.has(key); },
    add() { return function() {}; },
    resetSession() {},
    dispose() {}
  };
  const actions = {
    toasts: [],
    detectSent() {},
    anchorRectOf() { return null; },
    toast(message) { actions.toasts.push(message); },
    onDeleted() {},
    scheduleChipDock() {},
    stripTitles() {},
    jumpTo() {}
  };
  const composerApi = new Function(
      'isNote', 'isQuestion', 'annotationRowText', 'isFormulaId',
      composerSource + '\nreturn {createComposer};')(
      core.api.isNote, core.api.isQuestion, core.api.annotationRowText, core.api.isFormulaId);
  const composer = composerApi.createComposer(host, lifetime, store, actions);
  function runTimers(limit = 60) {
    let ran = 0;
    while (timers.size && ran < limit) {
      const key = [...timers.keys()][0];
      const fn = timers.get(key);
      timers.delete(key);
      fn();
      ran += 1;
    }
    return ran;
  }
  return {composer, store, calls, actions, snapshot: () => snapshot, timers, runTimers};
}

const pendingQuestion = (id, turn, c, createdAt) => ({
  id, turn, c, type: 'question', createdAt, updatedAt: createdAt, sentAt: null,
  note: '', anchor: {quote: 'quote ' + id}
});
const sentQuestion = (id, turn, c, createdAt) => ({
  ...pendingQuestion(id, turn, c, createdAt), sentAt: createdAt + 1
});

test('composer: !all! expands every pending question and then chips each token', () => {
  const h = composerHarness({
    draft: '!all!',
    items: [
      pendingQuestion('2-2', 2, 2, 20),
      pendingQuestion('2-1', 2, 1, 10),
      sentQuestion('1-1', 1, 1, 5)
    ]
  });
  h.composer.scan();
  assert.equal(h.calls.insertText.length, 1);
  assert.equal(h.calls.insertText[0].text, '!2-1! !2-2!');
  assert.equal(h.calls.insertReference.length, 2);
  assert.deepEqual(
      h.calls.insertReference.map(call => call.reference.ref).sort(), ['2-1', '2-2']);
  assert.equal(h.snapshot().draft, '!2-1! !2-2!');
});

test('composer: a huge numeric range only selects existing questions', () => {
  const h = composerHarness({
    draft: '!2-[1-1000000]!',
    items: [pendingQuestion('2-1', 2, 1, 10), pendingQuestion('2-2', 2, 2, 20)]
  });
  h.composer.scan();
  assert.equal(h.calls.insertText.length, 1);
  assert.equal(h.calls.insertText[0].text, '!2-1! !2-2!');
  assert.equal(h.snapshot().draft, '!2-1! !2-2!');
});

test('composer: an unmatched special token does not block a later valid one', () => {
  const h = composerHarness({
    draft: '!9-*! !2-*!',
    items: [pendingQuestion('2-1', 2, 1, 10), pendingQuestion('2-2', 2, 2, 20)]
  });
  h.composer.scan();
  assert.equal(h.calls.insertText.length, 1);
  assert.equal(h.calls.insertText[0].text, '!2-1! !2-2!');
  assert.equal(h.snapshot().draft, '!9-*! !2-1! !2-2!');
  h.runTimers();
  assert.equal(h.snapshot().draft, '!9-*! !2-1! !2-2!');
});

test('composer: an out-of-range batch leaves the draft untouched and stops retrying', () => {
  const h = composerHarness({
    draft: '!2-[999999-1000000]!',
    items: [pendingQuestion('2-1', 2, 1, 10)]
  });
  h.composer.scan();
  assert.equal(h.calls.insertText.length, 0);
  assert.equal(h.calls.insertReference.length, 0);
  h.runTimers();
  assert.equal(h.snapshot().draft, '!2-[999999-1000000]!');
  assert.equal(h.timers.size, 0);
});

test('composer: an always-rejecting shell is retried at most CHIP_RETRIES times', () => {
  const h = composerHarness({
    draft: '!2-1!',
    items: [pendingQuestion('2-1', 2, 1, 10)],
    insertReference: () => false
  });
  h.composer.scan();
  assert.equal(h.calls.insertReference.length, 1);
  h.runTimers();
  assert.equal(h.calls.insertReference.length, 4);
  assert.equal(h.timers.size, 0);
  assert.equal(h.snapshot().draft, '!2-1!');
});

test('composer: deleting a note rewrites N-prefixed draft tokens after renumbering', () => {
  const h = composerHarness({
    draft: '看 !N1-2!',
    items: [
      {id: 'N1-1', turn: 1, c: 1, type: 'note', createdAt: 1, updatedAt: 1, sentAt: null,
        note: 'a', anchor: {quote: 'qa'}},
      {id: 'N1-2', turn: 1, c: 2, type: 'note', createdAt: 2, updatedAt: 2, sentAt: null,
        note: 'b', anchor: {quote: 'qb'}}
    ]
  });
  assert.equal(h.composer.deleteAnno('N1-1'), true);
  assert.equal(h.snapshot().draft, '看 !N1-1!');
  assert.equal(h.store.get('N1-2'), null);
  assert.equal(h.store.get('N1-1').note, 'b');
});

test('composer: deleting one chip occurrence keeps the record and the other occurrence', () => {
  const h = composerHarness({
    draft: 'a !2-1! b !2-1! c',
    items: [sentQuestion('2-1', 2, 1, 10)],
    occurrences: [
      {source: 'annotate', ref: '2-1', occurrenceId: 'o1', offset: 2, length: 6},
      {source: 'annotate', ref: '2-1', occurrenceId: 'o2', offset: 11, length: 6}
    ]
  });
  assert.equal(h.composer.deleteAnno('2-1', null, {occurrenceId: 'o1'}), true);
  assert.equal(h.snapshot().draft, 'a b !2-1! c');
  assert.ok(h.store.get('2-1'));
  assert.match(h.actions.toasts[0], /已移除引用 !2-1!，已发送的追问记录保留/);
});

test('composer: a pending record survives when another occurrence still references it', () => {
  const h = composerHarness({
    draft: 'a !2-1! b !2-1! c',
    items: [pendingQuestion('2-1', 2, 1, 10)],
    occurrences: [
      {source: 'annotate', ref: '2-1', occurrenceId: 'o1', offset: 2, length: 6},
      {source: 'annotate', ref: '2-1', occurrenceId: 'o2', offset: 11, length: 6}
    ]
  });
  assert.equal(h.composer.deleteAnno('2-1', null, {occurrenceId: 'o1'}), true);
  assert.equal(h.snapshot().draft, 'a b !2-1! c');
  assert.ok(h.store.get('2-1'));
});

// ---------------------------------------------------------------------------
// Phase 1 P0: reversible fork hook
// ---------------------------------------------------------------------------
function sessionHarness() {
  const core = coreHarness();
  const calls = {fork: [], created: []};
  let childSeq = 0;
  const original = function fork(options) {
    calls.fork.push(options);
    const childId = 'child-' + (++childSeq);
    if (options && typeof options.onCreated === 'function') options.onCreated(childId);
    return {id: childId};
  };
  const service = {fork: original};
  const host = {
    currentSessionId: () => 's1',
    currentSessionRoot: () => null,
    sessionService: () => service,
    lastTurn: () => 3,
    subscribeInput: () => {},
    parentSessionOf: () => '',
    query: () => null,
    queryAll: () => [],
    chatSnapshot: () => null,
    pendingSubmissionTexts: () => []
  };
  const lifetime = {
    mounted: [],
    add(fn) { lifetime.mounted.push(fn); return function() {}; },
    listen() { return function() {}; },
    observe() {},
    interval() {},
    later() {},
    cancel() {},
    has() { return false; },
    resetSession() {},
    disposeMounted() { lifetime.mounted.splice(0).reverse().forEach(fn => fn()); }
  };
  const actions = {
    resetSessionUI() {}, decorateAll() {}, decorateUserRows() {}, maintainAssistantRows() {},
    scheduleDecorate() {}, positionToast() {}, scheduleChipDock() {}, scheduleChipScan() {},
    movePendingTo() { return false; }, onBackfill() {}
  };
  const state = {sessionId: null, disposed: false};
  const document = {body: {}};
  const api = new Function('localStorage', 'document',
      coreSource + '\n' + composerSource + '\n' + sessionSource + `
      return {createSessionFlow, createStore};`)(core.localStorage, document);
  const store = api.createStore();
  store.load('s1');
  const flow = api.createSessionFlow(host, lifetime, store, state, actions);
  return {flow, service, original, calls, lifetime, localStorage: core.localStorage,
    store, state};
}

test('fork hook: records the cut, forwards onCreated, and restores the original on dispose', () => {
  const h = sessionHarness();
  h.flow.start();
  assert.notEqual(h.service.fork, h.original);
  let seen = null;
  h.service.fork({
    sessionId: 's1',
    onCreated(childId) {
      const cuts = JSON.parse(h.localStorage.getItem('dsh-annotate/v1/fork-cuts'));
      seen = {childId, cut: cuts[childId]};
    }
  });
  assert.equal(seen.childId, 'child-1');
  assert.equal(seen.cut.parentId, 's1');
  assert.equal(seen.cut.cutTurn, 3);
  assert.equal(typeof seen.cut.at, 'number');
  h.lifetime.disposeMounted();
  assert.equal(h.service.fork, h.original);
  const descriptor = Object.getOwnPropertyDescriptor(h.service, 'fork');
  assert.equal(descriptor.value, h.original);
  assert.equal(descriptor.writable, true);
  assert.equal(descriptor.enumerable, true);
  const cutsBefore = h.localStorage.getItem('dsh-annotate/v1/fork-cuts');
  h.service.fork({sessionId: 's1'});
  assert.equal(h.localStorage.getItem('dsh-annotate/v1/fork-cuts'), cutsBefore);
  assert.equal(h.service.fork, h.original);
});

test('fork hook: a replacement installed after the wrapper is not clobbered', () => {
  const h = sessionHarness();
  h.flow.start();
  const replacement = () => 'replacement';
  h.service.fork = replacement;
  h.lifetime.disposeMounted();
  assert.equal(h.service.fork, replacement);
});

// ---------------------------------------------------------------------------
// Phase 1 P0: client start rollback
// ---------------------------------------------------------------------------
function clientHarness(makeApp) {
  const internalNames = [...new Set(
      [...clientSource.matchAll(/^\s{2}([A-Za-z_$][\w$]*):/gm)].map(match => match[1]))]
      .filter(name => name !== 'createApp');
  const preamble = internalNames.map(name => `function ${name}(){}`).join('\n');
  const document = {body: {}};
  const exportsObject = {};
  const factory = new Function(
      'createApp', 'document', 'exports',
      preamble + '\n' + clientSource +
          '\nreturn {apply: apply, mounted: function(){ return mounted; }};');
  return factory(function createApp(ctx) { return makeApp(ctx); }, document, exportsObject);
}

test('client: a throwing start disposes once, clears mounted, and allows a retry', () => {
  let currentApp = null;
  const api = clientHarness(() => currentApp);
  let disposed = 0;
  currentApp = {start() { throw new Error('start failed'); }, dispose() { disposed += 1; }};
  assert.throws(() => api.apply({}), /start failed/);
  assert.equal(disposed, 1);
  assert.equal(api.mounted(), null);
  const healthy = {start() { healthy.started = true; }, dispose() { healthy.disposed = true; }};
  currentApp = healthy;
  api.apply({});
  assert.equal(healthy.started, true);
  assert.equal(api.mounted(), healthy);
});

test('client: the effect cleanup disposes the mounted app exactly once', () => {
  const api = clientHarness(() => ({start() {}, dispose() { api.disposed = (api.disposed || 0) + 1; }}));
  const effects = [];
  api.apply({effect(register) { effects.push(register); }});
  assert.equal(effects.length, 1);
  const cleanup = effects[0]();
  assert.equal(typeof cleanup, 'function');
  cleanup();
  assert.equal(api.disposed, 1);
  assert.equal(api.mounted(), null);
});

// ---------------------------------------------------------------------------
// Phase 2 UX: sidebar search, copy-tag messages, double-click decision
// ---------------------------------------------------------------------------
const core = coreHarness();
const historyApi = new Function('isNote', historySource + `
  return {filterHistoryItems, historyTagText, historyCopyMessage};`)(core.api.isNote);
const decisionApi = new Function('isNote', 'isQuestion', appSource + `
  return {pickDoubleClickAction, flashTargetOf};`)(core.api.isNote, core.api.isQuestion);

const historyItems = [
  {id: '2-1', turn: 2, c: 1, type: 'question', sentAt: null, note: '',
    anchor: {quote: 'KaTeX 公式推导', exact: 'x^2 + y^2'}},
  {id: 'N1-1', turn: 1, c: 1, type: 'note', sentAt: null, note: '私人笔记内容',
    anchor: {quote: '第一段正文', exact: '第一段'}},
  {id: '5-1', turn: 3, c: 1, type: 'question', sentAt: 1, note: '已发送的评论',
    anchor: {quote: '另一段', exact: '另一段'}}
];

test('filterHistoryItems: empty query preserves the original list and order', () => {
  const copy = historyApi.filterHistoryItems(historyItems, '');
  assert.equal(copy.length, 3);
  assert.deepEqual(copy.map(item => item.id), ['2-1', 'N1-1', '5-1']);
  assert.notEqual(copy, historyItems);
  assert.deepEqual(
      historyApi.filterHistoryItems(historyItems, '   ').map(item => item.id),
      ['2-1', 'N1-1', '5-1']);
});

test('filterHistoryItems: id matches with or without bangs and ignores case', () => {
  assert.deepEqual(
      historyApi.filterHistoryItems(historyItems, '!2-1!').map(item => item.id), ['2-1']);
  assert.deepEqual(
      historyApi.filterHistoryItems(historyItems, '2-1').map(item => item.id), ['2-1']);
  assert.deepEqual(
      historyApi.filterHistoryItems(historyItems, 'n1-1').map(item => item.id), ['N1-1']);
  assert.deepEqual(
      historyApi.filterHistoryItems(historyItems, '!N1-1!').map(item => item.id), ['N1-1']);
});

test('filterHistoryItems: turn number, quote, exact text and note body all match', () => {
  assert.deepEqual(
      historyApi.filterHistoryItems(historyItems, '3').map(item => item.id), ['5-1']);
  assert.deepEqual(
      historyApi.filterHistoryItems(historyItems, 'katex').map(item => item.id), ['2-1']);
  assert.deepEqual(
      historyApi.filterHistoryItems(historyItems, 'y^2').map(item => item.id), ['2-1']);
  assert.deepEqual(
      historyApi.filterHistoryItems(historyItems, '私人笔记').map(item => item.id), ['N1-1']);
  assert.deepEqual(historyApi.filterHistoryItems(historyItems, '没有这个'), []);
  assert.deepEqual(historyApi.filterHistoryItems([], '2'), []);
  assert.deepEqual(historyApi.filterHistoryItems([{id: '1-1'}], 'x'), []);
});

test('copy-tag messages: question and note use the exact reference syntax', () => {
  assert.equal(historyApi.historyTagText({id: '2-1'}), '!2-1!');
  assert.equal(historyApi.historyTagText({id: 'N1-1'}), '!N1-1!');
  assert.equal(
      historyApi.historyCopyMessage({id: '2-1', type: 'question'}),
      '已复制 !2-1!，粘贴到输入框即可引用');
  assert.equal(
      historyApi.historyCopyMessage({id: 'N1-1', type: 'note'}),
      '已复制 !N1-1!，粘贴到输入框将转为当前轮追问');
  assert.equal(
      historyApi.historyCopyMessage({id: 'N2-3'}), // id prefix alone identifies a note
      '已复制 !N2-3!，粘贴到输入框将转为当前轮追问');
});

test('pickDoubleClickAction: one removable record deletes directly', () => {
  const note = {id: 'N1-1', type: 'note', sentAt: null};
  const pending = {id: '2-1', type: 'question', sentAt: null};
  assert.deepEqual(
      decisionApi.pickDoubleClickAction([note], ''), {
        action: 'delete', pick: 'N1-1', removable: ['N1-1'], sent: []
      });
  assert.equal(decisionApi.pickDoubleClickAction([pending], '').action, 'delete');
  assert.equal(
      decisionApi.pickDoubleClickAction([pending, {id: '1-1', type: 'question', sentAt: 5}], '')
          .pick,
      '2-1');
});

test('pickDoubleClickAction: a removable preferred target wins even in a cluster', () => {
  const items = [
    {id: 'N1-1', type: 'note', sentAt: null},
    {id: '2-1', type: 'question', sentAt: null},
    {id: '2-2', type: 'question', sentAt: null}
  ];
  const decision = decisionApi.pickDoubleClickAction(items, '2-1');
  assert.equal(decision.action, 'delete');
  assert.equal(decision.pick, '2-1');
});

test('pickDoubleClickAction: ambiguous clusters open the chooser', () => {
  const items = [
    {id: 'N1-1', type: 'note', sentAt: null},
    {id: '2-1', type: 'question', sentAt: null}
  ];
  assert.equal(decisionApi.pickDoubleClickAction(items, '').action, 'chooser');
  assert.equal(decisionApi.pickDoubleClickAction(items, 'missing').action, 'chooser');
  const withSentPreference = items.concat([{id: '1-1', type: 'question', sentAt: 5}]);
  const decision = decisionApi.pickDoubleClickAction(withSentPreference, '1-1');
  assert.equal(decision.action, 'chooser');
  assert.equal(decision.pick, '');
});

test('pickDoubleClickAction: sent-only clusters keep the old toast', () => {
  const items = [{id: '1-1', type: 'question', sentAt: 5}];
  assert.equal(decisionApi.pickDoubleClickAction(items, '1-1').action, 'toast');
  assert.equal(decisionApi.pickDoubleClickAction(items, 'missing').action, 'toast');
  assert.equal(decisionApi.pickDoubleClickAction([], '').action, 'none');
  assert.equal(decisionApi.pickDoubleClickAction([], '1-1').action, 'none');
});

// ---------------------------------------------------------------------------
// Minimal DOM double shared by the reader and overlay tests
// ---------------------------------------------------------------------------
class Events {
  listeners = new Map();
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    const set = this.listeners.get(type);
    if (set) set.delete(fn);
  }
  emit(type, data = {}) {
    let prevented = false, stopped = false;
    const event = {
      button: 0,
      preventDefault() { prevented = true; },
      stopPropagation() { stopped = true; },
      ...data
    };
    for (const fn of [...(this.listeners.get(type) || [])]) fn(event);
    event.defaultPrevented = prevented;
    event.propagationStopped = stopped;
    return event;
  }
  count(type) { return this.listeners.get(type)?.size || 0; }
}

class El extends Events {
  nodeType = 1;
  constructor(tag) {
    super();
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.style = {};
    this.className = '';
    this.value = '';
    this.text = '';
    this.parentNode = null;
    this.parentElement = null;
    this.offsetWidth = 0;
    this.offsetHeight = 0;
    this.scrollTop = 0;
    this.clientHeight = 160;
  }
  appendChild(child) {
    this.children.push(child);
    child.parentNode = this;
    child.parentElement = this;
    return child;
  }
  removeChild(child) {
    const at = this.children.indexOf(child);
    if (at >= 0) this.children.splice(at, 1);
    child.parentNode = null;
    child.parentElement = null;
    return child;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  contains(node) {
    for (let current = node; current; current = current.parentNode)
      if (current === this) return true;
    return false;
  }
  setAttribute(key, value) { this.attributes.set(key, String(value)); }
  getAttribute(key) { return this.attributes.has(key) ? this.attributes.get(key) : null; }
  hasAttribute(key) { return this.attributes.has(key); }
  get firstChild() { return this.children[0] || null; }
  get textContent() {
    return this.children.length ? this.children.map(child => child.textContent).join('') : this.text;
  }
  set textContent(value) {
    this.children = [];
    this.text = String(value);
  }
  focus() {}
  setSelectionRange() {}
  select() {}
  matches(selector) {
    return String(selector).split(',').some(part => {
      part = part.trim();
      if (!part) return false;
      const attr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part);
      if (attr) {
        return this.hasAttribute(attr[1]) &&
            (attr[2] === undefined || this.getAttribute(attr[1]) === attr[2]);
      }
      if (part.startsWith('.')) return this.className.split(/\s+/).includes(part.slice(1));
      return this.tagName.toLowerCase() === part.toLowerCase();
    });
  }
  closest(selector) {
    for (let element = this; element; element = element.parentNode)
      if (element.nodeType === 1 && element.matches(selector)) return element;
    return null;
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
    const width = parseFloat(this.style.width) || 300;
    const height = Math.min(200, parseFloat(this.style.maxHeight) || 200);
    const left = parseFloat(this.style.left) || 0;
    const top = parseFloat(this.style.top) || 0;
    return {left, top, width, height, right: left + width, bottom: top + height};
  }
}

function fakeDocument() {
  const document = new Events();
  document.head = new El('head');
  document.body = new El('body');
  document.createElement = tag => new El(tag);
  document.querySelector = selector => document.body.querySelector(selector);
  document.querySelectorAll = selector => document.body.querySelectorAll(selector);
  return document;
}

// ---------------------------------------------------------------------------
// Phase 2 UX: reader close button cleans up like hide()
// ---------------------------------------------------------------------------
function readerHarness() {
  const document = fakeDocument();
  const stored = new Map();
  const window = Object.assign(new Events(), {
    innerWidth: 900,
    innerHeight: 700,
    localStorage: {
      getItem: key => stored.get(key) || null,
      setItem: (key, value) => stored.set(key, value)
    },
    CSS: {highlights: new Map()},
    Highlight: class { constructor(range) { this.range = range; } },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {}
  });
  const nodes = new Map([['source-1', {
    kind: 'assistant-step',
    data: {status: 'settled', blocks: [{kind: 'text', text: '正文内容'}]}
  }]]);
  const chat = {nodes, locations: {getTurn: () => ['source-1']}};
  const ctx = {
    uiConversation: {
      binding() {
        return {
          target(name) {
            assert.equal(name, 'chat');
            return {getSnapshot: () => chat};
          }
        };
      }
    }
  };
  const roots = [];
  const require = name => {
    if (name === '@deepseek-ai/dsh-client-ui-primitives')
      return {MarkdownText: function MarkdownText() {}};
    if (name === 'react-dom/client') {
      return {
        createRoot(body) {
          const root = {
            unmounts: 0,
            render() {},
            unmount() { root.unmounts += 1; body.children = []; }
          };
          roots.push(root);
          return root;
        }
      };
    }
    throw new Error('Unexpected module: ' + name);
  };
  const React = {
    Fragment: Symbol('fragment'),
    createElement() { return {}; },
    useLayoutEffect() {}
  };
  const api = new Function(
      'document', 'window', 'ctx', 'React', 'require', 'buildTextMap', 'resolveInMap',
      selectionSource + '\n' + readerSource + '\nreturn {createAnnotationReader};')(
      document, window, ctx, React, require, () => null, () => null);
  const reader = api.createAnnotationReader({ctx, React, require, document, window});
  const trigger = new El('span');
  trigger.rect = {left: 100, top: 100, right: 130, bottom: 120, width: 30, height: 20};
  const anchor = {messageKey: 'source-1', sourceTurn: 1, quote: '正文内容', offset: 0};
  const card = () => document.body.querySelector('[data-dsh-anno-reader]');
  return {document, window, reader, trigger, anchor, card, roots};
}

test('reader: the explicit close button hides the card and clears every resource', () => {
  const h = readerHarness();
  h.reader.show(h.anchor, h.trigger, {sessionId: 's1', posKey: 'doc:1-1'});
  const card = h.card();
  assert.ok(card);
  const close = card.querySelector('.dshAnnoReaderClose');
  assert.ok(close);
  assert.equal(close.getAttribute('data-dsh-anno-reader-close'), '');
  assert.equal(close.getAttribute('aria-label'), '关闭原文预览');
  assert.equal(close.getAttribute('title'), '关闭（Esc 或右键浮窗）');
  assert.equal(close.textContent, '×');
  assert.equal(h.roots[0].unmounts, 0);

  const press = close.emit('mousedown');
  assert.equal(press.defaultPrevented, true);
  assert.equal(press.propagationStopped, true);
  assert.equal(h.document.count('mousemove'), 0);
  assert.equal(h.document.count('mouseup'), 0);

  close.emit('click');
  assert.equal(h.card(), null);
  assert.equal(h.roots[0].unmounts, 1);
  assert.equal(h.document.count('keydown'), 0);
  assert.equal(h.window.count('resize'), 0);
  assert.equal(h.window.CSS.highlights.size, 0);
  h.reader.hide();
  assert.equal(h.roots[0].unmounts, 1);

  // Esc and the grip drag still work after the explicit close path.
  h.reader.show(h.anchor, h.trigger, {sessionId: 's1', posKey: 'doc:1-1'});
  assert.ok(h.card());
  h.card().querySelector('.dshAnnoReaderGrip').emit('mousedown', {clientX: 110, clientY: 130});
  assert.equal(h.document.count('mousemove'), 1);
  h.document.emit('keydown', {key: 'Escape'});
  assert.equal(h.card(), null);
  assert.equal(h.document.count('mousemove'), 0);
  assert.equal(h.roots[1].unmounts, 1);

  h.reader.dispose();
  assert.equal(h.document.head.children.length, 0);
});

// ---------------------------------------------------------------------------
// Phase 2 UX: note editor draft staging (same-session, memory only)
// ---------------------------------------------------------------------------
function overlaysHarness() {
  const document = fakeDocument();
  const window = {innerWidth: 900, innerHeight: 700};
  const api = new Function(
      'document', 'window', 'isNote', 'locationText', 'truncate', 'normalizeText',
      overlaysSource + '\nreturn {createAnnotationOverlays};')(
      document, window, core.api.isNote, core.api.locationText, core.api.truncate,
      core.api.normalizeText);
  const items = new Map();
  const store = {
    get: id => items.get(id) || null,
    updateNote(id, text) {
      const item = items.get(id);
      if (item) item.note = text;
      return true;
    }
  };
  const actions = {
    added: [],
    hideBar() {},
    addAnnotation(anchor, note, previousTags, type) {
      actions.added.push({anchor, note, previousTags, type});
    },
    decorateAll() {}
  };
  const lifetime = {
    listen() { return function() {}; },
    later() { return 'toast'; },
    cancel() {},
    frame() {},
    has() { return false; }
  };
  const host = {queryAll: () => [], composerSeat: () => null, inSession: () => true};
  const overlays = api.createAnnotationOverlays(host, lifetime, store, actions);
  const walk = node => [node].concat(
      node.children.flatMap(child => (child.nodeType === 1 ? walk(child) : [])));
  const byClass = name =>
      walk(document.body).find(el => el.className.split(/\s+/).includes(name)) || null;
  const textarea = () => walk(document.body).find(el => el.tagName === 'TEXTAREA') || null;
  const button = text => walk(document.body).find(
      el => el.tagName === 'BUTTON' && el.textContent === text) || null;
  const outside = () => {
    const element = document.createElement('div');
    document.body.appendChild(element);
    return element;
  };
  return {document, overlays, items, actions, byClass, textarea, button, outside};
}

const noteAnchor = (extra = {}) =>
    ({messageKey: 'm1', offset: 2, exact: '精确原文', quote: '精确原文', sourceTurn: 1, ...extra});

test('note drafts: an outside click stages a new note and reopening the selection restores it', () => {
  const h = overlaysHarness();
  h.overlays.openEditor({mode: 'new', type: 'note', anchor: noteAnchor(), quote: '精确原文'});
  assert.equal(h.overlays.hasEditor(), true);
  assert.equal(h.textarea().value, '');
  h.textarea().value = '第一版草稿';
  h.overlays.closeOutside(h.outside());
  assert.equal(h.overlays.hasEditor(), false);
  assert.equal(h.byClass('dshAnnoToast').textContent, '已暂存笔记草稿，再次打开可继续');

  h.overlays.openEditor({mode: 'new', type: 'note', anchor: noteAnchor(), quote: '精确原文'});
  assert.equal(h.textarea().value, '第一版草稿');

  // Emptying the box discards the staged draft instead of resurrecting it.
  h.textarea().value = '';
  h.overlays.closeOutside(h.outside());
  h.overlays.openEditor({mode: 'new', type: 'note', anchor: noteAnchor(), quote: '精确原文'});
  assert.equal(h.textarea().value, '');
});

test('note drafts: Cancel and Esc discard the staged draft for that key', () => {
  const h = overlaysHarness();
  h.overlays.openEditor({mode: 'new', type: 'note', anchor: noteAnchor()});
  h.textarea().value = '取消前的草稿';
  h.button('取消').emit('click');
  assert.equal(h.overlays.hasEditor(), false);
  h.overlays.openEditor({mode: 'new', type: 'note', anchor: noteAnchor()});
  assert.equal(h.textarea().value, '');

  h.textarea().value = 'Esc 前的草稿';
  const press = h.textarea().emit('keydown', {key: 'Escape'});
  assert.equal(press.propagationStopped, true);
  assert.equal(h.overlays.hasEditor(), false);
  h.overlays.openEditor({mode: 'new', type: 'note', anchor: noteAnchor()});
  assert.equal(h.textarea().value, '');
});

test('note drafts: a successful save clears the staged draft', () => {
  const h = overlaysHarness();
  h.overlays.openEditor({mode: 'new', type: 'note', anchor: noteAnchor()});
  h.textarea().value = '要保存的内容';
  h.button('保存').emit('click');
  assert.equal(h.overlays.hasEditor(), false);
  assert.equal(h.actions.added.length, 1);
  assert.equal(h.actions.added[0].note, '要保存的内容');
  h.overlays.openEditor({mode: 'new', type: 'note', anchor: noteAnchor()});
  assert.equal(h.textarea().value, '');
});

test('note drafts: editing keys by item id and never leaks to another note', () => {
  const h = overlaysHarness();
  const first = {
    id: 'N1-1', type: 'note', turn: 1, c: 1, note: '原笔记',
    anchor: {messageKey: 'm2', offset: 0, exact: '甲', quote: '甲'}
  };
  const second = {
    id: 'N1-2', type: 'note', turn: 1, c: 2, note: '另一条笔记',
    anchor: {messageKey: 'm2', offset: 4, exact: '乙', quote: '乙'}
  };
  h.items.set(first.id, first);
  h.items.set(second.id, second);

  h.overlays.openEditor({mode: 'edit', anno: first});
  assert.equal(h.textarea().value, '原笔记');
  h.textarea().value = '编辑中的草稿';
  h.overlays.closeOutside(h.outside());
  assert.equal(h.overlays.hasEditor(), false);

  h.overlays.openEditor({mode: 'edit', anno: second});
  assert.equal(h.textarea().value, '另一条笔记');
  h.overlays.closeOutside(h.outside());
  h.overlays.openEditor({mode: 'edit', anno: first});
  assert.equal(h.textarea().value, '编辑中的草稿');
});

test('note drafts: session reset clears every staged draft and the new-selection key is exact', () => {
  const h = overlaysHarness();
  h.overlays.openEditor({mode: 'new', type: 'note', anchor: noteAnchor({messageKey: 'm3', offset: 5})});
  h.textarea().value = '会话 A 的草稿';
  h.overlays.closeOutside(h.outside());
  h.overlays.openEditor({mode: 'new', type: 'note', anchor: noteAnchor({messageKey: 'm3', offset: 5})});
  assert.equal(h.textarea().value, '会话 A 的草稿');

  // Switching sessions (overlays.reset) drops the whole in-memory cache.
  h.overlays.reset();
  h.overlays.openEditor({mode: 'new', type: 'note', anchor: noteAnchor({messageKey: 'm3', offset: 5})});
  assert.equal(h.textarea().value, '');

  // The same message/offset with a different exact text is a different anchor.
  h.textarea().value = '精确 A';
  h.overlays.closeOutside(h.outside());
  h.overlays.openEditor({
    mode: 'new', type: 'note',
    anchor: noteAnchor({messageKey: 'm3', offset: 5, exact: '精确 B'})
  });
  assert.equal(h.textarea().value, '');
});

// ---------------------------------------------------------------------------
// Regression: the *built* client must actually run in a browser-shaped
// sandbox. `node --check` only proves the file parses: a stray backtick in
// styles.js closed the `var CSS = ...` template literal early, so the build
// stayed syntactically valid while the factory threw
// `TypeError: "...".slot is not a function` at plugin load time.
// ---------------------------------------------------------------------------
const builtClient = new URL('../lib/client.js', import.meta.url);

function fakeElement(tag) {
  return {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    children: [],
    attributes: new Map(),
    style: {},
    dataset: {},
    className: '',
    id: '',
    textContent: '',
    innerHTML: '',
    parentElement: null,
    appendChild(child) {
      if (!child || typeof child !== 'object') return child;
      this.children.push(child);
      child.parentElement = this;
      child.parentNode = this;
      return child;
    },
    insertBefore(child) {
      if (!child || typeof child !== 'object') return child;
      this.children.unshift(child);
      child.parentElement = this;
      child.parentNode = this;
      return child;
    },
    removeChild(child) {
      const index = this.children.indexOf(child);
      if (index >= 0) this.children.splice(index, 1);
      return child;
    },
    replaceChildren() { this.children.length = 0; },
    remove() { if (this.parentElement) this.parentElement.removeChild(this); },
    setAttribute(key, value) {
      this.attributes.set(key, String(value));
      if (key === 'id') this.id = String(value);
      if (key === 'class') this.className = String(value);
    },
    getAttribute(key) { return this.attributes.has(key) ? this.attributes.get(key) : null; },
    hasAttribute(key) { return this.attributes.has(key); },
    removeAttribute(key) { this.attributes.delete(key); },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; },
    matches(selector) {
      return String(selector).split(',').some(part => {
        const token = part.trim();
        if (!token) return false;
        if (token[0] === '#') return this.id === token.slice(1);
        if (token[0] === '.') return String(this.className).split(/\s+/).includes(token.slice(1));
        return this.tagName === token.toUpperCase();
      });
    },
    closest() { return null; },
    contains() { return false; },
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
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    getBoundingClientRect() { return {left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0}; },
    get firstChild() { return this.children[0] || null; },
    get lastChild() { return this.children[this.children.length - 1] || null; },
    focus() {},
    blur() {},
    click() {}
  };
}

function builtClientDom() {
  const documentElement = fakeElement('html');
  const head = fakeElement('head');
  const body = fakeElement('body');
  documentElement.appendChild(head);
  documentElement.appendChild(body);
  const findById = (node, id) => {
    for (const child of node.children) {
      if (child.nodeType !== 1) continue;
      if (child.id === id) return child;
      const hit = findById(child, id);
      if (hit) return hit;
    }
    return null;
  };
  const document = {
    documentElement,
    head,
    body,
    activeElement: null,
    createElement: tag => fakeElement(tag),
    createTextNode: value =>
      ({nodeType: 3, nodeValue: String(value), textContent: String(value), parentElement: null}),
    getElementById: id => findById(documentElement, id),
    querySelectorAll: selector => documentElement.querySelectorAll(selector),
    querySelector: selector => documentElement.querySelector(selector),
    contains: node => documentElement.contains(node),
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; }
  };
  const storage = new Map();
  const window = {
    document,
    location: {href: 'http://127.0.0.1/'},
    navigator: {userAgent: 'node-test'},
    console,
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => { storage.set(key, String(value)); },
      removeItem: key => { storage.delete(key); }
    },
    getSelection: () => null,
    getComputedStyle: () => ({getPropertyValue: () => ''}),
    matchMedia: () => ({matches: false, addEventListener() {}, removeEventListener() {},
      addListener() {}, removeListener() {}}),
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    Node: {ELEMENT_NODE: 1, TEXT_NODE: 3},
    NodeFilter: {SHOW_ALL: 0xffffffff},
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    __ModuleLoader__: {
      registry: null,
      load(entry) { this.registry = entry; }
    }
  };
  window.window = window;
  return {window, document, head, body};
}

// Only the host services named by `inject` are touched; one self-returning
// callable lets the plugin traverse that surface without a real server.
function mockPluginContext() {
  const service = new Proxy(function service() {}, {
    get(target, prop) {
      if (prop === 'then' || prop === Symbol.toPrimitive || prop === Symbol.iterator) return undefined;
      return service;
    },
    apply() { return service; },
    set() { return true; }
  });
  const effects = [];
  const ctx = {
    sessions: service,
    conversation: service,
    slots: service,
    sidebarRight: service,
    sidebarRightTabs: service,
    inputTriggers: service,
    uiConversation: service,
    effect(register) { effects.push(register); }
  };
  return {ctx, effects, service};
}

function loadBuiltClient() {
  const dom = builtClientDom();
  vm.runInNewContext(readFileSync(builtClient, 'utf8'), dom.window, {filename: 'lib/client.js'});
  const registry = dom.window.__ModuleLoader__.registry;
  assert.ok(registry, 'the built file registers itself with __ModuleLoader__');
  const React = {createElement: () => null, Fragment: 'Fragment'};
  const plugin = registry.factory(name => (name === 'react' ? React : null));
  return {dom, registry, plugin};
}

test('built client.js: the module factory executes and registers a loadable plugin', () => {
  const {registry, plugin} = loadBuiltClient();
  assert.equal(registry.id, 'dsh-annotate');
  assert.equal(typeof registry.factory, 'function');
  assert.equal(plugin.name, 'dsh-annotate');
  assert.equal(typeof plugin.apply, 'function');
  assert.ok(Array.isArray(plugin.inject));
  assert.ok(plugin.inject.includes('conversation'));
  assert.equal(typeof plugin.__internals.createApp, 'function');
});

test('built client.js: apply() mounts the stylesheet and its effect cleanup disposes cleanly', () => {
  const {dom, plugin} = loadBuiltClient();
  const {ctx, effects} = mockPluginContext();

  assert.doesNotThrow(() => plugin.apply(ctx));
  assert.ok(effects.length >= 1, 'the app registers disposal effects');
  const cleanups = effects.map(register => register());
  assert.ok(cleanups.every(cleanup => typeof cleanup === 'function'));

  const style = dom.document.getElementById('dsh-annotate-style');
  assert.ok(style, 'the stylesheet is mounted on <head>');
  assert.equal(style.tagName, 'STYLE');
  assert.equal(style.parentElement, dom.head);
  // A broken template literal truncates or mis-tags the CSS before it lands here.
  assert.ok(style.textContent.length > 5000, `CSS is ${style.textContent.length} bytes`);
  assert.match(style.textContent, /\.dshAnnoOutlineCard\s*\{/);
  assert.match(style.textContent, /\.dshAnnoOutlineTick\.is-unloaded::before/);
  assert.doesNotMatch(style.textContent, /\$\{/);
  assert.doesNotMatch(style.textContent, /\[object /);

  // A second apply() is a no-op while the first instance is mounted.
  const before = effects.length;
  plugin.apply(ctx);
  assert.equal(effects.length, before);
  assert.equal(dom.document.querySelectorAll('#dsh-annotate-style').length, 1);

  // apply() registers its disposal hook last: it unmounts the app and drops the
  // injected stylesheet. The host hooks in front of it also tear down cleanly.
  const clientHook = cleanups[cleanups.length - 1];
  assert.doesNotThrow(() => clientHook());
  assert.equal(dom.document.getElementById('dsh-annotate-style'), null);
  for (let index = cleanups.length - 2; index >= 0; index -= 1)
    assert.doesNotThrow(() => cleanups[index]());
  // Disposal is idempotent.
  assert.doesNotThrow(() => clientHook());
});

test('styles source: the CSS template literal closes exactly once, at the end of the sheet', () => {
  const css = source('styles');
  const marker = 'var STYLE_SHEET = `';
  const open = css.indexOf(marker);
  assert.ok(open >= 0, 'the stylesheet template literal exists');
  const bodyStart = open + marker.length;
  let close = -1;
  for (let index = bodyStart; index < css.length; index += 1) {
    if (css[index] === '\\') { index += 1; continue; }
    if (css[index] === '`') { close = index; break; }
  }
  assert.ok(close > bodyStart, 'the template literal closes');
  // The first unescaped backtick must be the closing delimiter, never a stray
  // one inside a CSS comment: `` `...rail` .slot`...` `` parsed as a tagged
  // template whose tag evaluated to `undefined`, which is what crashed load.
  assert.match(css.slice(close), /^`;\s*\nfunction injectStyles\(\)/);
  const sheet = css.slice(bodyStart, close);
  assert.ok(sheet.length > 5000, `CSS is ${sheet.length} bytes`);
  assert.doesNotMatch(sheet, /\$\{/, 'the sheet must not interpolate');
});

test('flashTargetOf: narrows user and steering rows to their visible bubble only', () => {
  // 1. User row with hidden native bubble + visible rich bubble -> targets rich bubble only.
  const richRow = new El('div');
  richRow.setAttribute('data-chat-flow-kind', 'user');
  const hiddenBubble = new El('div');
  hiddenBubble.setAttribute('data-message-bubble', '');
  hiddenBubble.setAttribute('data-dsh-anno-rich-hidden', '');
  const richBubble = new El('div');
  richBubble.setAttribute('data-dsh-anno-rich', '');
  richRow.appendChild(hiddenBubble);
  richRow.appendChild(richBubble);
  assert.equal(decisionApi.flashTargetOf(richRow), richBubble);

  // 2. Steering row with plain visible native bubble -> targets native bubble only.
  const steerRow = new El('div');
  steerRow.setAttribute('data-chat-flow-kind', 'steering');
  const nativeBubble = new El('div');
  nativeBubble.setAttribute('data-message-bubble', '');
  steerRow.appendChild(nativeBubble);
  assert.equal(decisionApi.flashTargetOf(steerRow), nativeBubble);

  // 3. Heading or non-bubble target -> keeps the element itself.
  const heading = new El('h2');
  heading.textContent = '章节标题';
  assert.equal(decisionApi.flashTargetOf(heading), heading);
  assert.equal(decisionApi.flashTargetOf(nativeBubble), nativeBubble);
  assert.equal(decisionApi.flashTargetOf(null), null);
});

test('session onMutations: immediately calls decorateUserRows for new user rows without waiting 120ms', () => {
  const core = coreHarness();
  let observerCallback = null;
  class CapturingObserver {
    constructor(cb) { observerCallback = cb; }
    observe() {}
    disconnect() {}
  }
  const makeNode = (tag, attrs = {}, className = '') => {
    const el = new El(tag);
    el.className = className;
    el.classList = {contains: name => el.className.split(/\s+/).filter(Boolean).includes(name)};
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };
  const root = makeNode('div', {'data-conversation-session': 's1'});
  const calls = [];
  const host = {
    currentSessionId: () => 's1',
    currentSessionRoot: () => root,
    sessionService: () => null,
    lastTurn: () => 1,
    subscribeInput: () => () => {},
    parentSessionOf: () => '',
    isComposerTarget: () => false,
    inSession: el => !!el && (el === root || root.contains(el)),
    query: () => null,
    queryAll: () => [],
    chatSnapshot: () => null,
    pendingSubmissionTexts: () => []
  };
  const lifetime = {
    add: fn => fn,
    observe(target, cb, opts) { new CapturingObserver(cb).observe(target, opts); },
    interval() {},
    later() {},
    cancel() {},
    has: () => false,
    resetSession() {}
  };
  const actions = {
    resetSessionUI() {},
    decorateAll() { calls.push('decorateAll'); },
    decorateUserRows() { calls.push('decorateUserRows'); },
    maintainAssistantRows() {},
    scheduleDecorate() { calls.push('scheduleDecorate'); },
    positionToast() {},
    scheduleChipDock() {},
    scheduleChipScan() {},
    movePendingTo() { return false; },
    onBackfill() {}
  };
  const api = new Function('localStorage', 'document',
      coreSource + '\n' + composerSource + '\n' + sessionSource +
      '\nreturn {createSessionFlow, createStore};')(core.localStorage, {body: root});
  const store = api.createStore();
  store.load('s1');
  const flow = api.createSessionFlow(host, lifetime, store, {sessionId: null, disposed: false}, actions);
  flow.start();
  calls.length = 0;

  // 1) Direct [data-chat-flow-kind="user"] added -> synchronous decorateUserRows().
  const userRow = makeNode('div', {'data-chat-flow-kind': 'user'});
  root.appendChild(userRow);
  observerCallback([{type: 'childList', target: root, addedNodes: [userRow], removedNodes: []}]);
  assert.deepEqual(calls, ['decorateUserRows', 'scheduleDecorate']);
  calls.length = 0;

  // 2) Wrapper containing a steering row -> synchronous decorateUserRows().
  const wrapper = makeNode('div');
  const steerRow = makeNode('div', {'data-chat-flow-kind': 'steering'});
  wrapper.appendChild(steerRow);
  root.appendChild(wrapper);
  observerCallback([{type: 'childList', target: root, addedNodes: [wrapper], removedNodes: []}]);
  assert.deepEqual(calls, ['decorateUserRows', 'scheduleDecorate']);
  calls.length = 0;

  // 3) Mutation target inside a user row -> synchronous decorateUserRows().
  const hostBubble = makeNode('div', {'data-message-bubble': ''});
  userRow.appendChild(hostBubble);
  observerCallback([{type: 'characterData', target: hostBubble, addedNodes: [], removedNodes: []}]);
  assert.deepEqual(calls, ['decorateUserRows', 'scheduleDecorate']);
  calls.length = 0;

  // 4) Mutations inside our own [data-dsh-anno-rich] or .dshAnnoOwn -> ignored for decorateUserRows().
  const richBox = makeNode('div', {'data-dsh-anno-rich': ''});
  const ownSpan = makeNode('span', {}, 'dshAnnoOwn');
  userRow.appendChild(richBox);
  userRow.appendChild(ownSpan);
  observerCallback([
    {type: 'childList', target: richBox, addedNodes: [makeNode('p')], removedNodes: []},
    {type: 'characterData', target: ownSpan, addedNodes: [], removedNodes: []}
  ]);
  assert.deepEqual(calls, []);

  // 5) Session switch (changed) in the same batch -> bindSession handles it, no premature decorateUserRows().
  const nextRoot = makeNode('div', {'data-conversation-session': 's2'});
  const nextUser = makeNode('div', {'data-chat-flow-kind': 'user'});
  nextRoot.appendChild(nextUser);
  observerCallback([{type: 'childList', target: root, addedNodes: [nextUser, nextRoot], removedNodes: []}]);
  assert.equal(calls.includes('decorateUserRows'), false);
});

test('scheduleComposerUxScan: runs composer.scan synchronously before schedule and stays compatible with schedule-only stubs', () => {
  const {scheduleComposerUxScan} = new Function(coreSource + '\nreturn {scheduleComposerUxScan};')();
  const order = [];
  scheduleComposerUxScan({
    scan() { order.push('scan'); },
    schedule() { order.push('schedule'); }
  });
  assert.deepEqual(order, ['scan', 'schedule']);

  order.length = 0;
  scheduleComposerUxScan({
    scan() { order.push('scan'); },
    scheduleChipScan() { order.push('scheduleChipScan'); }
  });
  assert.deepEqual(order, ['scan', 'scheduleChipScan']);

  order.length = 0;
  scheduleComposerUxScan({
    schedule() { order.push('schedule-only'); }
  });
  assert.deepEqual(order, ['schedule-only']);

  assert.doesNotThrow(() => scheduleComposerUxScan(null));
});

test('composer scan: schedules chipStrip frame and immediate chipDock(0) when tokens are applied', () => {
  const core = coreHarness();
  const store = core.api.createStore();
  store.load('synthetic');
  store.add(pendingQuestion('2-1', 2, 1, 10));
  let snapshot = {draft: '!2-1!', draftRev: 1, phase: 'idle', occurrences: []};
  const shell = {
    state: {getSnapshot: () => snapshot},
    insertText: () => true,
    insertReference(ref, span) {
      snapshot = {
        ...snapshot,
        draft: '!2-1!',
        draftRev: snapshot.draftRev + 1,
        occurrences: [{source: 'annotate', ref: ref.ref, occurrenceId: 'o1', offset: span.start, length: 5}]
      };
      return true;
    }
  };
  const frames = new Map();
  const events = [];
  const lifetime = {
    later() {},
    frame(key, fn) { frames.set(key, fn); events.push(['frame', key]); },
    cancel() {},
    has: () => false,
    add: () => () => {}
  };
  const actions = {
    detectSent() {},
    anchorRectOf: () => null,
    toast() {},
    onDeleted() {},
    stripTitles() { events.push(['stripTitles']); },
    scheduleChipDock(delay) { events.push(['chipDock', delay]); },
    jumpTo() {}
  };
  const composerApi = new Function(
      'isNote', 'isQuestion', 'annotationRowText', 'isFormulaId',
      composerSource + '\nreturn {createComposer};')(
      core.api.isNote, core.api.isQuestion, core.api.annotationRowText, core.api.isFormulaId);
  const composer = composerApi.createComposer({
    shellOf: () => shell,
    readSnapshot: () => snapshot,
    draftProjection: () => snapshot.occurrences.slice(),
    insertText: () => true
  }, lifetime, store, actions);

  composer.scan();
  assert.deepEqual(events, [['stripTitles'], ['frame', 'chipStrip'], ['chipDock', 0]]);
  assert.equal(typeof frames.get('chipStrip'), 'function');

  events.length = 0;
  frames.clear();
  composer.scan();
  assert.deepEqual(events, [['stripTitles'], ['chipDock', 60]]);
});
