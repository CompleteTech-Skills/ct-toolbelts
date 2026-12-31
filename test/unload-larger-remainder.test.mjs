import test from "node:test";
import assert from "node:assert/strict";
import {
  applyUsageContext,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import { handleUnload } from "../packages/picker/src/loaded-items.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import { mayLoad } from "../packages/picker/src/score-warning.ts";
import { buildLoadedSnapshot } from "../packages/picker/src/usage-unload-snapshot.ts";

const TOTAL_WINDOW = 10_000;
const MEASURE = {
  phase: "start",
  report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
  userSetting: null,
};

const TARGET_ID = usageItemId({
  kind: "tool",
  serverId: "alpha",
  name: "helper",
});
const EXPANDER_ID = usageItemId({ kind: "skill", name: "writer" });
const OTHER_ID = usageItemId({ kind: "skill", name: "notes" });

function stateFromEvents(events) {
  const initial = startUsageContext({
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  });
  return applyUsageContext(initial, { events }, MEASURE);
}

const INITIAL_EVENTS = [
  {
    kind: "tool",
    serverId: "alpha",
    name: "helper",
    event: "loaded",
    text: "t".repeat(2_000), // 500 tokens
  },
  {
    kind: "skill",
    name: "notes",
    event: "loaded",
    text: "n".repeat(1_600), // 400 tokens
  },
  {
    kind: "skill",
    name: "writer",
    event: "loaded",
    text: "w".repeat(800), // 200 tokens
  },
];

function collectElements(node, tag, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tag === tag) out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectElements(child, tag, out);
  }
  return out;
}

function textContent(node) {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object" || !Array.isArray(node.children)) {
    return "";
  }
  return node.children.map(textContent).join("");
}

function findSectionByHeading(view, heading) {
  for (const node of view.body) {
    const h2 = collectElements(node, "h2").find(
      (element) => textContent(element) === heading,
    );
    if (h2 !== undefined) return node;
  }
  return undefined;
}

function formValues(form) {
  const values = {};
  for (const input of collectElements(form, "input")) {
    const name = input.attrs.name;
    if (typeof name !== "string") continue;
    values[name] = values[name] ?? [];
    values[name].push(String(input.attrs.value ?? ""));
  }
  return values;
}

function loadedRows(view) {
  const section = findSectionByHeading(view, "Loaded items");
  assert.ok(section, "expected Loaded items section");
  return collectElements(section, "li").map((li) => {
    const span = collectElements(li, "span")[0];
    const form = collectElements(li, "form")[0];
    const button = collectElements(li, "button")[0];
    const label = textContent(span);
    const match = /about (\d+) tokens/.exec(label);
    assert.ok(match, `expected token count in row text: ${label}`);
    return {
      text: label,
      tokens: Number(match[1]),
      buttonText: textContent(button),
      values: formValues(form),
    };
  });
}

function assertDescendingTokens(rows) {
  for (let i = 1; i < rows.length; i += 1) {
    assert.ok(
      rows[i - 1].tokens >= rows[i].tokens,
      `expected descending tokens at index ${i}: ${rows[i - 1].tokens} < ${rows[i].tokens}`,
    );
  }
}

function makeRecorder({
  beforeState,
  afterState,
  personPresent = true,
  newSession,
}) {
  const calls = [];
  const snapshots = [];
  let readIndex = 0;
  const states = [beforeState, afterState];

  const deps = {
    async read() {
      const idx = readIndex;
      readIndex += 1;
      calls.push({ op: "read", index: idx });
      const state = states[Math.min(idx, states.length - 1)];
      const snapshot = buildLoadedSnapshot(state, { personPresent });
      snapshots.push(snapshot);
      return snapshot;
    },
    async unload(id) {
      calls.push({ op: "unload", id });
      return { ok: true };
    },
    ...(newSession === undefined ? {} : { newSession }),
  };

  return { deps, calls, snapshots };
}

test("expanding another skill by less than the removed size lowers the score and reorders the largest actionable row", async () => {
  const beforeState = stateFromEvents(INITIAL_EVENTS);
  const afterState = stateFromEvents([
    ...INITIAL_EVENTS,
    {
      kind: "tool",
      serverId: "alpha",
      name: "helper",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "writer",
      event: "instructions-read",
      text: "x".repeat(1_200), // +300 tokens (< 500 removed)
    },
  ]);

  const { deps, calls, snapshots } = makeRecorder({ beforeState, afterState });
  const view = await handleUnload({ item: [TARGET_ID] }, deps);
  const update = renderUpdate(view);

  assert.deepEqual(calls, [
    { op: "read", index: 0 },
    { op: "unload", id: TARGET_ID },
    { op: "read", index: 1 },
  ]);

  assert.equal(snapshots[0].warning.score, "29");
  assert.equal(snapshots[0].warning.level, "warning");
  assert.equal(snapshots[0].warning.confirm, "none");

  assert.equal(snapshots[1].warning.score, "23.5");
  assert.equal(snapshots[1].warning.level, "good");
  assert.equal(snapshots[1].warning.confirm, "none");
  assert.equal(mayLoad(snapshots[1].warning, false), true);

  const rows = loadedRows(view);
  assertDescendingTokens(rows);
  assert.deepEqual(
    rows.map((row) => [row.values.item[0], row.tokens]),
    [
      [EXPANDER_ID, 500],
      [OTHER_ID, 400],
    ],
  );
  assert.equal(rows[0].buttonText, "Unload writer");
  assert.match(update.announcement ?? "", /alpha\/helper unloaded\./);
  assert.match(update.announcement ?? "", /23\.5 Good/);
  assert.equal(
    findSectionByHeading(view, "Unloaded, but still counting"),
    undefined,
  );
  assert.doesNotMatch(update.main, /Still counting:/);
});

