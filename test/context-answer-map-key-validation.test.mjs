import assert from "node:assert/strict";
import test from "node:test";
import {
  chooseContextSize,
  freeSpaceText,
  openContextSizes,
  shouldAskContextSize,
} from "../packages/core/src/context-size-setting.ts";

function createMemoryFile(initial) {
  let content = initial;
  let replacements = 0;
  let reads = 0;
  const readGates = [];

  return {
    get content() {
      return content;
    },
    set content(value) {
      content = value;
    },
    get replacements() {
      return replacements;
    },
    get reads() {
      return reads;
    },
    pauseNextRead() {
      const gate = Promise.withResolvers();
      const entered = Promise.withResolvers();
      readGates.push({ entered, release: gate });
      return { entered: entered.promise, release: gate.resolve };
    },
    async read() {
      reads += 1;
      const snapshot = content;
      const gate = readGates.shift();
      if (gate) {
        gate.entered.resolve(snapshot);
        await gate.release.promise;
      }
      return snapshot;
    },
    async replace(text) {
      replacements += 1;
      content = text;
    },
  };
}

function encodePair(agent, model) {
  return JSON.stringify([agent, model]);
}

const trickyPairs = [
  { key: { agent: "Codex", model: "Model-A" }, value: 32_000 },
  { key: { agent: "codex", model: "model-a" }, value: "skipped" },
  { key: { agent: "my agent", model: "model one" }, value: 64_000 },
  { key: { agent: " codex ", model: " model " }, value: 48_000 },
  { key: { agent: 'agent "quoted"', model: "model 'single'" }, value: 96_000 },
  { key: { agent: "agent\\slash", model: "a/b" }, value: 128_000 },
  {
    key: { agent: '["nested","pair"]', model: "line\nbreak\ttab" },
    value: 16_000,
  },
  { key: { agent: "àgent-🤖", model: "日本語-モデル" }, value: 200_000 },
  { key: { agent: "caf\u00e9", model: "m1" }, value: 100_000 },
  { key: { agent: "cafe\u0301", model: "m1" }, value: "skipped" },
];

const validKey = { agent: "codex", model: "model-a" };
const validEncoded = encodePair(validKey.agent, validKey.model);

const malformedKeyCases = [
  { label: "non-JSON plain key", rawKey: "codex/model-a" },
  { label: "empty string key", rawKey: "" },
  { label: "truncated JSON key", rawKey: '["codex","model-a"' },
  { label: "JSON object key", rawKey: '{"agent":"codex","model":"model-a"}' },
  { label: "JSON string key", rawKey: '"codex"' },
  { label: "JSON number key", rawKey: "123" },
  { label: "JSON null key", rawKey: "null" },
  { label: "JSON boolean key", rawKey: "true" },
  { label: "__proto__ key", rawKey: "__proto__" },
  { label: "empty tuple", rawKey: "[]" },
  { label: "single-element tuple", rawKey: '["codex"]' },
  { label: "three-element tuple", rawKey: '["codex","model-a","extra"]' },
  { label: "non-string agent in tuple", rawKey: '[123,"model-a"]' },
  { label: "non-string model in tuple", rawKey: '["codex",null]' },
  { label: "empty agent string", rawKey: '["","model-a"]' },
  { label: "whitespace-only agent string", rawKey: '["   ","model-a"]' },
  { label: "whitespace-only model string", rawKey: '["codex","\\t\\n "]' },
  { label: "extra interior space in encoding", rawKey: '["codex", "model-b"]' },
  {
    label: "leading/trailing space in encoding",
    rawKey: ' ["codex","model-b"] ',
  },
  {
    label: "unicode escape for ASCII char",
    rawKey: '["codex","\\u006dodel-b"]',
  },
  { label: "escaped forward slash", rawKey: '["codex","a\\/b"]' },
  { label: "uppercase hex lone surrogate", rawKey: '["codex","\\uD800"]' },
];

test("round-trips tricky distinct agent and model pairs and skipped answers without conflation", async () => {
  const file = createMemoryFile(undefined);
  const store = openContextSizes(file);

  for (const { key, value } of trickyPairs) {
    if (value === "skipped") {
      assert.equal(await store.skipIfUnasked(key), true);
    } else {
      assert.equal(await store.setIfUnasked(key, value), true);
    }
  }

  const reopened = openContextSizes(file);
  for (const { key, value } of trickyPairs) {
    const saved = await reopened.get(key);
    if (value === "skipped") {
      assert.deepEqual(saved, { state: "skipped" });
      assert.equal(shouldAskContextSize(null, saved, true), false);
      assert.equal(chooseContextSize(null, saved), null);
      assert.equal(freeSpaceText(null, true), "Free space not known");
    } else {
      assert.deepEqual(saved, { state: "set", tokens: value });
      assert.equal(shouldAskContextSize(null, saved, true), false);
      assert.deepEqual(chooseContextSize(null, saved), {
        tokens: value,
        estimate: true,
      });
      assert.equal(
        freeSpaceText(value, true),
        `Free space: ${value} tokens (estimate)`,
      );
      assert.equal(freeSpaceText(value, false), `Free space: ${value} tokens`);
    }
  }

  const parsed = JSON.parse(file.content);
  assert.equal(Object.keys(parsed).length, trickyPairs.length);
  for (const { key, value } of trickyPairs) {
    assert.equal(parsed[encodePair(key.agent, key.model)], value);
  }
});

