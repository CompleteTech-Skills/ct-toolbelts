import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import {
  createServer,
  ownToolTokens,
} from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";

const sharedTool = {
  kind: "tool",
  server: "alpha",
  name: "shared_tool",
  shown: "tool shared_tool(text): Shared helper",
};
const retiredTool = {
  kind: "tool",
  server: "alpha",
  name: "retired_tool",
  shown: "tool retired_tool(text): Replaced helper",
};
const addedTool = {
  kind: "tool",
  server: "beta",
  name: "added_tool",
  shown: "tool added_tool(text): Newly added helper",
};
const keptSkill = {
  kind: "skill",
  name: "kept-skill",
  shown: "skill kept-skill: Kept guidance",
};
const retiredSkill = {
  kind: "skill",
  name: "retired-skill",
  shown: "skill retired-skill: Retired guidance",
};
const addedSkill = {
  kind: "skill",
  name: "added-skill",
  shown: "skill added-skill: Added guidance",
};

const initialMixed = [sharedTool, retiredTool, keptSkill, retiredSkill];
const replacedMixed = [keptSkill, addedTool, addedSkill];
const fixedToolNames = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

function createSyntheticBackend() {
  const calls = [];
  const outcomes = [
    { status: "loaded", items: initialMixed },
    { status: "waiting", message: "Refresh awaiting approval." },
    { status: "refused", message: "Refresh declined." },
    { status: "loaded", items: replacedMixed },
  ];
  let beltAttempts = 0;

  return {
    calls,
    backend: {
      async search(args) {
        calls.push(["search", args]);
        return `discovery:${args.query}`;
      },
      async load(name) {
        calls.push(["load", name]);
        if (name === "companion") {
          return { status: "loaded", items: [sharedTool] };
        }
        if (name === "docs-belt") {
          const outcome = outcomes[beltAttempts];
          beltAttempts += 1;
          assert.ok(outcome, `unexpected docs-belt load #${beltAttempts}`);
          return structuredClone(outcome);
        }
        return { status: "refused", message: `Unknown load: ${name}` };
      },
      async unload(items) {
        calls.push(["unload", items]);
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, args]);
        return {
          content: [{ type: "text", text: `ran:${server}/${name}` }],
          structuredContent: { server, name, args },
        };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return file
          ? `file:${name}/${file}`
          : `instructions:${name}:full-text-for-context`;
      },
      async status(state) {
        const loads = Object.entries(state.loads)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([loadName, items]) => {
            const members = items
              .map((item) =>
                item.kind === "tool"
                  ? `tool:${item.server}/${item.name}`
                  : `skill:${item.name}`,
              )
              .sort()
              .join(",");
            return `${loadName}=[${members}]`;
          })
          .join("; ");
        const context = Object.keys(state.inContext).sort().join(",");
        return `loads=${loads || "none"} | context=${context || "none"}`;
      },
    },
  };
}

async function openClient(root, sessionId, backend) {
  const server = await createServer({ backend, root, sessionId });
  let nextId = 1;
  const send = (method, params) =>
    server.handle({ jsonrpc: "2.0", id: nextId++, method, params });
  const callTool = async (name, args = {}) =>
    (await send("tools/call", { name, arguments: args })).result;
  const callText = async (name, args = {}) =>
    (await callTool(name, args)).content[0].text;
  const callJson = async (name, args = {}) =>
    JSON.parse(await callText(name, args));
  const listTools = async () => (await send("tools/list", {})).result.tools;
  const initialize = async () => (await send("initialize", {})).result;
  return { server, callTool, callText, callJson, listTools, initialize };
}