test("expanding another skill by more than the removed size raises the score, requires confirmation, and keeps the next action bound to the right item", async () => {
  const beforeState = stateFromEvents(INITIAL_EVENTS);
  const afterState = stateFromEvents([
    ...INITIAL_EVENTS,
    {
      kind: "tool",
      serverId: "alpha",
      name: "helper",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "writer",
      event: "instructions-read",
      text: "x".repeat(10_000), // +2500 tokens (> 500 removed)
    },
  ]);

  const { deps, calls, snapshots } = makeRecorder({
    beforeState,
    afterState,
    personPresent: true,
  });
  const view = await handleUnload({ item: [TARGET_ID] }, deps);
  const update = renderUpdate(view);

  assert.deepEqual(calls, [
    { op: "read", index: 0 },
    { op: "unload", id: TARGET_ID },
    { op: "read", index: 1 },
  ]);

  assert.equal(snapshots[0].warning.score, "29");
  assert.equal(snapshots[0].warning.confirm, "none");

  assert.equal(snapshots[1].warning.score, "78.5");
  assert.equal(snapshots[1].warning.level, "strong-warning");
  assert.equal(snapshots[1].warning.confirm, "click");
  assert.equal(mayLoad(snapshots[1].warning, false), false);
  assert.equal(mayLoad(snapshots[1].warning, true), true);

  const rows = loadedRows(view);
  assertDescendingTokens(rows);
  assert.deepEqual(
    rows.map((row) => [row.values.item[0], row.tokens]),
    [
      [EXPANDER_ID, 2_700],
      [OTHER_ID, 400],
    ],
  );
  assert.match(update.main, /Strong warning/);
  assert.match(update.main, /78\.5/);
  assert.match(update.announcement ?? "", /alpha\/helper unloaded\./);
  assert.match(update.announcement ?? "", /78\.5 Strong warning/);
  assert.match(update.announcement ?? "", /Hey bro, slow down\./);

  // Submitting the next action from the reordered largest row targets writer, not notes.
  const followUpState = stateFromEvents([
    ...INITIAL_EVENTS,
    {
      kind: "tool",
      serverId: "alpha",
      name: "helper",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "writer",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
  ]);
  const followUp = makeRecorder({
    beforeState: afterState,
    afterState: followUpState,
  });
  const nextView = await handleUnload(rows[0].values, followUp.deps);
  assert.deepEqual(followUp.calls, [
    { op: "read", index: 0 },
    { op: "unload", id: EXPANDER_ID },
    { op: "read", index: 1 },
  ]);
  const nextRows = loadedRows(nextView);
  assert.deepEqual(
    nextRows.map((row) => [row.values.item[0], row.tokens]),
    [[OTHER_ID, 400]],
  );
});

test("when no person is present, an expansion pushing the refreshed score into strong warning requires waiting", async () => {
  const beforeState = stateFromEvents(INITIAL_EVENTS);
  const afterState = stateFromEvents([
    ...INITIAL_EVENTS,
    {
      kind: "tool",
      serverId: "alpha",
      name: "helper",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "writer",
      event: "instructions-read",
      text: "x".repeat(10_000), // +2500 tokens
    },
  ]);

  const { deps, snapshots } = makeRecorder({
    beforeState,
    afterState,
    personPresent: false,
  });
  const view = await handleUnload({ item: [TARGET_ID] }, deps);

  assert.equal(snapshots[1].warning.level, "strong-warning");
  assert.equal(snapshots[1].warning.confirm, "waiting");
  assert.equal(mayLoad(snapshots[1].warning, true), false);

  const rows = loadedRows(view);
  assertDescendingTokens(rows);
  assert.equal(rows[0].values.item[0], EXPANDER_ID);
});

test("when part of the removed item stays in context and another skill expands past the freed size, retained text and higher score are shown", async () => {
  const beforeState = stateFromEvents(INITIAL_EVENTS);
  const afterState = stateFromEvents([
    ...INITIAL_EVENTS,
    {
      kind: "tool",
      serverId: "alpha",
      name: "helper",
      event: "unloaded",
      text: "t".repeat(1_200), // 300 tokens stay behind; only 200 freed
      textMode: "current",
    },
    {
      kind: "skill",
      name: "writer",
      event: "instructions-read",
      text: "x".repeat(1_200), // +300 tokens (< 500 originally loaded, > 200 freed)
    },
  ]);

  const { deps, calls, snapshots } = makeRecorder({ beforeState, afterState });
  const view = await handleUnload({ item: [TARGET_ID] }, deps);
  const update = renderUpdate(view);

  assert.deepEqual(calls, [
    { op: "read", index: 0 },
    { op: "unload", id: TARGET_ID },
    { op: "read", index: 1 },
  ]);

  assert.equal(snapshots[0].warning.score, "29");
  assert.equal(snapshots[1].warning.score, "31.5");
  assert.equal(snapshots[1].warning.level, "warning");
  assert.equal(snapshots[1].warning.confirm, "none");

  const rows = loadedRows(view);
  assertDescendingTokens(rows);
  assert.deepEqual(
    rows.map((row) => [row.values.item[0], row.tokens]),
    [
      [EXPANDER_ID, 500],
      [OTHER_ID, 400],
    ],
  );

  const retained = findSectionByHeading(view, "Unloaded, but still counting");
  assert.ok(retained, "expected retained section");
  const retainedText = textContent(retained);
  assert.match(retainedText, /A new session clears them\./);
  assert.match(retainedText, /tool: alpha\/helper — about 300 tokens/);
  assert.match(update.announcement ?? "", /31\.5 Warning/);
  assert.match(update.announcement ?? "", /Still counting: alpha\/helper\./);
});

test("when part of the removed item stays in context and another skill expands beyond the original size, strong-warning confirmation and new-session guidance both appear", async () => {
  const beforeState = stateFromEvents(INITIAL_EVENTS);
  const afterState = stateFromEvents([
    ...INITIAL_EVENTS,
    {
      kind: "tool",
      serverId: "alpha",
      name: "helper",
      event: "unloaded",
      text: "t".repeat(1_200), // 300 tokens stay behind
      textMode: "current",
    },
    {
      kind: "skill",
      name: "writer",
      event: "instructions-read",
      text: "x".repeat(10_000), // +2500 tokens (> 500 originally loaded)
    },
  ]);

  const { deps, calls, snapshots } = makeRecorder({
    beforeState,
    afterState,
    personPresent: true,
    newSession: { supported: true },
  });
  const view = await handleUnload({ item: [TARGET_ID] }, deps);
  const update = renderUpdate(view);

  assert.deepEqual(calls, [
    { op: "read", index: 0 },
    { op: "unload", id: TARGET_ID },
    { op: "read", index: 1 },
  ]);

  assert.equal(snapshots[0].warning.score, "29");
  assert.equal(snapshots[1].warning.score, "86.5");
  assert.equal(snapshots[1].warning.level, "strong-warning");
  assert.equal(snapshots[1].warning.confirm, "click");
  assert.equal(mayLoad(snapshots[1].warning, false), false);

  const rows = loadedRows(view);
  assertDescendingTokens(rows);
  assert.deepEqual(
    rows.map((row) => [row.values.item[0], row.tokens]),
    [
      [EXPANDER_ID, 2_700],
      [OTHER_ID, 400],
    ],
  );

  const retained = findSectionByHeading(view, "Still in the conversation");
  assert.ok(retained, "expected Still in the conversation section");
  const retainedText = textContent(retained);
  assert.match(retainedText, /alpha\/helper/);
  assert.match(retainedText, /about 300 tokens/);
  assert.match(retainedText, /Start a new session/);
  assert.match(update.announcement ?? "", /86\.5 Strong warning/);
  assert.match(
    update.announcement ?? "",
    /Still in the conversation: tool alpha\/helper\./,
  );

  // Follow-up action from the newly largest row still resolves to writer.
  const afterSecondUnload = stateFromEvents([
    ...INITIAL_EVENTS,
    {
      kind: "tool",
      serverId: "alpha",
      name: "helper",
      event: "unloaded",
      text: "t".repeat(1_200),
      textMode: "current",
    },
    {
      kind: "skill",
      name: "writer",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
  ]);
  const followUp = makeRecorder({
    beforeState: afterState,
    afterState: afterSecondUnload,
    newSession: { supported: true },
  });
  const nextView = await handleUnload(rows[0].values, followUp.deps);
  assert.deepEqual(followUp.calls, [
    { op: "read", index: 0 },
    { op: "unload", id: EXPANDER_ID },
    { op: "read", index: 1 },
  ]);
  const nextRows = loadedRows(nextView);
  assert.deepEqual(
    nextRows.map((row) => [row.values.item[0], row.tokens]),
    [[OTHER_ID, 400]],
  );
});
