import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';

// Phase 1 #7 tests. Like pure.test.mjs / refactor.test.mjs every module is
// loaded from source and exercised with small synthetic doubles: no host
// profile, server, Session I/O or browser. The factory needs a real DOM shape,
// so this file ships its own minimal element/document/window implementation.
// Harness helper: every evaluated module body gets the i18n declarations in
// scope, exactly like the build's single `i18n` -> `core` concatenation.
const readSource = name => readFileSync(new URL(`../src/${name}.js`, import.meta.url), 'utf8');
const i18nSource = readSource('i18n');
const source = name => (name === 'i18n' ? i18nSource : i18nSource + '\n' + readSource(name));
const coreSource = source('core');
const lifetimeSource = source('app-lifetime');
const outlineSource = source('app-outline');
const hostSource = source('app-host');

// ------------------------------ fake DOM ------------------------------
class FakeText {
  nodeType = 3;
  constructor(value) {
    this.nodeValue = String(value);
    this.parentElement = null;
  }
  get length() { return this.nodeValue.length; }
  get textContent() { return this.nodeValue; }
  set textContent(value) { this.nodeValue = String(value); }
}

class FakeStyle {
  getPropertyValue(name) {
    const val = this[String(name)];
    return val == null ? '' : String(val);
  }
  setProperty(name, value) {
    this[String(name)] = value == null ? '' : String(value);
  }
  removeProperty(name) {
    const key = String(name);
    const prev = this.getPropertyValue(key);
    delete this[key];
    return prev;
  }
}

class FakeElement {
  nodeType = 1;
  children = [];
  parentElement = null;
  attributes = new Map();
  className = '';
  style = new FakeStyle();
  listeners = new Map();
  rect = null;
  constructor(tag) { this.tagName = String(tag).toUpperCase(); }
  appendChild(child) {
    const node = typeof child === 'string' ? new FakeText(child) : child;
    this.children.push(node);
    node.parentElement = this;
    return node;
  }
  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index < 0) throw new Error(`not a child: ${child && child.tagName}`);
    this.children.splice(index, 1);
    child.parentElement = null;
    return child;
  }
  get parentNode() { return this.parentElement; }
  set parentNode(value) { this.parentElement = value; }
  get firstChild() { return this.children[0] || null; }
  get classList() {
    const el = this;
    return {
      contains(name) { return el.className.split(/\s+/).includes(name); }
    };
  }
  get nextSibling() {
    const siblings = this.parentElement?.children || [];
    return siblings[siblings.indexOf(this) + 1] || null;
  }
  setAttribute(key, value) { this.attributes.set(key, String(value)); }
  getAttribute(key) { return this.attributes.has(key) ? this.attributes.get(key) : null; }
  hasAttribute(key) { return this.attributes.has(key); }
  removeAttribute(key) { this.attributes.delete(key); }
  get textContent() { return this.children.map(child => child.textContent).join(''); }
  set textContent(value) {
    this.children = [];
    if (value !== '') this.appendChild(new FakeText(value));
  }
  get innerText() { return this.textContent; }
  set innerText(value) { this.textContent = value; }
  matches(selector) {
    return String(selector).split(',').some(part => this.matchesPart(part.trim()));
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
        const hit = /^\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\]/.exec(rest);
        if (!hit || !this.hasAttribute(hit[1])) return false;
        const wanted = hit[2] !== undefined ? hit[2] : hit[3] !== undefined ? hit[3] : hit[4];
        if (wanted !== undefined && this.getAttribute(hit[1]) !== wanted) return false;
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
  getBoundingClientRect() {
    if (this.rect) return this.rect;
    return {left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0};
  }
  get offsetWidth() { return this.getBoundingClientRect().width; }
  get offsetHeight() { return this.getBoundingClientRect().height; }
  scrollIntoView(options) { this.scrolledIntoView = options; }
  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }
  removeEventListener(type, handler) {
    const list = this.listeners.get(type);
    if (!list) return;
    const index = list.indexOf(handler);
    if (index >= 0) list.splice(index, 1);
  }
  dispatch(type, extra = {}) {
    const event = Object.assign({
      type,
      target: this,
      currentTarget: this,
      button: 0,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
      stopImmediatePropagation() { this.propagationStopped = true; }
    }, extra);
    const handlers = (this.listeners.get(type) || []).slice();
    for (const handler of handlers) handler.call(this, event);
    return event;
  }
}

class FakeMutationObserver {
  constructor(callback) { this.callback = callback; }
  observe() {}
  disconnect() {}
  takeRecords() { return []; }
}

function createDocument() {
  const documentElement = new FakeElement('html');
  const body = new FakeElement('body');
  documentElement.appendChild(body);
  const listeners = new Map();
  const document = {
    documentElement,
    body,
    activeElement: null,
    createElement(tag) { return new FakeElement(tag); },
    querySelectorAll(selector) { return documentElement.querySelectorAll(selector); },
    querySelector(selector) { return documentElement.querySelector(selector); },
    contains(node) { return documentElement.contains(node); },
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
    },
    removeEventListener(type, handler) {
      const list = listeners.get(type);
      if (!list) return;
      const index = list.indexOf(handler);
      if (index >= 0) list.splice(index, 1);
    },
    dispatch(type, extra = {}) {
      const event = Object.assign({
        type,
        target: documentElement,
        currentTarget: document,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; }
      }, extra);
      const handlers = (listeners.get(type) || []).slice();
      for (const handler of handlers) handler.call(document, event);
      return event;
    }
  };
  return document;
}

function createWindow() {
  let sequence = 0;
  const timers = new Map();
  const listeners = new Map();
  const window = {
    innerWidth: 1440,
    innerHeight: 900,
    setTimeout(callback, delay) {
      const id = ++sequence;
      timers.set(id, {callback, delay});
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(callback) {
      const id = ++sequence;
      timers.set(id, {callback, delay: 0});
      return id;
    },
    cancelAnimationFrame(id) { timers.delete(id); },
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
    },
    removeEventListener(type, handler) {
      const list = listeners.get(type);
      if (!list) return;
      const index = list.indexOf(handler);
      if (index >= 0) list.splice(index, 1);
    },
    dispatch(type, extra = {}) {
      const event = Object.assign({
        type,
        target: window,
        currentTarget: window,
        preventDefault() {},
        stopPropagation() {}
      }, extra);
      for (const handler of (listeners.get(type) || []).slice()) handler.call(window, event);
      return event;
    }
  };
  const harness = {
    timers,
    fireAll() {
      let guard = 0;
      while (timers.size && guard < 100) {
        guard += 1;
        const [id, entry] = timers.entries().next().value;
        timers.delete(id);
        entry.callback();
      }
    },
    pendingDelays() { return [...timers.values()].map(entry => entry.delay); }
  };
  return {window, harness};
}

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(String(key), String(value)); },
    removeItem(key) { map.delete(key); }
  };
}

function makeEnv(initialStorage = {}) {
  const {window, harness} = createWindow();
  const document = createDocument();
  const localStorage = memoryStorage(initialStorage);
  return {window, document, localStorage, timers: harness};
}

function loadApi(env = {}) {
  const body = [
    '"use strict";',
    coreSource,
    lifetimeSource,
    outlineSource,
    `return {
      buildOutlineTree, isSubagentTurn, mergeOutlineTurns, computeRailTicks, findOfficialTurnRail, findOfficialTurnButton, createOutlineRail,
      normalizeTurnOutline, mergeTurnSources, normalizeStarredTurns, outlineStarKey,
      preferredRailScrollBehavior, computeRailFollowScroll,
      OUTLINE_TICK_PITCH, OUTLINE_RAIL_INSET, OUTLINE_FADE_PX,
      createStore, createLifetime, outlineKindOf, outlineClampRatio, outlineResponseText,
      outlineHideKey: OUTLINE_HIDE_KEY, outlineHiddenAttr: OUTLINE_HIDDEN_ATTR,
      outlineStarPrefix: OUTLINE_STAR_PREFIX,
      setLocale, getLocale, t
    };`
  ].join('\n');
  return new Function('window', 'document', 'localStorage', 'MutationObserver', body)(
      env.window, env.document, env.localStorage, FakeMutationObserver);
}

function loadHostApi(env = {}) {
  const body = [
    '"use strict";',
    coreSource,
    lifetimeSource,
    hostSource,
    'return {createAnnotationHost, createLifetime};'
  ].join('\n');
  return new Function('window', 'document', 'localStorage', body)(
      env.window, env.document, env.localStorage);
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return {promise, resolve, reject};
}

// ------------------------------ fixtures ------------------------------
function annotate(id, opts = {}) {
  const note = id.startsWith('N');
  const [turn, c] = id.replace(/^N/, '').split('-').map(Number);
  return {
    id,
    type: note ? 'note' : 'question',
    turn,
    c,
    createdAt: opts.createdAt ?? 1000 + turn * 10 + c,
    updatedAt: 1000,
    sentAt: opts.sentAt == null ? null : opts.sentAt,
    note: opts.note ?? (note ? '笔记内容' : ''),
    previousTags: [],
    anchor: {
      quote: opts.quote ?? ('原文-' + id),
      sourceTurn: opts.sourceTurn,
      messageKey: opts.messageKey,
      heading: opts.heading,
      role: 'assistant'
    }
  };
}

function buildDom(document) {
  const root = document.createElement('div');
  root.setAttribute('data-conversation-session', 's1');
  document.body.appendChild(root);

  const scroller = document.createElement('div');
  scroller.setAttribute('data-conversation-scroll', '');
  scroller.rect = {left: 40, top: 60, right: 1240, bottom: 800, width: 1200, height: 740};
  scroller.scrollTop = 0;
  scroller.scrollHeight = 1600;
  scroller.clientHeight = 740;
  root.appendChild(scroller);

  const flow = document.createElement('div');
  flow.setAttribute('data-chat-flow', '');
  scroller.appendChild(flow);

  function row(kind, turn, key, rect, text) {
    const element = document.createElement('div');
    element.setAttribute('data-chat-flow-kind', kind);
    element.setAttribute('data-chat-turn', String(turn));
    element.setAttribute('data-chat-node-key', key);
    element.rect = rect;
    element.appendChild(new FakeText(text));
    flow.appendChild(element);
    return element;
  }

  function heading(tag, parent, rect, text) {
    const element = document.createElement(tag);
    element.rect = rect;
    element.appendChild(new FakeText(text));
    parent.appendChild(element);
    return element;
  }

  const user1 = row('user', 1, 'u1',
      {left: 100, top: 100, right: 1100, bottom: 120, width: 1000, height: 20},
      '第一轮的问题');
  const assistant1 = row('assistant', 1, 'a1',
      {left: 100, top: 160, right: 1100, bottom: 460, width: 1000, height: 300}, '回复一');
  const h1turn1 = heading('h1', assistant1,
      {left: 100, top: 200, right: 800, bottom: 220, width: 700, height: 20}, '标题一');
  const h2turn1 = heading('h2', assistant1,
      {left: 100, top: 300, right: 800, bottom: 320, width: 700, height: 20}, '子标题');

  const user2 = row('user', 2, 'u2',
      {left: 100, top: 500, right: 1100, bottom: 520, width: 1000, height: 20}, '第二轮的问题');
  const assistant2 = row('assistant', 2, 'a2',
      {left: 100, top: 540, right: 1100, bottom: 700, width: 1000, height: 160}, '回复二');
  const h1turn2 = heading('h1', assistant2,
      {left: 100, top: 600, right: 800, bottom: 620, width: 700, height: 20}, '结论');

  const user3 = row('user', 3, 'u3',
      {left: 100, top: 720, right: 1100, bottom: 740, width: 1000, height: 20}, '第三轮的问题');
  const assistant3 = row('assistant', 3, 'a3',
      {left: 100, top: 760, right: 1100, bottom: 920, width: 1000, height: 160}, '回复三');
  const h1turn3 = heading('h1', assistant3,
      {left: 100, top: 800, right: 800, bottom: 820, width: 700, height: 20}, '附录');

  // Official TurnNavigator: a wrapper whose only child is the <nav> of marks.
  const slot = document.createElement('div');
  slot.className = 'slot';
  const nav = document.createElement('nav');
  nav.setAttribute('aria-label', '轮次导航');
  const mark0 = document.createElement('button');
  mark0.setAttribute('type', 'button');
  mark0.setAttribute('data-index', '0');
  const mark1 = document.createElement('button');
  mark1.setAttribute('type', 'button');
  mark1.setAttribute('data-index', '1');
  nav.appendChild(mark0);
  nav.appendChild(mark1);
  slot.appendChild(nav);
  root.appendChild(slot);

  const composer = document.createElement('div');
  composer.setAttribute('data-composer-seat', '');
  composer.rect = {left: 400, top: 700, right: 1040, bottom: 880, width: 640, height: 180};
  root.appendChild(composer);

  return {root, scroller, flow, slot, nav, composer,
    user1, user2, user3, assistant1, assistant2, assistant3,
    h1turn1, h2turn1, h1turn2, h1turn3};
}

function makeHost(dom) {
  return {
    currentSessionRoot() { return dom.root; },
    sessionId() { return 's1'; },
    scrollContainer() { return dom.scroller; },
    composerSeat() { return dom.composer; },
    query(selector) { return dom.root.querySelector(selector); },
    queryAll(selector) { return dom.root.querySelectorAll(selector); },
    inSession(element) {
      return !!element && typeof element.closest === 'function' &&
          element.closest('[data-conversation-session]') === dom.root;
    }
  };
}

function seedStore(api) {
  const store = api.createStore();
  store.load('s1');
  store.add(annotate('1-1', {sourceTurn: 1, heading: '标题一', messageKey: 'a1'}));
  store.add(annotate('N1-1', {sourceTurn: 1, messageKey: 'a1'}));
  store.add(annotate('2-1',
      {sourceTurn: 2, heading: '结论', messageKey: 'a2', sentAt: 7}));
  return store;
}

// ============================ buildOutlineTree ============================
test('isSubagentTurn recognizes DOM wake receipts and legacy automation without swallowing human inputs', () => {
  const {isSubagentTurn} = loadApi();
  assert.equal(isSubagentTurn({hasTrigger: true}), true);
  assert.equal(isSubagentTurn({hasSystem: true}), true);
  for (const text of [' Agent lead/editor sent a message: done', 'Background subagent finished',
    '[Background Task Wakeup: maintenance]', '[Subagent lead]', '[System] Retry']) {
    assert.equal(isSubagentTurn({userTexts: [text]}), true, text);
    assert.equal(isSubagentTurn({steeringTexts: [text]}), true, text);
  }
  assert.equal(isSubagentTurn({hasTrigger: true, userTexts: ['真人消息']}), false);
  assert.equal(isSubagentTurn({hasTrigger: true, steeringTexts: ['后台唤醒之后的插话']}), true);
  assert.equal(isSubagentTurn({steeringTexts: ['人在 Step 1 开启轮次']}), false);
  assert.equal(isSubagentTurn({userTexts: ['解释 Agent bot sent a message: 格式']}), false);
  assert.equal(isSubagentTurn({}), false, 'no positive evidence in partial history');
});

test('automation merges into the nearest human turn without losing source headings, keys or annotation states', () => {
  const api = loadApi();
  const turn = (number, input, ...headings) => ({turn: number, messageKeys: [`m${number}`],
    headings: headings.map((text, i) => ({id: `h${number}-${i}`, level: i + 1, text, topRatio: number / 10 + .01})),
    topRatio: number / 10, ...input});
  const source = [turn(1, {hasTrigger: true}, '启动回执'),
    turn(2, {userTexts: ['真人提问']}, '同名'), turn(3, {hasTrigger: true}, '同名', '解释', '详情'),
    turn(4, {userTexts: ['Background subagent finished']}),
    turn(5, {steeringTexts: ['下一轮真人提问']}), turn(6, {hasSystem: true}, '补充')];
  const items = [annotate('N1-1', {sourceTurn: 1}), annotate('7-1', {sourceTurn: 3, heading: '同名'}),
    annotate('4-1', {sourceTurn: 4, sentAt: 9}), annotate('N6-1', {sourceTurn: 6, heading: '补充'})];
  const groups = api.mergeOutlineTurns(source);
  assert.deepEqual(groups.map(group => group.turn), [1, 2, 5]);
  const tree = api.buildOutlineTree(groups, items);
  assert.deepEqual(tree.turns[1].messageKeys, ['m2', 'm3', 'm4']);
  assert.deepEqual(tree.turns[1].headings.map(h => [h.level, h.text]), [[1, '同名'], [1, '同名'], [2, '解释'], [3, '详情']]);
  assert.deepEqual(tree.turns[1].headings.map(h => h.items.map(item => item.id)), [[], ['7-1'], [], []]);
  assert.deepEqual(tree.turns[1].items.map(item => item.id), ['4-1']);
  assert.deepEqual(tree.turns[0].items.map(item => item.id), ['N1-1']);
  assert.deepEqual(tree.turns[2].headings[0].items.map(item => item.id), ['N6-1']);
  assert.deepEqual(tree.counts, {pending: 1, sent: 1, note: 2});
  assert.deepEqual(tree.orphans, []);
  assert.equal(source[1].headings.length, 1, 'source turns are unchanged');
  const ticks = api.computeRailTicks(groups, items, {scrollTop: 300, scrollHeight: 1000, clientHeight: 500});
  assert.deepEqual(ticks.turnTicks.map(tick => tick.turn), [1, 2, 5]);
  assert.equal(ticks.activeTurn, 5);
  assert.deepEqual(ticks.annoTicks.map(({turn, id, ratio}) => [turn, id, ratio]),
    [[1, 'N1-1', .1], [3, '7-1', .31], [4, '4-1', .4], [6, 'N6-1', .61]]);
});

test('buildOutlineTree aggregates turns, headings and annotation states', () => {
  const api = loadApi();
  const turns = [
    {turn: 1, promptPreview: '  第一轮   问题 ', topRatio: 0.1,
      messageKeys: ['u1', 'a1'],
      headings: [
        {id: 'a1:h1', level: 1, text: '总览', messageKey: 'a1'},
        {id: 'a1:h2', level: 2, text: '细节', messageKey: 'a1'}
      ]},
    {turn: 2, promptPreview: '第二轮', topRatio: 0.6, messageKeys: ['u2', 'a2'],
      headings: [
        {id: 'a2:h1', level: 1, text: '结论', messageKey: 'a2'},
        {id: 'a2:h2', level: 2, text: '附录', messageKey: 'a2'}
      ]},
    {turn: 3, promptPreview: '第三轮', topRatio: 0.9, messageKeys: ['u3'], headings: []}
  ];
  const items = [
    annotate('1-1', {sourceTurn: 1, heading: '细节', messageKey: 'a1'}),
    // anchor.sourceTurn wins over item.turn: this sent question lives in turn 2
    // but quotes turn 1.
    annotate('2-1', {sourceTurn: 1, heading: '总览', messageKey: 'a1', sentAt: 5}),
    // messageKey 'a1' is shared by two headings and no heading text is known:
    // stay at the turn root instead of guessing.
    annotate('N1-1', {sourceTurn: 1, messageKey: 'a1'}),
    annotate('N2-1', {sourceTurn: 2, heading: '结论'}),
    annotate('9-1')
  ];
  const tree = api.buildOutlineTree(turns, items, {});
  assert.deepEqual(tree.turns.map(turn => turn.turn), [1, 2, 3]);
  assert.equal(tree.turns[0].promptPreview, '第一轮 问题');
  assert.deepEqual(tree.turns[0].counts, {pending: 1, sent: 1, note: 1});
  assert.deepEqual(tree.turns[1].counts, {pending: 0, sent: 0, note: 1});
  assert.deepEqual(tree.turns[2].counts, {pending: 0, sent: 0, note: 0});
  assert.deepEqual(tree.turns[0].headings.map(heading => heading.text), ['总览', '细节']);
  assert.deepEqual(tree.turns[0].headings[0].items.map(item => item.id), ['2-1']);
  assert.deepEqual(tree.turns[0].headings[1].items.map(item => item.id), ['1-1']);
  assert.deepEqual(tree.turns[0].items.map(item => item.id), ['N1-1']);
  assert.deepEqual(tree.turns[0].headings[0].counts, {pending: 0, sent: 1, note: 0});
  assert.deepEqual(tree.turns[0].headings[1].counts, {pending: 1, sent: 0, note: 0});
  assert.deepEqual(tree.turns[1].headings[0].items.map(item => item.id), ['N2-1']);
  assert.deepEqual(tree.counts, {pending: 1, sent: 1, note: 2});
  assert.deepEqual(tree.orphans.map(item => item.id), ['9-1']);
  assert.equal(tree.onlyAnnotated, false);
});

test('buildOutlineTree onlyAnnotated drops empty turns and headings', () => {
  const api = loadApi();
  const turns = [
    {turn: 1, promptPreview: '第一轮', headings: [
      {id: 'a1:h1', level: 1, text: '总览', messageKey: 'a1'},
      {id: 'a1:h2', level: 2, text: '细节', messageKey: 'a1'}
    ]},
    {turn: 2, promptPreview: '第二轮', headings: [
      {id: 'a2:h1', level: 1, text: '结论', messageKey: 'a2'},
      {id: 'a2:h2', level: 2, text: '附录', messageKey: 'a2'}
    ]},
    {turn: 3, promptPreview: '第三轮', headings: [
      {id: 'a3:h1', level: 1, text: '空标题', messageKey: 'a3'}
    ]}
  ];
  const items = [annotate('1-1', {sourceTurn: 1, heading: '细节', messageKey: 'a1'})];
  const tree = api.buildOutlineTree(turns, items, {onlyAnnotated: true});
  assert.equal(tree.onlyAnnotated, true);
  assert.deepEqual(tree.turns.map(turn => turn.turn), [1]);
  assert.deepEqual(tree.turns[0].headings.map(heading => heading.text), ['细节']);
  assert.deepEqual(tree.counts, {pending: 1, sent: 0, note: 0});
  assert.deepEqual(tree.visibleCounts, {pending: 1, sent: 0, note: 0});
});

test('buildOutlineTree ignores headings outside H1/H2/H3 and keeps elements', () => {
  const api = loadApi();
  const element = {tag: 'h2'};
  const tree = api.buildOutlineTree(
      [{turn: 1, promptPreview: 'p', headings: [
        {id: 'h1', level: 1, text: '一级', messageKey: 'm', element},
        {id: 'h4', level: 4, text: '四级', messageKey: 'm'},
        {id: 'h0', level: 0, text: '无级', messageKey: 'm'}
      ]}], [], {});
  assert.deepEqual(tree.turns[0].headings.map(heading => heading.text), ['一级']);
  assert.equal(tree.turns[0].headings[0].element, element);
});

// ============================ computeRailTicks ============================
test('computeRailTicks clamps ratios and classifies the three annotation kinds', () => {
  const api = loadApi();
  const turns = [
    {turn: 1, topRatio: -0.4, headings: []},
    {turn: 2, topRatio: 0.5, headings: []},
    {turn: 3, topRatio: 1.7, headings: []},
    {turn: 4, topRatio: null, headings: []}
  ];
  const items = [
    annotate('1-1', {sourceTurn: 1}),
    annotate('2-1', {sourceTurn: 2, sentAt: 9}),
    annotate('N2-1', {sourceTurn: 2, messageKey: 'missing'})
  ];
  const ticks = api.computeRailTicks(turns, items,
      {scrollTop: 250, scrollHeight: 1000, clientHeight: 500});
  assert.deepEqual(ticks.turnTicks.map(tick => tick.turn), [1, 2, 3]);
  assert.deepEqual(ticks.turnTicks.map(tick => tick.ratio), [0.02, 0.5, 0.98]);
  assert.equal(ticks.turnTicks.filter(tick => tick.active).length, 1);
  assert.equal(ticks.turnTicks.find(tick => tick.active).turn, 2);
  assert.equal(ticks.viewportRatio, 0.5);
  assert.deepEqual(ticks.annoTicks.map(tick => [tick.id, tick.kind, tick.ratio]), [
    ['1-1', 'pending', 0.02],
    ['2-1', 'sent', 0.5],
    ['N2-1', 'note', 0.5]
  ]);
});

