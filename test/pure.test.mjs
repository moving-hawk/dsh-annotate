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

test("isValidItem rejects records without an anchor quote", () => {
  assert.equal(api.isValidItem({ id: "t1c1", turn: 1, c: 1, anchor: { quote: "x" } }), true);
  assert.equal(api.isValidItem({ id: "bad", turn: 1, c: 1, anchor: { quote: "x" } }), false);
  assert.equal(api.isValidItem({ id: "t1c1", turn: 1, c: 1, anchor: {} }), false);
});
