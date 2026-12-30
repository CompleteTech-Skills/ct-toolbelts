import assert from "node:assert/strict";
import test from "node:test";
import {
  buildClaudeRetainedSkillView,
  claudeRetainedSkillItems,
} from "../packages/adapters/claude-code/src/retained-skill-view.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const skill = (name) => ({ kind: "skill", name, shown: `Skill ${name}` });

function sharedTransitionState() {
  return {
    loads: {
      "belt-a": [
        skill("shared-guide"),
        skill("file-only-skill"),
        { kind: "tool", server: "docs", name: "search", shown: "Search" },
      ],
      "belt-b": [skill("shared-guide"), skill("unused-desc")],
    },
    inContext: {
      "skill:shared-guide": {
        kind: "skill",
        name: "shared-guide",
        tokens: 240,
      },
      "skill:file-only-skill": {
        kind: "skill",
        name: "file-only-skill",
        tokens: 310,
      },
      "skill:unused-desc": {
        kind: "skill",
        name: "unused-desc",
        tokens: 90,
      },
      "skill:no-parts": {
        kind: "skill",
        name: "no-parts",
        tokens: 150,
      },
      "tool:docs/search": {
        kind: "tool",
        name: "docs/search",
        tokens: 500,
      },
    },
    contextParts: {
      "skill:shared-guide": { shown: 40, instructions: 200 },
      "skill:file-only-skill": { shown: 30, "file:reference.md": 280 },
      "skill:unused-desc": { shown: 90 },
    },
    contextPartsUnit: "characters",
  };
}

test("full transition: shared ownership, final unload, reload, and fresh empty session", () => {
  const supported = { supported: true };

  // 1. Both belts loaded: nothing retained.
  const initial = sharedTransitionState();
  const initialView = buildClaudeRetainedSkillView(initial, supported);
  assert.deepEqual(initialView.items, []);
  assert.equal(initialView.section, null);
  assert.equal(initialView.announcement, null);

  // 2. First belt unloads: file-only-skill has no active owner and stays;
  //    shared-guide is still owned by belt-b so it is suppressed.
  const afterFirstUnload = structuredClone(initial);
  delete afterFirstUnload.loads["belt-a"];
  const afterFirstView = buildClaudeRetainedSkillView(
    afterFirstUnload,
    supported,
  );
  assert.deepEqual(afterFirstView.items, [
    {
      id: "tool:docs/search",
      kind: "tool",
      name: "docs/search",
      tokens: 500,
    },
    {
      id: "skill:file-only-skill",
      kind: "skill",
      name: "file-only-skill",
      tokens: 310,
    },
  ]);
  assert.ok(afterFirstView.section !== null);
  const firstHtml = renderNodes([afterFirstView.section]);
  assert.match(firstHtml, /Still in the conversation/);
  assert.match(firstHtml, /skill: file-only-skill/);
  assert.match(firstHtml, /about 310 tokens \(estimate\)/);
  assert.doesNotMatch(firstHtml, /shared-guide/);
  assert.doesNotMatch(firstHtml, /unused-desc/);
  assert.doesNotMatch(firstHtml, /no-parts/);
  assert.match(firstHtml, /tool: docs\/search/);
  assert.equal(
    afterFirstView.announcement,
    "Still in the conversation: tool docs/search, skill file-only-skill. These unloaded items still use context and count in the load score.",
  );

  // 3. Final active owner unloads: both used skills stay, largest first.
  //    unused-desc, no-parts, and tools remain suppressed.
  const afterFinalUnload = structuredClone(afterFirstUnload);
  delete afterFinalUnload.loads["belt-b"];
  const afterFinalView = buildClaudeRetainedSkillView(
    afterFinalUnload,
    supported,
  );
  assert.deepEqual(afterFinalView.items, [
    {
      id: "tool:docs/search",
      kind: "tool",
      name: "docs/search",
      tokens: 500,
    },
    {
      id: "skill:file-only-skill",
      kind: "skill",
      name: "file-only-skill",
      tokens: 310,
    },
    {
      id: "skill:shared-guide",
      kind: "skill",
      name: "shared-guide",
      tokens: 240,
    },
  ]);
  assert.ok(afterFinalView.section !== null);
  const finalHtml = renderNodes([afterFinalView.section]);
  assert.ok(
    finalHtml.indexOf("file-only-skill") < finalHtml.indexOf("shared-guide"),
  );
  assert.match(finalHtml, /about 310 tokens \(estimate\)/);
  assert.match(finalHtml, /about 240 tokens \(estimate\)/);
  assert.doesNotMatch(finalHtml, /unused-desc/);
  assert.doesNotMatch(finalHtml, /no-parts/);
  assert.match(finalHtml, /tool: docs\/search/);
  assert.equal(
    afterFinalView.announcement,
    "Still in the conversation: tool docs/search, skill file-only-skill, skill shared-guide. These unloaded items still use context and count in the load score.",
  );

  // 4. Reload one skill: it is suppressed again while the other remains.
  const afterReload = structuredClone(afterFinalUnload);
  afterReload.loads["belt-c"] = [skill("shared-guide")];
  const afterReloadView = buildClaudeRetainedSkillView(afterReload, supported);
  assert.deepEqual(afterReloadView.items, [
    {
      id: "tool:docs/search",
      kind: "tool",
      name: "docs/search",
      tokens: 500,
    },
    {
      id: "skill:file-only-skill",
      kind: "skill",
      name: "file-only-skill",
      tokens: 310,
    },
  ]);
  assert.ok(afterReloadView.section !== null);
  const reloadHtml = renderNodes([afterReloadView.section]);
  assert.match(reloadHtml, /file-only-skill/);
  assert.doesNotMatch(reloadHtml, /shared-guide/);
  assert.equal(
    afterReloadView.announcement,
    "Still in the conversation: tool docs/search, skill file-only-skill. These unloaded items still use context and count in the load score.",
  );

  // 5. Fresh empty session: nothing retained and no new-session section.
  const emptyView = buildClaudeRetainedSkillView(
    { loads: {}, inContext: {} },
    supported,
  );
  assert.deepEqual(emptyView.items, []);
  assert.equal(emptyView.section, null);
  assert.equal(emptyView.announcement, null);
});