test('computeRailTicks prefers explicit ratios, then heading, then turn', () => {
  const api = loadApi();
  const turns = [{
    turn: 1,
    topRatio: 0.3,
    headings: [{id: 'h1', level: 2, text: '细节', messageKey: 'm1', topRatio: 0.7}]
  }];
  const byHeading = api.computeRailTicks(turns,
      [annotate('1-1', {sourceTurn: 1, heading: '细节'})], {});
  assert.equal(byHeading.annoTicks[0].ratio, 0.7);

  const overridden = api.computeRailTicks(turns,
      [annotate('1-1', {sourceTurn: 1})],
      {ratios: {'turn:1': 0.25, 'item:1-1': 2}});
  assert.equal(overridden.turnTicks[0].ratio, 0.25);
  assert.equal(overridden.annoTicks[0].ratio, 0.98);
});

test('computeRailTicks skips unmeasured turns and marks the first tick active at the top', () => {
  const api = loadApi();
  const turns = [
    {turn: 1, topRatio: 0.1, headings: []},
    {turn: 2, topRatio: null, headings: []}
  ];
  const ticks = api.computeRailTicks(turns, [], {scrollTop: 0, scrollHeight: 1000, clientHeight: 500});
  assert.deepEqual(ticks.turnTicks.map(tick => tick.turn), [1]);
  assert.equal(ticks.activeTurn, 1);
  assert.equal(ticks.annoTicks.length, 0);
});

// ============================ findOfficialTurnRail ============================
function fakeElement(tag) {
  return new FakeElement(tag);
}

test('findOfficialTurnRail returns the wrapper around the marks nav', () => {
  const api = loadApi();
  const root = fakeElement('div');
  const slot = fakeElement('div');
  const nav = fakeElement('nav');
  nav.appendChild(fakeElement('button'));
  nav.children[0].setAttribute('data-index', '0');
  slot.appendChild(nav);
  root.appendChild(slot);
  assert.equal(api.findOfficialTurnRail(root), slot);
});

test('findOfficialTurnRail never touches our own UI or the Session panel', () => {
  const api = loadApi();
  const root = fakeElement('div');
  const own = fakeElement('div');
  own.setAttribute('data-dsh-annotate', '');
  const ownNav = fakeElement('nav');
  ownNav.appendChild(fakeElement('button'));
  ownNav.children[0].setAttribute('data-index', '0');
  own.appendChild(ownNav);
  root.appendChild(own);
  assert.equal(api.findOfficialTurnRail(root), null);

  const aside = fakeElement('div');
  aside.setAttribute('data-chat-aside', '');
  const asideNav = fakeElement('nav');
  asideNav.appendChild(fakeElement('button'));
  asideNav.children[0].setAttribute('data-index', '0');
  aside.appendChild(asideNav);
  root.appendChild(aside);
  assert.equal(api.findOfficialTurnRail(root), null);

  const transcript = fakeElement('div');
  transcript.setAttribute('data-chat-flow', '');
  const innerNav = fakeElement('nav');
  innerNav.appendChild(fakeElement('button'));
  innerNav.children[0].setAttribute('data-index', '0');
  transcript.appendChild(innerNav);
  root.appendChild(transcript);
  assert.equal(api.findOfficialTurnRail(root), null);
});

test('findOfficialTurnRail ignores plain navs and returns the nav when the wrapper is shared', () => {
  const api = loadApi();
  const root = fakeElement('div');
  const plain = fakeElement('nav');
  plain.appendChild(fakeElement('button'));
  root.appendChild(plain);
  assert.equal(api.findOfficialTurnRail(root), null);

  const shared = fakeElement('div');
  const nav = fakeElement('nav');
  nav.appendChild(fakeElement('button'));
  nav.children[0].setAttribute('data-index', '0');
  shared.appendChild(nav);
  shared.appendChild(fakeElement('div'));
  root.appendChild(shared);
  assert.equal(api.findOfficialTurnRail(root), nav);
});

// ============================ factory: hide switch ============================
test('outline rail hides the official preview by default and toggles reversibly', () => {
  const env = makeEnv();
  const api = loadApi(env);
  const dom = buildDom(env.document);
  const store = seedStore(api);
  const lifetime = api.createLifetime();
  const rail = api.createOutlineRail(makeHost(dom), lifetime, store, {});
  const key = api.outlineHideKey;
  assert.equal(env.localStorage.getItem(key), null);

  rail.start();
  const slot = dom.slot;
  assert.equal(slot.getAttribute('data-dsh-anno-hidden-rail'), '1');
  const railEl = env.document.body.querySelector('[data-dsh-anno-outline]');
  assert.ok(railEl);
  assert.equal(railEl.getAttribute('data-dsh-anno-hidden-rail'), null);
  assert.equal(railEl.style.display, 'block');
  assert.equal(railEl.style.left, '46px');
  assert.equal(railEl.querySelector('[data-dsh-anno-outline-card]').style.display, 'none');
  const official = railEl.querySelector('[data-dsh-anno-outline-official]');
  assert.ok(official);
  assert.equal(official.getAttribute('aria-checked'), 'true');

  official.dispatch('click');
  assert.equal(slot.hasAttribute('data-dsh-anno-hidden-rail'), false);
  assert.equal(env.localStorage.getItem(key), '0');
  assert.equal(official.getAttribute('aria-checked'), 'false');

  official.dispatch('click');
  assert.equal(slot.getAttribute('data-dsh-anno-hidden-rail'), '1');
  assert.equal(env.localStorage.getItem(key), '1');
  assert.equal(official.getAttribute('aria-checked'), 'true');

  rail.resetSession();
  assert.equal(slot.hasAttribute('data-dsh-anno-hidden-rail'), false);
  assert.equal(railEl.style.display, 'none');

  rail.dispose();
  assert.equal(env.document.body.querySelector('[data-dsh-anno-outline]'), null);
  assert.equal(env.document.querySelectorAll('[data-dsh-anno-hidden-rail]').length, 0);
});

test('outline rail replays a persisted switch and resets unknown values to hidden', () => {
  const offEnv = makeEnv({'dsh-annotate/v1/hide-official-outline': '0'});
  const offApi = loadApi(offEnv);
  const offDom = buildDom(offEnv.document);
  const offStore = seedStore(offApi);
  const offLifetime = offApi.createLifetime();
  const offRail = offApi.createOutlineRail(makeHost(offDom), offLifetime, offStore, {});
  offRail.start();
  assert.equal(offDom.slot.hasAttribute('data-dsh-anno-hidden-rail'), false);
  const offButton = offEnv.document.body.querySelector('[data-dsh-anno-outline-official]');
  assert.equal(offButton.getAttribute('aria-checked'), 'false');
  offRail.dispose();

  const badEnv = makeEnv({'dsh-annotate/v1/hide-official-outline': 'maybe'});
  const badApi = loadApi(badEnv);
  const badDom = buildDom(badEnv.document);
  const badStore = seedStore(badApi);
  const badLifetime = badApi.createLifetime();
  const badRail = badApi.createOutlineRail(makeHost(badDom), badLifetime, badStore, {});
  badRail.start();
  assert.equal(badDom.slot.getAttribute('data-dsh-anno-hidden-rail'), '1');
  badRail.dispose();
});

// ============================ factory: locale repaint ============================
test('outline locale switch repaints the rail chrome, including button aria-labels', () => {
  const env = makeEnv();
  const api = loadApi(env);
  assert.equal(api.setLocale('zh'), 'zh');
  const dom = buildDom(env.document);
  const store = seedStore(api);
  const rail = api.createOutlineRail(makeHost(dom), api.createLifetime(), store, {});
  rail.start();
  const railEl = env.document.body.querySelector('[data-dsh-anno-outline]');
  const ticks = railEl.querySelector('[data-dsh-anno-outline-ticks]');
  const filter = railEl.querySelector('[data-dsh-anno-outline-filter]');
  const official = railEl.querySelector('[data-dsh-anno-outline-official]');

  assert.equal(railEl.getAttribute('aria-label'), '批注大纲');
  assert.equal(ticks.getAttribute('aria-label'), '批注轮次');
  assert.equal(filter.getAttribute('aria-label'), '仅看含批注');
  assert.equal(filter.title, '仅看含批注');
  // Hiding the official Navigator is the default, so the switch offers to show it.
  assert.equal(official.getAttribute('aria-checked'), 'true');
  assert.equal(official.getAttribute('aria-label'), '显示官方轮次导航（当前已隐藏）');
  assert.equal(official.title, '显示官方轮次导航（当前已隐藏）');

  // A live switch repaints copy on the nodes already mounted in the rail.
  assert.equal(api.setLocale('en'), 'en');
  rail.syncLocaleLabels();

  assert.equal(railEl.getAttribute('aria-label'), 'Annotation outline');
  assert.equal(ticks.getAttribute('aria-label'), 'Annotated turns');
  assert.equal(filter.getAttribute('aria-label'), 'Annotated only');
  assert.equal(filter.title, 'Annotated only');
  assert.equal(official.getAttribute('aria-label'), 'Show the official turn navigator (currently hidden)');
  assert.equal(official.title, 'Show the official turn navigator (currently hidden)');

  // The pressed state carries its own copy, in the new language as well.
  filter.dispatch('click');
  assert.equal(filter.getAttribute('aria-pressed'), 'true');
  assert.equal(filter.getAttribute('aria-label'), 'Show all (currently annotated only)');
  assert.equal(filter.title, 'Show all (currently annotated only)');

  rail.dispose();
});

// ============================ factory: interaction ============================
function createRailHarness(options = {}) {
  const env = makeEnv();
  const api = loadApi(env);
  const dom = buildDom(env.document);
  if (typeof options.setup === 'function') options.setup(dom);
  const store = seedStore(api);
  const calls = [];
  const actions = {
    scrollToElement(element) { calls.push(['scroll', element]); },
    flashElement(element) { calls.push(['flash', element]); },
    jumpToItem(item) { calls.push(['jump', item.id]); },
    openReader(item) { calls.push(['reader', item.id]); }
  };
  const host = makeHost(dom);
  const outlineState = {
    entries: options.outline ? (options.outline.entries || []) : [],
    loads: [],
    listener: null,
    unsubscribed: 0
  };
  if (options.outline) {
    host.turnOutline = () => outlineState.entries;
    host.subscribeTurnOutline = listener => {
      outlineState.listener = listener;
      return () => {
        outlineState.listener = null;
        outlineState.unsubscribed += 1;
      };
    };
    host.loadThrough = seq => {
      outlineState.loads.push(seq);
      return options.outline.load ? options.outline.load(seq, outlineState) : Promise.resolve(true);
    };
  }
  const lifetime = api.createLifetime();
  const rail = api.createOutlineRail(host, lifetime, store, actions);
  rail.start();
  const railEl = env.document.body.querySelector('[data-dsh-anno-outline]');
  return {env, api, dom, store, calls, lifetime, rail, railEl, host, outlineState};
}

const tick = (rail, turn) => rail.querySelector(`[data-dsh-anno-outline-tick="${turn}"]`);
const cardOf = rail => rail.querySelector('[data-dsh-anno-outline-card]');
const shownTurns = rail => rail.querySelectorAll('[data-dsh-anno-outline-turn]')
    .map(turn => turn.getAttribute('data-dsh-anno-outline-turn'));
const kindsIn = element => element.children.map(dot => dot.getAttribute('data-anno-kind'));
function fireTimersOfDelay(env, delay) {
  let fired = 0;
  for (const [id, entry] of [...env.timers.timers.entries()]) {
    if (entry.delay !== delay) continue;
    env.timers.timers.delete(id);
    entry.callback();
    fired += 1;
  }
  return fired;
}

const OUTLINE_ENTRIES = [
  {turn: 1, seq: 11, prompt: '第一轮的问题', response: '回复一'},
  {turn: 2, seq: 22, prompt: '第二轮的问题', response: '回复二'},
  {turn: 3, seq: 33, prompt: '第三轮的问题', response: '回复三'}
];

// A conversation whose older turns are not mounted: only turn 3 is in the DOM.
function detachTurnsOneAndTwo(dom) {
  dom.flow.removeChild(dom.user1);
  dom.flow.removeChild(dom.assistant1);
  dom.flow.removeChild(dom.user2);
  dom.flow.removeChild(dom.assistant2);
}

function appendTurnRow(env, dom, turn, kind, text) {
  const row = new FakeElement('div');
  row.setAttribute('data-chat-flow-kind', kind);
  row.setAttribute('data-chat-turn', String(turn));
  row.setAttribute('data-chat-node-key', `${kind}${turn}`);
  row.rect = {left: 100, top: 100 + turn * 10, right: 1100, bottom: 120 + turn * 10, width: 1000, height: 20};
  row.appendChild(new FakeText(text));
  dom.flow.appendChild(row);
  return row;
}

test('ladder keeps all main turns while hover shows only one anchored card', () => {
  const {railEl, env, rail} = createRailHarness();
  const railNav = railEl.querySelector('[data-dsh-anno-outline-ticks]');
  const card = cardOf(railEl);
  assert.deepEqual(railNav.children.map(node => node.getAttribute('data-dsh-anno-outline-tick')), ['1', '2', '3']);
  assert.match(tick(railEl, 1).className, /is-active/);
  assert.deepEqual(kindsIn(tick(railEl, 1)), ['pending', 'note']);
  assert.deepEqual(kindsIn(tick(railEl, 2)), ['sent']);
  assert.equal(card.style.display, 'none');
  railEl.rect = {top: 68, bottom: 692, width: 40, height: 624};
  railNav.rect = {top: 340, bottom: 373, width: 40, height: 33};
  tick(railEl, 1).rect = {top: 340, height: 11};
  tick(railEl, 2).rect = {top: 351, height: 11};
  card.rect = {height: 100};
  tick(railEl, 1).dispatch('mouseenter');
  assert.equal(card.style.display, 'grid');
  assert.equal(card.style.top, '263px');
  assert.equal(card.querySelector('.dshAnnoOutlineTurnNo').textContent, '#1');
  assert.equal(card.querySelector('.dshAnnoOutlinePrompt').textContent, '第一轮的问题');
  assert.equal(card.querySelector('.dshAnnoOutlineFoot'), null);
  assert.equal(card.querySelector('.dshAnnoOutlineControls').querySelectorAll('.dshAnnoOutlineIconBtn').length, 4);
  assert.deepEqual(shownTurns(railEl), ['1']);
  assert.deepEqual(card.querySelectorAll('[data-dsh-anno-outline-heading]').map(row => row.getAttribute('data-level')), ['1', '2']);
  tick(railEl, 2).dispatch('mouseenter');
  assert.equal(card.style.top, '274px');
  assert.deepEqual(shownTurns(railEl), ['2']);
  assert.equal(card.querySelector('[data-dsh-anno-outline-item="2-1"]').getAttribute('data-anno-kind'), 'sent');
  const hoverTarget = tick(railEl, 2);
  rail.refresh();
  assert.equal(tick(railEl, 2), hoverTarget, 'refreshing unchanged data does not replace the hover target');
  assert.equal(env.timers.timers.size, 0);
});

test('ladder merges native trigger rows into human turns and preserves the merged headings and dots', () => {
  const {railEl, dom, rail, store} = createRailHarness();
  dom.user2.setAttribute('data-chat-flow-kind', 'turn-trigger');
  dom.user2.textContent = '子代理通知';
  store.add(annotate('4-1', {sourceTurn: 2, heading: '结论'}));
  rail.refresh();
  assert.equal(tick(railEl, 2), null);
  assert.deepEqual(kindsIn(tick(railEl, 1)), ['pending', 'sent', 'note']);
  tick(railEl, 1).dispatch('mouseenter');
  assert.deepEqual(shownTurns(railEl), ['1']);
  const merged = railEl.querySelector('[data-dsh-anno-outline-heading="a2:1:1"]');
  assert.ok(merged.querySelector('[data-dsh-anno-outline-item="4-1"]'));
});

test('outline clicks route tick and heading jumps and capsule Reader actions', () => {
  const {railEl, dom, calls} = createRailHarness();
  tick(railEl, 1).dispatch('mouseenter');
  tick(railEl, 1).dispatch('click');
  assert.deepEqual(calls[0], ['flash', dom.user1]);
  const headingRow = railEl.querySelector('[data-dsh-anno-outline-heading="a1:1:1"]');
  headingRow.querySelector('button').dispatch('click');
  assert.deepEqual(calls[1], ['scroll', dom.h1turn1]);
  const item = headingRow.querySelector('[data-dsh-anno-outline-item="1-1"]');
  assert.equal(item.textContent, '1-1');
  assert.equal(item.hasAttribute('title'), false);
  item.dispatch('click');
  assert.deepEqual(calls[2], ['jump', '1-1']);
  item.dispatch('contextmenu');
  assert.deepEqual(calls[3], ['reader', '1-1']);
});

test('outline hover grace allows entering the card, and pin retains the chosen turn', () => {
  const {railEl, env} = createRailHarness();
  const card = cardOf(railEl);
  tick(railEl, 1).dispatch('mouseenter');
  railEl.dispatch('mouseleave');
  assert.deepEqual(env.timers.pendingDelays(), [180]);
  card.dispatch('mouseenter');
  env.timers.fireAll();
  assert.equal(card.style.display, 'grid');
  const pin = card.querySelector('[data-dsh-anno-outline-pin]');
  pin.dispatch('click');
  tick(railEl, 2).dispatch('mouseenter');
  railEl.dispatch('mouseleave');
  env.timers.fireAll();
  assert.deepEqual(shownTurns(railEl), ['1']);
  assert.equal(card.style.display, 'grid');
  pin.dispatch('click');
  tick(railEl, 2).dispatch('focus');
  assert.deepEqual(shownTurns(railEl), ['2']);
  env.document.activeElement = tick(railEl, 2);
  railEl.dispatch('mouseleave');
  env.timers.fireAll();
  assert.equal(card.style.display, 'none');
});

test('only-annotation toggling filters the current card without changing the ladder', () => {
  const {railEl} = createRailHarness();
  tick(railEl, 1).dispatch('mouseenter');
  const only = railEl.querySelector('[data-dsh-anno-outline-filter="annotated"]');
  only.dispatch('click');
  assert.equal(only.getAttribute('aria-pressed'), 'true');
  assert.equal(railEl.querySelectorAll('[data-dsh-anno-outline-heading]').length, 1);
  tick(railEl, 3).dispatch('mouseenter');
  assert.match(cardOf(railEl).textContent, /本轮没有批注/);
  assert.equal(railEl.querySelectorAll('[data-dsh-anno-outline-tick]').length, 3);
  only.dispatch('click');
  assert.equal(only.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(shownTurns(railEl), ['3']);
});

test('eleven annotations stay inline, while twelve become expandable counts and a wrapping pill group', () => {
  const {railEl, store, rail} = createRailHarness();
  const heading = {sourceTurn: 1, heading: '标题一'};
  // seedStore already adds '1-1' under 标题一; add 10 more to reach 11 (inline).
  for (let i = 2; i <= 7; i += 1) store.add(annotate('1-' + i, heading));
  for (let i = 8; i <= 9; i += 1) store.add(annotate('1-' + i, {...heading, sentAt: 5}));
  store.add(annotate('N1-2', heading));
  store.add(annotate('N1-3', heading));
  rail.refresh();
  tick(railEl, 1).dispatch('mouseenter');
  const headingRow = () => railEl.querySelector('[data-dsh-anno-outline-heading="a1:1:1"]');
  assert.equal(headingRow().querySelectorAll('.dshAnnoOutlineItem').length, 11);
  assert.equal(headingRow().querySelector('[data-dsh-anno-outline-disclosure]'), null);
  // Adding the 12th annotation crosses OUTLINE_COLLAPSE_THRESHOLD (12).
  store.add(annotate('N1-4', heading));
  rail.refresh();
  assert.deepEqual(kindsIn(tick(railEl, 1)), ['pending', 'sent', 'note']);
  const toggle = headingRow().querySelector('[data-dsh-anno-outline-disclosure]');
  const pills = headingRow().querySelector('.dshAnnoOutlinePills');
  assert.ok(toggle);
  assert.deepEqual(toggle.children.map(badge => [badge.getAttribute('data-anno-kind'), badge.textContent]),
      [['pending', '7'], ['sent', '2'], ['note', '3']]);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(pills.hidden, true);
  toggle.dispatch('click');
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(pills.hidden, false);
  assert.equal(pills.children.length, 12);
  toggle.dispatch('click');
  assert.equal(pills.hidden, true);
});

test('scroll tracks the active tick and heading without switching the hovered card', () => {
  const {railEl, dom, env} = createRailHarness();
  const baseTops = [
    dom.user1, dom.assistant1, dom.h1turn1, dom.h2turn1,
    dom.user2, dom.assistant2, dom.h1turn2,
    dom.user3, dom.assistant3, dom.h1turn3
  ].map(el => [el, el.rect.top, el.rect.bottom]);
  function scrollTo(top) {
    dom.scroller.scrollTop = top;
    for (const [el, origTop, origBottom] of baseTops)
      el.rect = {...el.rect, top: origTop - top, bottom: origBottom - top};
    env.document.dispatch('scroll');
    env.timers.fireAll();
  }
  tick(railEl, 2).dispatch('mouseenter');
  const heading = railEl.querySelector('[data-dsh-anno-outline-heading="a2:1:1"]');
  assert.doesNotMatch(heading.className, /is-active/);
  // Reading line is scroller.top (60) + 80 = 140; at scrollTop 460, user2
  // (origTop 500) is at 40 <= 140 and h1turn2 (origTop 600) is at 140 <= 140.
  scrollTo(460);
  assert.match(tick(railEl, 2).className, /is-active/);
  assert.match(heading.className, /is-active/);
  // At scrollTop 660, user3 (origTop 720) is at 60 <= 140.
  scrollTo(660);
  assert.match(tick(railEl, 3).className, /is-active/);
  assert.doesNotMatch(heading.className, /is-active/);
  assert.deepEqual(shownTurns(railEl), ['2']);
});

test('outline rail hides itself when the scrollport is too short', () => {
  const {railEl, dom, rail} = createRailHarness();
  dom.scroller.rect = {left: 40, top: 60, right: 1240, bottom: 160, width: 1200, height: 100};
  rail.refresh();
  assert.equal(railEl.style.display, 'none');
  assert.equal(railEl.hasAttribute('data-dsh-anno-outline-ready'), false);
});

test('outline rail hides itself when the conversation has no turns', () => {
  const env = makeEnv();
  const api = loadApi(env);
  const document = env.document;
  const root = document.createElement('div');
  root.setAttribute('data-conversation-session', 's1');
  document.body.appendChild(root);
  const scroller = document.createElement('div');
  scroller.setAttribute('data-conversation-scroll', '');
  scroller.rect = {left: 40, top: 60, right: 1240, bottom: 800, width: 1200, height: 740};
  scroller.scrollHeight = 1600;
  scroller.clientHeight = 740;
  root.appendChild(scroller);
  const composer = document.createElement('div');
  composer.setAttribute('data-composer-seat', '');
  composer.rect = {left: 400, top: 700, right: 1040, bottom: 880, width: 640, height: 180};
  root.appendChild(composer);
  const host = {
    currentSessionRoot() { return root; },
    sessionId() { return 's1'; },
    scrollContainer() { return scroller; },
    composerSeat() { return composer; },
    query(selector) { return root.querySelector(selector); },
    queryAll(selector) { return root.querySelectorAll(selector); },
    inSession() { return true; }
  };
  const store = api.createStore();
  store.load('s1');
  const lifetime = api.createLifetime();
  const rail = api.createOutlineRail(host, lifetime, store, {});
  rail.start();
  const railEl = document.body.querySelector('[data-dsh-anno-outline]');
  assert.ok(railEl);
  assert.equal(railEl.style.display, 'none');
  rail.dispose();
});

// ============================ responsePreview & redesign ============================
test('outlineResponseText skips reasoning/tool chrome and caps preview at 120 chars', () => {
  const api = loadApi();
  const block = fakeElement('div');
  const think = fakeElement('div');
  think.setAttribute('data-variant', 'think');
  think.appendChild(new FakeText('内部思考不应出现'));
  block.appendChild(think);

  const proc = fakeElement('div');
  proc.setAttribute('data-step-process', '');
  proc.appendChild(new FakeText('工具调用摘要不应出现'));
  block.appendChild(proc);

  const p1 = fakeElement('p');
  p1.appendChild(new FakeText('第一段'));
  const strong = fakeElement('strong');
  strong.appendChild(new FakeText('加粗正文'));
  p1.appendChild(strong);
  const tag = fakeElement('sup');
  tag.className = 'dshAnnoTag';
  tag.appendChild(new FakeText('[1-1]'));
  p1.appendChild(tag);
  block.appendChild(p1);

  const p2 = fakeElement('p');
  p2.appendChild(new FakeText('第二段总结'));
  block.appendChild(p2);

  assert.equal(api.outlineResponseText(block), '第一段加粗正文 第二段总结');

  const reasoningSeat = fakeElement('div');
  reasoningSeat.setAttribute('data-chat-group-part', 'reasoning');
  reasoningSeat.appendChild(new FakeText('纯思考行'));
  assert.equal(api.outlineResponseText(reasoningSeat), '');

  const longBlock = fakeElement('div');
  longBlock.appendChild(new FakeText('字'.repeat(160)));
  const clipped = api.outlineResponseText(longBlock);
  assert.equal(clipped.length, 120);
  assert.ok(clipped.endsWith('…'));
});

test('mergeOutlineTurns keeps the last non-empty responsePreview across merged subagent turns', () => {
  const api = loadApi();
  const turns = [
    {turn: 1, userTexts: ['请分析'], messageKeys: ['u1', 'a1'], headings: [], responsePreview: '初步分析'},
    {turn: 2, hasTrigger: true, messageKeys: ['a2'], headings: [], responsePreview: ''},
    {turn: 3, hasTrigger: true, messageKeys: ['a3'], headings: [], responsePreview: '最终汇总结论'}
  ];
  const merged = api.mergeOutlineTurns(turns);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].responsePreview, '最终汇总结论');
  const tree = api.buildOutlineTree(merged, [], {});
  assert.equal(tree.turns[0].responsePreview, '最终汇总结论');
});

