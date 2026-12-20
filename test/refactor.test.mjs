import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

// Phase 1 refactor + Phase 2 interaction tests. Every module is loaded from
// source with small synthetic doubles, exactly like pure.test.mjs /
// reader.test.mjs: no host profile, server, Session I/O, or browser.
// Harness helper: every evaluated module body gets the i18n declarations in
// scope, exactly like the build's single `i18n` -> `core` concatenation.
const readSource = name => readFileSync(new URL(`../src/${name}.js`, import.meta.url), 'utf8');
const i18nSource = readSource('i18n');
const source = name => (name === 'i18n' ? i18nSource : i18nSource + '\n' + readSource(name));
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
      normalizeText, truncate, locationText, isValidItem, isFormulaId, byCreation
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
      if (options.rejectInsertAt && calls.insertText.length === options.rejectInsertAt)
        return false;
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
    source: null,
    lastTurn: () => (options.lastTurn == null ? 1 : options.lastTurn),
    shellOf: () => shell,
    readSnapshot: () => snapshot,
    draftProjection: options.draftProjection || (() => (snapshot.occurrences || []).slice()),
    insertText: (target, text, span) => target.insertText(text, span),
    registerSource(source) { host.source = source; }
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
  return {composer, host, store, calls, actions, core, snapshot: () => snapshot, timers, runTimers};
}

const pendingQuestion = (id, turn, c, createdAt) => ({
  id, turn, c, type: 'question', createdAt, updatedAt: createdAt, sentAt: null,
  note: '', anchor: {quote: 'quote ' + id}
});
const sentQuestion = (id, turn, c, createdAt) => ({
  ...pendingQuestion(id, turn, c, createdAt), sentAt: createdAt + 1
});

