import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  REFRESH_LOADED_ITEMS_ACTION,
  handleUnload,
} from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { findRetained } from "../packages/picker/src/retained-items.ts";
import {
  describeScore,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";

function buildSnapshot(items, totalContext) {
  const loaded = items
    .filter((item) => item.loaded)
    .map(({ id, kind, name, tokens }) => ({ id, kind, name, tokens }));
  const staying = findRetained(items);
  const score = calculateLoadScore({ items, totalContext });
  const warning = describeScore(score, {
    estimate: true,
    personPresent: true,
  });
  return { loaded, staying, warning };
}

function createRecorder(snapshots, unloadOutcomes = new Map()) {
  let cursor = 0;
  const unloadCalls = [];
  const readCalls = [];
  return {
    readCalls,
    unloadCalls,
    read: async () => {
      const index = Math.min(cursor, snapshots.length - 1);
      readCalls.push(index);
      cursor += 1;
      return snapshots[index];
    },
    unload: async (id) => {
      unloadCalls.push(id);
      if (unloadOutcomes.has(id)) {
        return unloadOutcomes.get(id);
      }
      return { ok: true };
    },
  };
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function findElements(nodes, predicate, out = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) out.push(node);
    findElements(node.children, predicate, out);
  }
  return out;
}

function sectionByHeading(view, headingText) {
  return view.body.find(
    (node) =>
      typeof node !== "string" &&
      node.tag === "section" &&
      node.children.some(
        (child) =>
          typeof child !== "string" &&
          child.tag === "h2" &&
          textOf(child) === headingText,
      ),
  );
}

function extractLoadedRows(view) {
  const section = sectionByHeading(view, "Loaded items");
  assert.ok(section, "expected Loaded items section");
  const items = findElements(section.children, (el) => el.tag === "li");
  return items.map((li) => {
    const label = findElements(li.children, (el) => el.tag === "span")[0];
    const form = findElements(li.children, (el) => el.tag === "form")[0];
    assert.ok(label, "expected row text span");
    assert.ok(form, "expected unload form on active row");
    const inputs = findElements(form.children, (el) => el.tag === "input");
    const action = inputs.find((i) => i.attrs.name === "action")?.attrs.value;
    const itemId = inputs.find((i) => i.attrs.name === "item")?.attrs.value;
    const button = findElements(form.children, (el) => el.tag === "button")[0];
    assert.ok(button, "expected unload button on active row");
    return {
      id: itemId,
      action,
      button: textOf(button),
      text: textOf(label),
    };
  });
}

function extractStayingRows(view, headingText = "Still in the conversation") {
  const section = sectionByHeading(view, headingText);
  if (!section) return null;
  const items = findElements(section.children, (el) => el.tag === "li");
  return items.map((li) => ({
    text: textOf(li),
    hasButton:
      findElements(li.children, (el) => el.tag === "button").length > 0,
    hasForm: findElements(li.children, (el) => el.tag === "form").length > 0,
  }));
}

function assertWarningSection(view, expectedWarning) {
  const html = renderNodes(view.body);
  assert.match(html, new RegExp(expectedWarning.score.replace(".", "\\.")));
  assert.ok(html.includes(expectedWarning.label));
  if (expectedWarning.message !== null) {
    assert.ok(html.includes(expectedWarning.message));
  }
  if (expectedWarning.note !== null) {
    assert.ok(html.includes(expectedWarning.note));
  }
}