test('headingless turns display assistant response preview instead of empty placeholder, with optional pills', () => {
  const {railEl, dom, store, rail} = createRailHarness();
  // Remove headings from turn 3 so it becomes a headingless turn with plain assistant prose.
  dom.assistant3.children = [];
  const think = new FakeElement('div');
  think.setAttribute('data-variant', 'think');
  think.appendChild(new FakeText('不该展示的思考'));
  dom.assistant3.appendChild(think);
  const p = new FakeElement('p');
  p.appendChild(new FakeText('这是无标题轮次的助手回复摘要正文'));
  dom.assistant3.appendChild(p);
  rail.refresh();

  const card = cardOf(railEl);
  const body = card.querySelector('[data-dsh-anno-outline-body]');
  tick(railEl, 3).dispatch('mouseenter');
  assert.equal(body.style.display, '');
  const resp = card.querySelector('[data-dsh-anno-outline-response]');
  assert.ok(resp);
  assert.equal(resp.textContent, '这是无标题轮次的助手回复摘要正文');
  assert.doesNotMatch(card.textContent, /本轮没有标题或批注|不该展示的思考/);

  // Adding annotations to a headingless turn shows them directly beneath the response preview.
  store.add(annotate('3-1', {sourceTurn: 3, messageKey: 'a3'}));
  rail.refresh();
  assert.ok(card.querySelector('[data-dsh-anno-outline-response]'));
  assert.ok(card.querySelector('[data-dsh-anno-outline-item="3-1"]'));

  // A headingless turn with neither response prose nor annotations omits the body completely.
  dom.assistant3.children = [];
  store.remove('3-1');
  rail.refresh();
  assert.equal(body.style.display, 'none');
  assert.equal(body.children.length, 0);
  assert.doesNotMatch(card.textContent, /本轮没有标题或批注/);
});

test('outline styles align with official TurnNavigator tokens with no dividers or footer', () => {
  const css = source('styles');
  const card = /\.dshAnnoOutlineCard\s*\{([^}]+)\}/.exec(css)[1];
  assert.match(card, /left: 26px;/);
  assert.match(card, /width: 280px;/);
  assert.match(card, /padding: 10px 12px;/);
  assert.match(card, /border: 0;/);
  assert.match(card, /border-radius: var\(--dsw-radius-lg, 12px\);/);
  assert.match(card, /background: var\(--dsw-alias-bg-layer-1/);
  assert.match(card, /box-shadow: var\(--dsw-elevation-panel/);
  assert.doesNotMatch(css, /\.dshAnnoOutlineFoot\b/);
  const head = /\.dshAnnoOutlineHead\s*\{([^}]+)\}/.exec(css)[1];
  assert.doesNotMatch(head, /border-bottom/);
  assert.match(css, /\.dshAnnoOutlinePrompt\s*\{[^}]*text-overflow: ellipsis;\s*white-space: nowrap;/);
  assert.match(css, /\.dshAnnoOutlineResponse\s*\{[^}]*-webkit-line-clamp: 3;/);
  assert.match(css, /\.dshAnnoOutline button\.dshAnnoOutlineTick\s*\{[^}]*height: 10px;/);
  assert.match(css, /\.dshAnnoOutlineTick::before\s*\{[^}]*width: 12px;/);
  assert.match(css, /\.dshAnnoOutlineTick:hover::before\s*\{[^}]*width: 16px;/);
  assert.match(css, /\.dshAnnoOutlineTick\.is-active::before\s*\{[^}]*width: 20px;/);
  const railRule = /\.dshAnnoOutline\s*\{([^}]+)\}/.exec(css)[1];
  assert.doesNotMatch(railRule, /transition/);
  const anchoredRule = /\.dshAnnoOutline\.is-anchored\s*\{([^}]+)\}/.exec(css)[1];
  assert.match(anchoredRule, /position: absolute;/);
  assert.match(anchoredRule, /left: 12px;/);
});

test('outline rail mounts inside positioned [data-conversation-content] with absolute left:12px and disposes cleanly', () => {
  const env = makeEnv();
  const positioned = new WeakMap();
  env.window.getComputedStyle = el => ({position: positioned.get(el) || 'static'});
  const api = loadApi(env);
  const dom = buildDom(env.document);

  // Wrap scroller in a positioned [data-conversation-content] container, matching ConversationContent.tsx.
  const content = env.document.createElement('div');
  content.setAttribute('data-conversation-content', '');
  content.rect = {left: 260, top: 48, right: 1440, bottom: 880, width: 1180, height: 832};
  positioned.set(content, 'relative');
  dom.root.removeChild(dom.scroller);
  dom.root.appendChild(content);
  content.appendChild(dom.scroller);
  dom.scroller.rect = {left: 260, top: 60, right: 1440, bottom: 800, width: 1180, height: 740};

  const store = seedStore(api);
  const lifetime = api.createLifetime();
  const rail = api.createOutlineRail(makeHost(dom), lifetime, store, {});
  rail.start();

  const railEl = content.querySelector('[data-dsh-anno-outline]');
  assert.ok(railEl, 'rail mounts inside [data-conversation-content]');
  assert.equal(railEl.parentElement, content);
  assert.equal(env.document.body.children.includes(railEl), false, 'not mounted on document.body');
  assert.match(railEl.className, /\bis-anchored\b/);
  assert.equal(railEl.style.position, 'absolute');
  assert.equal(railEl.style.left, '12px');
  // safeTop = max(8, scroller.top + 8) = 68; localTop = 68 - content.top(48) = 20.
  assert.equal(railEl.style.top, '20px');
  assert.equal(railEl.style.height, '624px');

  // Even when the sidebar collapses/expands and content.left shifts, rail left stays 12px.
  content.rect = {left: 0, top: 48, right: 1180, bottom: 880, width: 1180, height: 832};
  dom.scroller.rect = {left: 0, top: 60, right: 1180, bottom: 800, width: 1180, height: 740};
  rail.refresh();
  assert.equal(railEl.parentElement, content);
  assert.equal(railEl.style.position, 'absolute');
  assert.equal(railEl.style.left, '12px');

  // resetSession detaches from the conversation container without leaving orphans.
  rail.resetSession();
  assert.equal(content.querySelector('[data-dsh-anno-outline]'), null);
  assert.equal(env.document.querySelector('[data-dsh-anno-outline]'), null);

  // Re-refreshing remounts cleanly into [data-conversation-content].
  rail.refresh();
  assert.equal(content.querySelector('[data-dsh-anno-outline]'), railEl);
  assert.equal(railEl.style.position, 'absolute');
  assert.equal(railEl.style.left, '12px');

  // dispose removes the rail completely.
  rail.dispose();
  assert.equal(content.querySelector('[data-dsh-anno-outline]'), null);
  assert.equal(env.document.querySelector('[data-dsh-anno-outline]'), null);
});

test('outline rail falls back to document.body fixed when [data-conversation-content] is static or absent', () => {
  const env = makeEnv();
  env.window.getComputedStyle = () => ({position: 'static'});
  const api = loadApi(env);
  const dom = buildDom(env.document);

  const content = env.document.createElement('div');
  content.setAttribute('data-conversation-content', '');
  dom.root.removeChild(dom.scroller);
  dom.root.appendChild(content);
  content.appendChild(dom.scroller);

  const store = seedStore(api);
  const lifetime = api.createLifetime();
  const rail = api.createOutlineRail(makeHost(dom), lifetime, store, {});
  rail.start();

  const railEl = env.document.body.querySelector('[data-dsh-anno-outline]');
  assert.ok(railEl);
  assert.equal(railEl.parentElement, env.document.body);
  assert.doesNotMatch(railEl.className, /\bis-anchored\b/);
  assert.equal(railEl.style.position, 'fixed');
  assert.equal(railEl.style.left, '46px');
  rail.dispose();
  assert.equal(env.document.querySelector('[data-dsh-anno-outline]'), null);
});

// ============================ full turn outline ============================
test('normalizeTurnOutline narrows the projection wire value', () => {
  const api = loadApi();
  assert.deepEqual(api.normalizeTurnOutline(null), []);
  assert.deepEqual(api.normalizeTurnOutline('nope'), []);
  const entries = api.normalizeTurnOutline([
    {turn: 0, seq: 9, prompt: 'turn zero', response: ''},
    {turn: 1, seq: 10, prompt: 'p', response: 'r'},
    {turn: 1, seq: 11, prompt: 'duplicate', response: 'duplicate'},
    {turn: -1, seq: 12, prompt: 'negative turn', response: ''},
    {turn: 2, seq: -1, prompt: 'negative seq', response: ''},
    {turn: 2.5, seq: 13, prompt: 'fractional', response: ''},
    {turn: 3, seq: Number.MAX_SAFE_INTEGER + 2, prompt: 'unsafe seq', response: ''},
    {turn: '5', seq: 15, prompt: 'string turn', response: ''},
    {turn: 4, seq: 14, prompt: 7, response: null},
    null,
    'entry'
  ]);
  assert.deepEqual(entries, [
    {turn: 0, seq: 9, prompt: 'turn zero', response: ''},
    {turn: 1, seq: 10, prompt: 'p', response: 'r'},
    {turn: 4, seq: 14, prompt: '', response: ''}
  ]);
});

test('mergeTurnSources keeps DOM anchors and previews, adds unloaded outline turns', () => {
  const api = loadApi();
  const element = fakeElement('div');
  const heading = {id: 'a2:1:1', level: 1, text: '标题', element: fakeElement('h1')};
  const domTurns = [
    {turn: 2, promptPreview: '', responsePreview: '', element,
      headings: [heading], messageKeys: ['a2'], topRatio: .4, loaded: true},
    {turn: 3, promptPreview: 'DOM 第三轮', responsePreview: '', element: fakeElement('div'),
      headings: [], messageKeys: ['a3'], topRatio: .8, loaded: true}
  ];
  const outline = [
    {turn: 0, seq: 5, prompt: 'turn zero', response: ''},
    {turn: 1, seq: 10, prompt: '第一轮问题', response: '第一轮回答'},
    {turn: 2, seq: 20, prompt: '轮廓第二轮', response: '轮廓第二答'},
    {turn: 3, seq: 30, prompt: '轮廓第三轮', response: '轮廓第三答'}
  ];
  const merged = api.mergeTurnSources(domTurns, outline);
  assert.deepEqual(merged.map(turn => turn.turn), [1, 2, 3]);
  assert.equal(merged[0].loaded, false);
  assert.equal(merged[0].seq, 10);
  assert.equal(merged[0].element, null);
  assert.equal(merged[0].promptPreview, '第一轮问题');
  assert.equal(merged[0].responsePreview, '第一轮回答');
  assert.deepEqual(merged[0].userTexts, ['第一轮问题']);
  assert.equal(merged[0].hasHumanPreview, true);
  assert.equal(merged[1].loaded, true);
  assert.equal(merged[1].seq, 20);
  assert.equal(merged[1].element, element);
  assert.equal(merged[1].headings[0], heading);
  assert.deepEqual(merged[1].messageKeys, ['a2']);
  assert.equal(merged[1].promptPreview, '轮廓第二轮', 'an empty DOM preview falls back to the outline');
  assert.equal(merged[1].responsePreview, '轮廓第二答');
  assert.equal(merged[2].promptPreview, 'DOM 第三轮', 'the DOM preview wins when present');
  assert.equal(merged[2].responsePreview, '轮廓第三答');

  const domOnly = api.mergeTurnSources(domTurns, null);
  assert.deepEqual(domOnly.map(turn => turn.turn), [2, 3]);
  assert.equal(domOnly[0].loaded, true);
  const outlineOnly = api.mergeTurnSources([], outline);
  assert.deepEqual(outlineOnly.map(turn => turn.turn), [1, 2, 3]);
  assert.ok(outlineOnly.every(turn => turn.loaded === false && turn.element === null));
});

test('automation merges keep an unloaded group with the smallest seq until a member loads', () => {
  const api = loadApi();
  const turns = [
    {turn: 2, userTexts: ['真人问题'], messageKeys: ['u2'], headings: [],
      promptPreview: '真人问题', responsePreview: '', loaded: false, seq: 22},
    {turn: 3, hasTrigger: true, messageKeys: ['a3'], headings: [],
      responsePreview: '子代理答复', loaded: false, seq: 33},
    {turn: 5, userTexts: ['真人问题二'], messageKeys: ['u5'], headings: [],
      promptPreview: '真人问题二', responsePreview: '', loaded: false, seq: 55},
    {turn: 6, hasTrigger: true, messageKeys: ['a6'], headings: [],
      responsePreview: '最终答复', loaded: true, seq: 66}
  ];
  const merged = api.mergeOutlineTurns(turns);
  assert.deepEqual(merged.map(turn => turn.turn), [2, 5]);
  assert.equal(merged[0].loaded, false);
  assert.equal(merged[0].seq, 22, 'the main turn start seq is the load target');
  assert.equal(merged[0].mergedTurns.length, 1);
  assert.equal(merged[1].loaded, true, 'any loaded member loads the whole group');
  assert.equal(merged[1].seq, 55);
  const tree = api.buildOutlineTree(merged, [], {});
  assert.equal(tree.turns[0].loaded, false);
  assert.equal(tree.turns[0].seq, 22);
  assert.equal(tree.turns[1].loaded, true);
});

test('outline-only turns render as unloaded ticks with prompt, response, hint and annotations', () => {
  const {railEl, outlineState} = createRailHarness({
    setup: detachTurnsOneAndTwo,
    outline: {entries: OUTLINE_ENTRIES}
  });
  const nav = railEl.querySelector('[data-dsh-anno-outline-ticks]');
  assert.deepEqual(nav.children.map(node => node.getAttribute('data-dsh-anno-outline-tick')),
      ['1', '2', '3']);
  assert.ok(outlineState.listener, 'start() subscribes to the outline change feed');
  assert.equal(tick(railEl, 1).getAttribute('data-loaded'), 'false');
  assert.match(tick(railEl, 1).className, /is-unloaded/);
  assert.equal(tick(railEl, 3).getAttribute('data-loaded'), 'true');
  assert.doesNotMatch(tick(railEl, 3).className, /is-unloaded/);

  tick(railEl, 1).dispatch('mouseenter');
  const card = cardOf(railEl);
  assert.equal(card.querySelector('.dshAnnoOutlineTurnNo').textContent, '#1');
  assert.equal(card.querySelector('.dshAnnoOutlinePrompt').textContent, '第一轮的问题');
  assert.equal(card.querySelector('[data-dsh-anno-outline-response]').textContent, '回复一');
  const hint = card.querySelector('.dshAnnoOutlineLoadHint');
  assert.ok(hint, 'the card explains the turn is not loaded');
  assert.match(hint.textContent, /未加载 · 点击加载并跳转/);
  assert.equal(card.querySelector('[data-dsh-anno-outline-item="1-1"]').getAttribute('data-anno-kind'),
      'pending');

  tick(railEl, 3).dispatch('mouseenter');
  assert.equal(card.querySelector('.dshAnnoOutlineLoadHint'), null,
      'a loaded turn carries no load hint');
  assert.equal(shownTurns(railEl)[0], '3');
});

test('clicking an unloaded tick pages history through its seq and lands on the committed row', async () => {
  const pending = deferred();
  const {railEl, dom, env, calls, outlineState} = createRailHarness({
    setup: detachTurnsOneAndTwo,
    outline: {entries: OUTLINE_ENTRIES, load: () => pending.promise}
  });
  tick(railEl, 1).dispatch('click');
  assert.deepEqual(outlineState.loads, [11]);
  assert.equal(tick(railEl, 1).getAttribute('aria-busy'), 'true');
  assert.match(tick(railEl, 1).className, /is-busy/);
  assert.equal(calls.length, 0, 'nothing scrolls before the paged row commits');

  const row = appendTurnRow(env, dom, 1, 'user', '第一轮的问题');
  pending.resolve(true);
  await pending.promise;
  await Promise.resolve();

  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'flash');
  assert.equal(calls[0][1], row);
  assert.equal(tick(railEl, 1).getAttribute('data-loaded'), 'true');
  assert.equal(tick(railEl, 1).getAttribute('aria-busy'), null);
  assert.doesNotMatch(tick(railEl, 1).className, /is-busy/);
});

test('a failed load clears the busy mark without scrolling', async () => {
  const {railEl, calls} = createRailHarness({
    setup: detachTurnsOneAndTwo,
    outline: {entries: OUTLINE_ENTRIES, load: () => Promise.reject(new Error('boom'))}
  });
  tick(railEl, 1).dispatch('click');
  assert.match(tick(railEl, 1).className, /is-busy/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(tick(railEl, 1).getAttribute('aria-busy'), null);
  assert.doesNotMatch(tick(railEl, 1).className, /is-busy/);
  assert.equal(calls.length, 0);
});

test('a load the host refuses with false clears the busy mark without the retry chain', async () => {
  const {railEl, calls, env} = createRailHarness({
    setup: detachTurnsOneAndTwo,
    outline: {entries: OUTLINE_ENTRIES, load: () => Promise.resolve(false)}
  });
  tick(railEl, 1).dispatch('click');
  assert.equal(tick(railEl, 1).getAttribute('aria-busy'), 'true');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(tick(railEl, 1).getAttribute('aria-busy'), null);
  assert.doesNotMatch(tick(railEl, 1).className, /is-busy/);
  assert.deepEqual(env.timers.pendingDelays(), [],
      'an explicit refusal never enters the 55x60ms landing window');
  assert.equal(calls.length, 0);
});

test('a legacy loader that resolves undefined still waits for its row and lands', async () => {
  const {railEl, dom, env, calls} = createRailHarness({
    setup: detachTurnsOneAndTwo,
    outline: {entries: OUTLINE_ENTRIES, load: () => Promise.resolve(undefined)}
  });
  tick(railEl, 1).dispatch('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(env.timers.pendingDelays(), [60], 'undefined is not a refusal');
  const row = appendTurnRow(env, dom, 1, 'user', '第一轮的问题');
  env.timers.fireAll();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], row);
});

test('a session rebind cancels a late load and then rebinds the outline feed', async () => {
  const pending = deferred();
  const {railEl, rail, dom, env, calls, outlineState} = createRailHarness({
    setup: detachTurnsOneAndTwo,
    outline: {entries: OUTLINE_ENTRIES, load: () => pending.promise}
  });
  assert.ok(outlineState.listener);
  tick(railEl, 1).dispatch('click');
  rail.resetSession();
  assert.equal(outlineState.listener, null, 'resetSession releases the old feed');
  assert.equal(outlineState.unsubscribed, 1);
  appendTurnRow(env, dom, 1, 'user', '第一轮的问题');
  pending.resolve(true);
  await pending.promise;
  await Promise.resolve();
  assert.equal(calls.length, 0, 'a stale session epoch never scrolls');

  rail.refresh();
  assert.ok(outlineState.listener, 'refresh rebinds the current session feed');
  assert.equal(tick(railEl, 1).getAttribute('data-loaded'), 'true');
  assert.equal(tick(railEl, 1).getAttribute('aria-busy'), null);
});

test('the outline change feed schedules one debounced refresh', () => {
  const {env, railEl, outlineState} = createRailHarness({
    setup: detachTurnsOneAndTwo,
    outline: {entries: OUTLINE_ENTRIES}
  });
  assert.deepEqual(env.timers.pendingDelays(), []);
  outlineState.entries = OUTLINE_ENTRIES.concat([
    {turn: 4, seq: 44, prompt: '第四轮的问题', response: '回复四'}
  ]);
  outlineState.listener();
  assert.deepEqual(env.timers.pendingDelays(), [120]);
  env.timers.fireAll();
  assert.deepEqual(railEl.querySelectorAll('[data-dsh-anno-outline-tick]')
      .map(node => node.getAttribute('data-dsh-anno-outline-tick')), ['1', '2', '3', '4']);
  assert.equal(tick(railEl, 4).getAttribute('data-loaded'), 'false');
});

test('an unloaded merged group loads through the smallest seq of its members', () => {
  const {railEl, outlineState} = createRailHarness({
    setup(dom) {
      detachTurnsOneAndTwo(dom);
      dom.flow.removeChild(dom.user3);
      dom.flow.removeChild(dom.assistant3);
    },
    outline: {entries: [
      {turn: 1, seq: 11, prompt: '第一轮的问题', response: '回复一'},
      {turn: 2, seq: 22, prompt: '真人问题', response: ''},
      {turn: 3, seq: 33, prompt: 'Agent lead sent a message: done', response: '子代理答复'},
      {turn: 4, seq: 44, prompt: '真人第四轮', response: '回复四'}
    ]}
  });
  assert.deepEqual(railEl.querySelectorAll('[data-dsh-anno-outline-tick]')
      .map(node => node.getAttribute('data-dsh-anno-outline-tick')), ['1', '2', '4']);
  tick(railEl, 2).dispatch('click');
  assert.deepEqual(outlineState.loads, [22], 'the merged group jumps from its smallest seq');
});