test('composer: a refused note-copy write leaves the draft and the record set intact', () => {
  const note = {
    id: 'N2-1', turn: 2, c: 1, type: 'note', createdAt: 3, updatedAt: 3, sentAt: null,
    note: 'note body', anchor: {sourceTurn: 2, quote: 'turn two passage'}
  };
  const h = composerHarness({draft: '!N2-1!', lastTurn: 2, items: [note]});
  const storage = h.core.localStorage;
  const original = storage.setItem;
  storage.setItem = () => { throw new Error('QuotaExceededError'); };
  try {
    h.composer.scan();
    assert.deepEqual(h.store.list().map(item => item.id), ['N2-1'],
        'the copy is not created when storage refuses the write');
    assert.equal(h.snapshot().draft, '!N2-1!', 'the draft keeps the note index');
    assert.equal(h.actions.toasts.length, 1, 'and the failure is reported once');
  } finally {
    storage.setItem = original;
  }
  // The same scan succeeds once storage accepts writes again: the copy exists
  // before the draft names it, and the record is readable back.
  h.composer.scan();
  assert.deepEqual(h.store.list().map(item => item.id).sort(), ['2-1', 'N2-1']);
  assert.equal(h.snapshot().draft, '!2-1! note body');
  const stored = JSON.parse(storage.getItem('dsh-annotate/v1/synthetic'));
  assert.deepEqual(stored.items.map(item => item.id).sort(), ['2-1', 'N2-1']);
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

test('composer: a delete that renumbers a later draft reference rewrites it first', () => {
  // A later reference has a deterministic new id, so the draft is rewritten
  // before the store mutation and the rewritten tag is promoted to a native
  // chip in the same tick (no 16ms window with a plain `!id!` token).
  const h = composerHarness({
    draft: '看 !1-2!',
    items: [pendingQuestion('1-1', 1, 1, 10), pendingQuestion('1-2', 1, 2, 20)]
  });
  assert.equal(h.composer.deleteAnno('1-1'), true);
  assert.equal(h.store.get('1-2'), null);
  assert.equal(h.store.get('1-1').createdAt, 20, 'the later question takes the freed id');
  assert.deepEqual(h.calls.insertText.map(call => call.text), ['!1-1!']);
  assert.equal(h.snapshot().draft, '看 !1-1!');
  assert.equal(h.calls.insertReference.length, 1, 'the rewritten tag is promoted to a chip');
  assert.equal(h.calls.insertReference[0].reference.ref, '1-1');
  assert.equal(h.snapshot().occurrences.length, 1);
  assert.deepEqual(h.actions.toasts, []);
  // Without a reference in the draft the same delete is a single store write.
  const clean = composerHarness({
    draft: '没有引用',
    items: [noteRecord('N1-1', 1, 1, 'a'), noteRecord('N1-2', 2, 2, 'b')]
  });
  assert.equal(clean.composer.deleteAnno('N1-1'), true);
  assert.equal(clean.store.get('N1-2'), null);
  assert.equal(clean.store.get('N1-1').note, 'b');
  assert.deepEqual(clean.calls.insertText, [], 'an unaffected draft is never rewritten');
  assert.deepEqual(clean.actions.toasts, []);
});

function noteRecord(id, c, createdAt, note) {
  return {
    id, turn: 1, c, type: 'note', createdAt, updatedAt: createdAt, sentAt: null,
    note, anchor: {quote: 'q' + c}
  };
}

test('composer: a delete mentioning the record itself in the draft is refused too', () => {
  // No renumber can keep a token on its own record meaningful, so the draft is
  // not rewritten at all: the user detaches it, then deletes.
  let deleted = 0;
  const h = composerHarness({
    draft: '看 !N1-1!',
    items: [noteRecord('N1-1', 1, 1, 'a'), noteRecord('N1-2', 2, 2, 'b')],
    insertText: () => false
  });
  h.actions.onDeleted = () => { deleted += 1; };
  assert.equal(h.composer.deleteAnno('N1-1'), false);
  assert.equal(deleted, 0, 'a refused delete must not report onDeleted');
  assert.deepEqual(h.calls.insertText, [], 'the self-reference is refused before any rewrite');
  assert.equal(h.store.get('N1-1').note, 'a');
  assert.equal(h.store.get('N1-2').note, 'b');
  assert.equal(h.snapshot().draft, '看 !N1-1!');
  assert.equal(h.actions.toasts.length, 1);
  // The refusal also holds when the delete renumbers nothing: the self-reference
  // check runs before the renumber map.
  const solo = composerHarness({draft: '看 !1-1!', items: [pendingQuestion('1-1', 1, 1, 10)]});
  assert.equal(solo.composer.deleteAnno('1-1'), false);
  assert.ok(solo.store.get('1-1'));
  assert.equal(solo.snapshot().draft, '看 !1-1!');
  assert.deepEqual(solo.calls.insertText, []);
  assert.equal(solo.actions.toasts.length, 1);
});

test('composer: a frozen draft blocks a renumbering delete before the store changes', () => {
  // A frozen phase accepts no draft write, so neither side may change.
  const h = composerHarness({
    draft: '看 !N1-2!',
    items: [noteRecord('N1-1', 1, 1, 'a'), noteRecord('N1-2', 2, 2, 'b')]
  });
  h.snapshot().phase = 'submitting';
  const version = h.store.version();
  assert.equal(h.composer.deleteAnno('N1-1'), false);
  assert.equal(h.store.version(), version);
  assert.equal(h.store.get('N1-1').note, 'a');
  assert.equal(h.store.get('N1-2').note, 'b');
  assert.equal(h.snapshot().draft, '看 !N1-2!');
  assert.deepEqual(h.calls.insertText, [], 'a frozen draft is never rewritten');
  assert.equal(h.actions.toasts.length, 1);
});

test('composer: an unaffected draft still deletes normally in a frozen phase', () => {
  const h = composerHarness({
    draft: '与编号无关的文字',
    items: [noteRecord('N1-1', 1, 1, 'a'), noteRecord('N1-2', 2, 2, 'b')]
  });
  h.snapshot().phase = 'submitting';
  assert.equal(h.composer.deleteAnno('N1-1'), true);
  assert.equal(h.store.get('N1-1').note, 'b');
  assert.equal(h.snapshot().draft, '与编号无关的文字');
});

test('composer: movePendingTo is removed and a draft-free delete keeps sent questions intact', () => {
  const h = composerHarness({
    draft: '看 !1-1!',
    items: [
      sentQuestion('1-1', 1, 1, 10),
      pendingQuestion('1-2', 1, 2, 20),
      pendingQuestion('1-3', 1, 3, 30)
    ]
  });
  assert.equal(h.composer.movePendingTo, undefined);
  assert.equal(h.store.movePendingTo, undefined);
  // Deleting the pending 1-2 renumbers the unsent 1-3 onto 1-2; the draft only
  // names the sent 1-1, so nothing in it moves.
  assert.equal(h.composer.deleteAnno('1-2'), true);
  assert.equal(h.store.get('1-1').sentAt, 11);
  assert.equal(h.store.get('1-2').createdAt, 30);
  assert.equal(h.store.get('1-3'), null);
  assert.equal(h.snapshot().draft, '看 !1-1!');
  assert.deepEqual(h.store.nextTag(1, 'question'), {turn: 1, c: 3, id: '1-3'});
});

test('composer: a sent question reference in the same turn never blocks deleting an earlier pending question', () => {
  const h = composerHarness({
    draft: '引用 !1-2! 的答复',
    items: [
      pendingQuestion('1-1', 1, 1, 10),
      sentQuestion('1-2', 1, 2, 20)
    ]
  });
  h.snapshot().phase = 'sending';
  assert.equal(h.composer.deleteAnno('1-1'), true);
  assert.equal(h.store.get('1-1'), null);
  assert.ok(h.store.get('1-2') && h.store.get('1-2').sentAt);
  assert.equal(h.snapshot().draft, '引用 !1-2! 的答复');
});

test('composer: deleting a later pending question guards an earlier unsent question shifted past a sent one', () => {
  // 1-1 (pending), 1-2 (sent), 1-3 (pending): removing 1-3 causes renumberGroup
  // to move 1-1 -> 1-3 (after max sent c = 2). A draft citing !1-1! must block
  // while frozen, and a rejected rewrite must leave the store untouched.
  const frozen = composerHarness({
    draft: '看 !1-1!',
    items: [
      pendingQuestion('1-1', 1, 1, 10),
      sentQuestion('1-2', 1, 2, 20),
      pendingQuestion('1-3', 1, 3, 30)
    ]
  });
  frozen.snapshot().phase = 'submitting';
  const version = frozen.store.version();
  assert.equal(frozen.composer.deleteAnno('1-3'), false);
  assert.equal(frozen.store.version(), version);
  assert.ok(frozen.store.get('1-1'));
  assert.ok(frozen.store.get('1-3'));
  assert.deepEqual(frozen.calls.insertText, []);

  const rejected = composerHarness({
    draft: '看 !1-1!',
    items: [
      pendingQuestion('1-1', 1, 1, 10),
      sentQuestion('1-2', 1, 2, 20),
      pendingQuestion('1-3', 1, 3, 30)
    ],
    insertText: () => false
  });
  assert.equal(rejected.composer.deleteAnno('1-3'), false);
  assert.ok(rejected.store.get('1-1'));
  assert.ok(rejected.store.get('1-3'));
  assert.equal(rejected.snapshot().draft, '看 !1-1!');
  assert.equal(rejected.calls.insertText.length, 1, 'the rejected rewrite is never retried');
  assert.equal(rejected.actions.toasts.length, 1);
});

test('composer: unavailable draftProjection fails closed on deleteAnno and rolls back on mid-flight loss', () => {
  // 1) Non-empty draft referencing a renumbered sibling: blocked before store mutates.
  let deleted = 0;
  const cited = composerHarness({
    draft: '看 !1-2!',
    items: [pendingQuestion('1-1', 1, 1, 10), pendingQuestion('1-2', 1, 2, 20)],
    draftProjection: () => null
  });
  cited.actions.onDeleted = () => { deleted += 1; };
  const citedVer = cited.store.version();
  assert.equal(cited.composer.deleteAnno('1-1'), false);
  assert.equal(cited.store.version(), citedVer);
  assert.equal(deleted, 0);
  assert.ok(cited.store.get('1-1'));
  assert.ok(cited.store.get('1-2'));
  assert.equal(cited.snapshot().draft, '看 !1-2!');

  // 2) Non-empty draft with unknown structure (e.g. legacy quote without offsets)
  // while a sibling would renumber: fail-closed, never mutate store.
  const opaque = composerHarness({
    draft: '含未知引用块的正文',
    items: [pendingQuestion('1-1', 1, 1, 10), pendingQuestion('1-2', 1, 2, 20)],
    draftProjection: () => null
  });
  const opaqueVer = opaque.store.version();
  assert.equal(opaque.composer.deleteAnno('1-1'), false);
  assert.equal(opaque.store.version(), opaqueVer);
  assert.ok(opaque.store.get('1-1'));
  assert.ok(opaque.store.get('1-2'));

  // 3) Single-item turn (no sibling renumber), but draft cites the deleted id itself: blocked.
  const selfCited = composerHarness({
    draft: '看 !1-1!',
    items: [pendingQuestion('1-1', 1, 1, 10)],
    draftProjection: () => null
  });
  const selfVer = selfCited.store.version();
  assert.equal(selfCited.composer.deleteAnno('1-1'), false);
  assert.equal(selfCited.store.version(), selfVer);
  assert.ok(selfCited.store.get('1-1'));

  // 4) Completely empty draft with unavailable projection: nothing at risk, delete succeeds.
  const emptyDraft = composerHarness({
    draft: '',
    items: [pendingQuestion('1-1', 1, 1, 10), pendingQuestion('1-2', 1, 2, 20)],
    draftProjection: () => null
  });
  assert.equal(emptyDraft.composer.deleteAnno('1-1'), true);
  assert.equal(emptyDraft.store.get('1-2'), null);
  assert.equal(emptyDraft.store.get('1-1').createdAt, 20);

  // 5) Projection succeeds on the pre-flight check then turns null inside
  // rewriteDraftTags: the delete fails closed before the store changes.
  let projectionCalls = 0;
  let raceDeleted = 0;
  const race = composerHarness({
    draft: '看 !1-2!',
    items: [pendingQuestion('1-1', 1, 1, 10), pendingQuestion('1-2', 1, 2, 20)],
    draftProjection: () => (++projectionCalls <= 1 ? [] : null)
  });
  race.actions.onDeleted = () => { raceDeleted += 1; };
  assert.equal(race.composer.deleteAnno('1-1'), false);
  assert.equal(raceDeleted, 0);
  assert.equal(race.store.get('1-1').createdAt, 10);
  assert.equal(race.store.get('1-2').createdAt, 20);
  assert.equal(race.snapshot().draft, '看 !1-2!');
});

test('composer: a three-record turn renumbers every draft index before deleting', () => {
  // A/B/C in one turn: deleting A moves B and C onto the freed indices, so every
  // draft index is rewritten first and the delete only lands once that write
  // succeeded. No token outlives the record it described.
  const notes = [1, 2, 3].map(c => noteRecord('N1-' + c, c, c * 10, String.fromCharCode(96 + c)));
  const h = composerHarness({draft: '看 !N1-2! 与 !N1-3!', items: notes});
  assert.equal(h.composer.deleteAnno('N1-1'), true);
  const noteIds = list => list.filter(entry => entry.type === 'note').map(entry => entry.id);
  assert.deepEqual(noteIds(h.store.list()), ['N1-1', 'N1-2']);
  assert.equal(h.store.get('N1-1').note, 'b', 'B keeps its own content under the freed index');
  assert.equal(h.store.get('N1-2').note, 'c');
  assert.deepEqual(h.calls.insertText.slice(0, 2).map(call => call.text), ['!N1-2!', '!N1-1!'],
      'both tags are rewritten, applied right-to-left');
  assert.equal(h.snapshot().draft.includes('!N1-3!'), false, 'no stale index survives the delete');
  assert.deepEqual(h.actions.toasts, []);
  // With no reference in the draft the next delete is a single store write.
  h.snapshot().draft = '看 其它内容';
  assert.equal(h.composer.deleteAnno('N1-1'), true);
  assert.deepEqual(noteIds(h.store.list()), ['N1-1']);
  assert.equal(h.store.get('N1-1').note, 'c', 'C keeps its own content under the freed index');
  assert.equal(h.snapshot().draft, '看 其它内容', 'a draft without affected references is untouched');
});

test('composer: every record delete needs a readable draft', () => {
  // A host rebind or a failed read returns no snapshot; that is not the same as
  // an empty draft, so a delete that would release an id is refused.
  const items = [noteRecord('N1-1', 1, 1, 'a'), noteRecord('N1-2', 2, 2, 'b')];
  const blind = composerHarness({draft: '看 !N1-2!', items});
  blind.host.readSnapshot = () => null;
  assert.equal(blind.composer.deleteAnno('N1-1'), false);
  assert.equal(blind.store.get('N1-1').note, 'a');
  assert.equal(blind.store.get('N1-2').note, 'b');
  assert.equal(blind.actions.toasts.length, 1, 'the refusal is visible');
  // Even a delete that renumbers nothing frees an id the store may hand to the
  // next record, so a blind delete is refused as well.
  const solo = composerHarness({draft: '没有引用', items: [noteRecord('N2-1', 1, 5, 'only')]});
  solo.host.readSnapshot = () => null;
  assert.equal(solo.composer.deleteAnno('N2-1'), false);
  assert.equal(solo.store.get('N2-1').note, 'only');
  assert.equal(solo.actions.toasts.length, 1);
  // With a readable draft the same delete proceeds.
  solo.host.readSnapshot = () => ({draft: '没有引用', draftRev: 1, phase: 'idle', occurrences: []});
  assert.equal(solo.composer.deleteAnno('N2-1'), true);
  assert.equal(solo.store.get('N2-1'), null);
});

test('composer: requote and note copy allocate under anchor.sourceTurn with fallbacks', async () => {
  // 1) Explicit anchor.sourceTurn wins over host.lastTurn().
  const sent = {
    id: '1-1', turn: 1, c: 1, type: 'question', createdAt: 1, updatedAt: 1, sentAt: 2,
    note: 'old', anchor: {sourceTurn: 1, quote: 'turn one passage'}, previousTags: []
  };
  const note = {
    id: 'N2-1', turn: 2, c: 1, type: 'note', createdAt: 3, updatedAt: 3, sentAt: null,
    note: 'note body', anchor: {sourceTurn: 2, quote: 'turn two passage'}
  };
  const h = composerHarness({draft: '!N2-1!', lastTurn: 5, items: [sent, note]});
  h.composer.register();
  const serialized = await h.host.source.codec.serialize('1-1');
  assert.match(serialized, /!1-2! “turn one passage”（历史批注：!1-1!）/);
  const requoted = h.store.get('1-2');
  assert.ok(requoted && requoted.turn === 1 && requoted.c === 2 && requoted.sentAt === null);
  assert.match(composerSource, /function requoteToSourceTurn\(id\)/);
  assert.doesNotMatch(composerSource, /requoteToCurrentTurn/);

  h.composer.scan();
  const copiedNote = h.store.get('2-1');
  assert.ok(copiedNote && copiedNote.turn === 2 && copiedNote.c === 1);
  assert.equal(h.snapshot().draft, '!2-1! note body');

  // 2) Missing anchor.sourceTurn falls back to item.turn / note.turn, then host.lastTurn(), then 1.
  const sentNoSource = {
    id: '3-1', turn: 3, c: 1, type: 'question', createdAt: 1, updatedAt: 1, sentAt: 2,
    note: '', anchor: {quote: 'no sourceTurn'}, previousTags: []
  };
  const sentZeroTurn = {
    id: '0-1', turn: 0, c: 1, type: 'question', createdAt: 1, updatedAt: 1, sentAt: 2,
    note: '', anchor: {quote: 'zero turn'}, previousTags: []
  };
  const noteNoSource = {
    id: 'N4-1', turn: 4, c: 1, type: 'note', createdAt: 1, updatedAt: 1, sentAt: null,
    note: 'from note', anchor: {quote: 'note no sourceTurn'}
  };
  const noteZeroTurn = {
    id: 'N0-1', turn: 0, c: 1, type: 'note', createdAt: 1, updatedAt: 1, sentAt: null,
    note: 'fallback turn', anchor: {quote: 'note zero turn'}
  };
  const hFallback = composerHarness({
    draft: '', lastTurn: 6,
    items: [sentNoSource, sentZeroTurn, noteNoSource, noteZeroTurn]
  });
  hFallback.composer.register();
  await hFallback.host.source.codec.serialize('3-1');
  assert.equal(hFallback.store.get('3-2').turn, 3);
  await hFallback.host.source.codec.serialize('0-1');
  assert.equal(hFallback.store.get('6-1').turn, 6);
  await hFallback.host.source.codec.serialize('N4-1');
  assert.equal(hFallback.store.get('4-1').turn, 4);
  await hFallback.host.source.codec.serialize('N0-1');
  assert.equal(hFallback.store.get('6-2').turn, 6);

  const hFloor = composerHarness({
    draft: '', lastTurn: 0,
    items: [
      {id: '0-1', turn: 0, c: 1, type: 'question', createdAt: 1, updatedAt: 1, sentAt: 2,
        note: '', anchor: {quote: 'floor q'}, previousTags: []},
      {id: 'N0-1', turn: 0, c: 1, type: 'note', createdAt: 1, updatedAt: 1, sentAt: null,
        note: 'floor n', anchor: {quote: 'floor n'}}
    ]
  });
  hFloor.composer.register();
  await hFloor.host.source.codec.serialize('0-1');
  assert.equal(hFloor.store.get('1-1').turn, 1);
  await hFloor.host.source.codec.serialize('N0-1');
  assert.equal(hFloor.store.get('1-2').turn, 1);
});

test('app: addAnnotation assigns turn from anchor.sourceTurn with lastTurn and 1 fallbacks', () => {
  const core = coreHarness();
  let lastTurn = 5;
  const hostStub = {
    lastTurn: () => lastTurn,
    assistantRows: () => [],
    query: () => null,
    queryAll: () => [],
    formulaOutline: () => null,
    subscribeFormulaOutline: () => () => {}
  };
  const appFactory = new Function(
      'localStorage', 'React', 'h', 'require', 'window', 'document', 'NodeFilter', 'hostStub',
      coreSource + '\n' + lifetimeSource + `
      var clusterPicks = new Map(), clusterMembers = new Map(), clusterOfAnno = new Map();
      function clearClusters() {}
      function createAnnotationReader() { return {hide() {}, toggle() {}, dispose() {}}; }
      function createAnnotationHost() { return hostStub; }
      function createAnnotationOverlays() {
        return {reset() {}, toast() {}, hideTip() {}, hideChooser() {}, closeEditor() {},
          hideToast() {}, positionToast() {}, openEditor() {}, cancelFormulaTip() {},
          closeOutside() {}, hasEditor() { return false; }, anchorRectOf() { return null; },
          scheduleItemTip() {}, leaveItemTip() {}, showChooser() {}};
      }
      function createChipDock() { return {start() {}, reset() {}, schedule() {}, stripTitles() {}}; }
      function createComposer() {
        return {register() {}, reset() {}, scan() {}, schedule() {}, onInput() {}, deleteAnno() {}};
      }
      function createStagingDock() { return {register() {}, refresh() {}, dispose() {}}; }
      function createBangPicker() { return {attach() {}, close() {}, refresh() {}, dispose() {}}; }
      function createOutlineRail() { return {start() {}, resetSession() {}, bindSession() {}, refresh() {}, sync() {}, dispose() {}}; }
      function createSessionFlow() { return {start() {}, detectSent() {}, isDetecting() { return false; }}; }
      function teardownAllUserRich() {}
      ` + appSource.replace(
          'return {start: start, dispose: dispose};',
          'return {start: start, dispose: dispose, store: store, addAnnotation: addAnnotation};') +
      '\nreturn {createApp};');
  const app = appFactory(
      core.localStorage, {}, () => null, () => ({}), {}, {body: {}},
      {SHOW_ELEMENT: 1, SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3},
      hostStub).createApp({});
  app.store.load('s-add');

  const qFromSource = app.addAnnotation({sourceTurn: 2, quote: 'q2'}, '', [], 'question');
  assert.equal(qFromSource.id, '2-1');
  assert.equal(qFromSource.turn, 2);

  const nFromSource = app.addAnnotation({sourceTurn: 2, quote: 'n2'}, 'memo', [], 'note');
  assert.equal(nFromSource.id, 'N2-1');
  assert.equal(nFromSource.turn, 2);

  const qFromLastTurn = app.addAnnotation({quote: 'no sourceTurn'}, '', [], 'question');
  assert.equal(qFromLastTurn.id, '5-1');
  assert.equal(qFromLastTurn.turn, 5);

  lastTurn = 0;
  const qFromFloor = app.addAnnotation({sourceTurn: 0, quote: 'floor'}, '', [], 'question');
  assert.equal(qFromFloor.id, '1-1');
  assert.equal(qFromFloor.turn, 1);
  const nFromFloor = app.addAnnotation({quote: 'floor note'}, 'x', [], 'note');
  assert.equal(nFromFloor.id, 'N1-1');
  assert.equal(nFromFloor.turn, 1);
});

test('composer: a draft token inside a quote atom is not a renumber target', () => {
  // The same token text also appears inside a non-annotate atomic unit: the
  // rewrite skips it, so the affected check must skip it too and let the
  // record delete go through without touching the quote block.
  const h = composerHarness({
    draft: '引用 !2-1! 原文',
    items: [pendingQuestion('2-1', 2, 1, 10)],
    occurrences: [{source: 'quote', ref: 'q1', offset: 3, length: 5}]
  });
  assert.equal(h.composer.deleteAnno('2-1'), true);
  assert.equal(h.store.get('2-1'), null);
  assert.equal(h.snapshot().draft, '引用 !2-1! 原文');
  assert.equal(h.snapshot().occurrences.length, 1);
  assert.equal(h.calls.insertText.length, 0);
  assert.deepEqual(h.actions.toasts, []);
});

test('composer: a mid-way draft rename failure restores already-rewritten tags', () => {
  // Edits are applied right-to-left: the first insert succeeds (`!2-3!` -> `!2-2!`),
  // the second (`!2-2!` -> `!2-1!`) is rejected. The successful rename must be
  // undone before the refusal, otherwise the draft keeps stale ids; the store is
  // never touched because the rewrite never reported success.
  const h = composerHarness({
    draft: '引用 !2-2! 与 !2-3! 的答复',
    items: [
      pendingQuestion('2-1', 2, 1, 10),
      pendingQuestion('2-2', 2, 2, 20),
      pendingQuestion('2-3', 2, 3, 30)
    ],
    rejectInsertAt: 2
  });
  const version = h.store.version();
  assert.equal(h.composer.deleteAnno('2-1'), false);
  assert.equal(h.store.version(), version);
  assert.equal(h.snapshot().draft, '引用 !2-2! 与 !2-3! 的答复');
  assert.equal(h.snapshot().draft.includes('!2-1!'), false);
  assert.ok(h.store.get('2-1'));
  assert.ok(h.store.get('2-2'));
  assert.ok(h.store.get('2-3'));
  assert.equal(h.actions.toasts.length, 1);
});

test('composer: a refused store write restores the rewritten draft ids', () => {
  // The draft is rewritten before the record is removed, so a refused write
  // (quota, privacy mode, a throwing stub) must put the old ids back through
  // the inverse map. Memory and disk keep every record; the draft ends where it
  // started.
  let deleted = 0;
  const h = composerHarness({
    draft: '看 !1-2! 与 !1-3!',
    items: [
      pendingQuestion('1-1', 1, 1, 10),
      pendingQuestion('1-2', 1, 2, 20),
      pendingQuestion('1-3', 1, 3, 30)
    ]
  });
  h.actions.onDeleted = () => { deleted += 1; };
  h.store.remove = () => false;
  assert.equal(h.composer.deleteAnno('1-1'), false);
  assert.equal(deleted, 0, 'a refused delete must not report onDeleted');
  assert.equal(h.snapshot().draft, '看 !1-2! 与 !1-3!', 'the draft is restored through the inverse map');
  assert.equal(h.store.get('1-1').createdAt, 10);
  assert.equal(h.store.get('1-2').createdAt, 20);
  assert.equal(h.store.get('1-3').createdAt, 30);
  assert.deepEqual(h.calls.insertText.map(call => call.text),
      ['!1-2!', '!1-1!', '!1-3!', '!1-2!'],
      'the forward rewrite is followed by the inverse rewrite');
  assert.deepEqual(h.actions.toasts, []);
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
  assert.deepEqual(h.actions.toasts, []);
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
  assert.deepEqual(h.actions.toasts, []);
});

test('composer: clicking chip × on the sole pending occurrence keeps the question record intact', () => {
  let deletedCallbacks = 0;
  const scheduledDocks = [];
  const h = composerHarness({
    draft: '请问 !2-1! 为什么',
    items: [pendingQuestion('2-1', 2, 1, 10)],
    occurrences: [
      {source: 'annotate', ref: '2-1', occurrenceId: 'o1', offset: 3, length: 5}
    ]
  });
  h.actions.onDeleted = () => { deletedCallbacks += 1; };
  h.actions.scheduleChipDock = delay => { scheduledDocks.push(delay); };
  assert.equal(h.composer.deleteAnno('2-1', null, {occurrenceId: 'o1'}), true);
  assert.equal(h.snapshot().draft, '请问 为什么');
  assert.equal(h.snapshot().occurrences.length, 0);
  assert.ok(h.store.get('2-1'), 'pending question record must stay in store');
  assert.equal(deletedCallbacks, 1);
  assert.deepEqual(scheduledDocks, [40]);
  assert.deepEqual(h.actions.toasts, []);

  // Direct deletion without an occurrence (e.g. double-click / sidebar / staging) still removes the record.
  assert.equal(h.composer.deleteAnno('2-1'), true);
  assert.equal(h.store.get('2-1'), null);
  assert.deepEqual(h.actions.toasts, []);
});

test('composer: clicking chip × on a note occurrence keeps the note record intact', () => {
  const h = composerHarness({
    draft: '参考 !N1-1! 说明',
    items: [{
      id: 'N1-1', turn: 1, c: 1, type: 'note', createdAt: 5, updatedAt: 5, sentAt: null,
      note: '私有笔记', anchor: {quote: '原文'}
    }],
    occurrences: [
      {source: 'annotate', ref: 'N1-1', occurrenceId: 'n1', offset: 3, length: 6}
    ]
  });
  assert.equal(h.composer.deleteAnno('N1-1', null, {occurrenceId: 'n1'}), true);
  assert.equal(h.snapshot().draft, '参考 说明');
  assert.ok(h.store.get('N1-1'), 'note record must stay in store');
  assert.deepEqual(h.actions.toasts, []);
});

test('composer: deleting a stale or sent reference without occurrence stays silent', () => {
  const stale = composerHarness({draft: '旧 !9-9! 引用', items: []});
  assert.equal(stale.composer.deleteAnno('9-9'), true);
  assert.equal(stale.snapshot().draft, '旧 引用');
  assert.deepEqual(stale.actions.toasts, []);

  const sent = composerHarness({
    draft: '已发送 !2-1! 引用',
    items: [sentQuestion('2-1', 2, 1, 10)]
  });
  assert.equal(sent.composer.deleteAnno('2-1'), true);
  assert.equal(sent.snapshot().draft, '已发送 引用');
  assert.ok(sent.store.get('2-1'));
  assert.deepEqual(sent.actions.toasts, []);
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
    onBackfill() {}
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
// Phase 2 receipts: loose-row fallback and the renumber grace window
// ---------------------------------------------------------------------------
function receiptSessionHarness(options = {}) {
  const core = coreHarness();
  const intervals = [];
  let currentTurn = options.lastTurn == null ? 1 : options.lastTurn;
  let currentSid = options.sessionId || 's1';
  let snapshot = options.snapshot || null;
  let pendingSubmissionTexts = options.pendingSubmissionTexts || (() => []);
  const state = {backfills: 0, laterDelays: []};
  const host = {
    currentSessionId: () => currentSid,
    currentSessionRoot: () => null,
    sessionService: () => options.service || null,
    lastTurn: () => currentTurn,
    subscribeInput: () => {},
    parentSessionOf: sid => (options.parentSessionOf ? options.parentSessionOf(sid) : ''),
    query: () => null,
    queryAll: () => [],
    chatSnapshot: () => (typeof snapshot === 'function' ? snapshot() : snapshot),
    pendingSubmissionTexts: () => pendingSubmissionTexts(),
    shellOf: () => null,
    readSnapshot: () => null,
    isComposerTarget: () => false,
    inSession: () => false
  };
  const lifetime = {
    add: fn => fn,
    observe() {},
    interval(fn) { intervals.push(fn); return () => {}; },
    later(_fn, delay) { state.laterDelays.push(delay); },
    cancel() {},
    has: () => false,
    resetSession() {}
  };
  const actions = {
    resetSessionUI() {},
    decorateAll() {},
    decorateUserRows() {},
    maintainAssistantRows() {},
    scheduleDecorate() {},
    positionToast() {},
    scheduleChipDock() {},
    scheduleChipScan() {},
    onBackfill() { state.backfills += 1; }
  };
  const api = new Function('localStorage', 'document',
      coreSource + '\n' + composerSource + '\n' + sessionSource +
      '\nreturn {createSessionFlow, createStore};')(core.localStorage, {body: null});
  const store = api.createStore();
  store.load(currentSid);
  (options.items || []).forEach(item => store.add(item));
  const flow = api.createSessionFlow(
      host, lifetime, store, {sessionId: null, disposed: false}, actions);
  return {
    flow, store, state, localStorage: core.localStorage,
    start() { flow.start(); return this; },
    tick() { intervals.forEach(fn => fn()); },
    setLastTurn(turn) { currentTurn = turn; },
    setSessionId(sid) { currentSid = sid; },
    setPendingSubmissionTexts(fn) { pendingSubmissionTexts = fn; }
  };
}

test('receipts: a whitespace-normalized sent row is detected through the loose fallback', () => {
  const item = Object.assign(pendingQuestion('2-1', 2, 1, 10), {
    anchor: {quote: '第一行\n第二行'}
  });
  // The host normalizes the quote's newline into a space before the durable
  // user node is published, so the byte-exact row never appears.
  const sent = '!2-1!\n\n第一行 第二行\n\n这是评论';
  const snapshot = {
    order: ['u1'],
    nodes: new Map([['u1', {kind: 'user', data: {content: [{type: 'text', text: sent}]}}]])
  };
  const h = receiptSessionHarness({
    lastTurn: 2,
    items: [item],
    snapshot,
    pendingSubmissionTexts: () => ['local echo']
  });
  h.start();
  const marked = h.store.get('2-1');
  assert.ok(marked && marked.sentAt != null, 'the loose row still counts as a send receipt');
  assert.equal(marked.note, '这是评论', 'the typed comment is backfilled from the loose row');
  assert.equal(h.state.backfills, 1);
});

test('receipts: a refused write keeps the same receipt retryable until it lands', () => {
  // A local echo is already a send receipt, but only the durable user node can
  // name its turn. The first attempt meets refused storage; the retry must land
  // the turn and the comment from the same node, with no remount.
  const sent = '!2-1! “quote 2-1”\n\n这是评论';
  let snapshot = null;
  let echoes = ['!2-1! “quote 2-1”\n\n先看这个'];
  const h = receiptSessionHarness({
    lastTurn: 4,
    items: [pendingQuestion('2-1', 2, 1, 10)],
    snapshot: () => snapshot,
    pendingSubmissionTexts: () => echoes
  });
  const storage = h.localStorage;
  const original = storage.setItem;
  h.start();
  const echoed = h.store.get('2-1');
  assert.ok(echoed.sentAt != null, 'the echo is the first receipt');
  assert.equal(echoed.sentTurn, undefined);
  storage.setItem = () => { throw new Error('QuotaExceededError'); };
  try {
    echoes = [];
    snapshot = {
      order: ['u6'],
      nodes: new Map([['u6', {
        kind: 'user',
        location: {turn: 6},
        data: {content: [{type: 'text', text: sent}]}
      }]])
    };
    h.tick();
    const refused = h.store.get('2-1');
    assert.equal(refused.sentTurn, undefined, 'a refused write records no turn');
    assert.equal(refused.note, '先看这个', 'and no comment is overwritten');
  } finally {
    storage.setItem = original;
  }
  // Same receipt, no new DOM: the retained job retries and now persists.
  h.tick();
  const recovered = h.store.get('2-1');
  assert.equal(recovered.sentTurn, 6, 'the same receipt lands its turn after recovery');
  assert.equal(recovered.note, '这是评论', 'and its comment');
  const stored = JSON.parse(storage.getItem('dsh-annotate/v1/s1'));
  const persisted = stored.items.find(entry => entry.id === '2-1');
  assert.equal(persisted.sentTurn, 6, 'the retry is persisted, not only in memory');
  assert.equal(persisted.note, '这是评论');
});

test('session flow: bindSession and new replies never renumber pending questions across turns', () => {
  const h = receiptSessionHarness({
    lastTurn: 3,
    items: [
      Object.assign(pendingQuestion('1-1', 1, 1, 10), {anchor: {sourceTurn: 1, quote: 'q1'}}),
      Object.assign(pendingQuestion('2-1', 2, 1, 20), {anchor: {sourceTurn: 2, quote: 'q2'}})
    ]
  });
  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  try {
    h.start();
    assert.deepEqual(h.store.pending().map(item => [item.id, item.turn]), [['1-1', 1], ['2-1', 2]]);
    h.setLastTurn(4);
    h.tick();
    clock += 5000;
    h.tick();
    h.setLastTurn(6);
    clock += 5000;
    h.tick();
    assert.deepEqual(h.store.pending().map(item => [item.id, item.turn]), [['1-1', 1], ['2-1', 2]]);
    assert.ok(h.state.laterDelays.includes(400) && h.state.laterDelays.includes(1200),
        'new turns still schedule follow-up user-row decoration');
  } finally {
    Date.now = realNow;
  }
});

test('fork inheritance: keeps sent/pending questions and notes for turns 1..cut and rebuilds counters', () => {
  const h = receiptSessionHarness({sessionId: 'child-1', lastTurn: 2});
  const parentItems = [
    {id: '1-1', turn: 1, c: 1, type: 'question', createdAt: 1, updatedAt: 1, sentAt: 10,
      note: 's1', anchor: {sourceTurn: 1, quote: 'p1 sent'}},
    {id: '1-2', turn: 1, c: 2, type: 'question', createdAt: 2, updatedAt: 2, sentAt: null,
      note: '', anchor: {sourceTurn: 1, quote: 'p1 pending'}},
    {id: 'N1-1', turn: 1, c: 1, type: 'note', createdAt: 3, updatedAt: 3, sentAt: null,
      note: 'n1', anchor: {sourceTurn: 1, quote: 'p1 note'}},
    // Turn 2 has a gap (2-1 deleted after send, 2-2 pending, 2-3 sent) to check counter max.
    {id: '2-2', turn: 2, c: 2, type: 'question', createdAt: 4, updatedAt: 4, sentAt: null,
      note: '', anchor: {sourceTurn: 2, quote: 'p2 pending'}},
    {id: '2-3', turn: 2, c: 3, type: 'question', createdAt: 5, updatedAt: 5, sentAt: 20,
      note: 's2', anchor: {sourceTurn: 2, quote: 'p2 sent'}},
    {id: 'N2-2', turn: 2, c: 2, type: 'note', createdAt: 6, updatedAt: 6, sentAt: null,
      note: 'n2', anchor: {sourceTurn: 2, quote: 'p2 note'}},
    // Turn 3 (> cut) must be excluded entirely.
    {id: '3-1', turn: 3, c: 1, type: 'question', createdAt: 7, updatedAt: 7, sentAt: 30,
      note: 's3', anchor: {sourceTurn: 3, quote: 'p3 sent'}},
    {id: '3-2', turn: 3, c: 2, type: 'question', createdAt: 8, updatedAt: 8, sentAt: null,
      note: '', anchor: {sourceTurn: 3, quote: 'p3 pending'}},
    {id: 'N3-1', turn: 3, c: 1, type: 'note', createdAt: 9, updatedAt: 9, sentAt: null,
      note: 'n3', anchor: {sourceTurn: 3, quote: 'p3 note'}}
  ];
  h.localStorage.setItem('dsh-annotate/v1/parent-1', JSON.stringify({
    version: 2, items: parentItems, counters: {Q1: 2, N1: 1, Q2: 3, N2: 2, Q3: 2, N3: 1}
  }));
  h.localStorage.setItem('dsh-annotate/v1/fork-cuts', JSON.stringify({
    'child-1': {parentId: 'parent-1', cutTurn: 2, at: 100}
  }));
  h.start();

  assert.deepEqual(
      h.store.list().map(item => item.id),
      ['1-1', '1-2', 'N1-1', '2-2', '2-3', 'N2-2']);
  assert.deepEqual(
      h.store.pending().map(item => item.id),
      ['1-2', '2-2']);
  const persisted = JSON.parse(h.localStorage.getItem('dsh-annotate/v1/child-1'));
  assert.deepEqual(persisted.counters, {Q1: 2, N1: 1, Q2: 3, N2: 2});
  assert.deepEqual(h.store.nextTag(2, 'question'), {turn: 2, c: 4, id: '2-4'});
  assert.deepEqual(h.store.nextTag(3, 'question'), {turn: 3, c: 1, id: '3-1'});
});

test('fork inheritance: a question sent after the cut is excluded even when it annotates an earlier turn', () => {
  // Turn 7 body carries four records. Three of them existed at the end of turn
  // 7; the fourth is a question on the same body that was only sent in turn 8,
  // so it belongs to the parent's later history and must stay out of the child.
  const h = receiptSessionHarness({sessionId: 'child-1', lastTurn: 10});
  const parentItems = [
    {id: 'N7-1', turn: 7, c: 1, type: 'note', createdAt: 1, updatedAt: 1, sentAt: null,
      note: 'n7', anchor: {sourceTurn: 7, quote: 'p7 note'}},
    {id: '7-1', turn: 7, c: 1, type: 'question', createdAt: 2, updatedAt: 2, sentAt: 10,
      sentTurn: 7, note: 's7', anchor: {sourceTurn: 7, quote: 'p7 sent'}},
    {id: '7-2', turn: 7, c: 2, type: 'question', createdAt: 3, updatedAt: 3, sentAt: null,
      note: '', anchor: {sourceTurn: 7, quote: 'p7 pending'}},
    {id: '7-3', turn: 7, c: 3, type: 'question', createdAt: 4, updatedAt: 4, sentAt: 11,
      sentTurn: 8, note: 's8', anchor: {sourceTurn: 7, quote: 'p7 sent in turn 8'}}
  ];
  h.localStorage.setItem('dsh-annotate/v1/parent-1', JSON.stringify({
    version: 2, items: parentItems, counters: {N7: 1, Q7: 3}
  }));
  h.localStorage.setItem('dsh-annotate/v1/fork-cuts', JSON.stringify({
    'child-1': {parentId: 'parent-1', cutTurn: 7, at: 100}
  }));
  h.start();

  assert.deepEqual(h.store.list().map(item => item.id), ['N7-1', '7-1', '7-2']);
  assert.deepEqual(h.store.pending().map(item => item.id), ['7-2']);
  assert.equal(h.store.get('7-3'), null, 'the post-cut send must not be inherited');
  // Counters only see what was actually inherited, so the next ids stay
  // consecutive instead of leaving a hole for the excluded record.
  const persisted = JSON.parse(h.localStorage.getItem('dsh-annotate/v1/child-1'));
  assert.deepEqual(persisted.counters, {N7: 1, Q7: 2});
  assert.deepEqual(h.store.nextTag(7, 'question'), {turn: 7, c: 3, id: '7-3'});
  assert.deepEqual(h.store.nextTag(7, 'note'), {turn: 7, c: 2, id: 'N7-2'});
});

test('fork inheritance: legacy sent questions fall back to the parent user-message evidence', () => {
  // Records written before `sentTurn` existed carry only `sentAt`, so the fork
  // rule reads the per-id earliest send turn captured from the parent snapshot.
  const h = receiptSessionHarness({sessionId: 'child-1', lastTurn: 10});
  const parentItems = [
    {id: '1-1', turn: 1, c: 1, type: 'question', createdAt: 1, updatedAt: 1, sentAt: 10,
      note: 's1', anchor: {sourceTurn: 1, quote: 'p1 sent'}},
    {id: '7-1', turn: 7, c: 1, type: 'question', createdAt: 2, updatedAt: 2, sentAt: 11,
      note: 's7', anchor: {sourceTurn: 7, quote: 'p7 sent at cut'}},
    {id: '7-4', turn: 7, c: 4, type: 'question', createdAt: 3, updatedAt: 3, sentAt: 12,
      note: 's8', anchor: {sourceTurn: 7, quote: 'p7 sent after cut'}},
    {id: 'N7-1', turn: 7, c: 1, type: 'note', createdAt: 4, updatedAt: 4, sentAt: null,
      note: 'n7', anchor: {sourceTurn: 7, quote: 'p7 note'}}
  ];
  h.localStorage.setItem('dsh-annotate/v1/parent-1', JSON.stringify({
    version: 2, items: parentItems, counters: {Q1: 1, Q7: 4, N7: 1}
  }));
  h.localStorage.setItem('dsh-annotate/v1/fork-cuts', JSON.stringify({
    'child-1': {
      parentId: 'parent-1', cutTurn: 7, at: 100, sentCovered: true,
      sentTurns: {'1-1': 1, '7-1': 7, '7-4': 8}
    }
  }));
  h.start();

  assert.deepEqual(h.store.list().map(item => item.id), ['1-1', '7-1', 'N7-1']);
  assert.equal(h.store.get('7-4'), null, 'a send after the cut is not inherited');
});

test('fork inheritance: a cut without send evidence keeps the legacy turn rule', () => {
  // An empty snapshot proves nothing about when a legacy record was sent, so the
  // pre-existing `turn <= cut` behavior is preserved instead of dropping records.
  const h = receiptSessionHarness({sessionId: 'child-1', lastTurn: 3});
  h.localStorage.setItem('dsh-annotate/v1/parent-1', JSON.stringify({
    version: 2,
    items: [
      {id: '2-1', turn: 2, c: 1, type: 'question', createdAt: 1, updatedAt: 1, sentAt: 10,
        note: 's2', anchor: {sourceTurn: 2, quote: 'p2 sent'}}
    ],
    counters: {Q2: 1}
  }));
  h.localStorage.setItem('dsh-annotate/v1/fork-cuts', JSON.stringify({
    'child-1': {parentId: 'parent-1', cutTurn: 3, at: 100}
  }));
  h.start();

  assert.deepEqual(h.store.list().map(item => item.id), ['2-1']);
});

function forkService() {
  const service = {
    calls: 0,
    fork(options) {
      service.calls += 1;
      if (options && typeof options.onCreated === 'function') options.onCreated('child-1');
      return {id: 'child-1'};
    }
  };
  return service;
}

// One chat target snapshot shaped like the installed host publishes it: user
// nodes in `order`, a `nodes` map, and the per-turn timeline whose `end.seq` is
// the inclusive fork boundary the host UI hands to `sessions.fork` as `atSeq`.
function chatSnapshotOf(turns) {
  const order = [], nodes = new Map(), turnOrder = [], turnsById = new Map();
  turns.forEach((entry, index) => {
    const key = 'u' + (index + 1);
    const turn = {turn: entry.turn, start: {seq: entry.end - 8}, end: {seq: entry.end},
      status: 'closed'};
    order.push(key);
    turnOrder.push(entry.turn);
    nodes.set(key, {
      kind: 'user', anchorSeq: entry.end, location: {kind: 'turn', turn},
      data: {content: [{type: 'text', text: entry.text}]}
    });
    turnsById.set(entry.turn, turn);
  });
  return {order, nodes, timeline: {turnOrder, turns: turnsById}};
}

const noteItem = (id, turn, c, createdAt) => ({
  id, turn, c, type: 'note', createdAt, updatedAt: createdAt, sentAt: null,
  note: 'n' + turn, anchor: {sourceTurn: turn, quote: 'note quote ' + id}
});

test('fork hook: records the parent user-message send evidence together with the cut', () => {
  const service = forkService();
  const live = chatSnapshotOf([
    {turn: 1, end: 10, text: '!1-1! “quote 1-1”\n\n第一轮就问过了'},
    {turn: 8, end: 80, text: '!7-4! “quote 7-4”\n\n第八轮补充'}
  ]);
  // The parent records predate `sentTurn` and the snapshot is read at fork time.
  let snapshot = null;
  const h = receiptSessionHarness({
    sessionId: 'parent-1', lastTurn: 10, service, snapshot: () => snapshot,
    items: [sentQuestion('1-1', 1, 1, 10), sentQuestion('7-4', 7, 4, 20)]
  });
  h.start();
  snapshot = live;
  service.fork({sessionId: 'parent-1', onCreated() {}});

  const cuts = JSON.parse(h.localStorage.getItem('dsh-annotate/v1/fork-cuts'));
  assert.equal(service.calls, 1);
  assert.equal(cuts['child-1'].parentId, 'parent-1');
  assert.equal(cuts['child-1'].cutTurn, 10);
  assert.equal(cuts['child-1'].sentCovered, true);
  assert.deepEqual(cuts['child-1'].sentTurns, {'1-1': 1, '7-4': 8});

  // Without a chat snapshot there is no evidence to record, and the cut keeps
  // exactly its previous shape.
  const bareService = forkService();
  const bare = receiptSessionHarness({
    sessionId: 'parent-2', lastTurn: 4, service: bareService,
    items: [sentQuestion('1-1', 1, 1, 10)]
  });
  bare.start();
  bareService.fork({sessionId: 'parent-2', onCreated() {}});
  const bareCuts = JSON.parse(bare.localStorage.getItem('dsh-annotate/v1/fork-cuts'));
  assert.equal(bareService.calls, 1);
  assert.equal(bareCuts['child-1'].cutTurn, 4);
  assert.equal('sentCovered' in bareCuts['child-1'], false);
  assert.equal('sentTurns' in bareCuts['child-1'], false);
});

test('fork inheritance: an atSeq cut only inherits the turns complete at that boundary', () => {
  // The parent has two turns. `1-1` annotates turn 1 but was sent in turn 2, so
  // forking at turn 1's closing event (seq 10) must leave it behind even though
  // the parent transcript still renders turn 2.
  const service = forkService();
  const snapshot = chatSnapshotOf([
    {turn: 1, end: 10, text: '第一轮提问'},
    {turn: 2, end: 20, text: '!1-1! “quote 1-1”\n\n为什么'}
  ]);
  const h = receiptSessionHarness({
    sessionId: 'parent-1', lastTurn: 2, service, snapshot,
    items: [
      noteItem('N1-1', 1, 1, 1),
      Object.assign(sentQuestion('1-1', 1, 1, 2), {
        sentTurn: 2, anchor: {sourceTurn: 1, quote: 'quote 1-1'}
      }),
      Object.assign(pendingQuestion('1-2', 1, 2, 3), {
        anchor: {sourceTurn: 1, quote: 'quote 1-2'}
      })
    ]
  });
  h.start();
  service.fork({sessionId: 'parent-1', atSeq: 10, increaseTitle: true});

  const cuts = JSON.parse(h.localStorage.getItem('dsh-annotate/v1/fork-cuts'));
  assert.equal(cuts['child-1'].cutTurn, 1, 'the cut is the boundary turn, not the parent last turn');

  // Bind the child: one inherited turn is rendered and inheritance runs.
  h.setSessionId('child-1');
  h.setLastTurn(1);
  h.tick();

  assert.deepEqual(
      h.store.list().map(item => item.id).sort(),
      ['1-2', 'N1-1'],
      'the send after the cut stays out while the note and the unsent question inherit');
});

test('fork hook: a legacy send is located by its reference row, not by a bare mention', () => {
  // `1-1` is a legacy record (`sentAt`, no `sentTurn`) whose id is also mentioned
  // in turn 1's prose; its actual row was only sent in turn 2. A bare mention
  // must not pass for the send row, so forking at turn 1's close leaves it out.
  const service = forkService();
  let live = null;
  const snapshot = chatSnapshotOf([
    {turn: 1, end: 10, text: '!1-3! “quote 1-3”\n\n第 1 轮正文里还提到 !1-1! 这个编号'},
    {turn: 2, end: 20, text: '!1-1! “quote 1-1”\n\n为什么'}
  ]);
  const h = receiptSessionHarness({
    sessionId: 'parent-1', lastTurn: 2, service, snapshot: () => live,
    items: [
      Object.assign(sentQuestion('1-1', 1, 1, 1), {anchor: {sourceTurn: 1, quote: 'quote 1-1'}}),
      Object.assign(sentQuestion('1-3', 1, 3, 2), {anchor: {sourceTurn: 1, quote: 'quote 1-3'}})
    ]
  });
  h.start();
  // The snapshot is only readable now; the legacy records still carry no turn.
  live = snapshot;
  service.fork({sessionId: 'parent-1', atSeq: 10});

  const cuts = JSON.parse(h.localStorage.getItem('dsh-annotate/v1/fork-cuts'));
  assert.equal(cuts['child-1'].cutTurn, 1);
  assert.deepEqual(cuts['child-1'].sentTurns, {'1-1': 2, '1-3': 1});

  h.setSessionId('child-1');
  h.setLastTurn(1);
  h.tick();
  assert.deepEqual(h.store.list().map(item => item.id), ['1-3'],
      'the turn-2 send stays out, the turn-1 send inherits');
});

test('fork hook: an unresolvable atSeq leaves the cut to the child rows', () => {
  // A boundary the snapshot cannot map to a turn must not silently become the
  // parent's last rendered turn.
  const service = forkService();
  const h = receiptSessionHarness({
    sessionId: 'parent-1', lastTurn: 2, service,
    items: [noteItem('N1-1', 1, 1, 1), noteItem('N2-1', 2, 1, 2)]
  });
  h.start();
  service.fork({sessionId: 'parent-1', atSeq: 999});

  let cuts = JSON.parse(h.localStorage.getItem('dsh-annotate/v1/fork-cuts'));
  assert.equal(cuts['child-1'].cutTurn, null, 'no guessed cut is recorded');

  h.setSessionId('child-1');
  h.setLastTurn(1);
  h.tick();
  cuts = JSON.parse(h.localStorage.getItem('dsh-annotate/v1/fork-cuts'));
  assert.deepEqual(h.store.list().map(item => item.id), ['N1-1']);
  assert.equal(cuts['child-1'].cutTurn, 1, 'the child rows supply the real cut');
});

test('fork inheritance: a recorded cut deeper than the child rows converges down', () => {
  // A stale record (older host, or a build that could not read the fork field)
  // names two turns while the child only rendered one.
  const h = receiptSessionHarness({sessionId: 'child-1', lastTurn: 1});
  h.localStorage.setItem('dsh-annotate/v1/parent-1', JSON.stringify({
    version: 2,
    items: [noteItem('N1-1', 1, 1, 1), noteItem('N2-1', 2, 1, 2)],
    counters: {N1: 1, N2: 1}
  }));
  h.localStorage.setItem('dsh-annotate/v1/fork-cuts', JSON.stringify({
    'child-1': {parentId: 'parent-1', cutTurn: 2, at: 100}
  }));
  h.start();

  assert.deepEqual(h.store.list().map(item => item.id), ['N1-1']);
});

test('receipts: a durable row without a turn keeps the job until the turn arrives', () => {
  // The durable node is published before its turn coordinate is readable. If the
  // job were dropped then, the send turn would only ever be recoverable by a
  // later gap sweep, never by the receipt that matched the row.
  let snapshot = chatSnapshotOf([{turn: 0, end: 50, text: '!2-1! “quote 2-1”\n\n先看这个'}]);
  const h = receiptSessionHarness({
    lastTurn: 1,
    items: [pendingQuestion('2-1', 2, 1, 10)],
    snapshot: () => snapshot
  });
  h.start();

  const marked = h.store.get('2-1');
  assert.ok(marked.sentAt != null, 'the row is a send receipt even without a turn');
  assert.equal(marked.sentTurn, undefined, 'a row with no turn cannot name one');
  // 250ms is the settle-sync pass; the only longer delay is a backfill retry,
  // which a dropped job would no longer schedule.
  assert.ok(h.state.laterDelays.some(delay => delay > 250 && delay <= 600),
      'the turn-less receipt keeps its backfill job and retry');

  // The same row now publishes its turn; the retained job fills the field.
  snapshot = chatSnapshotOf([{turn: 2, end: 50, text: '!2-1! “quote 2-1”\n\n先看这个'}]);
  h.tick();
  assert.equal(h.store.get('2-1').sentTurn, 2);
});

test('receipts: re-entering a session fills a missing sentTurn from the durable row', () => {
  // A question proven only by a local echo keeps `sentAt` without `sentTurn`, and
  // its backfill job is gone after a session switch.
  let snapshot = null;
  let echoes = ['!2-1! “quote 2-1”\n\n先看这个'];
  const h = receiptSessionHarness({
    sessionId: 'parent-1',
    lastTurn: 2,
    items: [pendingQuestion('2-1', 2, 1, 10)],
    snapshot: () => snapshot,
    pendingSubmissionTexts: () => echoes
  });
  h.start();
  assert.ok(h.store.get('2-1').sentAt != null);
  assert.equal(h.store.get('2-1').sentTurn, undefined);

  // Leave the session and come back; only then does the durable row publish.
  echoes = [];
  h.setSessionId('other');
  h.tick();
  snapshot = chatSnapshotOf([{turn: 2, end: 50, text: '!2-1! “quote 2-1”\n\n先看这个'}]);
  h.setSessionId('parent-1');
  h.tick();

  assert.equal(h.store.get('2-1').sentTurn, 2);
});

test('receipts: the durable user turn is recorded as the question sentTurn', () => {
  const snapshot = {
    order: ['u5'],
    nodes: new Map([['u5', {
      kind: 'user',
      location: {turn: 5},
      data: {content: [{type: 'text', text: '!2-1! “quote 2-1”\n\n为什么'}]}
    }]])
  };
  const h = receiptSessionHarness({
    lastTurn: 5,
    items: [pendingQuestion('2-1', 2, 1, 10)],
    snapshot
  });
  h.start();

  const marked = h.store.get('2-1');
  assert.ok(marked.sentAt != null);
  assert.equal(marked.sentTurn, 5);
  assert.equal(marked.note, '为什么');
});

test('receipts: a local echo marks the send and the durable node supplies sentTurn later', () => {
  let snapshot = null;
  let echoes = ['!2-1! “quote 2-1”\n\n先看这个'];
  const h = receiptSessionHarness({
    lastTurn: 4,
    items: [pendingQuestion('2-1', 2, 1, 10)],
    snapshot: () => snapshot,
    pendingSubmissionTexts: () => echoes
  });
  h.start();

  const echo = h.store.get('2-1');
  assert.ok(echo.sentAt != null, 'an echo is already an authoritative send receipt');
  assert.equal(echo.sentTurn, undefined, 'an echo cannot name the user turn');

  // The durable node lands in turn 5; the retained backfill job fills the field.
  echoes = [];
  snapshot = {
    order: ['u5'],
    nodes: new Map([['u5', {
      kind: 'user',
      location: {turn: 5},
      data: {content: [{type: 'text', text: '!2-1! “quote 2-1”\n\n先看这个'}]}
    }]])
  };
  h.tick();
  assert.equal(h.store.get('2-1').sentTurn, 5);
});

test('staging: displays all pending questions across multiple source turns sorted by creation', () => {
  const stagingSource = source('app-staging');
  const h = (tag, props, ...nodes) => ({tag, props, children: nodes.flat().filter(Boolean)});
  let component = null;
  const React = {
    useEffect() {},
    useState(initial) { return [initial, () => {}]; }
  };
  const items = [
    {id: '3-1', turn: 3, c: 1, type: 'question', createdAt: 30, sentAt: null, anchor: {sourceTurn: 3, quote: 'q3'}},
    {id: '1-2', turn: 1, c: 2, type: 'question', createdAt: 10, sentAt: null, anchor: {sourceTurn: 1, quote: 'q1'}},
    {id: '4-1', turn: 4, c: 1, type: 'question', createdAt: 20, sentAt: null, anchor: {sourceTurn: 4, quote: 'q4'}}
  ];
  const snapshot = {draft: '!4-1!', draftRev: 1, phase: 'idle'};
  const api = new Function('React', 'h',
      coreSource + '\n' + composerSource + '\n' + stagingSource +
      '\nreturn {createStagingDock};')(React, h);
  const dock = api.createStagingDock({
    registerInputDock(_opts, render) { component = render; },
    currentSessionId: () => 's1',
    lastTurn: () => 4,
    shellOf: () => ({}),
    readSnapshot: () => snapshot,
    draftProjection: () => [],
    insertText: () => true
  }, {add: fn => fn}, {
    sessionId: () => 's1',
    pending: () => items,
    get: id => items.find(item => item.id === id) || null,
    subscribe: () => () => {}
  }, {deleteAnno() {}}, {});
  assert.equal(dock.register(), true);
  const tree = component({session: {sessionId: 's1'}});
  const capsules = tree.children;
  assert.deepEqual(capsules.map(c => c.props.key), ['1-2', '4-1', '3-1']);
  assert.match(capsules[0].props.className, /\bis-pending\b/);
  assert.match(capsules[1].props.className, /\bis-used\b/);
  assert.match(capsules[2].props.className, /\bis-pending\b/);
});

test('history sidebar: questions tab labels use reply turn and current tab sorts pending cross-turn', () => {
  const h = (tag, props, ...nodes) => ({tag, props: props || {}, children: nodes.flat().filter(Boolean)});
  const states = [];
  let cursor = 0;
  let HistoryBody = null;
  const React = {
    useEffect() {},
    useState(initial) {
      const idx = cursor++;
      if (!(idx in states)) states[idx] = typeof initial === 'function' ? initial() : initial;
      return [states[idx], next => {
        states[idx] = typeof next === 'function' ? next(states[idx]) : next;
      }];
    }
  };
  const items = [
    {id: '3-2', turn: 3, c: 2, type: 'question', createdAt: 5, sentAt: null, note: '', anchor: {sourceTurn: 3, quote: 'p32'}},
    {id: '1-2', turn: 1, c: 2, type: 'question', createdAt: 2, sentAt: null, note: '', anchor: {sourceTurn: 1, quote: 'p12'}},
    {id: '1-1', turn: 1, c: 1, type: 'question', createdAt: 99, sentAt: null, note: '', anchor: {sourceTurn: 1, quote: 'p11'}},
    {id: '2-1', turn: 2, c: 1, type: 'question', createdAt: 1, sentAt: null, note: '', anchor: {sourceTurn: 2, quote: 'p21'}},
    {id: '3-1', turn: 3, c: 1, type: 'question', createdAt: 10, sentAt: 50, note: 'c3', anchor: {sourceTurn: 3, quote: 's31'}},
    {id: '1-3', turn: 1, c: 3, type: 'question', createdAt: 11, sentAt: 51, note: 'c1', anchor: {sourceTurn: 1, quote: 's13'}}
  ];
  const api = new Function('React', 'h',
      coreSource + '\n' + historySource +
      '\nreturn {registerAnnotationHistory, historyPendingOrder};')(React, h);
  // NaN guard on corrupt fields.
  assert.equal(
      Number.isNaN(api.historyPendingOrder({turn: 'bad', c: 1, createdAt: 'oops'}, {turn: 1, c: 1, createdAt: 0})),
      false);
  assert.ok(api.historyPendingOrder({turn: 1, c: 2, createdAt: 1}, {turn: 2, c: 1, createdAt: 1}) < 0);
  assert.ok(api.historyPendingOrder({turn: 1, c: 1, createdAt: 50}, {turn: 1, c: 2, createdAt: 1}) < 0);
  assert.ok(api.historyPendingOrder({turn: 1, c: 1, createdAt: 1}, {turn: 1, c: 1, createdAt: 2}) < 0);

  const looksLikeMarkdown = () => false;
  const regApi = new Function('React', 'h', 'looksLikeMarkdown', 'RichMarkdown',
      coreSource + '\n' + historySource +
      '\nreturn {registerAnnotationHistory};')(React, h, looksLikeMarkdown, () => null);
  regApi.registerAnnotationHistory({
    lastTurn: () => 3,
    registerHistory(_meta, body) { HistoryBody = body; },
    registerShortcut() {}
  }, {
    sessionId: () => 's1',
    list: () => items,
    get: id => items.find(i => i.id === id) || null,
    subscribe: () => () => {}
  }, {decorateAll() {}, deleteAnno() {}, jumpTo() {}, toggleReader() {}, toast() {}});

  const render = () => { cursor = 0; return HistoryBody(); };
  const findAllNodes = (node, pred) => {
    if (!node || typeof node === 'string') return [];
    const out = pred(node) ? [node] : [];
    for (const child of node.children || []) out.push(...findAllNodes(child, pred));
    return out;
  };
  const textOf = node => (typeof node === 'string' ? node : (node.children || []).map(textOf).join(''));

  const currentTree = render();
  const pendingRows = findAllNodes(currentTree, n => n.props['data-dsh-anno-row'])
      .map(n => n.props['data-dsh-anno-row']);
  assert.deepEqual(pendingRows, ['1-1', '1-2', '2-1', '3-2']);

  // Switch to `questions` tab (useState index 2 is tab).
  const qTabBtn = findAllNodes(currentTree, n => n.props['data-dsh-anno-tab'] === 'questions')[0];
  qTabBtn.props.onClick();
  const qTree = render();
  const groupHeads = findAllNodes(qTree, n => n.props['data-dsh-anno-group'])
      .map(n => ({key: n.props['data-dsh-anno-group'], text: textOf(n)}));
  assert.deepEqual(groupHeads, [
    {key: 'questions:1', text: '▾第 1 轮回复1 条'},
    {key: 'questions:3', text: '▾第 3 轮回复1 条'}
  ]);
  assert.ok(groupHeads.every(g => !g.text.includes('轮提问')));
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
const historyApi = new Function('isNote', 'isQuestion', 'normalizeText', historySource + `
  return {
    filterHistoryItems, historyTagText, historyCopyMessage,
    formatStamp, historyAnchorLength, historyOverlapsFor, historyByC
  };`)(core.api.isNote, core.api.isQuestion, core.api.normalizeText);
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
      '已复制 !N1-1!，粘贴到输入框将转为待发送追问');
  assert.equal(
      historyApi.historyCopyMessage({id: 'N2-3'}), // id prefix alone identifies a note
      '已复制 !N2-3!，粘贴到输入框将转为待发送追问');
});

test('history: formatStamp renders a local stamp and rejects an invalid date', () => {
  assert.match(historyApi.formatStamp(Date.UTC(2026, 0, 2, 3, 4)), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.equal(historyApi.formatStamp('not-a-date'), '');
  assert.equal(historyApi.formatStamp(null), '');
  assert.equal(historyApi.formatStamp(0), '');
});

test('history: overlaps use the normalized quote length, not the raw byte length', () => {
  // The canonical offset points into normalized text: `a  b\nc` normalizes to
  // `a b c` (5 chars), so [10, 15) must not touch an annotation starting at 15.
  const item = {
    id: '2-1',
    createdAt: 1,
    anchor: {messageKey: 'm1', offset: 10, exact: 'a  b\nc', quote: 'a  b\nc'}
  };
  assert.equal(historyApi.historyAnchorLength(item.anchor), 5);
  const same = {
    id: '2-2',
    createdAt: 2,
    anchor: {messageKey: 'm1', offset: 10, exact: 'a b c', quote: 'a b c'}
  };
  const touching = {
    id: '2-3',
    createdAt: 3,
    anchor: {messageKey: 'm1', offset: 15, exact: 'd', quote: 'd'}
  };
  const inside = {
    id: '2-4',
    createdAt: 4,
    anchor: {messageKey: 'm1', offset: 12, exact: 'b', quote: 'b'}
  };
  assert.deepEqual(
      historyApi.historyOverlapsFor(item, [item, same, touching, inside]).map(other => other.id),
      ['2-2', '2-4']);
});

test('sorting: a corrupt string createdAt never poisons the order with NaN', () => {
  // `'not-a-date' - 0` is NaN, which the spec treats as "equal" and silently
  // freezes the insertion order. Everything must coerce to 0 and fall through.
  const bad = {id: 'a', createdAt: 'not-a-date', c: 9};
  const zero = {id: 'b', createdAt: 0, c: 2};
  assert.equal(Number.isNaN(core.api.byCreation(bad, zero)), false);
  assert.ok(core.api.byCreation(bad, zero) > 0, 'byte-identical timestamps fall through to c');
  assert.equal(
      core.api.byCreation({id: '2-1', createdAt: undefined, c: 1},
          {id: '2-2', createdAt: 'oops', c: 1}),
      -1, 'both invalid -> stable id tie-break');

  assert.equal(Number.isNaN(historyApi.historyByC(bad, zero)), false);
  assert.ok(historyApi.historyByC(bad, zero) > 0);

  // Insertion order is deliberately "numeric first": only a NaN-free sort can
  // put the invalid-timestamp record first.
  const item = {
    id: '2-1', createdAt: 1,
    anchor: {messageKey: 'm1', offset: 10, exact: 'abcdefgh', quote: 'abcdefgh'}
  };
  const numeric = {
    id: '2-3', createdAt: 50,
    anchor: {messageKey: 'm1', offset: 12, exact: 'y', quote: 'y'}
  };
  const corrupt = {
    id: '2-2', createdAt: 'not-a-date',
    anchor: {messageKey: 'm1', offset: 11, exact: 'x', quote: 'x'}
  };
  assert.deepEqual(
      historyApi.historyOverlapsFor(item, [numeric, corrupt]).map(other => other.id),
      ['2-2', '2-3']);
});

test('history: the clipboard fallback returns focus to the previous element', () => {
  const focused = [];
  const previous = {focus: options => focused.push(options)};
  const area = {
    value: '',
    style: {},
    parentNode: null,
    setAttribute() {},
    select() {}
  };
  const body = {
    appendChild(node) { node.parentNode = body; },
    removeChild(node) { node.parentNode = null; }
  };
  const fakeDocument = {
    activeElement: previous,
    body,
    createElement: () => area,
    execCommand: () => true
  };
  const api = new Function('document', historySource + `
    return {fallbackClipboardText};`)(fakeDocument);
  assert.equal(api.fallbackClipboardText('!2-1!'), true);
  assert.equal(area.value, '!2-1!');
  assert.deepEqual(focused, [{preventScroll: true}]);
  assert.equal(area.parentNode, null);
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
// Phase 2 copy: Reader Ctrl+C resolves against one source or one reader body
// ---------------------------------------------------------------------------
test('reader copy rows keep the source row first and fall back to one reader body', () => {
  const {readerCopyRow} = new Function(appSource + '\nreturn {readerCopyRow};')();
  const body = new El('div');
  body.className = 'dshAnnoReaderBody';
  const first = new El('div');
  first.setAttribute('data-dsh-anno-reader-source', 'm1');
  const second = new El('div');
  second.setAttribute('data-dsh-anno-reader-source', 'm2');
  body.appendChild(first);
  body.appendChild(second);
  const inFirst = new El('p');
  first.appendChild(inFirst);
  const alsoFirst = new El('span');
  first.appendChild(alsoFirst);
  const inSecond = new El('p');
  second.appendChild(inSecond);

  assert.equal(readerCopyRow(inFirst, alsoFirst), first, 'a same-source drag keeps its source row');
  assert.equal(readerCopyRow(inFirst, inSecond), body,
      'a cross-source drag inside one reader falls back to the reader body');
  assert.equal(readerCopyRow(body, body), body, 'a padding-to-padding drag uses the reader body');
  assert.equal(readerCopyRow(null, inSecond), null);
  assert.equal(readerCopyRow(inFirst, null), null);

  const otherBody = new El('div');
  otherBody.className = 'dshAnnoReaderBody';
  const otherSource = new El('div');
  otherSource.setAttribute('data-dsh-anno-reader-source', 'm1');
  otherBody.appendChild(otherSource);
  assert.equal(readerCopyRow(inFirst, otherSource), null,
      'two different reader bodies never pair into one row');
});

// ---------------------------------------------------------------------------
// Phase 2 clipboard: the sidebar reports the real write outcome
// ---------------------------------------------------------------------------
function clipboardApi(navigatorImpl, documentImpl) {
  return new Function('navigator', 'document',
      historySource + '\nreturn {writeClipboardText};')(navigatorImpl, documentImpl);
}

test('clipboard writes report the real outcome to onDone', async () => {
  const outcomes = [];
  const syncApi = clipboardApi(null, undefined);
  assert.equal(syncApi.writeClipboardText('x', ok => outcomes.push(ok)), false,
      'no document means the sync fallback fails');
  assert.deepEqual(outcomes, [false]);
  assert.equal(syncApi.writeClipboardText('x'), false, 'no callback keeps the boolean contract');

  const writes = [];
  const asyncApi = clipboardApi({
    clipboard: {
      writeText(value) { writes.push(value); return Promise.resolve(); }
    }
  }, undefined);
  const resolved = [];
  assert.equal(asyncApi.writeClipboardText('!2-1!', ok => resolved.push(ok)), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, ['!2-1!']);
  assert.deepEqual(resolved, [true]);

  const area = {value: '', style: {}, parentNode: null, setAttribute() {}, select() {}};
  const body = {
    appendChild(node) { node.parentNode = body; },
    removeChild(node) { node.parentNode = null; }
  };
  const document = {activeElement: null, body, createElement: () => area, execCommand: () => true};
  const rejecting = clipboardApi({
    clipboard: {writeText() { return Promise.reject(new Error('denied')); }}
  }, document);
  const failed = [];
  assert.equal(rejecting.writeClipboardText('!all!', ok => failed.push(ok)), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(failed, [true], 'a denied async write still reports the execCommand fallback');
  assert.equal(area.value, '!all!');

  const plain = clipboardApi({clipboard: {writeText() { return undefined; }}}, document);
  const plainOutcomes = [];
  assert.equal(plain.writeClipboardText('t', ok => plainOutcomes.push(ok)), true);
  assert.deepEqual(plainOutcomes, [true], 'a synchronous writeText reports success at once');
});

test('history copy buttons only toast success when the clipboard write succeeds', () => {
  assert.match(historySource,
      /writeClipboardText\(historyTagText\(current\), function\(ok\) \{/,
      'the tag copy button routes the outcome through onDone');
  assert.match(historySource,
      /ok \? historyCopyMessage\(current\) : t\('history\.copyFailed'\)/);
  assert.match(historySource, /writeClipboardText\('!all!', function\(ok\) \{/,
      'the copy-all button routes the outcome through onDone');
  assert.match(historySource,
      /ok \? t\('history\.copyAllDone'\) : t\('history\.copyFailed'\)/);
});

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
    if (name === '@deepseek-ai/dsh-client-ui-primitives/client')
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
    refuseWrites: false,
    updateNote(id, text) {
      if (store.refuseWrites) return false;
      const item = items.get(id);
      if (item) item.note = text;
      return true;
    }
  };
  const actions = {
    added: [],
    hideBar() {},
    // Mirrors the real contract: the created record on success, null when the
    // store refused the write.
    addAnnotation(anchor, note, previousTags, type) {
      if (actions.refuseAdds) return null;
      const entry = {id: 'N9-' + (actions.added.length + 1), anchor, note, previousTags, type};
      actions.added.push(entry);
      return entry;
    },
    refuseAdds: false,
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
  return {document, overlays, items, actions, store, byClass, textarea, button, outside};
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
  assert.equal(h.byClass('dshAnnoToast'), null);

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

test('note drafts: a refused write keeps the editor, its text and a notice', () => {
  const h = overlaysHarness();
  h.overlays.openEditor({mode: 'new', type: 'note', anchor: noteAnchor()});
  h.textarea().value = '写不进去的笔记';
  h.actions.refuseAdds = true;
  h.button('保存').emit('click');
  assert.equal(h.overlays.hasEditor(), true, 'the editor stays open');
  assert.equal(h.textarea().value, '写不进去的笔记', 'the text is not discarded');
  assert.ok(h.byClass('dshAnnoToast'), 'the failure is visible');
  // The same guard covers an edit whose persisted update was refused.
  h.actions.refuseAdds = false;
  h.overlays.closeEditor();
  const note = {
    id: 'N1-1', type: 'note', turn: 1, c: 1, note: '原笔记',
    anchor: {messageKey: 'm1', offset: 0, exact: '甲', quote: '甲'}
  };
  h.items.set(note.id, note);
  h.overlays.openEditor({mode: 'edit', anno: note});
  h.textarea().value = '改不进去';
  h.store.refuseWrites = true;
  h.button('保存').emit('click');
  assert.equal(h.overlays.hasEditor(), true, 'a refused edit keeps the editor too');
  assert.equal(h.textarea().value, '改不进去');
  assert.equal(note.note, '原笔记', 'and the record is untouched');
  h.store.refuseWrites = false;
  h.button('保存').emit('click');
  assert.equal(h.overlays.hasEditor(), false, 'a successful retry closes it');
  assert.equal(note.note, '改不进去');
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

test('note drafts: a renumbered note keeps its staged draft (anchor+createdAt key)', () => {
  const h = overlaysHarness();
  const first = {
    id: 'N1-1', type: 'note', turn: 1, c: 1, createdAt: 111, note: '原笔记',
    anchor: {messageKey: 'm9', offset: 3, exact: '甲', quote: '甲'}
  };
  h.items.set('N1-1', first);
  h.overlays.openEditor({mode: 'edit', anno: first});
  h.textarea().value = '编辑中的草稿';
  h.overlays.closeOutside(h.outside());

  // Deleting an earlier note renumbers this record; the editor must find the
  // same staged draft even though `anno.id` changed.
  h.items.delete('N1-1');
  const renumbered = {...first, id: 'N1-2', c: 2};
  h.items.set('N1-2', renumbered);
  h.overlays.openEditor({mode: 'edit', anno: renumbered});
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

test('overlays: a new tip observer disconnects the previous ResizeObserver', () => {
  const observers = [];
  class FakeResizeObserver {
    constructor(callback) {
      this.callback = callback;
      this.observed = [];
      this.disconnects = 0;
      observers.push(this);
    }
    observe(element) { this.observed.push(element); }
    disconnect() { this.disconnects += 1; }
  }
  const document = fakeDocument();
  const window = {innerWidth: 900, innerHeight: 700, ResizeObserver: FakeResizeObserver};
  const api = new Function(
      'document', 'window', 'isNote', 'locationText', 'truncate', 'normalizeText',
      overlaysSource + '\nreturn {createAnnotationOverlays};')(
      document, window, core.api.isNote, core.api.locationText, core.api.truncate,
      core.api.normalizeText);
  const lifetime = {
    listen() { return function() {}; },
    later() {},
    cancel() {},
    frame() {},
    has() { return false; }
  };
  const overlays = api.createAnnotationOverlays(
      {queryAll: () => [], composerSeat: () => null, inSession: () => true},
      lifetime, {get: () => null, updateNote: () => true},
      {hideBar() {}, addAnnotation() {}, decorateAll() {}});
  const first = document.createElement('div');
  const second = document.createElement('div');
  overlays.watchTipSize(first, () => null);
  assert.equal(observers.length, 1);
  assert.equal(observers[0].observed[0], first);
  overlays.watchTipSize(second, () => null);
  assert.equal(observers.length, 2);
  assert.equal(observers[0].disconnects, 1, 'the replaced observer must be disconnected');
  assert.equal(observers[1].disconnects, 0);
  assert.equal(observers[1].observed[0], second);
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
  assert.equal(registry.id, '@moving-hawk/dsh-annotate');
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

test('built client.js: a live locale switch repaints the mounted UI without throwing', () => {
  const {dom, plugin} = loadBuiltClient();
  const {ctx, effects} = mockPluginContext();
  assert.doesNotThrow(() => plugin.apply(ctx));

  const {setLocale, getLocale, t} = plugin.__internals;
  assert.equal(getLocale(), 'zh', 'a build without a locale service keeps Chinese');
  assert.equal(t('selection.copy'), '复制');

  // The switch runs relocalizeUI(): outline labels, staging bar, picker rows and
  // the cached popups all rebuild in the new language.
  assert.doesNotThrow(() => setLocale('en'));
  assert.equal(getLocale(), 'en');
  assert.equal(t('selection.copy'), 'Copy');
  assert.doesNotThrow(() => setLocale('zh'));
  assert.equal(t('selection.copy'), '复制');

  for (const register of effects) {
    const cleanup = register();
    if (typeof cleanup === 'function') assert.doesNotThrow(() => cleanup());
  }
  assert.equal(dom.document.getElementById('dsh-annotate-style'), null);
});

test('built client.js: the host locale service outranks <html lang> at startup', () => {
  const {dom, plugin} = loadBuiltClient();
  const {ctx, effects} = mockPluginContext();
  dom.document.documentElement.setAttribute('lang', 'zh-CN');
  ctx.on = (event, handler) => {
    assert.equal(event, 'locale/change');
    ctx.localeHandler = handler;
    return () => { ctx.localeHandler = null; };
  };
  ctx.locale = {getSnapshot: () => ({active: 'en', locales: [], revision: 1})};

  assert.doesNotThrow(() => plugin.apply(ctx));
  assert.equal(plugin.__internals.getLocale(), 'en');
  assert.equal(plugin.__internals.t('selection.copy'), 'Copy');

  // A host switch repaints without a reload.
  ctx.locale = {getSnapshot: () => ({active: 'zh', locales: [], revision: 2})};
  assert.doesNotThrow(() => ctx.localeHandler({active: 'zh'}));
  assert.equal(plugin.__internals.t('selection.copy'), '复制');

  for (const register of effects) {
    const cleanup = register();
    if (typeof cleanup === 'function') assert.doesNotThrow(() => cleanup());
  }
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

// ---------------------------------------------------------------------------
// Navigator clip jump: fold reveal, loadThrough(seq), dropRowStamp, epoch/fallback
// ---------------------------------------------------------------------------
class JumpEl extends El {
  constructor(tag, attrs = {}) {
    super(tag);
    this.offsetHeight = 24;
    this.isConnected = true;
    this.scrolledIntoView = null;
    for (const [k, v] of Object.entries(attrs)) this.setAttribute(k, v);
  }
  removeAttribute(key) { this.attributes.delete(key); }
  scrollIntoView(opts) { this.scrolledIntoView = opts; }
  click() { if (typeof this.onClick === 'function') this.onClick(); }
  matchesSingle(part) {
    let rest = part.trim();
    if (!rest) return false;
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
        const hit = /^\[([\w-]+)(?:(~?=)(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\]/.exec(rest);
        if (!hit || !this.hasAttribute(hit[1])) return false;
        const op = hit[2];
        const wanted = hit[3] !== undefined ? hit[3] : hit[4] !== undefined ? hit[4] : hit[5];
        if (op === '=') {
          if (this.getAttribute(hit[1]) !== wanted) return false;
        } else if (op === '~=') {
          if (!String(this.getAttribute(hit[1]) || '').split(/\s+/).includes(wanted)) return false;
        }
        rest = rest.slice(hit[0].length);
      } else {
        return false;
      }
    }
    return true;
  }
  matches(selector) {
    return String(selector).split(',').some(branch => {
      const tokens = branch.trim().split(/\s+/).filter(Boolean);
      if (!tokens.length) return false;
      if (!this.matchesSingle(tokens[tokens.length - 1])) return false;
      let cursor = this.parentNode;
      for (let i = tokens.length - 2; i >= 0; i -= 1) {
        let matched = false;
        while (cursor) {
          if (cursor.nodeType === 1 && typeof cursor.matchesSingle === 'function' &&
              cursor.matchesSingle(tokens[i])) {
            matched = true;
            cursor = cursor.parentNode;
            break;
          }
          cursor = cursor.parentNode;
        }
        if (!matched) return false;
      }
      return true;
    });
  }
}

const annoJumpApi = new Function('locationText',
    appSource + '\nreturn {createAnnotationJump};')(core.api.locationText);

function annoJumpHarness(options = {}) {
  const root = new JumpEl('div', {'data-conversation-session': 's1'});
  const items = new Map();
  for (const item of options.items || []) items.set(item.id, item);
  const store = {get: id => items.get(id) || null};
  const timers = new Map();
  let seq = 0;
  const lifetime = {
    later(callback, delay, key) {
      const id = key === undefined ? 'auto-' + (++seq) : key;
      timers.set(id, {callback, delay, key: id});
      return id;
    },
    cancel(key) { timers.delete(key); },
    has(key) { return timers.has(key); }
  };
  const calls = {
    flash: [],
    scrollToElement: [],
    toast: [],
    loadThrough: [],
    consumeOlder: 0,
    decorateAll: 0,
    forceDecorateRow: [],
    forceDecorateAll: 0
  };
  const host = {
    query: selector => root.querySelector(selector),
    queryAll: selector => root.querySelectorAll(selector),
    assistantRows: () => root.querySelectorAll('[data-chat-flow-kind="assistant"],[data-chat-flow-kind="assistant-step"]'),
    turnOutline: () => options.turnOutline || [],
    scrollContainer: () => options.scroller || null,
    consumeOlder() {
      calls.consumeOlder += 1;
      if (typeof options.onConsumeOlder === 'function') return options.onConsumeOlder();
      return true;
    },
    loadThrough(targetSeq) {
      calls.loadThrough.push(targetSeq);
      if (typeof options.onLoadThrough === 'function') return options.onLoadThrough(targetSeq);
      return Promise.resolve(true);
    }
  };
  const actions = {
    flash(el) { calls.flash.push(el); },
    scrollToElement(el) { calls.scrollToElement.push(el); },
    toast(msg) { calls.toast.push(msg); },
    decorateAll() {
      calls.decorateAll += 1;
      if (typeof options.onDecorateAll === 'function') options.onDecorateAll();
    },
    forceDecorateRow(row) {
      calls.forceDecorateRow.push(row);
      if (typeof options.onForceDecorateRow === 'function') options.onForceDecorateRow(row);
      else actions.decorateAll();
    },
    forceDecorateAll() {
      calls.forceDecorateAll += 1;
      if (typeof options.onForceDecorateAll === 'function') options.onForceDecorateAll();
      else actions.decorateAll();
    }
  };
  const jump = annoJumpApi.createAnnotationJump(host, lifetime, store, actions);
  function fire(key = 'annoJump') {
    const job = timers.get(key);
    if (!job) return false;
    timers.delete(key);
    job.callback();
    return true;
  }
  return {root, jump, calls, timers, fire};
}

test('annotation jump: expands collapsed [data-step-process] and [data-turn-process-hidden] before scrolling and flashing', () => {
  // 1) Collapsed [data-step-process-body] (0-height mark must not false-succeed).
  const item = {
    id: '6-3', turn: 6, c: 3, type: 'question',
    anchor: {sourceTurn: 6, messageKey: 'm6', quote: '折叠步骤内容'}
  };
  const h = annoJumpHarness({items: [item]});
  const row = new JumpEl('div', {
    'data-chat-turn': '6', 'data-chat-node-key': 'm6', 'data-chat-flow-kind': 'assistant-step'
  });
  const group = new JumpEl('div', {'data-step-process': ''});
  const header = new JumpEl('button', {'aria-expanded': 'false'});
  const body = new JumpEl('div', {'data-step-process-body': ''});
  body.offsetHeight = 0;
  const mark = new JumpEl('span', {'data-dsh-anno-tags': '6-3'});
  mark.className = 'dshAnnoMark';
  mark.offsetHeight = 0;
  body.appendChild(mark);
  group.appendChild(header);
  group.appendChild(body);
  row.appendChild(group);
  h.root.appendChild(row);

  let expanded = 0;
  header.onClick = () => {
    expanded += 1;
    header.setAttribute('aria-expanded', 'true');
    body.offsetHeight = 120;
    mark.offsetHeight = 20;
  };

  assert.equal(h.jump.jump('6-3'), false, 'collapsed mark triggers disclosure first instead of false-succeeding');
  assert.equal(expanded, 1);
  assert.equal(mark.scrolledIntoView, null);
  assert.deepEqual(h.calls.flash, []);
  assert.equal(h.timers.get('annoJump')?.delay, 300);

  assert.equal(h.fire('annoJump'), true);
  assert.equal(expanded, 1, 'expanded disclosure is not toggled again');
  assert.deepEqual(mark.scrolledIntoView, {block: 'center', behavior: 'smooth'});
  assert.deepEqual(h.calls.flash, [mark]);

  // 2) Hidden [data-turn-process-hidden] row revealed via button[data-turn-process="6"].
  const h2 = annoJumpHarness({items: [item]});
  const turnControl = new JumpEl('button', {'data-turn-process': '6', 'aria-expanded': 'false'});
  const hiddenRow = new JumpEl('div', {
    'data-turn-process-hidden': '', 'data-chat-turn': '6', 'data-chat-node-key': 'm6'
  });
  hiddenRow.offsetHeight = 0;
  const hiddenMark = new JumpEl('span', {'data-dsh-anno-tags': '6-3'});
  hiddenMark.className = 'dshAnnoMark';
  hiddenMark.offsetHeight = 0;
  hiddenRow.appendChild(hiddenMark);
  h2.root.appendChild(turnControl);
  h2.root.appendChild(hiddenRow);

  let turnExpanded = 0;
  turnControl.onClick = () => {
    turnExpanded += 1;
    turnControl.setAttribute('aria-expanded', 'true');
    hiddenRow.offsetHeight = 80;
    hiddenMark.offsetHeight = 18;
  };

  assert.equal(h2.jump.jump('6-3'), false);
  assert.equal(turnExpanded, 1);
  assert.equal(hiddenMark.scrolledIntoView, null);
  assert.equal(h2.fire('annoJump'), true);
  assert.deepEqual(hiddenMark.scrolledIntoView, {block: 'center', behavior: 'smooth'});
  assert.deepEqual(h2.calls.flash, [hiddenMark]);
});

test('annotation jump: unloaded turn loads via turnOutline seq + loadThrough(seq), and newer jump cancels stale epoch', async () => {
  const item2 = {
    id: '2-1', turn: 2, c: 1, type: 'question',
    anchor: {sourceTurn: 2, messageKey: 'm2', quote: '旧轮次原文'}
  };
  const item3 = {
    id: '3-1', turn: 3, c: 1, type: 'question',
    anchor: {sourceTurn: 3, messageKey: 'm3', quote: '当前轮原文'}
  };
  let mountTurn2 = null;
  let resolveLoad = null;
  const h = annoJumpHarness({
    items: [item2, item3],
    turnOutline: [{turn: 1, seq: 10}, {turn: 2, seq: 42}, {turn: 3, seq: 77}],
    onLoadThrough() {
      return new Promise(resolve => { resolveLoad = resolve; });
    },
    onForceDecorateAll() {
      if (mountTurn2) mountTurn2();
    }
  });

  const mark2 = new JumpEl('span', {'data-dsh-anno-tags': '2-1'});
  mark2.className = 'dshAnnoMark';
  const row2 = new JumpEl('div', {
    'data-chat-turn': '2', 'data-chat-node-key': 'm2', 'data-chat-flow-kind': 'assistant'
  });
  row2.appendChild(mark2);
  mountTurn2 = () => {
    if (!row2.parentNode) h.root.appendChild(row2);
  };

  assert.equal(h.jump.jump('2-1'), false);
  assert.deepEqual(h.calls.loadThrough, [42], 'queries turnOutline seq and calls host.loadThrough(seq)');
  resolveLoad(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(h.calls.consumeOlder >= 1, 'consumes pending older page after loadThrough resolves');
  assert.ok(h.calls.forceDecorateAll >= 1, 'forces decoration after paged turn mounts');
  assert.deepEqual(mark2.scrolledIntoView, {block: 'center', behavior: 'smooth'});
  assert.deepEqual(h.calls.flash, [mark2]);

  // Concurrency guard: a second jump supersedes an in-flight loadThrough from the first jump.
  let resolveStale = null;
  const h2 = annoJumpHarness({
    items: [item2, item3],
    turnOutline: [{turn: 2, seq: 42}, {turn: 3, seq: 77}],
    onLoadThrough() {
      return new Promise(resolve => { resolveStale = resolve; });
    }
  });
  const mark3 = new JumpEl('span', {'data-dsh-anno-tags': '3-1'});
  mark3.className = 'dshAnnoMark';
  const row3 = new JumpEl('div', {
    'data-chat-turn': '3', 'data-chat-node-key': 'm3', 'data-chat-flow-kind': 'assistant'
  });
  row3.appendChild(mark3);
  h2.root.appendChild(row3);

  assert.equal(h2.jump.jump('2-1'), false);
  assert.equal(h2.jump.jump('3-1'), true, 'newer live jump lands immediately');
  assert.deepEqual(h2.calls.flash, [mark3]);

  // Mount turn 2 and resolve the stale promise: epoch mismatch must ignore it completely.
  const staleMark2 = new JumpEl('span', {'data-dsh-anno-tags': '2-1'});
  staleMark2.className = 'dshAnnoMark';
  h2.root.appendChild(staleMark2);
  resolveStale(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h2.calls.flash, [mark3], 'stale epoch never steals flash/scroll from newer jump');
  assert.equal(staleMark2.scrolledIntoView, null);
});

test('annotation jump: multi-annotation row with STAMP_ATTR forces dropRowStamp + decorateAll to restore missing 6-3 mark', () => {
  const item1 = {
    id: '6-1', turn: 6, c: 1, type: 'question',
    anchor: {sourceTurn: 6, messageKey: 'm6', quote: '第一处'}
  };
  const item3 = {
    id: '6-3', turn: 6, c: 3, type: 'question',
    anchor: {sourceTurn: 6, messageKey: 'm6', quote: '第三处'}
  };
  const row = new JumpEl('div', {
    'data-chat-turn': '6',
    'data-chat-node-key': 'm6',
    'data-chat-flow-kind': 'assistant',
    'data-dsh-anno-stamp': 'epoch1|stamp-intact',
    'data-dsh-anno-digest': 'digest-m6'
  });
  const mark1 = new JumpEl('span', {'data-dsh-anno-tags': '6-1'});
  mark1.className = 'dshAnnoMark';
  row.appendChild(mark1);

  let mark3 = null;
  let skippedByStamp = 0;
  function simulatedDecorateAll() {
    // Mirrors app.js decorateAll(): if STAMP_ATTR matches and decorationIntact sees 6-1, it skips!
    if (row.getAttribute('data-dsh-anno-stamp') === 'epoch1|stamp-intact' &&
        row.querySelector('.dshAnnoMark') !== null) {
      skippedByStamp += 1;
      return;
    }
    if (!row.querySelector('[data-dsh-anno-tags~="6-3"]')) {
      mark3 = new JumpEl('span', {'data-dsh-anno-tags': '6-3'});
      mark3.className = 'dshAnnoMark';
      row.appendChild(mark3);
      row.setAttribute('data-dsh-anno-stamp', 'epoch1|stamp-intact');
    }
  }

  const h = annoJumpHarness({
    items: [item1, item3],
    onDecorateAll: simulatedDecorateAll,
    onForceDecorateRow(targetRow) {
      // Mirrors app.js forceDecorateRow(): dropRowStamp(row) + state.transcriptDirty = true + decorateAll().
      targetRow.removeAttribute('data-dsh-anno-stamp');
      targetRow.removeAttribute('data-dsh-anno-digest');
      simulatedDecorateAll();
    }
  });
  h.root.appendChild(row);

  // Sanity check: plain decorateAll() would have been skipped because 6-1 makes decorationIntact true.
  simulatedDecorateAll();
  assert.equal(skippedByStamp, 1);
  assert.equal(mark3, null);

  assert.equal(h.jump.jump('6-3'), true, 'dropping row stamp restores 6-3 and lands immediately');
  assert.deepEqual(h.calls.forceDecorateRow, [row]);
  assert.ok(mark3);
  assert.deepEqual(mark3.scrolledIntoView, {block: 'center', behavior: 'smooth'});
  assert.deepEqual(h.calls.flash, [mark3]);

  // Verify the real composition root in src/app.js wires forceDecorateRow -> dropRowStamp + decorateAll
  // and onOutlineTipLeave -> outline.scheduleCloseHover.
  assert.match(appSource, /function forceDecorateRow\(row\)\s*\{[\s\S]*?dropRowStamp\(row\);[\s\S]*?state\.transcriptDirty = true;[\s\S]*?decorateAll\(\);/);
  assert.match(appSource, /onOutlineTipLeave:\s*function\(event\)\s*\{[\s\S]*?outline\.scheduleCloseHover\(event\)/);
});

test('annotation jump: falls back to visible message row after 8 retries and only toasts when turn is unloaded', () => {
  const itemMounted = {
    id: '6-3', turn: 6, c: 3, type: 'question',
    anchor: {sourceTurn: 6, messageKey: 'm6', quote: '已被宿主改写的文本'}
  };
  const h = annoJumpHarness({items: [itemMounted]});
  const row = new JumpEl('div', {
    'data-chat-turn': '6', 'data-chat-node-key': 'm6', 'data-chat-flow-kind': 'assistant'
  });
  h.root.appendChild(row);

  assert.equal(h.jump.jump('6-3'), false);
  for (let i = 0; i < 10 && h.timers.size; i += 1) h.fire('annoJump');
  assert.deepEqual(h.calls.scrollToElement, [row], 'falls back to scrolling visible messageKey row');
  assert.deepEqual(h.calls.toast, [], 'no missing-turn toast when target row is mounted and visible');

  const itemUnloaded = {
    id: '9-1', turn: 9, c: 1, type: 'question',
    anchor: {sourceTurn: 9, messageKey: 'm9', quote: '未加载轮次'}
  };
  const h2 = annoJumpHarness({items: [itemUnloaded]});
  assert.equal(h2.jump.jump('9-1'), false);
  for (let i = 0; i < 10 && h2.timers.size; i += 1) h2.fire('annoJump');
  assert.deepEqual(h2.calls.scrollToElement, []);
  assert.equal(h2.calls.toast.length, 1);
  assert.match(h2.calls.toast[0], /目标消息尚未加载/);
});
