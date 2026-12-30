import test from "node:test";
import assert from "node:assert/strict";
import { handleUnload } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = (score) => ({
  score,
  level: "good",
  label: "Good",
  symbol: "+",
  message: null,
  note: null,
  confirm: "none",
});

const snapshot = (loaded, staying = [], score = "10") => ({
  loaded,
  staying,
  warning: warning(score),
});

const rows = [
  { id: "large", kind: "skill", name: "Large", tokens: 900 },
  { id: "small", kind: "tool", name: "Small", tokens: 100 },
];

test("explicit malformed, repeated, conflicting, empty, and unknown actions never unload", async () => {
  const invalidActions = [
    undefined,
    [],
    ["unload", "unload"],
    ["refresh-loaded-items", "unload"],
    ["unknown"],
    [""],
  ];

  for (const action of invalidActions) {
    let reads = 0;
    let unloads = 0;
    const values = { item: ["large"] };
    if (action !== undefined) values.action = action;
    else Object.defineProperty(values, "action", { value: undefined });
    const view = await handleUnload(values, {
      async read() {
        reads += 1;
        return snapshot(rows);
      },
      async unload() {
        unloads += 1;
        return { ok: true };
      },
    });

    assert.equal(reads, 1, `reads for action ${JSON.stringify(action)}`);
    assert.equal(unloads, 0, `unloads for action ${JSON.stringify(action)}`);
    assert.match(view.announcement, /Choose one loaded item to unload/);
    const html = renderNodes(view.body);
    assert.ok(html.indexOf("Large") < html.indexOf("Small"));
  }
});

test("refresh action ignores a leftover item and reads exactly once", async () => {
  let reads = 0;
  let unloads = 0;
  const view = await handleUnload(
    { action: ["refresh-loaded-items"], item: ["large"] },
    {
      async read() {
        reads += 1;
        return snapshot(rows, [], "27");
      },
      async unload() {
        unloads += 1;
        return { ok: true };
      },
    },
  );

  assert.equal(reads, 1);
  assert.equal(unloads, 0);
  assert.match(view.announcement, /refreshed/);
  assert.match(renderNodes(view.body), /27/);
});

test("item-only calls preserve the submitted item across a delayed first read", async () => {
  const values = { item: ["large"] };
  let releaseRead;
  let reads = 0;
  const unloaded = [];
  const pending = handleUnload(values, {
    async read() {
      reads += 1;
      if (reads === 1) {
        await new Promise((resolve) => {
          releaseRead = resolve;
        });
        return snapshot(rows);
      }
      return snapshot([{ ...rows[1] }], [rows[0]], "5");
    },
    async unload(id) {
      unloaded.push(id);
      return { ok: true };
    },
  });

  await new Promise((resolve) => setImmediate(resolve));
  values.item = ["small"];
  releaseRead();
  const view = await pending;

  assert.equal(reads, 2);
  assert.deepEqual(unloaded, ["large"]);
  assert.match(view.announcement, /Large unloaded/);
  assert.match(view.announcement, /5 Good/);
  assert.match(view.announcement, /Large/);
  const html = renderNodes(view.body);
  assert.match(html, /Small/);
  assert.match(html, /Unloaded, but still counting/);
});

test("recognized explicit unload action unloads exactly once", async () => {
  let reads = 0;
  const unloaded = [];
  const view = await handleUnload(
    { action: ["unload"], item: ["large"] },
    {
      async read() {
        reads += 1;
        return reads === 1
          ? snapshot(rows)
          : snapshot([rows[1]], [rows[0]], "5");
      },
      async unload(id) {
        unloaded.push(id);
        return { ok: true };
      },
    },
  );

  assert.equal(reads, 2);
  assert.deepEqual(unloaded, ["large"]);
  assert.match(view.announcement, /Large unloaded/);
});