for (const { label, rawKey } of malformedKeyCases) {
  test(`rejects ${label} mixed with a valid entry without replacing the file`, async () => {
    const initial = `{"${validEncoded.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}":64000,"${rawKey.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}":32000}`;
    const file = createMemoryFile(initial);
    const store = openContextSizes(file);

    const operations = [
      () => store.get(validKey),
      () => store.set(validKey, 128_000),
      () => store.skip(validKey),
      () => store.setIfUnasked({ agent: "codex", model: "fresh" }, 48_000),
      () => store.skipIfUnasked({ agent: "codex", model: "fresh" }),
      () => store.setIfSkipped(validKey, 48_000),
      () => store.skipIfSkipped(validKey),
    ];

    for (const op of operations) {
      await assert.rejects(op, {
        name: "TypeError",
        message: "Context size settings file is malformed",
      });
      assert.equal(file.replacements, 0);
      assert.equal(file.content, initial);
    }
  });
}

test("rejects conflicting canonical and non-canonical encodings of the same pair", async () => {
  const canonical = encodePair("codex", "model-a");
  const spaced = '["codex", "model-a"]';
  const escaped = '["codex","\\u006dodel-a"]';

  for (const variant of [spaced, escaped]) {
    const initial = JSON.stringify({
      [canonical]: 64_000,
      [variant]: 32_000,
    });
    const file = createMemoryFile(initial);
    const store = openContextSizes(file);

    await assert.rejects(
      () => store.get({ agent: "codex", model: "model-a" }),
      {
        name: "TypeError",
        message: "Context size settings file is malformed",
      },
    );
    await assert.rejects(
      () => store.setIfUnasked({ agent: "codex", model: "model-a" }, 96_000),
      {
        name: "TypeError",
        message: "Context size settings file is malformed",
      },
    );
    await assert.rejects(
      () => store.set({ agent: "codex", model: "model-a" }, 96_000),
      {
        name: "TypeError",
        message: "Context size settings file is malformed",
      },
    );
    assert.equal(file.replacements, 0);
    assert.equal(file.content, initial);
  }
});

test("rejects non-canonical encoding even when it is the only saved entry", async () => {
  const onlyBad = JSON.stringify({ '["codex", "model-a"]': 64_000 });
  const file = createMemoryFile(onlyBad);
  const store = openContextSizes(file);

  await assert.rejects(() => store.get({ agent: "codex", model: "model-a" }), {
    name: "TypeError",
    message: "Context size settings file is malformed",
  });
  await assert.rejects(
    () => store.skipIfUnasked({ agent: "codex", model: "model-a" }),
    {
      name: "TypeError",
      message: "Context size settings file is malformed",
    },
  );
  assert.equal(file.replacements, 0);
  assert.equal(file.content, onlyBad);
});

test("update queue recovers cleanly after a malformed-key failure once the file is corrected", async () => {
  const bad = JSON.stringify({
    [validEncoded]: 64_000,
    '["codex", "other"]': 32_000,
  });
  const file = createMemoryFile(bad);
  const store = openContextSizes(file);
  const firstRead = file.pauseNextRead();

  const failingWrite = store.set({ agent: "codex", model: "queued" }, 48_000);
  await firstRead.entered;

  // Enqueue a second write while the first is paused on the bad snapshot.
  const queuedWrite = store.skipIfUnasked({ agent: "codex", model: "after" });
  await Promise.resolve();
  await Promise.resolve();

  // Fix the file before the queued write reads it.
  file.content = JSON.stringify({ [validEncoded]: 64_000 });
  firstRead.release();

  await assert.rejects(() => failingWrite, {
    name: "TypeError",
    message: "Context size settings file is malformed",
  });
  assert.equal(await queuedWrite, true);
  assert.equal(file.replacements, 1);

  assert.deepEqual(await store.get(validKey), { state: "set", tokens: 64_000 });
  assert.deepEqual(await store.get({ agent: "codex", model: "queued" }), {
    state: "unasked",
  });
  assert.deepEqual(await store.get({ agent: "codex", model: "after" }), {
    state: "skipped",
  });
});

test("estimate labels and ask/choose helpers remain unchanged for valid answers", async () => {
  const file = createMemoryFile(undefined);
  const store = openContextSizes(file);
  const key = { agent: "Codex CLI", model: 'model "v1"' };

  const unasked = await store.get(key);
  assert.deepEqual(unasked, { state: "unasked" });
  assert.equal(shouldAskContextSize(null, unasked, true), true);
  assert.equal(shouldAskContextSize(null, unasked, false), false);
  assert.equal(shouldAskContextSize(128_000, unasked, true), false);
  assert.equal(chooseContextSize(null, unasked), null);
  assert.deepEqual(chooseContextSize(128_000, unasked), {
    tokens: 128_000,
    estimate: false,
  });

  await store.set(key, 64_000);
  const saved = await store.get(key);
  assert.deepEqual(saved, { state: "set", tokens: 64_000 });
  assert.equal(shouldAskContextSize(null, saved, true), false);
  assert.deepEqual(chooseContextSize(null, saved), {
    tokens: 64_000,
    estimate: true,
  });
  assert.equal(
    freeSpaceText(64_000, true),
    "Free space: 64000 tokens (estimate)",
  );
  assert.equal(freeSpaceText(64_000, false), "Free space: 64000 tokens");
  assert.equal(freeSpaceText(null, false), "Free space not known");
});