test('unloaded outline entries with empty prompt merge into preceding human turn and keep prefix turns intact', () => {
  const api = loadApi();
  const entries = [
    {turn: 1, seq: 10, prompt: '提问A', response: '回复A'},
    {turn: 2, seq: 20, prompt: '', response: '后台通知'},
    {turn: 3, seq: 30, prompt: '提问B', response: '回复B'}
  ];
  const raw = api.mergeTurnSources([], entries);
  assert.equal(api.isSubagentTurn(raw[0]), false);
  assert.equal(api.isSubagentTurn(raw[1]), true, 'unloaded empty-prompt entry is automation');
  assert.equal(api.isSubagentTurn(raw[2]), false);

  const merged = api.mergeOutlineTurns(raw);
  assert.deepEqual(merged.map(turn => turn.turn), [1, 3]);
  assert.equal(merged[0].seq, 10, 'keeps smallest seq in group');
  assert.equal(merged[0].responsePreview, '后台通知', 'keeps latest response preview');
  assert.equal(merged[0].mergedTurns.length, 1);
  assert.equal(merged[0].mergedTurns[0].turn, 2);

  // An unloaded empty-prompt turn before any human turn is preserved intact.
  const prefixMerged = api.mergeOutlineTurns(api.mergeTurnSources([], [
    {turn: 1, seq: 5, prompt: '', response: '系统启动'},
    {turn: 2, seq: 10, prompt: '提问A', response: '回复A'}
  ]));
  assert.deepEqual(prefixMerged.map(turn => turn.turn), [1, 2]);
  assert.equal(prefixMerged[0].seq, 5);
  assert.equal(prefixMerged[0].responsePreview, '系统启动');

  // End-to-end rail rendering: only #1 and #3 ticks appear; clicking #1 loads seq 10.
  const {railEl, outlineState} = createRailHarness({
    setup(dom) {
      detachTurnsOneAndTwo(dom);
      dom.flow.removeChild(dom.user3);
      dom.flow.removeChild(dom.assistant3);
    },
    outline: {entries}
  });
  assert.deepEqual(railEl.querySelectorAll('[data-dsh-anno-outline-tick]')
      .map(node => node.getAttribute('data-dsh-anno-outline-tick')), ['1', '3']);
  tick(railEl, 1).dispatch('mouseenter');
  assert.equal(cardOf(railEl).querySelector('[data-dsh-anno-outline-response]').textContent, '后台通知');
  tick(railEl, 1).dispatch('click');
  assert.deepEqual(outlineState.loads, [10]);
});

test('outline layering stays under host overlays and mirrors official unloaded/busy marks', () => {
  const css = source('styles');
  const railRule = /^\.dshAnnoOutline \{([^}]+)\}/m.exec(css)[1];
  assert.match(railRule, /z-index: 20;/, 'the fixed fallback stays below Settings (1000)');
  const anchoredRule = /^\.dshAnnoOutline\.is-anchored \{([^}]+)\}/m.exec(css)[1];
  assert.match(anchoredRule, /z-index: 7;/, 'the anchored rail matches the official .slot layer');
  assert.match(css, /\.dshAnnoOutlineTick\.is-unloaded::before\s*\{[^}]*width: 8px;[^}]*opacity: \.6;/);
  assert.match(css, /\.dshAnnoOutlineTick\.is-unloaded:hover::before\s*\{[^}]*width: 16px;[^}]*opacity: 1;/);
  assert.match(css, /\.dshAnnoOutlineTick\.is-unloaded\.is-active::before\s*\{[^}]*width: 20px;[^}]*opacity: 1;/);
  assert.match(css, /\.dshAnnoOutlineTick\.is-busy::before\s*\{[^}]*animation: dshAnnoOutlineTickBusy/);
  assert.match(css, /@keyframes dshAnnoOutlineTickBusy\s*\{[\s\S]*?50% \{ opacity: \.35; \}/);
  const hintRule = /\.dshAnnoOutlineLoadHint\s*\{([^}]+)\}/.exec(css)[1];
  assert.match(hintRule, /opacity: \.72;/);
  assert.match(hintRule, /--dsw-alias-label-caption/);
});

// ============================ host adapter ============================
test('annotation host exposes the turnOutline projection, change feed and jump loader', async () => {
  const env = makeEnv();
  const api = loadHostApi(env);
  const lifetime = api.createLifetime();
  const entries = [{turn: 1, seq: 7, prompt: 'p', response: 'r'}];
  const subscribed = [];
  const loads = [];
  let released = 0;
  const face = {
    getSnapshot() { return entries; },
    subscribe(listener) {
      subscribed.push(listener);
      return () => { released += 1; };
    }
  };
  const session = {
    projections: {faceOf(key) {
      assert.equal(key, 'turnOutline');
      return face;
    }},
    loadThrough(seq) {
      loads.push(seq);
      return Promise.resolve();
    }
  };
  const ctx = {sessions: {binding(id) {
    assert.equal(id, 's1');
    return {sessionId: id, session};
  }}};
  const host = api.createAnnotationHost(ctx, {sessionId: 's1'}, lifetime);
  assert.equal(host.turnOutline(), entries);
  const listener = () => {};
  const release = host.subscribeTurnOutline(listener);
  assert.deepEqual(subscribed, [listener]);
  assert.equal(typeof release, 'function');
  assert.equal(await host.loadThrough(7), true);
  assert.deepEqual(loads, [7]);
  lifetime.resetSession();
  assert.equal(released, 1, 'the feed is session-scoped');
});

test('annotation host insertText never falls back to a scoped bail without a shell', () => {
  const env = makeEnv();
  const api = loadHostApi(env);
  const lifetime = api.createLifetime();
  const bails = [];
  const host = api.createAnnotationHost({
    sessions: {scope() { return {bail(command) { bails.push(command); return true; }}; }},
    conversation: {input: {for() { return null; }}}
  }, {sessionId: 's1'}, lifetime);
  assert.equal(host.insertText(null, '!2-1!', {start: 0, end: 0}), false,
      'a missing input shell is a failure, not a scoped bail');
  assert.deepEqual(bails, []);
  assert.equal(host.insertText({insertText: () => true}, '!2-1!'), true);
  assert.equal(host.insertText({insertText: () => false}, '!2-1!'), false);
});

test('annotation host turnOutline and loadThrough degrade safely', async () => {
  const env = makeEnv();
  const api = loadHostApi(env);
  const lifetime = api.createLifetime();
  const throwingBinding = api.createAnnotationHost(
      {sessions: {binding() { throw new Error('no binding'); }}}, {sessionId: 's1'}, lifetime);
  assert.equal(throwingBinding.turnOutline(), null);
  assert.equal(throwingBinding.subscribeTurnOutline(() => {}), undefined);
  assert.equal(await throwingBinding.loadThrough(3), false);

  const plain = api.createAnnotationHost(
      {sessions: {binding() { return {session: {}}; }}}, {sessionId: 's1'}, lifetime);
  assert.equal(plain.turnOutline(), null);
  assert.equal(plain.subscribeTurnOutline(() => {}), undefined);
  assert.equal(await plain.loadThrough(5), false);

  const legacy = api.createAnnotationHost({sessions: {binding() {
    return {projections: {faceOf() {
      return {getSnapshot() { return [{turn: 2, seq: 9}]; }};
    }}};
  }}}, {sessionId: 's1'}, lifetime);
  assert.deepEqual(legacy.turnOutline(), [{turn: 2, seq: 9}]);

  const throwingLoad = api.createAnnotationHost({sessions: {binding() {
    return {session: {loadThrough() { throw new Error('boom'); }}};
  }}}, {sessionId: 's1'}, lifetime);
  assert.equal(await throwingLoad.loadThrough(1), false);

  const unbound = api.createAnnotationHost(
      {sessions: {binding() { throw new Error('unbound'); }}}, {sessionId: null}, lifetime);
  assert.equal(unbound.turnOutline(), null);
  assert.equal(await unbound.loadThrough(1), false);

  const missingArray = api.createAnnotationHost({sessions: {binding() {
    return {session: {projections: {faceOf() {
      return {getSnapshot() { return {turns: []}; }};
    }}}};
  }}}, {sessionId: 's1'}, lifetime);
  assert.equal(missingArray.turnOutline(), null, 'a non-array wire value is not a ladder');
});

// ---------------------------- conversation root selection ----------------------------
function conversationRoot(document, sessionId, variant) {
  const root = document.createElement('div');
  root.setAttribute('data-conversation-content', '');
  root.setAttribute('data-conversation-session', sessionId);
  if (variant !== undefined) root.setAttribute('data-conversation-variant', variant);
  return root;
}

function appendScroller(document, parent) {
  const scroller = document.createElement('div');
  scroller.setAttribute('data-conversation-scroll', '');
  (parent || document.body).appendChild(scroller);
  return scroller;
}

function appendAssistantRow(document, parent, turn) {
  const row = document.createElement('div');
  row.setAttribute('data-chat-flow-kind', 'assistant');
  row.setAttribute('data-chat-turn', String(turn));
  row.setAttribute('data-chat-node-key', `row-${turn}`);
  parent.appendChild(row);
  return row;
}

// `ctx.uiSession.adapter.current` is the main-view Session binding: its `key`
// is the same Session id the mounted transcript root carries.
function mainViewCtx(key, listeners = new Set()) {
  return {
    listeners,
    get(name) {
      if (name !== 'uiSession') return undefined;
      return {
        adapter: {
          current: {
            getSnapshot: () => ({key}),
            subscribe(listener) {
              listeners.add(listener);
              return () => { listeners.delete(listener); };
            }
          }
        }
      };
    }
  };
}

test('annotation host binds the main conversation occurrence, never an embedded child chat', () => {
  const env = makeEnv();
  const api = loadHostApi(env);
  const embedded = conversationRoot(env.document, 'child', 'embedded');
  env.document.body.appendChild(embedded);
  const main = conversationRoot(env.document, 'main', 'main');
  env.document.body.appendChild(main);
  const host = api.createAnnotationHost({}, {sessionId: 'main'}, api.createLifetime());
  assert.equal(host.currentSessionRoot(), main,
      'an embedded occurrence earlier in document order never owns the plugin');
  assert.equal(host.currentSessionId(), 'main');
  assert.equal(host.currentSessionId(),
      host.currentSessionRoot().getAttribute('data-conversation-session'),
      'the root and the bound id come from the same element');
});

test('annotation host keeps pre-variant shells and refuses to adopt an embedded-only transcript', () => {
  const legacyEnv = makeEnv();
  const legacyApi = loadHostApi(legacyEnv);
  const legacyRoot = conversationRoot(legacyEnv.document, 'legacy');
  legacyEnv.document.body.appendChild(legacyRoot);
  const legacyHost = legacyApi.createAnnotationHost({}, {sessionId: 'legacy'},
      legacyApi.createLifetime());
  assert.equal(legacyHost.currentSessionRoot(), legacyRoot, 'shells without the variant attribute stay eligible');
  assert.equal(legacyHost.currentSessionId(), 'legacy');

  const embeddedEnv = makeEnv();
  const embeddedApi = loadHostApi(embeddedEnv);
  embeddedEnv.document.body.appendChild(conversationRoot(embeddedEnv.document, 'child', 'embedded'));
  const ctx = mainViewCtx('main');
  const host = embeddedApi.createAnnotationHost(ctx, {sessionId: 'main'},
      embeddedApi.createLifetime());
  assert.equal(host.currentSessionRoot(), null, 'an embedded occurrence is not the plugin transcript');
  assert.equal(host.currentSessionId(), 'main',
      'the main-view Session key replaces the embedded child id');
  assert.equal(ctx.listeners.size, 0, 'reading the key never retains a subscription');
});

test('annotation host resolves the Session id from the main view, then only legacy shells fall back', () => {
  const env = makeEnv();
  const api = loadHostApi(env);
  const fromMainView = api.createAnnotationHost(mainViewCtx('main-1'), {sessionId: ''},
      api.createLifetime());
  assert.equal(fromMainView.currentSessionId(), 'main-1');

  // An existing public source with no key means "no main Session": the older
  // persisted selection must not be consulted.
  env.localStorage.setItem('dsh.sessions.current', JSON.stringify({sessionId: 'persisted'}));
  const emptied = api.createAnnotationHost(mainViewCtx(undefined), {sessionId: ''},
      api.createLifetime());
  assert.equal(emptied.currentSessionId(), '', 'a keyless main binding never reads the legacy hint');
  const blank = api.createAnnotationHost(mainViewCtx(''), {sessionId: ''},
      api.createLifetime());
  assert.equal(blank.currentSessionId(), '', 'an empty main binding never reads the legacy hint');
  const unreadable = api.createAnnotationHost({get() {
    return {adapter: {current: {getSnapshot() { throw new Error('torn read'); }}}};
  }}, {sessionId: ''}, api.createLifetime());
  assert.equal(unreadable.currentSessionId(), '',
      'a source that exists but cannot be read is still authoritative');

  // Shells older than the uiSession adapter: the navigator's persisted
  // selection remains the last-resort hint.
  const legacyShell = api.createAnnotationHost({}, {sessionId: ''}, api.createLifetime());
  assert.equal(legacyShell.currentSessionId(), 'persisted', 'no adapter at all falls back');
  const throwing = api.createAnnotationHost({
    get() { throw new Error('uiSession is not active'); }
  }, {sessionId: ''}, api.createLifetime());
  assert.equal(throwing.currentSessionId(), 'persisted', 'an unreachable service is no adapter');

  const corruptEnv = makeEnv({'dsh.sessions.current': '{not json'});
  const corruptApi = loadHostApi(corruptEnv);
  const corrupt = corruptApi.createAnnotationHost({}, {sessionId: ''},
      corruptApi.createLifetime());
  assert.equal(corrupt.currentSessionId(), '', 'corrupt legacy state stays unbound');
});

test('annotation host reads pending submission echoes from the Session face', () => {
  const env = makeEnv();
  const api = loadHostApi(env);
  const lifetime = api.createLifetime();
  const echoing = api.createAnnotationHost({sessions: {binding(id) {
    assert.equal(id, 's1');
    return {session: {getSnapshot() {
      return {pendingSubmissions: [{text: '!2-1! “引用”'}, {}, {text: ''}, {text: 'second'}]};
    }}};
  }}}, {sessionId: 's1'}, lifetime);
  assert.deepEqual(echoing.pendingSubmissionTexts(), ['!2-1! “引用”', 'second']);

  const throwing = api.createAnnotationHost({sessions: {binding() {
    return {session: {getSnapshot() { throw new Error('read failed'); }}};
  }}}, {sessionId: 's1'}, lifetime);
  assert.deepEqual(throwing.pendingSubmissionTexts(), [],
      'a throwing face is unreadable, not an empty draft');
});

test('annotation host transcript queries and scrollport never cross into an embedded occurrence', () => {
  const env = makeEnv();
  const api = loadHostApi(env);
  const embedded = conversationRoot(env.document, 'child', 'embedded');
  env.document.body.appendChild(embedded);
  const childScroller = appendScroller(env.document, embedded);
  appendAssistantRow(env.document, childScroller, 9);

  const main = conversationRoot(env.document, 'main', 'main');
  env.document.body.appendChild(main);
  const mainScroller = appendScroller(env.document, main);
  const mainRow = appendAssistantRow(env.document, mainScroller, 2);
  const host = api.createAnnotationHost({}, {sessionId: 'main'}, api.createLifetime());
  assert.equal(host.scrollContainer(), mainScroller);
  assert.deepEqual(host.assistantRows(), [mainRow]);
  assert.equal(host.lastTurn(), 2, 'an embedded turn number is not this transcript\'s');

  // The main occurrence is mounted without a scrollport of its own: the
  // embedded scrollport stays off limits and the page-level fallback must not
  // reach it either.
  main.removeChild(mainScroller);
  assert.equal(host.scrollContainer(), null);

  // A pre-variant layout keeps the scrollport above the Session root.
  const ancestorEnv = makeEnv();
  const ancestorApi = loadHostApi(ancestorEnv);
  const ancestorScroller = appendScroller(ancestorEnv.document);
  ancestorScroller.appendChild(conversationRoot(ancestorEnv.document, 'nested'));
  const ancestorHost = ancestorApi.createAnnotationHost({}, {sessionId: 'nested'},
      ancestorApi.createLifetime());
  assert.equal(ancestorHost.scrollContainer(), ancestorScroller);

  // A page-level scrollport with no owning Session root is still this
  // transcript's in shells that render it outside the root.
  const pageEnv = makeEnv();
  const pageApi = loadHostApi(pageEnv);
  const pageScroller = appendScroller(pageEnv.document);
  pageEnv.document.body.appendChild(conversationRoot(pageEnv.document, 'page'));
  const pageHost = pageApi.createAnnotationHost({}, {sessionId: 'page'},
      pageApi.createLifetime());
  assert.equal(pageHost.scrollContainer(), pageScroller);
});

test('annotation host never returns the scrollport of a root that advertises another Session', () => {
  const env = makeEnv();
  const api = loadHostApi(env);
  // React has committed the next root, but the plugin is still bound to A.
  const next = conversationRoot(env.document, 'session-b', 'main');
  env.document.body.appendChild(next);
  const nextScroller = appendScroller(env.document, next);
  const host = api.createAnnotationHost({}, {sessionId: 'session-a'}, api.createLifetime());
  assert.equal(host.scrollContainer(), null,
      'the page-level fallback must not adopt another Session\'s scrollport');
  next.setAttribute('data-conversation-session', 'session-a');
  assert.equal(host.scrollContainer(), nextScroller,
      'once the root advertises the bound Session the scoped path resumes');

  // A scrollport with no owning root stays the legacy page-level fallback.
  const legacyEnv = makeEnv();
  const legacyApi = loadHostApi(legacyEnv);
  const pageScroller = appendScroller(legacyEnv.document);
  const legacyHost = legacyApi.createAnnotationHost({}, {sessionId: 'session-a'},
      legacyApi.createLifetime());
  assert.equal(legacyHost.scrollContainer(), pageScroller);
});

test('annotation host composer seat ignores embedded seats and keeps the beside-transcript path', () => {
  const env = makeEnv();
  const api = loadHostApi(env);
  env.document.body.appendChild(conversationRoot(env.document, 'child', 'embedded'));
  env.document.body.appendChild(conversationRoot(env.document, 'main', 'main'));
  const seat = env.document.createElement('div');
  seat.setAttribute('data-composer-seat', '');
  env.document.body.appendChild(seat);
  const host = api.createAnnotationHost({}, {sessionId: 'main'}, api.createLifetime());
  assert.equal(host.composerSeat(), seat,
      'an embedded occurrence does not make the beside-transcript seat ambiguous');

  const ownEnv = makeEnv();
  const ownApi = loadHostApi(ownEnv);
  const ownEmbedded = conversationRoot(ownEnv.document, 'child', 'embedded');
  ownEnv.document.body.appendChild(ownEmbedded);
  ownEnv.document.body.appendChild(conversationRoot(ownEnv.document, 'main', 'main'));
  const childSeat = ownEnv.document.createElement('div');
  childSeat.setAttribute('data-composer-seat', '');
  ownEmbedded.appendChild(childSeat);
  const ownHost = ownApi.createAnnotationHost({}, {sessionId: 'main'}, ownApi.createLifetime());
  assert.equal(ownHost.composerSeat(), null, 'the embedded composer is never adopted');
});

test('annotation host isolates rows by root identity, not by Session id', () => {
  const env = makeEnv();
  const api = loadHostApi(env);
  const main = conversationRoot(env.document, 'shared', 'main');
  env.document.body.appendChild(main);
  const mainScroller = appendScroller(env.document, main);
  const mainRow = appendAssistantRow(env.document, mainScroller, 1);
  const mainText = new FakeText('主线正文');
  mainRow.appendChild(mainText);
  // The review page can render the Session that is also open in the main
  // column, so an embedded occurrence can carry the same id.
  const embedded = conversationRoot(env.document, 'shared', 'embedded');
  env.document.body.appendChild(embedded);
  const childScroller = appendScroller(env.document, embedded);
  const childRow = appendAssistantRow(env.document, childScroller, 1);
  const childText = new FakeText('对照正文');
  childRow.appendChild(childText);
  const host = api.createAnnotationHost({}, {sessionId: 'shared'}, api.createLifetime());
  assert.equal(host.currentSessionId(), 'shared');
  assert.equal(host.inSession(mainRow), true);
  assert.equal(host.inSession(childRow), false,
      'the same id inside an embedded root is a different transcript');
  assert.deepEqual(host.queryAll('[data-chat-flow-kind="assistant"]'), [mainRow]);
  assert.deepEqual(host.assistantRows(), [mainRow]);
  assert.equal(host.rowOfNode(mainText), mainRow);
  assert.equal(host.rowOfNode(childText), null);
  assert.equal(host.lastTurn(), 1, 'the embedded turn is not counted twice');
  assert.equal(host.scrollContainer(), mainScroller);
  assert.equal(host.query('[data-conversation-session]'), main);
});

test('annotation host keeps an embedded-only transcript out of every row query', () => {
  const env = makeEnv();
  const api = loadHostApi(env);
  const embedded = conversationRoot(env.document, 'only', 'embedded');
  env.document.body.appendChild(embedded);
  const scroller = appendScroller(env.document, embedded);
  const row = appendAssistantRow(env.document, scroller, 3);
  const text = new FakeText('子会话正文');
  row.appendChild(text);
  // The main-view adapter still names the same Session: only the mounted root
  // may decide whether a row belongs to the plugin.
  const ctx = mainViewCtx('only');
  const host = api.createAnnotationHost(ctx, {sessionId: 'only'}, api.createLifetime());
  assert.equal(host.currentSessionRoot(), null);
  assert.equal(host.currentSessionId(), 'only');
  assert.equal(host.inSession(row), false);
  assert.deepEqual(host.queryAll('[data-chat-flow-kind="assistant"]'), []);
  assert.deepEqual(host.assistantRows(), []);
  assert.equal(host.rowOfNode(text), null);
  assert.equal(host.lastTurn(), 0);
  assert.equal(host.scrollContainer(), null);
  assert.equal(host.composerSeat(), null);
});

test('annotation host never cross-reads rows between the root switch and the rebind', () => {
  const env = makeEnv();
  const api = loadHostApi(env);
  const main = conversationRoot(env.document, 'session-a', 'main');
  env.document.body.appendChild(main);
  const scroller = appendScroller(env.document, main);
  const row = appendAssistantRow(env.document, scroller, 1);
  const text = new FakeText('A 轮正文');
  row.appendChild(text);
  // Bound to A while the root still advertises A.
  const host = api.createAnnotationHost({}, {sessionId: 'session-a'}, api.createLifetime());
  assert.equal(host.inSession(row), true);
  assert.deepEqual(host.assistantRows(), [row]);
  // React commits the new id before the mutation callback rebinds: the same
  // root now advertises B while the store/state still belong to A.
  main.setAttribute('data-conversation-session', 'session-b');
  assert.equal(host.inSession(row), false,
      'a root advertising another Session is not A\'s transcript any more');
  assert.deepEqual(host.queryAll('[data-chat-flow-kind="assistant"]'), []);
  assert.deepEqual(host.assistantRows(), []);
  assert.equal(host.rowOfNode(text), null);
  assert.equal(host.lastTurn(), 0);
});

function appendUserRow(document, parent, nodeKey) {
  const row = document.createElement('div');
  row.setAttribute('data-chat-flow-kind', 'user');
  row.setAttribute('data-chat-node-key', nodeKey);
  const bubble = document.createElement('div');
  bubble.setAttribute('data-message-bubble', '');
  row.appendChild(bubble);
  parent.appendChild(row);
  return row;
}

test('user rich rows are scoped to the main conversation root', () => {
  const env = makeEnv();
  const body = [
    '"use strict";',
    coreSource,
    source('rich'),
    source('userrich'),
    'return {syncUserRichRows, userRichStates};'
  ].join('\n');
  const api = new Function('window', 'document', 'localStorage', body)(
      env.window, env.document, env.localStorage);
  const main = conversationRoot(env.document, 'shared', 'main');
  env.document.body.appendChild(main);
  appendUserRow(env.document, main, 'u-main');
  const embedded = conversationRoot(env.document, 'shared', 'embedded');
  env.document.body.appendChild(embedded);
  appendUserRow(env.document, embedded, 'u-embedded');

  const asked = [];
  const textForRow = key => { asked.push(key); return '正文 ' + key; };
  api.syncUserRichRows(textForRow, 'shared', () => null, main);
  assert.deepEqual(asked, ['u-main'], 'a same-id embedded row is never consulted');
  assert.equal(api.userRichStates.size, 0, 'nothing was mounted for the fake DOM bubbles');

  // The diagnostic whole-document sweep keeps its contract for the exposed API.
  asked.length = 0;
  api.syncUserRichRows(textForRow, 'shared', () => null);
  assert.deepEqual(asked, ['u-main', 'u-embedded']);

  // Without a main root the scoped pass must render nothing at all.
  asked.length = 0;
  api.syncUserRichRows(textForRow, 'shared', () => null, null);
  assert.deepEqual(asked, []);
});