test("largest active skill becomes retained, smaller tool leaves context, and later observation releases skill", async () => {
  const totalContext = 10000;

  const snap0 = buildSnapshot(
    [
      {
        id: "skill:deploy-big",
        kind: "skill",
        name: "deploy",
        tokens: 1600,
        loaded: true,
        inContext: true,
      },
      {
        id: "skill:brief-mid",
        kind: "skill",
        name: "brief",
        tokens: 800,
        loaded: true,
        inContext: true,
      },
      {
        id: "tool:deploy-active",
        kind: "tool",
        name: "deploy",
        tokens: 600,
        loaded: true,
        inContext: true,
      },
      {
        id: "tool:linter-small",
        kind: "tool",
        name: "linter",
        tokens: 200,
        loaded: true,
        inContext: true,
      },
      {
        id: "skill:prior-note",
        kind: "skill",
        name: "notes",
        tokens: 400,
        loaded: false,
        inContext: true,
      },
    ],
    totalContext,
  );

  // Step 1 after: largest active skill is unloaded but retained in context.
  const snap1 = buildSnapshot(
    [
      {
        id: "skill:deploy-big",
        kind: "skill",
        name: "deploy",
        tokens: 1600,
        loaded: false,
        inContext: true,
      },
      {
        id: "skill:brief-mid",
        kind: "skill",
        name: "brief",
        tokens: 800,
        loaded: true,
        inContext: true,
      },
      {
        id: "tool:deploy-active",
        kind: "tool",
        name: "deploy",
        tokens: 600,
        loaded: true,
        inContext: true,
      },
      {
        id: "tool:linter-small",
        kind: "tool",
        name: "linter",
        tokens: 200,
        loaded: true,
        inContext: true,
      },
      {
        id: "skill:prior-note",
        kind: "skill",
        name: "notes",
        tokens: 400,
        loaded: false,
        inContext: true,
      },
    ],
    totalContext,
  );

  // Step 2 after: smaller tool is unloaded and actually leaves context.
  const snap2 = buildSnapshot(
    [
      {
        id: "skill:deploy-big",
        kind: "skill",
        name: "deploy",
        tokens: 1600,
        loaded: false,
        inContext: true,
      },
      {
        id: "skill:brief-mid",
        kind: "skill",
        name: "brief",
        tokens: 800,
        loaded: true,
        inContext: true,
      },
      {
        id: "tool:deploy-active",
        kind: "tool",
        name: "deploy",
        tokens: 600,
        loaded: true,
        inContext: true,
      },
      {
        id: "tool:linter-small",
        kind: "tool",
        name: "linter",
        tokens: 200,
        loaded: false,
        inContext: false,
      },
      {
        id: "skill:prior-note",
        kind: "skill",
        name: "notes",
        tokens: 400,
        loaded: false,
        inContext: true,
      },
    ],
    totalContext,
  );

  // Step 3 observation: retained skill is later released from context.
  const snap3 = buildSnapshot(
    [
      {
        id: "skill:deploy-big",
        kind: "skill",
        name: "deploy",
        tokens: 1600,
        loaded: false,
        inContext: false,
      },
      {
        id: "skill:brief-mid",
        kind: "skill",
        name: "brief",
        tokens: 800,
        loaded: true,
        inContext: true,
      },
      {
        id: "tool:deploy-active",
        kind: "tool",
        name: "deploy",
        tokens: 600,
        loaded: true,
        inContext: true,
      },
      {
        id: "tool:linter-small",
        kind: "tool",
        name: "linter",
        tokens: 200,
        loaded: false,
        inContext: false,
      },
      {
        id: "skill:prior-note",
        kind: "skill",
        name: "notes",
        tokens: 400,
        loaded: false,
        inContext: true,
      },
    ],
    totalContext,
  );

  assert.equal(snap0.warning.score, "92.5");
  assert.equal(snap0.warning.level, "strong-warning");
  assert.equal(snap1.warning.score, "92.5");
  assert.equal(snap1.warning.level, "strong-warning");
  assert.equal(snap2.warning.score, "87");
  assert.equal(snap2.warning.level, "strong-warning");
  assert.equal(snap3.warning.score, "46.5");
  assert.equal(snap3.warning.level, "warning");

  // Confirm snapshot staying rows carry exact IDs in largest-first order.
  assert.deepEqual(
    snap0.staying.map((r) => r.id),
    ["skill:prior-note"],
  );
  assert.deepEqual(
    snap1.staying.map((r) => r.id),
    ["skill:deploy-big", "skill:prior-note"],
  );
  assert.deepEqual(
    snap2.staying.map((r) => r.id),
    ["skill:deploy-big", "skill:prior-note"],
  );
  assert.deepEqual(
    snap3.staying.map((r) => r.id),
    ["skill:prior-note"],
  );

  const recorder = createRecorder([snap0, snap1, snap1, snap2, snap3]);
  const deps = {
    read: recorder.read,
    unload: recorder.unload,
    newSession: { supported: true },
  };

  // Observation 1: unload largest active skill (becomes retained).
  const view1 = await handleUnload({ item: ["skill:deploy-big"] }, deps);
  assert.deepEqual(recorder.unloadCalls, ["skill:deploy-big"]);
  assertWarningSection(view1, snap1.warning);
  assert.deepEqual(extractLoadedRows(view1), [
    {
      id: "skill:brief-mid",
      action: "unload",
      button: "Unload brief",
      text: "skill: brief — about 800 tokens (estimate)",
    },
    {
      id: "tool:deploy-active",
      action: "unload",
      button: "Unload deploy",
      text: "tool: deploy — about 600 tokens (estimate)",
    },
    {
      id: "tool:linter-small",
      action: "unload",
      button: "Unload linter",
      text: "tool: linter — about 200 tokens (estimate)",
    },
  ]);
  assert.deepEqual(extractStayingRows(view1), [
    {
      text: "skill: deployabout 1600 tokens (estimate)Unloaded, still in context",
      hasButton: false,
      hasForm: false,
    },
    {
      text: "skill: notesabout 400 tokens (estimate)Unloaded, still in context",
      hasButton: false,
      hasForm: false,
    },
  ]);
  assert.equal(
    view1.announcement,
    `deploy unloaded. ${scoreWarningText(snap1.warning)} Still in the conversation: skill deploy, skill notes. These unloaded items still use context and count in the load score.`,
  );

  // Attempting to unload the now-retained skill is refused with zero side effects.
  const refused = await handleUnload(
    { item: ["skill:deploy-big"] },
    {
      ...deps,
      read: async () => snap1,
    },
  );
  assert.deepEqual(recorder.unloadCalls, ["skill:deploy-big"]);
  assert.match(refused.announcement ?? "", /That item is not loaded\./);
  assert.deepEqual(
    extractLoadedRows(refused).map((r) => r.id),
    ["skill:brief-mid", "tool:deploy-active", "tool:linter-small"],
  );

  // Observation 2: unload smaller tool (actually leaves context).
  const view2 = await handleUnload({ item: ["tool:linter-small"] }, deps);
  assert.deepEqual(recorder.unloadCalls, [
    "skill:deploy-big",
    "tool:linter-small",
  ]);
  assertWarningSection(view2, snap2.warning);
  assert.deepEqual(extractLoadedRows(view2), [
    {
      id: "skill:brief-mid",
      action: "unload",
      button: "Unload brief",
      text: "skill: brief — about 800 tokens (estimate)",
    },
    {
      id: "tool:deploy-active",
      action: "unload",
      button: "Unload deploy",
      text: "tool: deploy — about 600 tokens (estimate)",
    },
  ]);
  assert.deepEqual(extractStayingRows(view2), [
    {
      text: "skill: deployabout 1600 tokens (estimate)Unloaded, still in context",
      hasButton: false,
      hasForm: false,
    },
    {
      text: "skill: notesabout 400 tokens (estimate)Unloaded, still in context",
      hasButton: false,
      hasForm: false,
    },
  ]);
  assert.equal(
    view2.announcement,
    `linter unloaded. ${scoreWarningText(snap2.warning)} Still in the conversation: skill deploy, skill notes. These unloaded items still use context and count in the load score.`,
  );

  // Observation 3: refresh observes that the retained skill has been released.
  const view3 = await handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    deps,
  );
  assert.deepEqual(recorder.unloadCalls, [
    "skill:deploy-big",
    "tool:linter-small",
  ]);
  assertWarningSection(view3, snap3.warning);
  assert.deepEqual(extractLoadedRows(view3), [
    {
      id: "skill:brief-mid",
      action: "unload",
      button: "Unload brief",
      text: "skill: brief — about 800 tokens (estimate)",
    },
    {
      id: "tool:deploy-active",
      action: "unload",
      button: "Unload deploy",
      text: "tool: deploy — about 600 tokens (estimate)",
    },
  ]);
  assert.deepEqual(extractStayingRows(view3), [
    {
      text: "skill: notesabout 400 tokens (estimate)Unloaded, still in context",
      hasButton: false,
      hasForm: false,
    },
  ]);
  assert.equal(
    view3.announcement,
    `Loaded items and score refreshed. ${scoreWarningText(snap3.warning)} Still in the conversation: skill notes. These unloaded items still use context and count in the load score.`,
  );
});

