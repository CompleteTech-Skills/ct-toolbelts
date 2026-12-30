import assert from "node:assert/strict";
import test from "node:test";
import {
  chooseContextSize,
  freeSpaceText,
  openContextSizes,
  shouldAskContextSize,
} from "../packages/core/src/context-size-setting.ts";
import {
  contextSizeView,
  readContextSize,
} from "../packages/picker/src/context-size-view.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  return {
    text: initial,
    async read() {
      return this.text;
    },
    async replace(text) {
      this.text = text;
    },
  };
}

test("asks once per agent and model, and a skipped answer can be changed", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const key = { agent: "codex", model: "model-a" };
  assert.deepEqual(await store.get(key), { state: "unasked" });
  assert.equal(shouldAskContextSize(null, await store.get(key), true), true);
  assert.equal(shouldAskContextSize(null, await store.get(key), false), false);
  await store.skip(key);
  assert.deepEqual(await store.get(key), { state: "skipped" });
  assert.equal(shouldAskContextSize(null, await store.get(key), true), false);
  await store.set(key, 32_000);
  assert.deepEqual(await store.get(key), { state: "set", tokens: 32_000 });
  await store.skip(key);
  assert.deepEqual(await store.get(key), { state: "skipped" });
});

test("keeps answers separate by agent and model", async () => {
  const store = openContextSizes(memoryFile(undefined));
  await store.set({ agent: "codex", model: "same" }, 32_000);
  await store.set({ agent: "claude", model: "same" }, 64_000);
  await store.skip({ agent: "codex", model: "other" });
  assert.deepEqual(await store.get({ agent: "codex", model: "same" }), {
    state: "set",
    tokens: 32_000,
  });
  assert.deepEqual(await store.get({ agent: "claude", model: "same" }), {
    state: "set",
    tokens: 64_000,
  });
  assert.deepEqual(await store.get({ agent: "codex", model: "other" }), {
    state: "skipped",
  });
});

test("reported size wins and saved sizes are always estimates", async () => {
  const store = openContextSizes(memoryFile(undefined));
  const unset = await store.get({ agent: "a", model: "m" });
  assert.deepEqual(chooseContextSize(null, unset), null);
  assert.deepEqual(chooseContextSize(80_000, unset), {
    tokens: 80_000,
    estimate: false,
  });
  await store.set({ agent: "a", model: "m" }, 32_000);
  assert.deepEqual(
    chooseContextSize(80_000, await store.get({ agent: "a", model: "m" })),
    {
      tokens: 80_000,
      estimate: false,
    },
  );
  assert.deepEqual(
    chooseContextSize(null, await store.get({ agent: "a", model: "m" })),
    {
      tokens: 32_000,
      estimate: true,
    },
  );
  assert.equal(freeSpaceText(null, true), "Free space not known");
  assert.equal(freeSpaceText(12_000, false), "Free space: 12000 tokens");
  assert.equal(
    freeSpaceText(12_000, true),
    "Free space: 12000 tokens (estimate)",
  );
});

test("serializes concurrent saves and safely handles __proto__ names", async () => {
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  await Promise.all([
    store.set({ agent: "__proto__", model: "constructor" }, 1_000),
    store.set({ agent: "__proto__", model: "toString" }, 2_000),
  ]);
  assert.deepEqual(
    await store.get({ agent: "__proto__", model: "constructor" }),
    {
      state: "set",
      tokens: 1_000,
    },
  );
  assert.deepEqual(await store.get({ agent: "__proto__", model: "toString" }), {
    state: "set",
    tokens: 2_000,
  });
  assert.ok(Object.getPrototypeOf(JSON.parse(file.text)) === Object.prototype);
  assert.equal(
    Object.hasOwn(JSON.parse(file.text), '["__proto__","constructor"]'),
    true,
  );
});

test("refuses blank keys, invalid sizes and broken files without replacing them", async () => {
  const file = memoryFile("{broken");
  const store = openContextSizes(file);
  await assert.rejects(store.get({ agent: "a", model: "m" }));
  await assert.rejects(store.set({ agent: "a", model: "m" }, 20_000));
  assert.equal(file.text, "{broken");

  const goodStore = openContextSizes(memoryFile(undefined));
  for (const key of [
    { agent: "", model: "m" },
    { agent: "a", model: "  " },
  ]) {
    await assert.rejects(goodStore.get(key), /agent and model/i);
    await assert.rejects(goodStore.skip(key), /agent and model/i);
  }
  for (const size of [
    999,
    100_000_001,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ]) {
    await assert.rejects(goodStore.set({ agent: "a", model: "m" }, size));
  }
});

test("view labels the number field and offers save and not sure", () => {
  const html = renderNodes(
    contextSizeView({ agent: "codex", model: "m" }, { state: "unasked" }).body,
  );
  assert.match(html, /label[^>]*for="context-size"[^>]*>.*context size/i);
  assert.match(html, /type="number"/);
  assert.match(html, /name="action" value="save-context-size"/);
  assert.match(html, /name="action" value="skip-context-size"/);
  assert.match(html, /Save/);
  assert.match(html, /Not sure/);
  assert.match(freeSpaceText(32_000, true), /estimate/);
});

test("accepts digits within range only", () => {
  assert.deepEqual(readContextSize({ tokens: ["1000"] }), {
    ok: true,
    tokens: 1_000,
  });
  assert.deepEqual(readContextSize({ tokens: ["100000000"] }), {
    ok: true,
    tokens: 100_000_000,
  });
  for (const value of [
    "999",
    "100000001",
    "1.5",
    "1e4",
    " 1000",
    "+1000",
    "",
  ]) {
    assert.equal(readContextSize({ tokens: [value] }).ok, false, value);
  }
  assert.equal(readContextSize({ tokens: ["1000", "2000"] }).ok, false);
  assert.equal(readContextSize({}).ok, false);
});