test('user rich rows never read the next Session across the rebind gap', () => {
  const env = makeEnv();
  const body = [
    '"use strict";',
    coreSource,
    source('rich'),
    source('userrich'),
    'return {syncUserRichRows, userRichStates};'
  ].join('\n');
  const api = new Function('window', 'document', 'localStorage', body)(
      env.window, env.document, env.localStorage);
  // React already committed the next Session's root while the plugin still
  // holds the previous Session's chat snapshot.
  const next = conversationRoot(env.document, 'session-b', 'main');
  env.document.body.appendChild(next);
  appendUserRow(env.document, next, 'u-b');
  const asked = [];
  const rendered = api.syncUserRichRows(key => {
    asked.push(key);
    return 'B 的正文';
  }, 'session-a', () => null, next);
  assert.deepEqual(asked, [], 'a root advertising another Session is never read');
  assert.equal(rendered, 0);
  assert.equal(api.userRichStates.size, 0);
  assert.equal(next.getAttribute('data-dsh-anno-rich-row'), null,
      'no container is attached to the next Session\'s row');
});

test('outline never adopts an embedded occurrence when no main transcript root is mounted', () => {
  const env = makeEnv();
  const api = loadApi(env);
  const embedded = conversationRoot(env.document, 'child', 'embedded');
  const scroller = appendScroller(env.document, embedded);
  env.document.body.appendChild(embedded);
  appendAssistantRow(env.document, scroller, 1);
  const host = {
    currentSessionRoot: () => null,
    sessionId: () => 'main',
    scrollContainer: () => null,
    composerSeat: () => null,
    query: () => null,
    queryAll: () => [],
    inSession: () => false
  };
  const store = api.createStore();
  store.load('main');
  const rail = api.createOutlineRail(host, api.createLifetime(), store, {});
  rail.start();
  const railEl = env.document.body.querySelector('[data-dsh-anno-outline]');
  assert.ok(railEl);
  assert.equal(railEl.style.display, 'none', 'the rail stays hidden without a main transcript');
  assert.equal(env.document.querySelectorAll('[data-dsh-anno-outline-tick]').length, 0,
      'an embedded turn never becomes a rail tick');
  rail.dispose();
});

test('official TurnNavigator hiding never reaches an embedded occurrence', () => {
  const env = makeEnv();
  const api = loadApi(env);
  const embedded = conversationRoot(env.document, 'child', 'embedded');
  const scroller = appendScroller(env.document, embedded);
  env.document.body.appendChild(embedded);
  const nav = env.document.createElement('nav');
  scroller.appendChild(nav);
  nav.appendChild((() => {
    const mark = env.document.createElement('button');
    mark.setAttribute('data-index', '0');
    return mark;
  })());
  // The host reports no main transcript, so the plugin owns no official rail.
  const host = {
    currentSessionRoot: () => null,
    sessionId: () => '',
    scrollContainer: () => null,
    composerSeat: () => null,
    query: () => null,
    queryAll: () => [],
    inSession: () => false
  };
  const store = api.createStore();
  store.load('main');
  const rail = api.createOutlineRail(host, api.createLifetime(), store, {});
  rail.start();
  assert.equal(nav.hasAttribute('data-dsh-anno-hidden-rail'), false,
      'an embedded occurrence keeps its own navigator');
  rail.dispose();
});

test('a second unloaded jump supersedes the first pending load', async () => {
  const first = deferred();
  const second = deferred();
  const {railEl, dom, env, calls, outlineState} = createRailHarness({
    setup: detachTurnsOneAndTwo,
    outline: {
      entries: OUTLINE_ENTRIES,
      load: seq => (seq === 11 ? first.promise : second.promise)
    }
  });
  tick(railEl, 1).dispatch('click');
  tick(railEl, 2).dispatch('click');
  assert.deepEqual(outlineState.loads, [11, 22]);
  assert.equal(tick(railEl, 1).getAttribute('aria-busy'), null);
  assert.equal(tick(railEl, 2).getAttribute('aria-busy'), 'true');

  first.resolve(true);
  await first.promise;
  await Promise.resolve();
  assert.equal(calls.length, 0, 'the superseded load never lands');
  assert.equal(tick(railEl, 2).getAttribute('aria-busy'), 'true');

  const row = appendTurnRow(env, dom, 2, 'user', '第二轮的问题');
  second.resolve(true);
  await second.promise;
  await Promise.resolve();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], row);
  assert.equal(tick(railEl, 2).getAttribute('aria-busy'), null);
});

test('a load that settles before the transcript commits retries briefly, then lands', async () => {
  const {railEl, dom, env, calls} = createRailHarness({
    setup: detachTurnsOneAndTwo,
    outline: {entries: OUTLINE_ENTRIES, load: () => Promise.resolve(true)}
  });
  tick(railEl, 1).dispatch('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 0, 'the row is not committed yet');
  assert.match(tick(railEl, 1).className, /is-busy/);
  assert.deepEqual(env.timers.pendingDelays(), [60]);

  const row = appendTurnRow(env, dom, 1, 'user', '第一轮的问题');
  env.timers.fireAll();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], row);
  assert.equal(tick(railEl, 1).getAttribute('aria-busy'), null);
  assert.deepEqual(env.timers.pendingDelays(), []);
});

test('a row that never commits stops retrying and clears the busy mark', async () => {
  const {railEl, env, calls} = createRailHarness({
    setup: detachTurnsOneAndTwo,
    outline: {entries: OUTLINE_ENTRIES, load: () => Promise.resolve(true)}
  });
  tick(railEl, 1).dispatch('click');
  await new Promise(resolve => setImmediate(resolve));
  env.timers.fireAll();
  assert.equal(calls.length, 0);
  assert.equal(tick(railEl, 1).getAttribute('aria-busy'), null);
  assert.deepEqual(env.timers.pendingDelays(), [], 'the retry chain is bounded');
});

test('a newer jump cancels the previous pending retry', async () => {
  const {railEl, dom, env, calls} = createRailHarness({
    setup: detachTurnsOneAndTwo,
    outline: {entries: OUTLINE_ENTRIES, load: () => Promise.resolve(true)}
  });
  tick(railEl, 1).dispatch('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(env.timers.pendingDelays(), [60], 'the first jump waits for its row');

  tick(railEl, 2).dispatch('click');
  await new Promise(resolve => setImmediate(resolve));
  const row = appendTurnRow(env, dom, 2, 'user', '第二轮的问题');
  env.timers.fireAll();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], row);
  assert.equal(tick(railEl, 2).getAttribute('aria-busy'), null);
});

// ==================== late session settle (sync self-heal) ====================
// A switch into a long conversation binds before the host commits its rows,
// mounts the virtualized official TurnNavigator, or publishes the turnOutline
// projection. These tests drive that gap directly: the first pass is empty, the
// late mount must be hidden and our ladder rendered on `sync()` alone.
test('sync() self-heals a long session whose rows, official rail and turnOutline land after the switch', () => {
  const env = makeEnv();
  const api = loadApi(env);
  const dom = buildDom(env.document);
  // First pass of the switch: no transcript row, no official rail mounted and
  // no projection bound yet.
  dom.root.removeChild(dom.slot);
  for (const row of dom.flow.children.slice()) dom.flow.removeChild(row);

  const outlineState = {entries: [], listener: null, subscribes: 0, ready: false};
  const host = makeHost(dom);
  host.turnOutline = () => (outlineState.ready ? outlineState.entries : null);
  host.subscribeTurnOutline = listener => {
    outlineState.subscribes += 1;
    if (!outlineState.ready) return null;  // the projection face is not bound yet
    outlineState.listener = listener;
    return () => { outlineState.listener = null; };
  };

  const store = seedStore(api);
  const lifetime = api.createLifetime();
  const rail = api.createOutlineRail(host, lifetime, store, {});
  rail.start();
  const railEl = env.document.body.querySelector('[data-dsh-anno-outline]');
  assert.equal(railEl.style.display, 'none', 'the empty first pass hides our rail');
  assert.equal(railEl.querySelectorAll('[data-dsh-anno-outline-tick]').length, 0);
  assert.equal(outlineState.subscribes, 1);
  assert.equal(outlineState.listener, null, 'no feed was available at bind time');

  // The host finishes loading: rows commit, the virtualized official nav mounts
  // and the turnOutline projection becomes readable.
  for (const [turn, kind, text] of [
    [1, 'user', '第一轮的问题'], [1, 'assistant', '回复一'],
    [2, 'user', '第二轮的问题'], [2, 'assistant', '回复二'],
    [3, 'user', '第三轮的问题'], [3, 'assistant', '回复三']
  ]) appendTurnRow(env, dom, turn, kind, text);
  const slot = env.document.createElement('div');
  const nav = env.document.createElement('nav');
  nav.setAttribute('aria-label', '轮次导航');
  for (const index of [0, 1, 2]) {
    const mark = env.document.createElement('button');
    mark.setAttribute('data-index', String(index));
    nav.appendChild(mark);
  }
  slot.appendChild(nav);
  dom.root.appendChild(slot);
  outlineState.ready = true;
  outlineState.entries = OUTLINE_ENTRIES;

  rail.sync();

  assert.equal(slot.getAttribute('data-dsh-anno-hidden-rail'), '1',
      'the late official rail is hidden without any click or scroll');
  assert.equal(railEl.style.display, 'block');
  assert.deepEqual(railEl.querySelectorAll('[data-dsh-anno-outline-tick]')
      .map(node => node.getAttribute('data-dsh-anno-outline-tick')), ['1', '2', '3']);
  assert.ok(outlineState.listener, 'sync() binds the projection feed once it exists');
  assert.equal(outlineState.subscribes, 2);
  rail.dispose();
});

test('sync() hides the official rail when its empty nav shell renders its marks later', () => {
  const env = makeEnv();
  const api = loadApi(env);
  const dom = buildDom(env.document);
  // The host mounts its slot and empty <nav> first; @tanstack/react-virtual
  // paints the button[data-index] marks only after measuring.
  dom.root.removeChild(dom.slot);
  const slot = env.document.createElement('div');
  const nav = env.document.createElement('nav');
  slot.appendChild(nav);
  dom.root.appendChild(slot);

  const store = seedStore(api);
  const lifetime = api.createLifetime();
  const rail = api.createOutlineRail(makeHost(dom), lifetime, store, {});
  rail.start();
  const railEl = env.document.body.querySelector('[data-dsh-anno-outline]');
  assert.equal(railEl.style.display, 'block', 'our ladder is already shown');
  assert.equal(slot.hasAttribute('data-dsh-anno-hidden-rail'), false,
      'an empty nav shell is never mistaken for the turn rail');

  const mark = env.document.createElement('button');
  mark.setAttribute('data-index', '0');
  nav.appendChild(mark);
  rail.sync();

  assert.equal(slot.getAttribute('data-dsh-anno-hidden-rail'), '1',
      'the marks appearing late are caught by the next sync pass');
  assert.equal(railEl.style.display, 'block');
  rail.dispose();
});

test('sync() is a no-op in a settled session: no re-collection, rebuild or resubscribe', () => {
  const env = makeEnv();
  const api = loadApi(env);
  const dom = buildDom(env.document);
  const store = seedStore(api);
  let listCalls = 0;
  const list = store.list;
  store.list = function() {
    listCalls += 1;
    return list.apply(store, arguments);
  };
  const outlineState = {entries: OUTLINE_ENTRIES, listener: null, subscribes: 0};
  const host = makeHost(dom);
  host.turnOutline = () => outlineState.entries;
  host.subscribeTurnOutline = listener => {
    outlineState.subscribes += 1;
    outlineState.listener = listener;
    return () => { outlineState.listener = null; };
  };

  const lifetime = api.createLifetime();
  const rail = api.createOutlineRail(host, lifetime, store, {});
  rail.start();
  const railEl = env.document.body.querySelector('[data-dsh-anno-outline]');
  const ladder = railEl.querySelector('[data-dsh-anno-outline-ticks]');
  const firstTick = ladder.children[0];
  firstTick.sentinel = true;
  assert.ok(listCalls >= 1, 'the initial refresh collected the ladder');

  rail.sync();
  rail.sync();

  assert.equal(listCalls, 1, 'a settled sync never re-collects turns');
  assert.equal(outlineState.subscribes, 1, 'the projection feed is bound once');
  assert.equal(ladder.children[0], firstTick, 'the ladder DOM is not rebuilt');
  assert.equal(firstTick.sentinel, true);
  assert.equal(railEl.style.display, 'block');
  assert.equal(dom.slot.getAttribute('data-dsh-anno-hidden-rail'), '1');
  rail.dispose();
});

test('sync() never invokes getComputedStyle in a settled session (anchored or body-mounted)', () => {
  const env = makeEnv();
  const positioned = new WeakMap();
  let computedCalls = 0;
  env.window.getComputedStyle = el => {
    computedCalls += 1;
    return {position: positioned.get(el) || 'static'};
  };
  const api = loadApi(env);
  const dom = buildDom(env.document);

  const content = env.document.createElement('div');
  content.setAttribute('data-conversation-content', '');
  content.rect = {left: 260, top: 48, right: 1440, bottom: 880, width: 1180, height: 832};
  positioned.set(content, 'relative');
  dom.root.removeChild(dom.scroller);
  dom.root.appendChild(content);
  content.appendChild(dom.scroller);

  const store = seedStore(api);
  const rail = api.createOutlineRail(makeHost(dom), api.createLifetime(), store, {});
  rail.start();
  assert.ok(computedCalls >= 1, 'initial mount resolves positioning');

  computedCalls = 0;
  rail.sync();
  rail.sync();
  assert.equal(computedCalls, 0, 'settled anchored sync() skips getComputedStyle');
  rail.dispose();

  // Body-mounted fallback also skips getComputedStyle while settled.
  const bodyEnv = makeEnv();
  let bodyComputedCalls = 0;
  bodyEnv.window.getComputedStyle = () => {
    bodyComputedCalls += 1;
    return {position: 'static'};
  };
  const bodyApi = loadApi(bodyEnv);
  const bodyDom = buildDom(bodyEnv.document);
  const bodyRail = bodyApi.createOutlineRail(
      makeHost(bodyDom), bodyApi.createLifetime(), seedStore(bodyApi), {});
  bodyRail.start();
  bodyComputedCalls = 0;
  bodyRail.sync();
  bodyRail.sync();
  assert.equal(bodyComputedCalls, 0, 'settled body-mounted sync() skips getComputedStyle');
  bodyRail.dispose();
});

test('session onMutations short-circuits scans, debounces outline sync and defers decorateAll on switch', () => {
  const env = makeEnv();
  env.window.setInterval = () => 1;
  env.window.clearInterval = () => {};
  const sessionSource = source('app-session');
  const composerSource = source('app-composer');
  let observerCallback = null;
  class CapturingObserver {
    constructor(cb) { observerCallback = cb; }
    observe() {}
    disconnect() {}
    takeRecords() { return []; }
  }
  const api = new Function('window', 'document', 'localStorage', 'MutationObserver',
      coreSource + '\n' + lifetimeSource + '\n' + composerSource + '\n' + sessionSource +
      '\nreturn {createSessionFlow, createLifetime, createStore};')(
      env.window, env.document, env.localStorage, CapturingObserver);

  let sessionId = 's1';
  const root1 = env.document.createElement('div');
  root1.setAttribute('data-conversation-session', 's1');
  const root2 = env.document.createElement('div');
  root2.setAttribute('data-conversation-session', 's2');
  let currentRoot = root1;
  const host = {
    currentSessionId: () => sessionId,
    currentSessionRoot: () => currentRoot,
    lastTurn: () => 1,
    subscribeInput: () => () => {},
    sessionService: () => null,
    parentSessionOf: () => '',
    isComposerTarget: () => false,
    inSession: el => !!el && (el === currentRoot || currentRoot.contains(el)),
    query: () => null,
    queryAll: () => [],
    chatSnapshot: () => null,
    pendingSubmissionTexts: () => [],
    shellOf: () => null,
    readSnapshot: () => null
  };
  const calls = [];
  const actions = {
    resetSessionUI() { calls.push('reset'); },
    decorateAll() { calls.push('decorateAll'); },
    decorateUserRows() {},
    maintainAssistantRows() {},
    scheduleDecorate() { calls.push('scheduleDecorate'); },
    positionToast() {},
    scheduleChipDock() {},
    scheduleChipScan() {},
    onBackfill() {},
    syncOutline() { calls.push('syncOutline'); }
  };
  const lifetime = api.createLifetime();
  const store = api.createStore();
  const state = {sessionId: null, disposed: false};
  const flow = api.createSessionFlow(host, lifetime, store, state, actions);
  flow.start();
  assert.deepEqual(env.timers.pendingDelays(), [250], 'single 250ms settle pass');
  env.timers.fireAll();
  calls.length = 0;

  // Switch session via mutation with an official nav and trailing heavy nodes.
  sessionId = 's2';
  currentRoot = root2;
  const nav = env.document.createElement('nav');
  const trailing = env.document.createElement('div');
  let trailingQueries = 0;
  trailing.querySelector = () => {
    trailingQueries += 1;
    return null;
  };
  observerCallback([{
    type: 'childList',
    target: root2,
    addedNodes: [root2, nav, trailing],
    removedNodes: []
  }]);

  assert.equal(trailingQueries, 0, 'short-circuits querySelector once flags are already true');
  assert.equal(calls.includes('decorateAll'), false, 'does not synchronously block on decorateAll');
  assert.equal(calls.includes('syncOutline'), false, 'debounces syncOutline instead of running inline');
  assert.deepEqual(env.timers.pendingDelays().sort((a, b) => a - b), [0, 40, 250]);

  env.timers.fireAll();
  assert.equal(calls.filter(c => c === 'decorateAll').length, 1);
  assert.equal(calls.filter(c => c === 'syncOutline').length, 2, '40ms debounced sync + 250ms settle sync');
});

// ============================ starred turns ============================
// The star is a per-session bookmark on a main turn: it lives in
// `dsh-annotate/v1/starred-turns/<sessionId>`, paints the ladder bar through the
// single `--dshAnnoStarBar` token, and is toggled from the hover card header.
const STAR_KEY = session => `dsh-annotate/v1/starred-turns/${session}`;
const starOf = rail => rail.querySelector('[data-dsh-anno-outline-star]');

test('normalizeStarredTurns keeps only unique positive integers, ascending', () => {
  const {normalizeStarredTurns, outlineStarKey} = loadApi();
  assert.deepEqual(normalizeStarredTurns([3, 1, 3, 0, -2, '2', 1.5, null, 'x']), [1, 3]);
  assert.deepEqual(normalizeStarredTurns([2, 2]), [2]);
  assert.deepEqual(normalizeStarredTurns(null), []);
  assert.deepEqual(normalizeStarredTurns({0: 1}), []);
  assert.equal(outlineStarKey('s1'), 'dsh-annotate/v1/starred-turns/s1');
  assert.equal(outlineStarKey(null), 'dsh-annotate/v1/starred-turns/');
});

test('clicking the card star toggles the shown turn, paints its bar and persists it', () => {
  const {railEl, env, rail} = createRailHarness();
  const star = starOf(railEl);
  assert.ok(star, 'the card header carries a star switch');
  assert.equal(star.getAttribute('aria-pressed'), 'false');
  assert.equal(star.getAttribute('title'), '收藏该轮次');
  assert.equal(env.localStorage.getItem(STAR_KEY('s1')), null);

  tick(railEl, 2).dispatch('mouseenter');
  assert.equal(star.getAttribute('aria-pressed'), 'false', 'the card turn is not kept yet');

  star.dispatch('click');
  assert.equal(star.getAttribute('aria-pressed'), 'true');
  assert.equal(star.getAttribute('aria-label'), '取消收藏该轮次');
  assert.equal(star.getAttribute('title'), '取消收藏');
  assert.match(star.className, /\bis-starred\b/);
  assert.equal(env.localStorage.getItem(STAR_KEY('s1')), '[2]');
  assert.match(tick(railEl, 2).className, /\bis-starred\b/, 'the hovered turn bar turns star-coloured');
  assert.doesNotMatch(tick(railEl, 1).className, /is-starred/);
  assert.doesNotMatch(tick(railEl, 3).className, /is-starred/);

  // Hovering another turn shows that turn's own state on the same switch.
  tick(railEl, 1).dispatch('mouseenter');
  assert.equal(star.getAttribute('aria-pressed'), 'false');
  tick(railEl, 2).dispatch('mouseenter');
  assert.equal(star.getAttribute('aria-pressed'), 'true');

  star.dispatch('click');
  assert.equal(star.getAttribute('aria-pressed'), 'false');
  assert.equal(env.localStorage.getItem(STAR_KEY('s1')), '[]');
  assert.doesNotMatch(tick(railEl, 2).className, /is-starred/);
  rail.dispose();
});

test('persisted stars replay for their own session only', () => {
  const env = makeEnv({[STAR_KEY('s1')]: '[2,2,0,"3"]', [STAR_KEY('s2')]: '[1]'});
  const api = loadApi(env);
  const dom = buildDom(env.document);
  const store = seedStore(api);
  const host = makeHost(dom);

  const first = api.createOutlineRail(host, api.createLifetime(), store, {});
  first.start();
  const firstRail = env.document.body.querySelector('[data-dsh-anno-outline]');
  assert.match(tick(firstRail, 2).className, /\bis-starred\b/, 'stored star replays on the first paint');
  assert.doesNotMatch(tick(firstRail, 1).className, /is-starred/);
  assert.doesNotMatch(tick(firstRail, 3).className, /is-starred/,
      'the string entry was dropped instead of being coerced');
  first.resetSession();
  first.dispose();

  // A rebind to another session reads that session's own key: no leakage.
  const host2 = makeHost(dom);
  host2.sessionId = () => 's2';
  const second = api.createOutlineRail(host2, api.createLifetime(), store, {});
  second.start();
  const secondRail = env.document.body.querySelector('[data-dsh-anno-outline]');
  assert.match(tick(secondRail, 1).className, /\bis-starred\b/);
  assert.doesNotMatch(tick(secondRail, 2).className, /is-starred/,
      'the previous session\'s star is not inherited');

  tick(secondRail, 3).dispatch('mouseenter');
  starOf(secondRail).dispatch('click');
  assert.equal(env.localStorage.getItem(STAR_KEY('s2')), '[1,3]');
  assert.equal(env.localStorage.getItem(STAR_KEY('s1')), '[2,2,0,"3"]',
      'starring in one session never rewrites another session\'s list');
  second.resetSession();
  second.dispose();
  assert.equal(env.document.querySelectorAll('[data-dsh-anno-outline]').length, 0);
});

test('a starred active turn keeps is-starred through the active-class rewrite', () => {
  const {railEl, rail} = createRailHarness();
  tick(railEl, 1).dispatch('mouseenter');
  starOf(railEl).dispatch('click');
  assert.match(tick(railEl, 1).className, /\bis-active\b/);
  assert.match(tick(railEl, 1).className, /\bis-starred\b/);

  // Every refresh re-derives class names through applyActiveTurn(); the star
  // class must survive that rewrite instead of being replaced by .is-active.
  rail.refresh();
  assert.match(tick(railEl, 1).className, /\bis-active\b/);
  assert.match(tick(railEl, 1).className, /\bis-starred\b/);

  // An unloaded starred turn stays a thin star bar, and the active+starred
  // combination is the long star bar (20px, star colour, never ink).
  rail.dispose();
});