test("legacy staying section without newSession orders retained items largest-first without unload actions", async () => {
  const totalContext = 10000;
  const before = buildSnapshot(
    [
      {
        id: "skill:dup-big",
        kind: "skill",
        name: "shared",
        tokens: 1200,
        loaded: true,
        inContext: true,
      },
      {
        id: "tool:dup-small",
        kind: "tool",
        name: "shared",
        tokens: 400,
        loaded: true,
        inContext: true,
      },
      {
        id: "skill:stay-mid",
        kind: "skill",
        name: "mid",
        tokens: 600,
        loaded: false,
        inContext: true,
      },
    ],
    totalContext,
  );
  const after = buildSnapshot(
    [
      {
        id: "skill:dup-big",
        kind: "skill",
        name: "shared",
        tokens: 1200,
        loaded: false,
        inContext: true,
      },
      {
        id: "tool:dup-small",
        kind: "tool",
        name: "shared",
        tokens: 400,
        loaded: true,
        inContext: true,
      },
      {
        id: "skill:stay-mid",
        kind: "skill",
        name: "mid",
        tokens: 600,
        loaded: false,
        inContext: true,
      },
    ],
    totalContext,
  );

  const recorder = createRecorder([before, after]);
  const view = await handleUnload(
    { item: ["skill:dup-big"] },
    { read: recorder.read, unload: recorder.unload },
  );

  assert.deepEqual(recorder.unloadCalls, ["skill:dup-big"]);
  assertWarningSection(view, after.warning);
  assert.deepEqual(extractLoadedRows(view), [
    {
      id: "tool:dup-small",
      action: "unload",
      button: "Unload shared",
      text: "tool: shared — about 400 tokens (estimate)",
    },
  ]);
  assert.deepEqual(extractStayingRows(view, "Unloaded, but still counting"), [
    {
      text: "skill: shared — about 1200 tokens (estimate)",
      hasButton: false,
      hasForm: false,
    },
    {
      text: "skill: mid — about 600 tokens (estimate)",
      hasButton: false,
      hasForm: false,
    },
  ]);
  assert.equal(
    view.announcement,
    `shared unloaded. ${scoreWarningText(after.warning)} Still counting: shared, mid.`,
  );
});