test("new-session offer reflects the adapter capability supplied by the caller", () => {
  const state = {
    loads: {},
    inContext: {
      "skill:notes": { kind: "skill", name: "notes", tokens: 120 },
    },
    contextParts: {
      "skill:notes": { "file:tips.md": 120 },
    },
    contextPartsUnit: "characters",
  };

  const supportedView = buildClaudeRetainedSkillView(state, {
    supported: true,
  });
  assert.ok(supportedView.section !== null);
  const supportedHtml = renderNodes([supportedView.section]);
  assert.match(supportedHtml, /name="action" value="new-session"/);
  assert.match(supportedHtml, /name="confirm" value="yes"/);
  assert.match(supportedHtml, /Start a new session</);

  const reason = "This adapter cannot start a new session automatically.";
  const unsupportedView = buildClaudeRetainedSkillView(state, {
    supported: false,
    reason,
  });
  assert.ok(unsupportedView.section !== null);
  const unsupportedHtml = renderNodes([unsupportedView.section]);
  assert.doesNotMatch(unsupportedHtml, /name="action" value="new-session"/);
  assert.doesNotMatch(unsupportedHtml, /<button/);
  assert.match(unsupportedHtml, new RegExp(reason));
  assert.match(unsupportedHtml, /Start a new session in your agent\./);
  assert.equal(unsupportedView.announcement, supportedView.announcement);
});

test("suppresses unused descriptions and still-loaded skills without mutating state", () => {
  const state = {
    loads: {
      active: [skill("active-used")],
    },
    inContext: {
      "skill:active-used": { kind: "skill", name: "active-used", tokens: 400 },
      "skill:desc-only": { kind: "skill", name: "desc-only", tokens: 300 },
      "skill:z-tie": { kind: "skill", name: "z-tie", tokens: 180 },
      "skill:a-tie": { kind: "skill", name: "a-tie", tokens: 180 },
    },
    contextParts: {
      "skill:active-used": { shown: 50, instructions: 350 },
      "skill:desc-only": { shown: 300 },
      "skill:z-tie": { "file:z.md": 180 },
      "skill:a-tie": { instructions: 180 },
    },
    contextPartsUnit: "characters",
  };
  const before = structuredClone(state);

  const items = claudeRetainedSkillItems(state);
  assert.deepEqual(items, [
    { id: "skill:a-tie", kind: "skill", name: "a-tie", tokens: 180 },
    { id: "skill:z-tie", kind: "skill", name: "z-tie", tokens: 180 },
  ]);

  const view = buildClaudeRetainedSkillView(state, {
    supported: false,
    reason: "Manual restart required.",
  });
  assert.deepEqual(view.items, items);
  assert.deepEqual(state, before);
});

test("rejects negative token counts from malformed synthetic state", () => {
  const badState = {
    loads: {},
    inContext: {
      "skill:bad": { kind: "skill", name: "bad", tokens: -5 },
    },
    contextParts: {
      "skill:bad": { instructions: 10 },
    },
  };

  assert.throws(
    () => buildClaudeRetainedSkillView(badState, { supported: true }),
    RangeError,
  );
});

test("omits retained tools whose definitions are absent from context", () => {
  const state = {
    loads: {},
    inContext: {
      "tool:docs/visible": { kind: "tool", name: "docs/visible", tokens: 200 },
      "tool:docs/absent": { kind: "tool", name: "docs/absent", tokens: 500 },
    },
  };

  const view = buildClaudeRetainedSkillView(
    state,
    { supported: false, reason: "Manual restart required." },
    ["tool:docs/absent"],
  );

  assert.deepEqual(view.items, [
    {
      id: "tool:docs/visible",
      kind: "tool",
      name: "docs/visible",
      tokens: 200,
    },
  ]);
  assert.equal(
    view.announcement,
    "Still in the conversation: tool docs/visible. These unloaded items still use context and count in the load score.",
  );
});