test('star tokens and the four tick states keep the required CSS priority', () => {
  const css = source('styles');
  assert.match(css,
      /--dshAnnoStarBar: var\(--dsw-alias-state-business-primary, var\(--dsw-alias-link, light-dark\(#2563eb, #6ea8fe\)\)\);/);
  const rule = selector => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = new RegExp(`${escaped} \\{([^}]+)\\}`).exec(css);
    assert.ok(match, `missing rule: ${selector}`);
    return match[1];
  };
  const base = rule('.dshAnnoOutlineTick::before');
  assert.match(base, /width: 12px;/);
  assert.match(base, /background: var\(--dsw-alias-border-l4, var\(--dshAnnoUiTick\)\)/);
  const active = rule('.dshAnnoOutlineTick.is-active::before');
  assert.match(active, /width: 20px;/);
  assert.match(active, /background: var\(--dsw-alias-label-primary, var\(--dshAnnoUiInk\)\)/);
  const starred = rule('.dshAnnoOutlineTick.is-starred::before');
  assert.match(starred, /background: var\(--dshAnnoStarBar\)/);
  assert.match(starred, /opacity: 1;/);
  const unloadedStarred = rule('.dshAnnoOutlineTick.is-unloaded.is-starred::before');
  assert.match(unloadedStarred, /width: 8px;/);
  const activeStarred = rule('.dshAnnoOutlineTick.is-active.is-starred::before');
  assert.match(activeStarred, /width: 20px;/);
  assert.match(activeStarred, /background: var\(--dshAnnoStarBar\)/);
  assert.doesNotMatch(activeStarred, /--dshAnnoUiInk|--dsw-alias-label-primary/,
      'the active star bar must never fall back to the plain ink colour');

  // Source order is the priority contract for equal specificity: the combined
  // active+starred rule must come last so .is-active cannot repaint it, and
  // after .is-unloaded.is-starred so an active unloaded star stays long.
  const at = needle => css.indexOf(needle);
  assert.ok(at('.dshAnnoOutlineTick.is-active::before') < at('.dshAnnoOutlineTick.is-starred::before'));
  assert.ok(at('.dshAnnoOutlineTick.is-unloaded.is-starred::before') <
      at('.dshAnnoOutlineTick.is-active.is-starred::before'));
  assert.ok(at('.dshAnnoOutlineTick.is-active::before') <
      at('.dshAnnoOutlineTick.is-active.is-starred::before'));

  const starButton = rule('.dshAnnoOutline button.dshAnnoOutlineStar.is-starred');
  assert.match(starButton, /color: var\(--dshAnnoStarBar\)/);
  const iconButton = rule('.dshAnnoOutline button.dshAnnoOutlineIconBtn');
  assert.match(iconButton, /inline-size: 20px;/);
  assert.match(iconButton, /block-size: 20px;/);
});

test('a failing star write stays silent and never blocks the toggle', () => {
  const {railEl, env} = createRailHarness();
  env.localStorage.setItem = () => {
    throw new Error('quota exceeded');
  };
  const star = starOf(railEl);
  tick(railEl, 3).dispatch('mouseenter');
  star.dispatch('click');
  assert.equal(star.getAttribute('aria-pressed'), 'true', 'the UI keeps the new state');
  assert.match(tick(railEl, 3).className, /\bis-starred\b/);
  star.dispatch('click');
  assert.equal(star.getAttribute('aria-pressed'), 'false');
  assert.doesNotMatch(tick(railEl, 3).className, /is-starred/);
});

test('starring keeps the hover card open and the card describes the hovered turn', () => {
  const {railEl, env} = createRailHarness();
  const card = cardOf(railEl);
  tick(railEl, 2).dispatch('mouseenter');
  assert.equal(card.style.display, 'grid');
  assert.equal(card.querySelector('.dshAnnoOutlineTurnNo').textContent, '#2');
  // A tick that held focus schedules the 180ms hover-close; the star click must
  // cancel it instead of dismissing the card it just changed.
  railEl.dispatch('focusout');
  assert.deepEqual(env.timers.pendingDelays(), [180]);
  starOf(railEl).dispatch('click');
  assert.deepEqual(env.timers.pendingDelays(), []);
  env.timers.fireAll();
  assert.equal(card.style.display, 'grid');
  assert.match(tick(railEl, 2).className, /\bis-starred\b/);
  // The switch is only meaningful once a turn is shown.
  const {railEl: idleRail} = createRailHarness();
  const idleStar = starOf(idleRail);
  idleStar.dispatch('click');
  assert.equal(idleStar.getAttribute('aria-pressed'), 'false');
});

// ======================== click activation & paging ========================
test('clicking a tick activates .is-active immediately, aligns to top, and resists smooth-scroll bounceback', () => {
  const {railEl, dom, env} = createRailHarness();
  const scrollCalls = [];
  dom.scroller.scrollTo = opts => { scrollCalls.push(opts); };

  // Initially turn 1 is active. Hover turn 3 and click without moving mouse away.
  assert.match(tick(railEl, 1).className, /\bis-active\b/);
  tick(railEl, 3).dispatch('mouseenter');
  tick(railEl, 3).dispatch('click');

  // Synchronous activation without waiting for scroll events or mouseleave.
  assert.match(tick(railEl, 3).className, /\bis-active\b/);
  assert.equal(tick(railEl, 3).getAttribute('aria-current'), 'true');
  assert.doesNotMatch(tick(railEl, 1).className, /\bis-active\b/);
  assert.equal(scrollCalls.length, 1);
  // user3.top(720) - scroller.top(60) - 24 = 636
  assert.deepEqual(scrollCalls[0], {top: 636, behavior: 'instant'});

  // Intermediate scroll ticks during smooth scroll (60ms debounce) while the
  // viewport is still near turn 1 must NOT snap activeTurn back to turn 1.
  env.document.dispatch('scroll');
  // Fire only the 60ms scroll timer, keeping the 700ms nav-lock active.
  for (const [id, entry] of [...env.timers.timers.entries()]) {
    if (entry.delay === 60) {
      env.timers.timers.delete(id);
      entry.callback();
    }
  }
  assert.match(tick(railEl, 3).className, /\bis-active\b/,
      'nav lock prevents intermediate smooth-scroll events from reverting activeTurn');

  // Once the reader scrolls manually (wheel), lock releases and reading line takes over.
  env.document.dispatch('wheel');
  env.document.dispatch('scroll');
  env.timers.fireAll();
  assert.match(tick(railEl, 1).className, /\bis-active\b/,
      'manual wheel scroll restores viewport reading-line tracking');
});

test('a heading jump during the 700ms nav lock releases it instead of being pulled back', () => {
  const {railEl, env, calls} = createRailHarness();
  tick(railEl, 3).dispatch('click');
  assert.ok(env.timers.pendingDelays().includes(700), 'the tick click holds the nav lock');

  tick(railEl, 1).dispatch('mouseenter');
  const headingButton = cardOf(railEl).querySelector('.dshAnnoOutlineHeadingText');
  headingButton.dispatch('click');
  assert.equal(calls.at(-1)[0], 'scroll');
  assert.equal(env.timers.pendingDelays().includes(700), false,
      'a non-tick jump inside the lock window clears it');

  env.document.dispatch('scroll');
  assert.equal(fireTimersOfDelay(env, 60), 1);
  assert.match(tick(railEl, 1).className, /\bis-active\b/,
      'after the lock is released the reading line tracks the viewport again');
});

test('an annotation pill jump during the 700ms nav lock releases it', () => {
  const {railEl, env, calls} = createRailHarness();
  tick(railEl, 3).dispatch('click');
  assert.ok(env.timers.pendingDelays().includes(700));

  tick(railEl, 1).dispatch('mouseenter');
  const pill = cardOf(railEl).querySelector('[data-dsh-anno-outline-item="1-1"]');
  pill.dispatch('click');
  assert.deepEqual(calls.at(-1), ['jump', '1-1']);
  assert.equal(env.timers.pendingDelays().includes(700), false);
});

test('a follow-up input jump during the 700ms nav lock releases it', () => {
  const {railEl, env, calls} = createRailHarness({
    setup(d) {
      d.flow.children = [];
      function addRow(kind, turn, key, top, text) {
        const el = new FakeElement('div');
        el.setAttribute('data-chat-flow-kind', kind);
        el.setAttribute('data-chat-turn', String(turn));
        el.setAttribute('data-chat-node-key', key);
        el.rect = {left: 100, top, right: 1100, bottom: top + 24, width: 1000, height: 24};
        el.appendChild(new FakeText(text));
        d.flow.appendChild(el);
        return el;
      }
      addRow('user', 1, 'u1', 100, '先看下日志');
      addRow('assistant', 1, 'a1', 150, '这是一段没有标题的纯文本回复');
      addRow('user', 1, 'u2', 240, '顺便把超时改成 5 秒');
    }
  });
  tick(railEl, 1).dispatch('click');
  assert.ok(env.timers.pendingDelays().includes(700));

  tick(railEl, 1).dispatch('mouseenter');
  cardOf(railEl).querySelector('.dshAnnoOutlineUserInputText').dispatch('click');
  assert.equal(calls.at(-1)[0], 'flash');
  assert.equal(env.timers.pendingDelays().includes(700), false);
});

test('reader scroll keys release the nav lock while an editable target keeps it', () => {
  const {railEl, env} = createRailHarness();
  const field = new FakeElement('input');
  tick(railEl, 3).dispatch('click');
  assert.ok(env.timers.pendingDelays().includes(700));
  env.document.dispatch('keydown', {key: 'PageDown', target: field});
  assert.ok(env.timers.pendingDelays().includes(700),
      'typing/IME keys inside a text field are not reader scroll intent');

  for (const key of ['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' ']) {
    tick(railEl, 3).dispatch('click');
    assert.ok(env.timers.pendingDelays().includes(700), key + ' starts from a held lock');
    env.document.dispatch('keydown', {key});
    assert.equal(env.timers.pendingDelays().includes(700), false,
        key + ' releases the landing lock');
  }
});

test('unloaded turn waits past 360ms and calls consumeOlder until the row commits, then activates', async () => {
  let consumeCalls = 0;
  const {railEl, dom, env, calls, host} = createRailHarness({
    setup: detachTurnsOneAndTwo,
    outline: {entries: OUTLINE_ENTRIES, load: () => Promise.resolve(true)}
  });
  host.consumeOlder = () => {
    consumeCalls += 1;
    return false;
  };

  tick(railEl, 1).dispatch('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.match(tick(railEl, 1).className, /\bis-busy\b/);

  // Simulate 10 retry ticks (600ms > old 360ms limit) before the host commits turn 1.
  for (let i = 0; i < 10; i++) {
    const next = [...env.timers.timers.entries()].find(([, entry]) => entry.delay === 60);
    assert.ok(next, `retry timer #${i + 1} must still be scheduled`);
    env.timers.timers.delete(next[0]);
    next[1].callback();
  }
  assert.equal(calls.length, 0);
  assert.match(tick(railEl, 1).className, /\bis-busy\b/, 'still waiting past 600ms');

  const row = appendTurnRow(env, dom, 1, 'user', '第一轮的问题');
  const next = [...env.timers.timers.entries()].find(([, entry]) => entry.delay === 60);
  assert.ok(next);
  env.timers.timers.delete(next[0]);
  next[1].callback();

  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], row);
  assert.ok(consumeCalls >= 10, 'consumeOlder is checked while waiting for commit');
  assert.equal(tick(railEl, 1).getAttribute('aria-busy'), null);
  assert.match(tick(railEl, 1).className, /\bis-active\b/,
      'landed unloaded turn becomes active immediately');
});

test('annotation host loadThrough consumes pendingConsumption pages before and after loading', async () => {
  const env = makeEnv();
  const api = loadHostApi(env);
  const lifetime = api.createLifetime();
  let status = 'pendingConsumption';
  const events = [];
  const session = {
    getSnapshot() { return {historyLoadStatus: status}; },
    consumeOlder() {
      events.push('consume:' + status);
      if (status !== 'pendingConsumption') return false;
      status = 'idle';
      return true;
    },
    loadThrough(seq) {
      events.push('load:' + seq);
      status = 'pendingConsumption';
      return Promise.resolve();
    }
  };
  const host = api.createAnnotationHost(
      {sessions: {binding() { return {session}; }}}, {sessionId: 's1'}, lifetime);
  assert.equal(await host.loadThrough(42), true);
  assert.deepEqual(events, ['consume:pendingConsumption', 'load:42', 'consume:pendingConsumption']);
  assert.equal(host.consumeOlder(), false, 'idle snapshot does not re-consume');
});

test('active:hover CSS rules keep 20px width for both normal and starred ticks', () => {
  const css = source('styles');
  assert.match(css, /\.dshAnnoOutlineTick:hover::before\s*\{[^}]*width: 16px;/);
  assert.match(css,
      /\.dshAnnoOutlineTick\.is-active:hover::before\s*\{[^}]*width: 20px;[^}]*--dsw-alias-label-primary/);
  assert.match(css,
      /\.dshAnnoOutlineTick\.is-active\.is-starred:hover::before\s*\{[^}]*width: 20px;[^}]*--dshAnnoStarBar/);
  assert.ok(
      css.indexOf('.dshAnnoOutlineTick.is-starred:hover::before') <
      css.indexOf('.dshAnnoOutlineTick.is-active.is-starred:hover::before'),
      'active starred hover rule must win over plain starred hover');
});

// ======================== multi-input turn outline ========================
test('single-input turn renders no duplicate follow-up user input rows in the outline card', () => {
  const {railEl} = createRailHarness();
  tick(railEl, 1).dispatch('mouseenter');
  const card = cardOf(railEl);
  assert.equal(card.querySelector('.dshAnnoOutlinePrompt').textContent, '第一轮的问题');
  assert.equal(card.querySelectorAll('[data-dsh-anno-outline-user-input]').length, 0);
  assert.deepEqual(
      card.querySelectorAll('.dshAnnoOutlineHeadingText').map(el => el.textContent),
      ['标题一', '子标题']);
});

test('multi-input turn interleaves follow-up steering/user inputs with headings in DOM order and scrolls to them', () => {
  let steer1, steer2, h2Mid, h2Late;
  const {railEl, dom, calls} = createRailHarness({
    setup(d) {
      d.flow.children = [];
      function addRow(kind, turn, key, top, text) {
        const el = d.root.parentElement ? new FakeElement('div') : new FakeElement('div');
        el.setAttribute('data-chat-flow-kind', kind);
        el.setAttribute('data-chat-turn', String(turn));
        el.setAttribute('data-chat-node-key', key);
        el.rect = {left: 100, top, right: 1100, bottom: top + 24, width: 1000, height: 24};
        el.appendChild(new FakeText(text));
        d.flow.appendChild(el);
        return el;
      }
      function addHeading(tag, parent, top, text) {
        const el = new FakeElement(tag);
        el.rect = {left: 100, top, right: 800, bottom: top + 20, width: 700, height: 20};
        el.appendChild(new FakeText(text));
        parent.appendChild(el);
        return el;
      }
      addRow('user', 1, 'u1', 100, '首条提问');
      const a1 = addRow('assistant', 1, 'a1', 150, '初版回复');
      h2Mid = addHeading('h2', a1, 180, '第一部分');
      steer1 = addRow('steering', 1, 's1', 260, '补充约束：保留旧接口');
      const a2 = addRow('assistant', 1, 'a2', 310, '调整后回复');
      h2Late = addHeading('h2', a2, 340, '第二部分');
      steer2 = addRow('steering', 1, 's2', 420, '再加一条回归单测');
    }
  });
  const scrollCalls = [];
  dom.scroller.scrollTo = opts => { scrollCalls.push(opts); };

  tick(railEl, 1).dispatch('mouseenter');
  const card = cardOf(railEl);
  assert.equal(card.querySelector('.dshAnnoOutlinePrompt').textContent, '首条提问');

  const turnWrap = card.querySelector('[data-dsh-anno-outline-turn="1"]');
  const timeline = turnWrap.children
      .filter(el => el.hasAttribute('data-dsh-anno-outline-heading') ||
          el.hasAttribute('data-dsh-anno-outline-user-input'))
      .map(el => el.hasAttribute('data-dsh-anno-outline-user-input') ?
          ['input', el.getAttribute('data-input-kind'),
            el.querySelector('.dshAnnoOutlineUserInputLabel').textContent] :
          ['heading', el.getAttribute('data-level'),
            el.querySelector('.dshAnnoOutlineHeadingText').textContent]);

  assert.deepEqual(timeline, [
    ['heading', '2', '第一部分'],
    ['input', 'steering', '补充约束：保留旧接口'],
    ['heading', '2', '第二部分'],
    ['input', 'steering', '再加一条回归单测']
  ]);
  assert.ok(h2Mid && h2Late);

  const inputButtons = card.querySelectorAll('.dshAnnoOutlineUserInputText');
  assert.equal(inputButtons.length, 2);
  inputButtons[0].dispatch('click');
  assert.equal(calls.at(-1)[0], 'flash');
  assert.equal(calls.at(-1)[1], steer1);
  // steer1.top(260) - scroller.top(60) - 24 = 176
  assert.deepEqual(scrollCalls.at(-1), {top: 176, behavior: 'instant'});

  inputButtons[1].dispatch('click');
  assert.equal(calls.at(-1)[1], steer2);
  // steer2.top(420) - scroller.top(60) - 24 = 336
  assert.deepEqual(scrollCalls.at(-1), {top: 336, behavior: 'instant'});

  // onlyAnnotated hides unannotated follow-up user inputs consistently.
  const filter = card.querySelector('[data-dsh-anno-outline-filter]');
  filter.dispatch('click');
  assert.equal(card.querySelectorAll('[data-dsh-anno-outline-user-input]').length, 0);
});

test('multi-input turn without headings still lists follow-up user inputs instead of only response preview', () => {
  let userFollowUp;
  const {railEl, calls} = createRailHarness({
    setup(d) {
      d.flow.children = [];
      function addRow(kind, turn, key, top, text) {
        const el = new FakeElement('div');
        el.setAttribute('data-chat-flow-kind', kind);
        el.setAttribute('data-chat-turn', String(turn));
        el.setAttribute('data-chat-node-key', key);
        el.rect = {left: 100, top, right: 1100, bottom: top + 24, width: 1000, height: 24};
        el.appendChild(new FakeText(text));
        d.flow.appendChild(el);
        return el;
      }
      addRow('user', 1, 'u1', 100, '先看下日志');
      addRow('assistant', 1, 'a1', 150, '这是一段没有标题的纯文本回复');
      userFollowUp = addRow('user', 1, 'u2', 240, '顺便把超时改成 5 秒');
    }
  });

  tick(railEl, 1).dispatch('mouseenter');
  const card = cardOf(railEl);
  assert.equal(card.querySelector('.dshAnnoOutlinePrompt').textContent, '先看下日志');
  assert.equal(card.querySelector('[data-dsh-anno-outline-response]'), null);
  const labels = card.querySelectorAll('.dshAnnoOutlineUserInputLabel').map(el => el.textContent);
  assert.deepEqual(labels, ['顺便把超时改成 5 秒']);
  card.querySelector('.dshAnnoOutlineUserInputText').dispatch('click');
  assert.equal(calls.at(-1)[1], userFollowUp);
});

test('automation and system rows are never mistaken for follow-up human inputs', () => {
  const {railEl} = createRailHarness({
    setup(d) {
      d.flow.children = [];
      function addRow(kind, turn, key, top, text) {
        const el = new FakeElement('div');
        el.setAttribute('data-chat-flow-kind', kind);
        el.setAttribute('data-chat-turn', String(turn));
        el.setAttribute('data-chat-node-key', key);
        el.rect = {left: 100, top, right: 1100, bottom: top + 24, width: 1000, height: 24};
        el.appendChild(new FakeText(text));
        d.flow.appendChild(el);
        return el;
      }
      addRow('user', 1, 'u1', 100, '真实用户首条提问');
      addRow('steering', 1, 's-auto-1', 140, 'Agent worker-1 sent a message: done');
      addRow('user', 1, 'u-auto-2', 180, '[Subagent worker-1] finished');
      addRow('turn-trigger', 1, 'tr-1', 220, 'trigger receipt');
      addRow('system', 1, 'sys-1', 260, 'system notice');
      addRow('steering', 1, 's-human', 300, '真实用户追加插话');
      addRow('assistant', 1, 'a1', 340, '回复完成');
    }
  });

  tick(railEl, 1).dispatch('mouseenter');
  const card = cardOf(railEl);
  assert.equal(card.querySelector('.dshAnnoOutlinePrompt').textContent, '真实用户首条提问');
  assert.deepEqual(
      card.querySelectorAll('.dshAnnoOutlineUserInputLabel').map(el => el.textContent),
      ['真实用户追加插话']);
});

test('mergeOutlineTurns merges humanInputs from folded subagent turns', () => {
  const api = loadApi();
  const merged = api.mergeOutlineTurns([
    {
      turn: 1,
      userTexts: ['主问题'],
      headings: [{id: 'h1', level: 2, text: '初稿', domOrder: 2}],
      humanInputs: [{id: 'u1', text: '主问题', kind: 'user', messageKey: 'u1', domOrder: 1}],
      messageKeys: ['u1', 'a1']
    },
    {
      turn: 2,
      hasTrigger: true,
      steeringTexts: ['子轮次里的追加插话'],
      headings: [{id: 'h2', level: 2, text: '终稿', domOrder: 4}],
      humanInputs: [{id: 's2', text: '子轮次里的追加插话', kind: 'steering', messageKey: 's2', domOrder: 3}],
      messageKeys: ['s2', 'a2']
    }
  ]);
  assert.equal(merged.length, 1);
  assert.deepEqual(
      merged[0].humanInputs.map(input => [input.id, input.text, input.sourceTurn, input.domOrder]),
      [['u1', '主问题', 1, 1], ['s2', '子轮次里的追加插话', 2, 3]]);
  const tree = api.buildOutlineTree(merged, [], {});
  assert.deepEqual(
      tree.turns[0].humanInputs.map(input => [input.id, input.text, input.domOrder]),
      [['u1', '主问题', 1], ['s2', '子轮次里的追加插话', 3]]);
});

// ======================== single clean scroll & landing ========================
test('turn jump performs one clean instant scroll without conflicting smooth scrollIntoView', () => {
  const {railEl, dom, calls} = createRailHarness();
  const scrollCalls = [];
  dom.scroller.scrollTo = opts => {
    scrollCalls.push(opts);
    dom.scroller.scrollTop = opts.top;
  };
  let intoViewCalls = 0;
  dom.user3.scrollIntoView = opts => {
    intoViewCalls += 1;
    dom.user3.scrolledIntoView = opts;
  };

  tick(railEl, 3).dispatch('click');

  assert.equal(scrollCalls.length, 1, 'scroller.scrollTo is called once synchronously');
  assert.deepEqual(scrollCalls[0], {top: 636, behavior: 'instant'});
  assert.equal(intoViewCalls, 0, 'never calls scrollIntoView({behavior: smooth}) alongside instant align');
  assert.deepEqual(calls, [['flash', dom.user3]], 'only flashes target, never calls smooth scrollToElement');

  // When no scrollable container range is available, fall back to instant scrollIntoView (never smooth).
  dom.scroller.scrollHeight = dom.scroller.clientHeight;
  tick(railEl, 3).dispatch('click');
  assert.equal(intoViewCalls, 1);
  assert.deepEqual(dom.user3.scrolledIntoView, {block: 'start', behavior: 'instant'});
});

test('first turn jump recovers if next-frame host reset pulls scrollTop back, and yields on wheel', () => {
  const {railEl, dom, env} = createRailHarness();
  const baseTops = [
    dom.user1, dom.assistant1, dom.h1turn1, dom.h2turn1,
    dom.user2, dom.assistant2, dom.h1turn2,
    dom.user3, dom.assistant3, dom.h1turn3
  ].map(el => [el, el.rect.top, el.rect.bottom]);
  function applyScrollTop(top) {
    dom.scroller.scrollTop = top;
    for (const [el, origTop, origBottom] of baseTops)
      el.rect = {...el.rect, top: origTop - top, bottom: origBottom - top};
  }
  const scrollCalls = [];
  dom.scroller.scrollTo = opts => {
    scrollCalls.push(opts);
    applyScrollTop(opts.top);
  };

  tick(railEl, 3).dispatch('click');
  assert.equal(dom.scroller.scrollTop, 636);
  assert.equal(scrollCalls.length, 1);

  // Simulate host ResizeObserver / paging preserve snapping scrollTop back to 0 before the next frame.
  applyScrollTop(0);
  assert.equal(dom.scroller.scrollTop, 0);

  // Fire the next animation frame (delay === 0); landing verification restores turn 3.
  const firstFrame = [...env.timers.timers.entries()].find(([, entry]) => entry.delay === 0);
  assert.ok(firstFrame, 'landing rAF check is scheduled');
  env.timers.timers.delete(firstFrame[0]);
  firstFrame[1].callback();
  assert.equal(dom.scroller.scrollTop, 636, 'next-frame landing check recovers from host reset');
  assert.equal(scrollCalls.length, 2);

  // If the user scrolls manually with wheel, landing checks yield immediately and do not fight back.
  env.document.dispatch('wheel');
  applyScrollTop(120);
  env.timers.fireAll();
  assert.equal(dom.scroller.scrollTop, 120, 'reader wheel gesture cancels landing lock immediately');
});

// ==================== official rail keep-alive & delegation ====================
test('official hidden rail keeps layout alive via visibility:hidden + pointer-events:none (no display:none or inert)', () => {
  const css = source('styles');
  const match = /\[data-dsh-anno-hidden-rail="1"\]\s*\{([^}]+)\}/.exec(css);
  assert.ok(match, 'hidden rail CSS rule must exist');
  const body = match[1];
  assert.match(body, /visibility:\s*hidden\s*!important;/);
  assert.match(body, /pointer-events:\s*none\s*!important;/);
  assert.doesNotMatch(body, /display:\s*none/);
  assert.doesNotMatch(css, /\binert\b/);
});