test("zero active rows with nonzero retained score keeps fresh-session offer", async () => {
  const totalContext = 10000;
  const before = buildSnapshot(
    [
      {
        id: "tool:last-active",
        kind: "tool",
        name: "last",
        tokens: 400,
        loaded: true,
        inContext: true,
      },
      {
        id: "skill:stay-large",
        kind: "skill",
        name: "guide",
        tokens: 1000,
        loaded: false,
        inContext: true,
      },
      {
        id: "skill:stay-small",
        kind: "skill",
        name: "notes",
        tokens: 200,
        loaded: false,
        inContext: true,
      },
    ],
    totalContext,
  );
  const after = buildSnapshot(
    [
      {
        id: "tool:last-active",
        kind: "tool",
        name: "last",
        tokens: 400,
        loaded: false,
        inContext: false,
      },
      {
        id: "skill:stay-large",
        kind: "skill",
        name: "guide",
        tokens: 1000,
        loaded: false,
        inContext: true,
      },
      {
        id: "skill:stay-small",
        kind: "skill",
        name: "notes",
        tokens: 200,
        loaded: false,
        inContext: true,
      },
    ],
    totalContext,
  );

  assert.deepEqual(after.loaded, []);
  assert.deepEqual(
    after.staying.map((r) => r.id),
    ["skill:stay-large", "skill:stay-small"],
  );
  assert.equal(after.warning.score, "31");
  assert.equal(after.warning.level, "warning");

  const supportedRecorder = createRecorder([before, after]);
  const supportedView = await handleUnload(
    { item: ["tool:last-active"] },
    {
      read: supportedRecorder.read,
      unload: supportedRecorder.unload,
      newSession: { supported: true },
    },
  );

  assert.deepEqual(supportedRecorder.unloadCalls, ["tool:last-active"]);
  assertWarningSection(supportedView, after.warning);
  assert.deepEqual(extractLoadedRows(supportedView), []);
  const loadedSection = sectionByHeading(supportedView, "Loaded items");
  assert.ok(
    loadedSection && textOf(loadedSection).includes("No loaded items."),
  );

  assert.deepEqual(extractStayingRows(supportedView), [
    {
      text: "skill: guideabout 1000 tokens (estimate)Unloaded, still in context",
      hasButton: false,
      hasForm: false,
    },
    {
      text: "skill: notesabout 200 tokens (estimate)Unloaded, still in context",
      hasButton: false,
      hasForm: false,
    },
  ]);

  const supportedHtml = renderNodes(supportedView.body);
  assert.match(supportedHtml, /Start a new session/);
  assert.match(supportedHtml, /name="action" value="new-session"/);
  assert.match(supportedHtml, /name="confirm" value="yes"/);
  assert.match(
    supportedHtml,
    /The new session starts without this conversation\./,
  );
  assert.equal(
    supportedView.announcement,
    `last unloaded. ${scoreWarningText(after.warning)} Still in the conversation: skill guide, skill notes. These unloaded items still use context and count in the load score.`,
  );

  // Unsupported newSession preserves retained rows and fallback wording without buttons or forms.
  const unsupportedRecorder = createRecorder([before, after]);
  const unsupportedView = await handleUnload(
    { item: ["tool:last-active"] },
    {
      read: unsupportedRecorder.read,
      unload: unsupportedRecorder.unload,
      newSession: {
        supported: false,
        reason: "This agent adapter cannot start a new session.",
      },
    },
  );
  const unsupportedHtml = renderNodes(unsupportedView.body);
  assert.deepEqual(extractLoadedRows(unsupportedView), []);
  assert.match(
    unsupportedHtml,
    /This agent adapter cannot start a new session\./,
  );
  assert.match(unsupportedHtml, /Start a new session in your agent\./);
  assert.doesNotMatch(unsupportedHtml, /<button\b/i);
  assert.doesNotMatch(unsupportedHtml, /<form\b/i);
});
