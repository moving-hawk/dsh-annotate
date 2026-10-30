import assert from "node:assert/strict";
import test from "node:test";

// The bundle is a browser CJS factory registered through the DSH module loader.
// Provide the loader shim, then import the file and grab the pure helpers.
let factoryExports = null;
globalThis.window = {
  __ModuleLoader__: {
    load(entry) {
      factoryExports = entry.factory(() => ({}));
    }
  }
};
await import("../lib/client.js");
const api = factoryExports.__internals;

test("normalizeText collapses whitespace", () => {
  assert.equal(api.normalizeText("  a\n\n b\t c  "), "a b c");
  assert.equal(api.normalizeText(null), "");
});

test("allocateTag increments within one turn and never reuses deleted numbers", () => {
  const items = [
    { id: "t4c1", turn: 4, c: 1 },
    { id: "t4c2", turn: 4, c: 2 },
    { id: "t3c1", turn: 3, c: 1 }
  ];
  assert.deepEqual(api.allocateTag(items, 4), { turn: 4, c: 3, id: "4-3" });
  assert.deepEqual(api.allocateTag(items, 5), { turn: 5, c: 1, id: "5-1" });
  assert.deepEqual(api.allocateTag([], 1), { turn: 1, c: 1, id: "1-1" });
});

test("buildBlock carries tag, location, quote and note", () => {
  const block = api.buildBlock([
    {
      id: "t4c1",
      turn: 4,
      c: 1,
      note: "这里的重渲染指什么？",
      anchor: {
        quote: "装饰器要在重渲染后重新应用。",
        prefix: "",
        suffix: "",
        sourceTurn: 3,
        role: "assistant",
        heading: "实现细节",
        blockIndex: 2
      }
    }
  ]);
  assert.match(block, /^【批注】/);
  assert.match(block, /- t4c1｜位置：第3轮 · 助手 · 「实现细节」 · 第2个正文块/);
  assert.match(block, /原文：“装饰器要在重渲染后重新应用。”/);
  assert.match(block, /注释：这里的重渲染指什么？/);
  assert.match(block, /（回答时请用 t4c1 这样的编号指代对应批注。）$/);
});

test("buildBlock marks an empty note explicitly", () => {
  const block = api.buildBlock([
    { id: "t2c1", turn: 2, c: 1, note: "", anchor: { quote: "x", sourceTurn: 1, role: "assistant" } }
  ]);
  assert.match(block, /注释：（仅标记原文，无补充说明）/);
});

test("stripExistingBlock removes the exact block and keeps the question", () => {
  const block = api.buildBlock([
    { id: "t4c1", turn: 4, c: 1, note: "n", anchor: { quote: "q", sourceTurn: 3, role: "assistant" } }
  ]);
  const draft = block + "\n\n我的问题";
  assert.equal(api.stripExistingBlock(draft, block), "我的问题");
});

test("stripExistingBlock recovers a block the user edited", () => {
  const draft = "【批注】以下是我对前文做的批注，请结合引用的原文与位置理解。\n\n- t4c1｜位置：第3轮 · 助手\n  原文：“q”\n  注释：改过的\n\n（回答时请用 t4c1 这样的编号指代对应批注。）\n\n问题 B";
  assert.equal(api.stripExistingBlock(draft, ""), "问题 B");
});

test("stripExistingBlock leaves an ordinary draft alone", () => {
  assert.equal(api.stripExistingBlock("只是一个普通问题", ""), "只是一个普通问题");
  assert.equal(api.stripExistingBlock("", ""), "");
});

function record(id, type, quote = 'source') {
  const [turn, c] = id.replace(/^N/, '').split('-').map(Number);
  return { id, type, turn, c, anchor: { quote, sourceTurn: 2 }, note: 'private text', sentAt: null };
}
function memoryStorage() {
  const data = new Map();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
}

test('notes never enter pending, legacy blocks, serialization or sent receipts', () => {
  globalThis.localStorage = memoryStorage();
  const store = api.createStore(); store.load('synthetic');
  const note = record('N2-1', 'note');
  const question = record('5-1', 'question');
  store.add(note); store.add(question);
  assert.deepEqual(store.pending().map(item => item.id), ['5-1']);
  assert.equal(api.annotationRowText(note), '');
  assert.equal(api.buildBlock([note]), '');
  assert.doesNotMatch(api.buildBlock([note, { ...question, note: 'ask' }]), /N2-1/);
  store.markSent(['N2-1', '5-1']);
  assert.equal(note.sentAt, null);
  assert.equal(typeof question.sentAt, 'number');
});

test('N-prefixed damaged legacy notes fail closed even without type', () => {
  const note = record('N2-1', undefined);
  assert.equal(api.isNote(note), true);
  assert.equal(api.isQuestion(note), false);
  assert.equal(api.annotationRowText(note), '');
  assert.equal(api.buildBlock([note]), '');
});