test('findOfficialTurnButton matches aria-label (ZH/EN) first, falls back to pre-merge rawTurns index, and skips disabled', () => {
  const {findOfficialTurnButton} = loadApi();
  const slot = fakeElement('div');
  const nav = fakeElement('nav');
  slot.appendChild(nav);

  function addMark(index, label, opts = {}) {
    const btn = fakeElement('button');
    btn.setAttribute('type', 'button');
    btn.setAttribute('data-index', String(index));
    if (label != null) btn.setAttribute('aria-label', label);
    if (opts.disabled) btn.disabled = true;
    if (opts.disabledAttr) btn.setAttribute('disabled', '');
    if (opts.ariaDisabled) btn.setAttribute('aria-disabled', 'true');
    nav.appendChild(btn);
    return btn;
  }

  const b0 = addMark(0, '跳转到第 1 轮');
  const b1 = addMark(1, 'Load and jump to turn 2');
  const b2 = addMark(2, 'Turn #3');
  addMark(3, '跳转到第 4 轮', {disabled: true});
  const b4 = addMark(4, null);
  addMark(5, null, {ariaDisabled: true});

  assert.equal(findOfficialTurnButton(slot, 1, []), b0);
  assert.equal(findOfficialTurnButton(slot, 2, []), b1);
  assert.equal(findOfficialTurnButton(slot, 3, []), b2);
  assert.equal(findOfficialTurnButton(slot, 4, []), null, 'disabled matched button returns null');

  // Strategy 2: pre-merge rawTurns index fallback (including folded subagent turns).
  const rawTurns = [{turn: 1}, {turn: 2}, {turn: 3}, {turn: 4}, {turn: 5}, {turn: 6}];
  assert.equal(findOfficialTurnButton(slot, 5, rawTurns), b4, 'falls back to data-index=4 for turn 5');
  assert.equal(findOfficialTurnButton(slot, 6, rawTurns), null, 'aria-disabled button is skipped');
  assert.equal(findOfficialTurnButton(slot, 99, rawTurns), null, 'missing turn returns null');
  assert.equal(findOfficialTurnButton(null, 1, rawTurns), null);
});

test('scrollToTurn delegates to live official button when present without fighting scrollTo, and flashes target', () => {
  const clicked = [];
  const {railEl, dom, env, calls} = createRailHarness({
    setup(d) {
      d.nav.children = [];
      for (const [idx, label] of [[0, '跳转到第 1 轮'], [1, '跳转到第 2 轮'], [2, '跳转到第 3 轮']]) {
        const btn = new FakeElement('button');
        btn.setAttribute('type', 'button');
        btn.setAttribute('data-index', String(idx));
        btn.setAttribute('aria-label', label);
        btn.click = () => { clicked.push(idx); };
        d.nav.appendChild(btn);
      }
    }
  });
  const scrollCalls = [];
  dom.scroller.scrollTo = opts => { scrollCalls.push(opts); };

  tick(railEl, 3).dispatch('click');

  assert.deepEqual(clicked, [2], 'official TurnNavigator button for turn 3 is clicked');
  assert.equal(scrollCalls.length, 0, 'delegated jump never calls scroller.scrollTo to fight host');
  assert.match(tick(railEl, 3).className, /\bis-active\b/, 'tick activates immediately');
  assert.equal(tick(railEl, 3).getAttribute('aria-current'), 'true');
  assert.deepEqual(calls, [['flash', dom.user3]], 'loaded target bubble still flashes once');

  // Intermediate scroll events during official smooth scroll must not trigger plugin alignTurnToTop.
  env.document.dispatch('scroll');
  env.timers.fireAll();
  assert.equal(scrollCalls.length, 0, 'preserveNavLanding does not override official scroll');
});

test('scrollToTurn delegates unloaded turns to official button and flashes once the row commits', () => {
  const clicked = [];
  const {railEl, dom, env, calls, outlineState} = createRailHarness({
    setup(d) {
      detachTurnsOneAndTwo(d);
      d.nav.children = [];
      for (const [idx, label] of [[0, '加载并跳转到第 1 轮'], [1, '加载并跳转到第 2 轮'], [2, '跳转到第 3 轮']]) {
        const btn = new FakeElement('button');
        btn.setAttribute('type', 'button');
        btn.setAttribute('data-index', String(idx));
        btn.setAttribute('aria-label', label);
        btn.click = () => { clicked.push(idx); };
        d.nav.appendChild(btn);
      }
    },
    outline: {entries: OUTLINE_ENTRIES}
  });

  tick(railEl, 1).dispatch('click');

  assert.deepEqual(clicked, [0], 'delegates unloaded turn to official button');
  assert.deepEqual(outlineState.loads, [], 'does not duplicate loadThrough when official button handles it');
  assert.match(tick(railEl, 1).className, /\bis-active\b/);
  assert.equal(calls.length, 0, 'does not flash before row exists');

  const row = appendTurnRow(env, dom, 1, 'user', '第一轮的问题');
  env.timers.fireAll();
  assert.deepEqual(calls, [['flash', row]], 'flashes once after official load commits the row');
});

test('scrollToTurn falls back to plugin scroll/load when official button is missing or disabled', () => {
  const {railEl, dom, calls} = createRailHarness({
    setup(d) {
      d.nav.children = [];
      const disabledBtn = new FakeElement('button');
      disabledBtn.setAttribute('type', 'button');
      disabledBtn.setAttribute('data-index', '2');
      disabledBtn.setAttribute('aria-label', '跳转到第 3 轮');
      disabledBtn.disabled = true;
      disabledBtn.click = () => { throw new Error('must not click disabled button'); };
      d.nav.appendChild(disabledBtn);
    }
  });
  const scrollCalls = [];
  dom.scroller.scrollTo = opts => {
    scrollCalls.push(opts);
    dom.scroller.scrollTop = opts.top;
  };

  tick(railEl, 3).dispatch('click');

  assert.equal(scrollCalls.length, 1, 'falls back to alignTurnToTop when official button is disabled');
  assert.deepEqual(scrollCalls[0], {top: 636, behavior: 'instant'});
  assert.deepEqual(calls, [['flash', dom.user3]]);
});

