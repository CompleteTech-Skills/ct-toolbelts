import assert from "node:assert/strict";
import test from "node:test";
import { itemKey, planUnload } from "../packages/server/src/unload-plan.ts";

const skill = (name) => ({ kind: "skill", name, shown: `skill ${name}` });
const tool = (server, name) => ({
  kind: "tool",
  server,
  name,
  shown: `tool ${server}/${name}`,
});
const contextEntry = (item, tokens) => ({
  kind: item.kind,
  name: item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
  tokens,
});

test("unload plans keep independent results across later operations and fixture changes", () => {
  const sharedSkill = skill("shared");
  const firstOnly = skill("first-only");
  const qualifiedTool = tool("docs", "read");
  const earlierText = skill("earlier");
  const state = {
    loads: {
      alpha: [sharedSkill, firstOnly],
      beta: [sharedSkill, qualifiedTool],
    },
    inContext: {
      [itemKey(sharedSkill)]: contextEntry(sharedSkill, 31),
      [itemKey(firstOnly)]: contextEntry(firstOnly, 17),
      [itemKey(qualifiedTool)]: contextEntry(qualifiedTool, 23),
      [itemKey(earlierText)]: contextEntry(earlierText, 11),
    },
  };

  const first = planUnload(state, "alpha");
  const firstCopy = structuredClone(first);
  const second = planUnload({ ...state, loads: first.loads });
  const secondCopy = structuredClone(second);
  const sharedKey = itemKey(sharedSkill);
  const firstOnlyKey = itemKey(firstOnly);
  const toolKey = itemKey(qualifiedTool);
  const earlierKey = itemKey(earlierText);

  state.loads.alpha.push(skill("late-alpha"));
  state.loads.beta.splice(0, state.loads.beta.length, skill("replacement"));
  state.inContext[sharedKey].tokens = 999;
  state.inContext[firstOnlyKey].name = "changed first context";
  state.inContext[toolKey].tokens = 888;
  state.inContext[earlierKey].name = "changed earlier";
  delete state.inContext[sharedKey];
  sharedSkill.name = "changed-shared";
  firstOnly.shown = "changed first item";
  qualifiedTool.server = "changed-server";

  assert.deepEqual(first, firstCopy);
  assert.deepEqual(second, secondCopy);
  assert.deepEqual(first, {
    loads: {
      beta: [
        { kind: "skill", name: "shared", shown: "skill shared" },
        {
          kind: "tool",
          server: "docs",
          name: "read",
          shown: "tool docs/read",
        },
      ],
    },
    removed: [{ kind: "skill", name: "first-only", shown: "skill first-only" }],
    stillLoaded: ["docs/read", "shared"],
    sharedKept: ["shared"],
    staysInContext: [{ name: "first-only", kind: "skill", tokens: 17 }],
    earlierInContext: [{ name: "earlier", kind: "skill", tokens: 11 }],
    message:
      "Unloaded alpha. Kept shared items still used by another load: shared. Still loaded: docs/read, shared. Stays in the conversation and keeps counting in the load score until a new session: first-only (17 tokens). Start a new session to clear it. Earlier items still in the conversation: earlier (11 tokens).",
  });
  assert.deepEqual(second, {
    loads: {},
    removed: [
      { kind: "skill", name: "shared", shown: "skill shared" },
      {
        kind: "tool",
        server: "docs",
        name: "read",
        shown: "tool docs/read",
      },
    ],
    stillLoaded: [],
    sharedKept: [],
    staysInContext: [
      { name: "shared", kind: "skill", tokens: 31 },
      { name: "docs/read", kind: "tool", tokens: 23 },
    ],
    earlierInContext: [
      { name: "first-only", kind: "skill", tokens: 17 },
      { name: "earlier", kind: "skill", tokens: 11 },
    ],
    message:
      "Unloaded all loads (docs/read, shared). Stays in the conversation and keeps counting in the load score until a new session: shared (31 tokens), docs/read (23 tokens). Start a new session to clear it. Earlier items still in the conversation: first-only (17 tokens), earlier (11 tokens).",
  });
});