test("same-name belt refresh keeps original members on wait/refuse and updates membership on load", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "belt-refresh-")));
  t.after(() => rm(root, { recursive: true, force: true }));

  const { backend, calls } = createSyntheticBackend();
  const primary = await openClient(root, "session-primary", backend);
  const secondary = await openClient(root, "session-secondary", backend);

  const init = await primary.initialize();
  assert.equal(init.capabilities.tools.listChanged, false);
  assert.ok(init.instructions.length <= 250);

  const initialDiscovery = await primary.listTools();
  assert.deepEqual(
    initialDiscovery.map((tool) => tool.name),
    fixedToolNames,
  );
  assert.equal(
    await primary.callText("search", { query: "docs" }),
    "discovery:docs",
  );

  // Load companion (shares shared_tool) and initial mixed docs-belt.
  const companionLoad = await primary.callJson("load", { name: "companion" });
  assert.equal(companionLoad.status, "loaded");
  const firstLoad = await primary.callJson("load", { name: "docs-belt" });
  assert.equal(firstLoad.status, "loaded");
  assert.deepEqual(
    firstLoad.items.map((item) => item.name),
    ["alpha/shared_tool", "alpha/retired_tool", "kept-skill", "retired-skill"],
  );

  // Read retired-skill so its instructions are retained in session context.
  const retiredRead = await primary.callText("read_skill", {
    name: "retired-skill",
  });
  assert.equal(retiredRead, "instructions:retired-skill:full-text-for-context");
  const keptRead = await primary.callText("read_skill", { name: "kept-skill" });
  assert.equal(keptRead, "instructions:kept-skill:full-text-for-context");

  const expectedInitialStatus =
    `loads=companion=[tool:alpha/shared_tool]; ` +
    `docs-belt=[skill:kept-skill,skill:retired-skill,tool:alpha/retired_tool,tool:alpha/shared_tool] ` +
    `| context=skill:kept-skill,skill:retired-skill,tool:alpha/retired_tool,tool:alpha/shared_tool` +
    `\nOwn tools: ${ownToolTokens(false)} tokens`;

  assert.equal(await primary.callText("status"), expectedInitialStatus);
  assert.deepEqual(await primary.listTools(), initialDiscovery);

  const afterInitialState = (await openSession(root, "session-primary")).state;
  const retiredSkillTokens =
    afterInitialState.inContext["skill:retired-skill"].tokens;
  const retiredToolTokens =
    afterInitialState.inContext["tool:alpha/retired_tool"].tokens;
  assert.equal(
    retiredSkillTokens,
    estimateItemSize(retiredSkill.shown + retiredRead),
  );
  assert.equal(retiredToolTokens, estimateItemSize(retiredTool.shown));

  // Verify waiting refresh preserves original members across reopen.
  const waiting = await primary.callJson("load", { name: "docs-belt" });
  assert.equal(waiting.status, "waiting");
  assert.equal(waiting.message, "Refresh awaiting approval.");
  assert.equal(await primary.callText("status"), expectedInitialStatus);
  assert.deepEqual(await primary.listTools(), initialDiscovery);

  const reopenedAfterWait = await openClient(root, "session-primary", backend);
  assert.equal(
    await reopenedAfterWait.callText("status"),
    expectedInitialStatus,
  );
  assert.equal(
    await reopenedAfterWait.callText("run_tool", {
      name: "alpha/retired_tool",
      arguments: { step: "after-wait" },
    }),
    "ran:alpha/retired_tool",
  );
  assert.equal(
    await reopenedAfterWait.callText("read_skill", { name: "retired-skill" }),
    "instructions:retired-skill:full-text-for-context",
  );
  assert.deepEqual(await reopenedAfterWait.listTools(), initialDiscovery);

  // Verify refused refresh preserves original members across reopen.
  const refused = await reopenedAfterWait.callJson("load", {
    name: "docs-belt",
  });
  assert.equal(refused.status, "refused");
  assert.equal(refused.message, "Refresh declined.");
  assert.equal(
    await reopenedAfterWait.callText("status"),
    expectedInitialStatus,
  );
  assert.deepEqual(await reopenedAfterWait.listTools(), initialDiscovery);

  const reopenedAfterRefuse = await openClient(
    root,
    "session-primary",
    backend,
  );
  assert.equal(
    await reopenedAfterRefuse.callText("status"),
    expectedInitialStatus,
  );
  assert.equal(
    await reopenedAfterRefuse.callText("run_tool", {
      name: "alpha/retired_tool",
      arguments: { step: "after-refuse" },
    }),
    "ran:alpha/retired_tool",
  );
  assert.equal(
    await reopenedAfterRefuse.callText("read_skill", { name: "retired-skill" }),
    "instructions:retired-skill:full-text-for-context",
  );
  assert.deepEqual(await reopenedAfterRefuse.listTools(), initialDiscovery);

  // Verify successful replacement updates callable membership while retaining context.
  const replaced = await reopenedAfterRefuse.callJson("load", {
    name: "docs-belt",
  });
  assert.equal(replaced.status, "loaded");
  assert.deepEqual(
    replaced.items.map((item) => item.name),
    ["kept-skill", "beta/added_tool", "added-skill"],
  );

  const expectedReplacedStatus =
    `loads=companion=[tool:alpha/shared_tool]; ` +
    `docs-belt=[skill:added-skill,skill:kept-skill,tool:beta/added_tool] ` +
    `| context=skill:added-skill,skill:kept-skill,skill:retired-skill,tool:alpha/retired_tool,tool:alpha/shared_tool,tool:beta/added_tool` +
    `\nOwn tools: ${ownToolTokens(false)} tokens`;

  assert.equal(
    await reopenedAfterRefuse.callText("status"),
    expectedReplacedStatus,
  );
  assert.deepEqual(await reopenedAfterRefuse.listTools(), initialDiscovery);
  assert.equal(
    await reopenedAfterRefuse.callText("search", { query: "docs" }),
    "discovery:docs",
  );

  const reopenedAfterReplace = await openClient(
    root,
    "session-primary",
    backend,
  );
  assert.equal(
    await reopenedAfterReplace.callText("status"),
    expectedReplacedStatus,
  );
  assert.deepEqual(await reopenedAfterReplace.listTools(), initialDiscovery);

  // Newly added members are callable/readable; kept and shared members remain available.
  assert.equal(
    await reopenedAfterReplace.callText("run_tool", {
      name: "beta/added_tool",
      arguments: { ok: true },
    }),
    "ran:beta/added_tool",
  );
  assert.equal(
    await reopenedAfterReplace.callText("read_skill", { name: "added-skill" }),
    "instructions:added-skill:full-text-for-context",
  );
  assert.equal(
    await reopenedAfterReplace.callText("run_tool", {
      name: "alpha/shared_tool",
      arguments: { via: "companion" },
    }),
    "ran:alpha/shared_tool",
  );
  assert.equal(
    await reopenedAfterReplace.callText("read_skill", { name: "kept-skill" }),
    "instructions:kept-skill:full-text-for-context",
  );

  // Retired members unique to docs-belt are no longer callable or readable.
  const callsBeforeDenied = calls.length;
  const deniedTool = await reopenedAfterReplace.callTool("run_tool", {
    name: "alpha/retired_tool",
    arguments: {},
  });
  assert.equal(deniedTool.isError, true);
  assert.match(deniedTool.content[0].text, /not loaded/);

  const deniedSkill = await reopenedAfterReplace.callTool("read_skill", {
    name: "retired-skill",
  });
  assert.equal(deniedSkill.isError, true);
  assert.match(deniedSkill.content[0].text, /not loaded/);
  assert.equal(calls.length, callsBeforeDenied);

  // Retained context still records retired members separately from callable membership.
  const finalPrimaryState = (await openSession(root, "session-primary")).state;
  assert.deepEqual(finalPrimaryState.loads["docs-belt"], replacedMixed);
  assert.deepEqual(finalPrimaryState.loads.companion, [sharedTool]);
  assert.equal(
    finalPrimaryState.inContext["skill:retired-skill"].tokens,
    retiredSkillTokens,
  );
  assert.equal(
    finalPrimaryState.inContext["tool:alpha/retired_tool"].tokens,
    retiredToolTokens,
  );
  assert.ok(finalPrimaryState.contextParts["skill:retired-skill"]);
  assert.equal(
    finalPrimaryState.inContext["tool:beta/added_tool"].tokens,
    estimateItemSize(addedTool.shown),
  );
  assert.ok(finalPrimaryState.inContext["skill:added-skill"]);

  // Unload exercises the sixth fixed tool and reports retained context distinctly.
  const unloaded = await reopenedAfterReplace.callJson("unload", {
    name: "docs-belt",
  });
  assert.equal(unloaded.unloaded, "docs-belt");
  assert.deepEqual(unloaded.stillLoaded, ["alpha/shared_tool"]);
  assert.deepEqual(unloaded.sharedKept, []);
  assert.ok(
    unloaded.staysInContext.some((entry) => entry.name === "added-skill"),
  );
  assert.ok(
    unloaded.staysInContext.some((entry) => entry.name === "beta/added_tool"),
  );

  // Independent second session never sees primary loads or retained context.
  const expectedEmptyStatus =
    `loads=none | context=none` + `\nOwn tools: ${ownToolTokens(false)} tokens`;
  assert.deepEqual(await secondary.listTools(), initialDiscovery);
  assert.equal(await secondary.callText("status"), expectedEmptyStatus);
  const secondaryDeniedTool = await secondary.callTool("run_tool", {
    name: "beta/added_tool",
    arguments: {},
  });
  assert.equal(secondaryDeniedTool.isError, true);
  assert.match(secondaryDeniedTool.content[0].text, /not loaded/);
  const secondaryDeniedSkill = await secondary.callTool("read_skill", {
    name: "kept-skill",
  });
  assert.equal(secondaryDeniedSkill.isError, true);
  assert.match(secondaryDeniedSkill.content[0].text, /not loaded/);
  const secondaryState = (await openSession(root, "session-secondary")).state;
  assert.deepEqual(secondaryState, { loads: {}, inContext: {} });
});