test('outline pill hover previews quote/math and note after 350ms, strips native title, and cleans up on leave/click/close', () => {
  const overlaysSource = source('app-overlays');
  const env = makeEnv();
  const mounts = [];
  const unmounts = [];
  const body = [
    '"use strict";',
    coreSource,
    lifetimeSource,
    overlaysSource,
    outlineSource,
    'return {createStore, createLifetime, createAnnotationOverlays, createOutlineRail, writeHoverContextLimit, readHoverContextLimit};'
  ].join('\n');
  const api = new Function(
      'window', 'document', 'localStorage', 'MutationObserver',
      'markdownMount', 'markdownUnmount', 'looksLikeMarkdown',
      body)(
      env.window, env.document, env.localStorage, FakeMutationObserver,
      (container, text, options) => { mounts.push({container, text, options}); return true; },
      container => { unmounts.push(container); },
      text => /[*_`#]|\$/.test(String(text || '')));
  const dom = buildDom(env.document);
  const store = api.createStore();
  store.load('s1');
  const longQuote = '设 $x_0 > 0$，' + '长上下文原文前缀：'.repeat(24) + ' $a^2 + b^2 = c^2$ 尾部说明';
  store.add(annotate('N1-1', {
    sourceTurn: 1,
    heading: '标题一',
    messageKey: 'a1',
    quote: longQuote,
    note: '笔记结论：参考 $E=mc^2$'
  }));
  const lifetime = api.createLifetime();
  const host = makeHost(dom);
  const overlays = api.createAnnotationOverlays(host, lifetime, store, {
    hideBar() {}, addAnnotation() {}, decorateAll() {}, deleteAnno() {}, onPickChanged() {}
  });
  const jumped = [];
  const rail = api.createOutlineRail(host, lifetime, store, {
    jumpToItem(item) { jumped.push(item.id); },
    openReader() {},
    previewItem: overlays.scheduleItemTip,
    leavePreview: overlays.leaveItemTip,
    hidePreview: overlays.hideTip
  });
  rail.start();

  const railEl = env.document.body.querySelector('[data-dsh-anno-outline]');
  tick(railEl, 1).dispatch('mouseenter');
  const pill = railEl.querySelector('[data-dsh-anno-outline-item="N1-1"]');
  assert.ok(pill);
  assert.equal(pill.hasAttribute('title'), false, 'native title attribute must be removed');
  pill.rect = {left: 80, top: 200, right: 120, bottom: 220, width: 40, height: 20};

  // Hover pill: no immediate tip, 350ms dwell scheduled.
  pill.dispatch('mouseenter');
  assert.equal(env.document.body.querySelector('.dshAnnoTip'), null);
  assert.ok(env.timers.pendingDelays().includes(350));
  env.timers.fireAll();

  const tip = env.document.body.querySelector('.dshAnnoTip.is-outline-preview');
  assert.ok(tip, 'outline preview tip mounts after dwell');
  assert.equal(tip.querySelector('.dshAnnoTipHead'), null, 'no redundant header');
  assert.equal(tip.querySelector('.dshAnnoTipTitle'), null, 'no redundant title');
  assert.equal(mounts.length, 2, 'quote and note both mount via markdownMount');
  assert.ok(mounts[0].text.length <= 180, 'default 180-char limit applies');
  assert.equal(mounts[0].text.endsWith('…'), true);
  assert.equal(mounts[1].text, '笔记结论：参考 $E=mc^2$');
  assert.equal(overlays.outlineTipId(), 'N1-1');

  // Moving from pill into the tip must not close the Navigator card or hide the tip.
  pill.dispatch('mouseleave', {relatedTarget: tip});
  railEl.dispatch('mouseleave', {relatedTarget: tip});
  env.timers.fireAll();
  assert.equal(cardOf(railEl).style.display, 'grid', 'card stays open while pointer is on tip');
  assert.ok(env.document.body.querySelector('.dshAnnoTip.is-outline-preview'));

  // Clicking the pill immediately hides preview and unmounts React roots.
  pill.dispatch('click');
  assert.deepEqual(jumped, ['N1-1']);
  assert.equal(env.document.body.querySelector('.dshAnnoTip'), null);
  assert.equal(unmounts.length, 2, 'both rich roots unmounted');

  // Switching hover context limit to 80 immediately affects next pill hover.
  api.writeHoverContextLimit(80);
  mounts.length = 0;
  pill.dispatch('mouseenter');
  env.timers.fireAll();
  assert.ok(mounts[0].text.length <= 80, '80-char limit applies immediately');
  assert.equal(mounts[0].text.endsWith('…'), true);

  // Closing the card via Escape hides the preview tip and unmounts roots.
  const beforeEsc = unmounts.length;
  railEl.dispatch('keydown', {key: 'Escape'});
  assert.equal(env.document.body.querySelector('.dshAnnoTip'), null);
  assert.equal(unmounts.length, beforeEsc + 2);

  // Leaving pill early cancels the pending preview.
  tick(railEl, 1).dispatch('mouseenter');
  const pill2 = railEl.querySelector('[data-dsh-anno-outline-item="N1-1"]');
  pill2.dispatch('mouseenter');
  pill2.dispatch('mouseleave', {relatedTarget: dom.root});
  env.timers.fireAll();
  assert.equal(env.document.body.querySelector('.dshAnnoTip'), null);

  rail.dispose();
});

test('focusout inside railEl and :hover/mousedown keep Navigator card open while clicking pills', () => {
  const {railEl, env} = createRailHarness();
  const card = cardOf(railEl);
  tick(railEl, 1).dispatch('mouseenter');
  assert.equal(card.style.display, 'grid');

  const pill1 = card.querySelector('[data-dsh-anno-outline-item="N1-1"]');
  const pill2 = card.querySelector('[data-dsh-anno-outline-item="1-1"]');
  assert.ok(pill1 && pill2);

  // 1) Moving focus from tick -> pill inside railEl must cancel close and keep card open.
  env.document.activeElement = pill1;
  railEl.dispatch('focusout', {relatedTarget: pill1});
  env.timers.fireAll();
  assert.equal(card.style.display, 'grid', 'focus moving from tick to pill keeps card open');

  // 2) Moving focus from pill1 -> pill2 inside railEl must keep card open.
  env.document.activeElement = pill2;
  railEl.dispatch('focusout', {relatedTarget: pill2});
  env.timers.fireAll();
  assert.equal(card.style.display, 'grid', 'focus moving between pills keeps card open');

  // 3) Even when focusout has null relatedTarget, active :hover on railEl keeps card open.
  let hovered = true;
  const origMatches = railEl.matches.bind(railEl);
  railEl.matches = selector => (selector === ':hover' ? hovered : origMatches(selector));
  railEl.dispatch('focusout', {relatedTarget: null});
  env.timers.fireAll();
  assert.equal(card.style.display, 'grid', ':hover keep-alive prevents premature close');

  // 4) Holding mouse down on a pill keeps card open even if mouseleave fires before mouseup.
  hovered = false;
  pill2.dispatch('mousedown');
  railEl.dispatch('mouseleave', {relatedTarget: null});
  // Fire just the 180ms close timer: fireAll() would also fast-forward the 3s
  // pointer guard, which legitimately ends a hold that never received a release.
  for (const [id, entry] of [...env.timers.timers.entries()]) {
    if (entry.delay === 180) {
      env.timers.timers.delete(id);
      entry.callback();
    }
  }
  assert.equal(card.style.display, 'grid', 'cardPointerDown keeps card open until mouseup');

  // 5) Once mouse is released and pointer is outside (:hover false), mouseleave closes after 180ms.
  pill2.dispatch('mouseup');
  railEl.dispatch('mouseleave', {relatedTarget: null});
  assert.deepEqual(env.timers.pendingDelays(), [180]);
  env.timers.fireAll();
  assert.equal(card.style.display, 'none', 'card closes cleanly once unhovered and released');
});

test('renderTree deduplicates unchanged turns and defers rebuilds during pill mousedown -> click', () => {
  const {railEl, dom, store, calls, env, rail} = createRailHarness();
  const card = cardOf(railEl);
  tick(railEl, 1).dispatch('mouseenter');

  const pillBefore = card.querySelector('[data-dsh-anno-outline-item="1-1"]');
  assert.ok(pillBefore);

  // Mutating an unrelated turn forces refresh() past sameRefreshState, but turn 1's pill DOM stays intact.
  const extraPara = new FakeElement('p');
  extraPara.appendChild(new FakeText('第三轮流式追加'));
  dom.assistant3.appendChild(extraPara);
  rail.refresh({force: true});
  assert.equal(
      card.querySelector('[data-dsh-anno-outline-item="1-1"]'),
      pillBefore,
      'same-signature refresh reuses the existing pill button without DOM destruction');

  // While holding mousedown on pillBefore, even a turn-1 signature change defers DOM rebuild until after click.
  pillBefore.dispatch('mousedown');
  store.add(annotate('1-2', {sourceTurn: 1, heading: '标题一', messageKey: 'a1'}));
  rail.refresh({force: true});
  assert.equal(
      card.querySelector('[data-dsh-anno-outline-item="1-1"]'),
      pillBefore,
      'mousedown on pill defers clearElement(treeEl) so the button is not detached before click');
  assert.equal(
      card.querySelector('[data-dsh-anno-outline-item="1-2"]'),
      null,
      'new pill waits until pointer release');

  // Mouseup + click fires cleanly on the untouched original button and routes jumpToItem.
  pillBefore.dispatch('mouseup');
  const clickEvent = pillBefore.dispatch('click');
  assert.equal(clickEvent.propagationStopped, true, 'pill click stops propagation');
  assert.deepEqual(calls.at(-1), ['jump', '1-1']);

  // Deferred 0ms flush updates the tree after click completes.
  env.timers.fireAll();
  assert.ok(
      card.querySelector('[data-dsh-anno-outline-item="1-2"]'),
      'deferred tree refresh applies after mouseup/click');
});

test('a lost pointerup is recovered by pointercancel and by the guard timeout', () => {
  const {railEl, env, store, rail} = createRailHarness();
  const card = cardOf(railEl);
  tick(railEl, 1).dispatch('mouseenter');

  const pill = card.querySelector('[data-dsh-anno-outline-item="1-1"]');
  pill.dispatch('mousedown');
  assert.ok(env.timers.pendingDelays().includes(3000), 'a pointer-down arms the guard');
  store.add(annotate('1-2', {sourceTurn: 1, heading: '标题一', messageKey: 'a1'}));
  rail.refresh({force: true});
  assert.equal(card.querySelector('[data-dsh-anno-outline-item="1-2"]'), null,
      'the tree stays deferred while the pointer is down');

  env.window.dispatch('pointercancel');
  assert.equal(fireTimersOfDelay(env, 0), 1,
      'pointercancel releases the hold and schedules the deferred flush at once');
  assert.ok(card.querySelector('[data-dsh-anno-outline-item="1-2"]'),
      'pointercancel releases the hold and flushes the deferred tree');

  const again = card.querySelector('[data-dsh-anno-outline-item="1-1"]');
  again.dispatch('mousedown');
  assert.ok(env.timers.pendingDelays().includes(3000));
  env.timers.fireAll();
  store.add(annotate('1-3', {sourceTurn: 1, heading: '标题一', messageKey: 'a1'}));
  rail.refresh({force: true});
  assert.ok(card.querySelector('[data-dsh-anno-outline-item="1-3"]'),
      'the guard timeout ends a hold that never received a release');
});

test('dispose clears a pending pointer guard', () => {
  const {railEl, env, rail} = createRailHarness();
  tick(railEl, 1).dispatch('mouseenter');
  const pill = cardOf(railEl).querySelector('[data-dsh-anno-outline-item="1-1"]');
  pill.dispatch('mousedown');
  assert.ok(env.timers.pendingDelays().includes(3000));
  rail.dispose();
  assert.equal(env.timers.pendingDelays().includes(3000), false);
});

test('leaving outline preview tip outside .dshAnnoOutline closes Navigator card while returning to card keeps it open', () => {
  const overlaysSource = source('app-overlays');
  const env = makeEnv();
  const body = [
    '"use strict";',
    coreSource,
    lifetimeSource,
    overlaysSource,
    outlineSource,
    'return {createStore, createLifetime, createAnnotationOverlays, createOutlineRail};'
  ].join('\n');
  const api = new Function(
      'window', 'document', 'localStorage', 'MutationObserver',
      'markdownMount', 'markdownUnmount', 'looksLikeMarkdown',
      body)(
      env.window, env.document, env.localStorage, FakeMutationObserver,
      () => false, () => {}, () => false);
  const dom = buildDom(env.document);
  const store = seedStore(api);
  const lifetime = api.createLifetime();
  const host = makeHost(dom);
  let rail;
  const overlays = api.createAnnotationOverlays(host, lifetime, store, {
    hideBar() {}, addAnnotation() {}, decorateAll() {}, deleteAnno() {}, onPickChanged() {},
    onOutlineTipLeave(event) { if (rail) rail.scheduleCloseHover(event); }
  });
  rail = api.createOutlineRail(host, lifetime, store, {
    jumpToItem() {}, openReader() {},
    previewItem: overlays.scheduleItemTip,
    leavePreview: overlays.leaveItemTip,
    hidePreview: overlays.hideTip
  });
  rail.start();

  const railEl = env.document.body.querySelector('[data-dsh-anno-outline]');
  const card = cardOf(railEl);
  tick(railEl, 1).dispatch('mouseenter');
  const pill = card.querySelector('[data-dsh-anno-outline-item="N1-1"]');
  pill.rect = {left: 80, top: 200, right: 120, bottom: 220, width: 40, height: 20};

  // Hover pill -> dwell opens tip -> pointer moves into tip.
  pill.dispatch('mouseenter');
  env.timers.fireAll();
  const tip = env.document.body.querySelector('.dshAnnoTip.is-outline-preview');
  assert.ok(tip);
  pill.dispatch('mouseleave', {relatedTarget: tip});
  railEl.dispatch('mouseleave', {relatedTarget: tip});
  env.timers.fireAll();
  assert.equal(card.style.display, 'grid');

  // Moving from tip back into card hides tip soon but keeps Navigator card open.
  tip.dispatch('mouseleave', {relatedTarget: card});
  env.timers.fireAll();
  assert.equal(env.document.body.querySelector('.dshAnnoTip'), null);
  assert.equal(card.style.display, 'grid', 'returning from tip to outline card keeps card open');

  // Re-open tip, then leave tip to outside page content -> both tip and card close.
  pill.dispatch('mouseenter');
  env.timers.fireAll();
  const tip2 = env.document.body.querySelector('.dshAnnoTip.is-outline-preview');
  assert.ok(tip2);
  tip2.dispatch('mouseleave', {relatedTarget: dom.root});
  env.timers.fireAll();
  assert.equal(env.document.body.querySelector('.dshAnnoTip'), null);
  assert.equal(card.style.display, 'none', 'leaving tip to outside closes Navigator card');

  rail.dispose();
});

// ==================== long rail viewport follow & fades ====================
test('computeRailFollowScroll and preferredRailScrollBehavior follow official TurnNavigator rules', () => {
  const defaultEnv = makeEnv();
  const defaultApi = loadApi(defaultEnv);
  assert.equal(defaultApi.preferredRailScrollBehavior(), 'smooth');

  const reducedEnv = makeEnv();
  reducedEnv.window.matchMedia = query => ({
    matches: query === '(prefers-reduced-motion: reduce)'
  });
  const reducedApi = loadApi(reducedEnv);
  assert.equal(reducedApi.preferredRailScrollBehavior(), 'auto');

  const {computeRailFollowScroll} = defaultApi;
  assert.equal(computeRailFollowScroll({activeIndex: 0, viewHeight: 0, totalHeight: 500}), null);
  assert.equal(computeRailFollowScroll({activeIndex: 0, viewHeight: 200, totalHeight: 200}), null);
  assert.equal(computeRailFollowScroll({activeIndex: 0, viewHeight: 200, totalHeight: 201}), null);
  assert.equal(computeRailFollowScroll({activeIndex: null, viewHeight: 200, totalHeight: 500}), null);
  assert.equal(computeRailFollowScroll({activeIndex: -1, viewHeight: 200, totalHeight: 500}), null);

  // Initial mount (placed: false) centers even when activeIndex=10 falls inside the [24, 176] band at scrollTop=0.
  assert.deepEqual(
      computeRailFollowScroll({
        activeIndex: 10, count: 60, viewHeight: 200, totalHeight: 608, scrollTop: 0,
        markTop: 0, markHeight: 0, inset: 4, pitch: 10, fadePx: 24, placed: false
      }),
      {targetTop: 9});

  // Once placed, centers inside the 24px fade-free comfort band stay put.
  assert.equal(
      computeRailFollowScroll({
        activeIndex: 15, count: 60, viewHeight: 200, totalHeight: 608, scrollTop: 100,
        markTop: 154, markHeight: 10, inset: 4, pitch: 10, fadePx: 24, placed: true
      }),
      null);

  // Outside the comfort band (center=119 < 100+24), scroll recenters and clamps within [0, max].
  assert.deepEqual(
      computeRailFollowScroll({
        activeIndex: 11, count: 60, viewHeight: 200, totalHeight: 608, scrollTop: 100,
        markTop: 0, markHeight: 0, inset: 4, pitch: 10, fadePx: 24, placed: true
      }),
      {targetTop: 19});
  assert.deepEqual(
      computeRailFollowScroll({
        activeIndex: 59, count: 60, viewHeight: 200, totalHeight: 608, scrollTop: 0,
        markTop: 0, markHeight: 0, inset: 4, pitch: 10, fadePx: 24, placed: true
      }),
      {targetTop: 408});
  assert.equal(
      computeRailFollowScroll({
        activeIndex: 59, count: 60, viewHeight: 200, totalHeight: 608, scrollTop: 407.6,
        markTop: 594, markHeight: 10, inset: 4, pitch: 10, fadePx: 24, placed: true
      }),
      null);
});

test('CSS aligns .dshAnnoOutlineTicks padding, max-height and 24px fade masks with TurnNavigator', () => {
  const css = source('styles');
  const api = loadApi(makeEnv());
  assert.equal(api.OUTLINE_RAIL_INSET, 1);
  assert.match(
      css,
      /\.dshAnnoOutlineTicks\s*\{[^}]*padding:\s*1px 0;[^}]*max-height:\s*min\(max\(0px,\s*calc\(var\(--dsh-conversation-viewport-height,\s*100dvh\)\s*-\s*var\(--dsh-composer-height,\s*152px\)\s*-\s*64px\)\),\s*420px,\s*100%\);/);
  assert.match(
      css,
      /\.dshAnnoOutlineTicks\.is-fade-top\s*\{[^}]*-webkit-mask-image:\s*linear-gradient\(to bottom,\s*transparent 0,\s*#000 24px,\s*#000 100%\);[^}]*mask-image:\s*linear-gradient\(to bottom,\s*transparent 0,\s*#000 24px,\s*#000 100%\);/);
  assert.match(
      css,
      /\.dshAnnoOutlineTicks\.is-fade-bottom\s*\{[^}]*-webkit-mask-image:\s*linear-gradient\(to bottom,\s*#000 0,\s*#000 calc\(100% - 24px\),\s*transparent 100%\);[^}]*mask-image:\s*linear-gradient\(to bottom,\s*#000 0,\s*#000 calc\(100% - 24px\),\s*transparent 100%\);/);
  assert.match(
      css,
      /\.dshAnnoOutlineTicks\.is-fade-top\.is-fade-bottom\s*\{[^}]*-webkit-mask-image:\s*linear-gradient\(\s*to bottom,\s*transparent 0,\s*#000 24px,\s*#000 calc\(100% - 24px\),\s*transparent 100%\s*\);[^}]*mask-image:\s*linear-gradient\(\s*to bottom,\s*transparent 0,\s*#000 24px,\s*#000 calc\(100% - 24px\),\s*transparent 100%\s*\);/);
});

function buildLongRailEnv(options = {}) {
  const env = makeEnv();
  if (options.reducedMotion) {
    env.window.matchMedia = query => ({matches: query === '(prefers-reduced-motion: reduce)'});
  }
  const api = loadApi(env);
  const dom = buildDom(env.document);
  dom.flow.innerHTML = '';
  dom.flow.children = [];

  const turnCount = options.turnCount ?? 60;
  const rowStep = 200;
  dom.scroller.scrollHeight = turnCount * rowStep + 200;
  dom.scroller.clientHeight = 740;
  dom.scroller.scrollTop = options.initialScrollTop ?? 0;

  const rows = [];
  for (let t = 1; t <= turnCount; t++) {
    const absTop = 100 + (t - 1) * rowStep;
    const u = env.document.createElement('div');
    u.setAttribute('data-chat-flow-kind', 'user');
    u.setAttribute('data-chat-turn', String(t));
    u.setAttribute('data-chat-node-key', `u${t}`);
    u.rect = {left: 100, top: absTop - dom.scroller.scrollTop, right: 1100, bottom: absTop + 20 - dom.scroller.scrollTop, width: 1000, height: 20};
    u.appendChild(new FakeText(`问题 ${t}`));
    dom.flow.appendChild(u);

    const a = env.document.createElement('div');
    a.setAttribute('data-chat-flow-kind', 'assistant');
    a.setAttribute('data-chat-turn', String(t));
    a.setAttribute('data-chat-node-key', `a${t}`);
    a.rect = {left: 100, top: absTop + 30 - dom.scroller.scrollTop, right: 1100, bottom: absTop + 170 - dom.scroller.scrollTop, width: 1000, height: 140};
    a.appendChild(new FakeText(`回复 ${t}`));
    dom.flow.appendChild(a);
    rows.push({t, absTop, u, a});
  }

  function setTranscriptScroll(nextTop) {
    dom.scroller.scrollTop = nextTop;
    for (const r of rows) {
      r.u.rect = {left: 100, top: r.absTop - nextTop, right: 1100, bottom: r.absTop + 20 - nextTop, width: 1000, height: 20};
      r.a.rect = {left: 100, top: r.absTop + 30 - nextTop, right: 1100, bottom: r.absTop + 170 - nextTop, width: 1000, height: 140};
    }
  }

  const store = api.createStore();
  store.load('s1');
  const lifetime = api.createLifetime();
  const rail = api.createOutlineRail(makeHost(dom), lifetime, store, {});

  // Pre-seed ticksEl viewport metrics once ensured on start; intercept createElement for nav.
  const tickScrollCalls = [];
  const origCreateElement = env.document.createElement.bind(env.document);
  env.document.createElement = tag => {
    const el = origCreateElement(tag);
    if (String(tag).toLowerCase() === 'nav') {
      el.clientHeight = options.viewHeight ?? 200;
      el.scrollHeight = turnCount * 10 + 2;
      el.scrollTop = 0;
      el.rect = {left: 46, top: 200, right: 86, bottom: 400, width: 40, height: options.viewHeight ?? 200};
      el.scrollTo = opts => {
        tickScrollCalls.push({top: opts.top, behavior: opts.behavior});
        el.scrollTop = opts.top;
      };
    }
    return el;
  };

  rail.start();
  const railEl = env.document.body.querySelector('[data-dsh-anno-outline]');
  const ticksEl = railEl.querySelector('[data-dsh-anno-outline-ticks]');
  return {env, api, dom, store, lifetime, rail, railEl, ticksEl, tickScrollCalls, setTranscriptScroll};
}

test('long rail centers off-screen active turn instantly on mount and smoothly follows transcript scroll outside comfort band', () => {
  // Start near turn 40 (absTop=7900 -> scrollTop=7860 puts turn 40 at top=40 <= readingLine=140).
  const ctx = buildLongRailEnv({initialScrollTop: 7860, turnCount: 60, viewHeight: 200});
  const {env, railEl, ticksEl, tickScrollCalls, setTranscriptScroll, rail} = ctx;

  // First mount uses behavior: 'instant', centers turn 40 (index 39 -> center 396 -> target 296), and shows both fades.
  assert.equal(tickScrollCalls.length, 1);
  assert.deepEqual(tickScrollCalls[0], {top: 296, behavior: 'instant'});
  assert.equal(ticksEl.scrollTop, 296);
  assert.equal(ticksEl.classList.contains('is-fade-top'), true);
  assert.equal(ticksEl.classList.contains('is-fade-bottom'), true);

  // Scroll transcript within the 24px comfort band (turn 38, index 37 -> center 376 in [296+24=320, 296+200-24=472]): no rail scroll.
  setTranscriptScroll(7460);
  env.document.dispatch('scroll', {target: ctx.dom.scroller});
  fireTimersOfDelay(env, 60);
  assert.equal(tickScrollCalls.length, 1, 'comfort band keeps rail stationary');
  assert.equal(tick(railEl, 38).classList.contains('is-active'), true);

  // Scroll transcript outside the comfort band (turn 10, index 9 -> center 96 < 320): smooth follow to center 96 -> target 0.
  setTranscriptScroll(1860);
  env.document.dispatch('scroll', {target: ctx.dom.scroller});
  fireTimersOfDelay(env, 60);
  assert.equal(tickScrollCalls.length, 2);
  assert.deepEqual(tickScrollCalls[1], {top: 0, behavior: 'smooth'});
  assert.equal(ticksEl.classList.contains('is-fade-top'), false);
  assert.equal(ticksEl.classList.contains('is-fade-bottom'), true);

  // Reduced motion switches follow behavior to 'auto'.
  const reduced = buildLongRailEnv({initialScrollTop: 7860, turnCount: 60, viewHeight: 200, reducedMotion: true});
  reduced.setTranscriptScroll(1860);
  reduced.env.document.dispatch('scroll', {target: reduced.dom.scroller});
  fireTimersOfDelay(reduced.env, 60);
  assert.equal(reduced.tickScrollCalls[0].behavior, 'instant');
  assert.equal(reduced.tickScrollCalls[1].behavior, 'auto');

  rail.dispose();
  reduced.rail.dispose();
});

test('hovering rail pauses follow while pointer is inside and catches up on mouseleave when active turn changed', () => {
  const ctx = buildLongRailEnv({initialScrollTop: 0, turnCount: 60, viewHeight: 200});
  const {env, railEl, ticksEl, tickScrollCalls, setTranscriptScroll, rail} = ctx;

  // Initial mount at turn 1 -> targetTop 0 (scrollTop is already 0 so no scroll call).
  assert.equal(tickScrollCalls.length, 0);
  assert.equal(ticksEl.classList.contains('is-fade-top'), false);
  assert.equal(ticksEl.classList.contains('is-fade-bottom'), true);

  // Pointer enters rail; transcript jumps to turn 50 (absTop=9900 -> scrollTop=9860).
  railEl.dispatch('mouseenter');
  setTranscriptScroll(9860);
  env.document.dispatch('scroll', {target: ctx.dom.scroller});
  fireTimersOfDelay(env, 60);
  assert.equal(tick(railEl, 50).classList.contains('is-active'), true);
  assert.equal(tickScrollCalls.length, 0, 'rail does not scroll under pointer');

  // Pointer leaves rail -> catches up smoothly to turn 50 (index 49 -> center 496 -> target 396).
  railEl.dispatch('mouseleave', {relatedTarget: null});
  assert.equal(tickScrollCalls.length, 1);
  assert.deepEqual(tickScrollCalls[0], {top: 396, behavior: 'smooth'});
  assert.equal(ticksEl.classList.contains('is-fade-top'), true);
  assert.equal(ticksEl.classList.contains('is-fade-bottom'), true);

  // Also test :hover pseudo fallback on ticksEl / cardEl without mouseenter event.
  const origTicksMatches = ticksEl.matches.bind(ticksEl);
  ticksEl.matches = selector => (selector === ':hover' ? true : origTicksMatches(selector));
  setTranscriptScroll(1860);
  env.document.dispatch('scroll', {target: ctx.dom.scroller});
  fireTimersOfDelay(env, 60);
  assert.equal(tickScrollCalls.length, 1, ':hover on ticksEl pauses follow');
  ticksEl.matches = origTicksMatches;

  rail.dispose();
});

test('ticksEl scroll updates fade masks and card position without triggering transcript syncScroll', () => {
  const ctx = buildLongRailEnv({initialScrollTop: 0, turnCount: 60, viewHeight: 200});
  const {env, dom, railEl, ticksEl, rail} = ctx;
  let scrollContainerCalls = 0;
  const origScroller = dom.scroller;

  // Wrap host.scrollContainer? Instead test via navLockActive: a wheel/scroll inside rail must NOT clear navLock or run syncScroll.
  // First open preview card on turn 3 and give railEl/marks distinct rects.
  railEl.rect = {left: 46, top: 68, right: 86, bottom: 700, width: 40, height: 632};
  const t3 = tick(railEl, 3);
  t3.rect = {left: 46, top: 230, right: 86, bottom: 240, width: 40, height: 10};
  t3.dispatch('mouseenter');
  const card = cardOf(railEl);
  card.rect = {left: 72, top: 200, right: 352, bottom: 320, width: 280, height: 120};
  const topBefore = card.style.top;

  // Simulate scrolling ticksEl to the middle and then to the bottom.
  ticksEl.scrollTop = 150;
  t3.rect = {left: 46, top: 280, right: 86, bottom: 290, width: 40, height: 10};
  ticksEl.dispatch('scroll');
  assert.equal(ticksEl.classList.contains('is-fade-top'), true);
  assert.equal(ticksEl.classList.contains('is-fade-bottom'), true);
  assert.notEqual(card.style.top, topBefore, 'ticksEl scroll repositions preview card');

  ticksEl.scrollTop = 402;
  ticksEl.dispatch('scroll');
  assert.equal(ticksEl.classList.contains('is-fade-top'), true);
  assert.equal(ticksEl.classList.contains('is-fade-bottom'), false);

  // Dispatching document capture scroll from ticksEl or card treeEl must NOT schedule transcript syncScroll.
  const treeEl = card.querySelector('[data-dsh-anno-outline-body]');
  const origTop = origScroller.scrollTop;
  dom.scroller.scrollTop = 1860;
  ctx.setTranscriptScroll(1860);
  env.document.dispatch('scroll', {target: ticksEl});
  assert.equal(env.timers.pendingDelays().includes(60), false, 'ticksEl scroll does not arm 60ms syncScroll');
  env.document.dispatch('scroll', {target: treeEl});
  assert.equal(env.timers.pendingDelays().includes(60), false, 'treeEl scroll does not arm 60ms syncScroll');
  assert.equal(tick(railEl, 1).classList.contains('is-active'), true, 'active turn stays unchanged when only rail scrolled');
  assert.equal(scrollContainerCalls, 0);
  dom.scroller.scrollTop = origTop;

  rail.dispose();
});

test('pinned long single turn scrolls overflowing treeEl to follow active heading without redundant calls', () => {
  const env = makeEnv();
  const api = loadApi(env);
  const dom = buildDom(env.document);
  dom.flow.innerHTML = '';
  dom.flow.children = [];

  dom.scroller.scrollHeight = 4000;
  dom.scroller.clientHeight = 740;
  dom.scroller.scrollTop = 0;

  const user1 = env.document.createElement('div');
  user1.setAttribute('data-chat-flow-kind', 'user');
  user1.setAttribute('data-chat-turn', '1');
  user1.setAttribute('data-chat-node-key', 'u1');
  user1.rect = {left: 100, top: 80, right: 1100, bottom: 100, width: 1000, height: 20};
  user1.appendChild(new FakeText('长单轮问题'));
  dom.flow.appendChild(user1);

  const assistant1 = env.document.createElement('div');
  assistant1.setAttribute('data-chat-flow-kind', 'assistant');
  assistant1.setAttribute('data-chat-turn', '1');
  assistant1.setAttribute('data-chat-node-key', 'a1');
  assistant1.rect = {left: 100, top: 120, right: 1100, bottom: 3900, width: 1000, height: 3780};
  const headings = [];
  for (let i = 1; i <= 15; i++) {
    const h = env.document.createElement('h2');
    const absTop = 140 + (i - 1) * 240;
    h.rect = {left: 100, top: absTop, right: 800, bottom: absTop + 20, width: 700, height: 20};
    h.appendChild(new FakeText(`章节 ${i}`));
    assistant1.appendChild(h);
    headings.push({h, absTop});
  }
  dom.flow.appendChild(assistant1);

  const store = api.createStore();
  store.load('s1');
  const rail = api.createOutlineRail(makeHost(dom), api.createLifetime(), store, {});
  rail.start();

  const railEl = env.document.body.querySelector('[data-dsh-anno-outline]');
  const card = cardOf(railEl);
  const treeEl = card.querySelector('[data-dsh-anno-outline-body]');
  const treeScrollCalls = [];
  treeEl.clientHeight = 200;
  treeEl.scrollHeight = 600;
  treeEl.scrollTop = 0;
  treeEl.scrollTo = opts => {
    treeScrollCalls.push({top: opts.top, behavior: opts.behavior});
    treeEl.scrollTop = opts.top;
  };

  // Hover turn 1, pin the card, then leave railEl so pointer is outside.
  tick(railEl, 1).dispatch('mouseenter');
  card.querySelector('[data-dsh-anno-outline-pin]').dispatch('click');
  railEl.dispatch('mouseleave', {relatedTarget: null});
  env.timers.fireAll();
  assert.equal(card.style.display, 'grid');

  // Assign heading row positions inside the overflowing treeEl (40px per row -> 600px total).
  const headingRows = treeEl.querySelectorAll('[data-dsh-anno-outline-heading]');
  assert.equal(headingRows.length, 15);
  headingRows.forEach((row, idx) => {
    row.offsetTop = idx * 40;
    row.rect = {left: 0, top: idx * 40, right: 200, bottom: idx * 40 + 20, width: 200, height: 20};
  });

  // Scroll transcript to bring heading 10 (absTop=2300 -> target ~ 2280) into active state.
  // Heading 10 row is at [360, 380], outside [12, 188] -> centers at 370 - 100 = 270.
  dom.scroller.scrollTop = 2280;
  env.document.dispatch('scroll', {target: dom.scroller});
  fireTimersOfDelay(env, 60);
  assert.equal(headingRows[9].classList.contains('is-active'), true);
  assert.equal(treeScrollCalls.length, 1);
  assert.deepEqual(treeScrollCalls[0], {top: 270, behavior: 'smooth'});

  // Repeating scroll while heading 10 remains active must NOT re-trigger treeEl scroll.
  dom.scroller.scrollTop = 2320;
  env.document.dispatch('scroll', {target: dom.scroller});
  fireTimersOfDelay(env, 60);
  assert.equal(headingRows[9].classList.contains('is-active'), true);
  assert.equal(treeScrollCalls.length, 1, 'unchanged active heading does not re-scroll treeEl');

  // While hovering card, moving to heading 14 must NOT scroll treeEl under the cursor.
  railEl.dispatch('mouseenter');
  dom.scroller.scrollTop = 3260;
  env.document.dispatch('scroll', {target: dom.scroller});
  fireTimersOfDelay(env, 60);
  assert.equal(headingRows[13].classList.contains('is-active'), true);
  assert.equal(treeScrollCalls.length, 1, 'hovering pauses treeEl heading follow');

  // Leaving rail catches up to heading 14 (rowTop=520, center=530 -> target=min(400, 430)=400).
  railEl.dispatch('mouseleave', {relatedTarget: null});
  assert.equal(treeScrollCalls.length, 2);
  assert.deepEqual(treeScrollCalls[1], {top: 400, behavior: 'smooth'});

  rail.dispose();
});

test('positionRail() forwards host viewport CSS variables from scroller to railEl without duplicate writes', () => {
  const env = makeEnv();
  const api = loadApi(env);
  const dom = buildDom(env.document);
  dom.scroller.style.setProperty('--dsh-conversation-viewport-height', '820px');
  dom.scroller.style.setProperty('--dsh-composer-height', '164px');

  const rail = api.createOutlineRail(makeHost(dom), api.createLifetime(), seedStore(api), {});
  rail.start();

  const railEl = env.document.body.querySelector('[data-dsh-anno-outline]');
  assert.equal(railEl.style.getPropertyValue('--dsh-conversation-viewport-height'), '820px');
  assert.equal(railEl.style.getPropertyValue('--dsh-composer-height'), '164px');

  const writes = [];
  const origSetProperty = railEl.style.setProperty.bind(railEl.style);
  railEl.style.setProperty = (name, value) => {
    writes.push([name, value]);
    origSetProperty(name, value);
  };

  rail.refresh();
  rail.refresh();
  assert.equal(writes.length, 0, 'steady-state refresh skips duplicate setProperty writes');

  dom.scroller.style.setProperty('--dsh-composer-height', '208px');
  rail.refresh();
  assert.deepEqual(writes, [['--dsh-composer-height', '208px']]);
  assert.equal(railEl.style.getPropertyValue('--dsh-composer-height'), '208px');
  assert.equal(railEl.style.getPropertyValue('--dsh-conversation-viewport-height'), '820px');

  rail.dispose();
});

test('positionRail() derives viewport and composer CSS variables from clientHeight and composerSeat when unset', () => {
  const env = makeEnv();
  const api = loadApi(env);
  const dom = buildDom(env.document);
  dom.scroller.clientHeight = 740;
  dom.composer.rect = {left: 400, top: 700, right: 1040, bottom: 880, width: 640, height: 180};

  const rail = api.createOutlineRail(makeHost(dom), api.createLifetime(), seedStore(api), {});
  rail.start();

  const railEl = env.document.body.querySelector('[data-dsh-anno-outline]');
  assert.equal(railEl.style.getPropertyValue('--dsh-conversation-viewport-height'), '740px');
  assert.equal(railEl.style.getPropertyValue('--dsh-composer-height'), '180px');

  // Zero composer height is valid (>= 0) and updates when composer shrinks.
  dom.composer.rect = {left: 400, top: 880, right: 1040, bottom: 880, width: 640, height: 0};
  rail.refresh();
  assert.equal(railEl.style.getPropertyValue('--dsh-composer-height'), '0px');
  rail.dispose();

  // Partial seat stub with only getBoundingClientRect().height rounds fractional px.
  const rectEnv = makeEnv();
  const rectApi = loadApi(rectEnv);
  const rectDom = buildDom(rectEnv.document);
  rectDom.scroller.clientHeight = 680.4;
  const rectHost = makeHost(rectDom);
  rectHost.composerSeat = () => ({
    getBoundingClientRect: () => ({left: 400, top: 640, right: 1040, bottom: 788.6, width: 640, height: 148.6})
  });
  const rectRail = rectApi.createOutlineRail(rectHost, rectApi.createLifetime(), seedStore(rectApi), {});
  rectRail.start();
  const rectRailEl = rectEnv.document.body.querySelector('[data-dsh-anno-outline]');
  assert.equal(rectRailEl.style.getPropertyValue('--dsh-conversation-viewport-height'), '680px');
  assert.equal(rectRailEl.style.getPropertyValue('--dsh-composer-height'), '149px');
  rectRail.dispose();

  // Non-positive scroller.clientHeight and null composerSeat do not write invalid values.
  const emptyEnv = makeEnv();
  const emptyApi = loadApi(emptyEnv);
  const emptyDom = buildDom(emptyEnv.document);
  emptyDom.scroller.clientHeight = 0;
  const emptyHost = makeHost(emptyDom);
  emptyHost.composerSeat = () => null;
  const emptyRail = emptyApi.createOutlineRail(emptyHost, emptyApi.createLifetime(), seedStore(emptyApi), {});
  emptyRail.start();
  const emptyRailEl = emptyEnv.document.body.querySelector('[data-dsh-anno-outline]');
  assert.equal(emptyRailEl.style.getPropertyValue('--dsh-conversation-viewport-height'), '');
  assert.equal(emptyRailEl.style.getPropertyValue('--dsh-composer-height'), '');
  emptyRail.dispose();
});