test('note high-water survives deletion, reload and legacy migration', () => {
  globalThis.localStorage = memoryStorage();
  localStorage.setItem('dsh-annotate/v1/synthetic', JSON.stringify({items:[record('N2-7', undefined),record('5-1',undefined)]}));
  let store=api.createStore(); store.load('synthetic');
  assert.equal(store.get('5-1').type,'question');
  assert.equal(store.get('N2-7').type,'note');
  store.remove('N2-7');
  store=api.createStore(); store.load('synthetic');
  assert.deepEqual(store.nextTag(2,'note'),{turn:2,c:8,id:'N2-8'});
  assert.deepEqual(store.nextTag(2,'question'),{turn:2,c:1,id:'2-1'});
});

test('question renumber returns draft remapping; sent questions and notes stay fixed', () => {
  globalThis.localStorage = memoryStorage();
  const store=api.createStore(); store.load('synthetic');
  store.add(record('N2-1','note'));
  store.add({...record('5-1','question'),sentAt:123});
  store.add(record('5-2','question'));
  const changes=store.renumber(6);
  assert.deepEqual(changes,{'5-2':'6-1'});
  assert.deepEqual(store.list().map(item=>item.id),['N2-1','5-1','6-1']);
  assert.equal(store.renumber(6),false);
  assert.equal(store.nextTag(6,'question').id,'6-2');
});

test('question expansion preserves multiline TeX/code and revision tags', () => {
  const quote='$$\na^2+b^2=c^2\n$$\n\n```python\n  x = 1\n```';
  const item={...record('5-1','question',quote),previousTags:['4-2']};
  const text=api.annotationRowText(item);
  assert.ok(text.startsWith('!5-1!'));
  assert.ok(text.includes(quote));
  assert.ok(text.includes('!4-2!'));
});

test('canonical boundary uses exclusive EOF and repeat anchors fail ambiguous', () => {
  const map={text:'abc',map:[0,1,2]};
  assert.equal(api.normIndexFromRaw(map,3),3);
  assert.equal(api.normIndexFromRaw(map,2),2);
  assert.deepEqual(api.resolveInMap(map,{quote:'abc'}),{start:0,end:3});
  assert.equal(api.resolveInMap({text:'same same'},{quote:'same'}),null);
  assert.deepEqual(api.resolveInMap({text:'same same'},{quote:'same',offset:5}),{start:5,end:9});
});

test('code fences retain indentation/newlines and safely exceed authored backticks', () => {
  assert.equal(api.codeFence('  x\n','python'),'```python\n  x\n```');
  assert.equal(api.codeFence('```\n','text'),'````text\n```\n````');
});

test('append span uses current revision and detect coordinates, preserving existing chips', () => {
  assert.deepEqual(api.draftEndSpan({draft:'', draftRev:3}), {start:0,end:0,draftRev:3});
  assert.deepEqual(api.draftEndSpan({draft:'!5-1! and !5-2! ',draftRev:8,
    occurrences:[{offset:0,length:5},{offset:10,length:5}]}), {start:8,end:8,draftRev:8});
});

test('official Shiki banner retains language even when pre/code have no language class', () => {
  const pre = {
    querySelector: () => ({className:''}),
    getAttribute: () => null,
    closest: () => ({querySelector: selector => {
      assert.equal(selector,'[data-code-block-banner] > [data-text-interaction-exclude]');
      return {textContent:'javascript'};
    }})
  };
  assert.equal(api.codeLanguage(pre),'javascript');
});

test('same passage keeps both note and question visible within separate clusters', () => {
  const entries=[{anno:record('N2-1','note'),start:0,end:5},{anno:record('5-1','question'),start:0,end:5}];
  assert.deepEqual(api.visibleAnnotations(entries,'source').map(entry=>entry.anno.id).sort(),['5-1','N2-1']);
});

test('whole question association uses only user nodes and exact requested tag', () => {
  const nodes=new Map([
    ['q',{kind:'user',data:{content:[{type:'text',text:'!5-1! !5-2! actual whole question'}]},location:{turn:5}}],
    ['a',{kind:'assistant',data:{content:[{type:'text',text:'!5-1! assistant reply'}]}}],
    ['other',{kind:'user',data:{content:[{type:'text',text:'!5-10! other question'}]}}]
  ]);
  assert.deepEqual(api.userQuestionEntries({order:[...nodes.keys()],nodes},'5-1'),[
    {key:'q',turn:5,text:'!5-1! !5-2! actual whole question'}
  ]);
});

test("isValidItem rejects records without an anchor quote", () => {
  assert.equal(api.isValidItem({ id: "t1c1", turn: 1, c: 1, anchor: { quote: "x" } }), true);
  assert.equal(api.isValidItem({ id: "bad", turn: 1, c: 1, anchor: { quote: "x" } }), false);
  assert.equal(api.isValidItem({ id: "t1c1", turn: 1, c: 1, anchor: {} }), false);
});
