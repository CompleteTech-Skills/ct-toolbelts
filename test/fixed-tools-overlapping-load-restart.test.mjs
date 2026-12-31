import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createServer,
  fixedTools,
  ownToolTokens,
} from "../packages/server/src/mcp-server.ts";
import { serverInstructions } from "../packages/server/src/search-guidance.ts";

const sharedTool = {
  kind: "tool",
  server: "recording",
  name: "shared_lookup",
  shown: "tool shared_lookup(query): Looks up a shared value",
};
const alphaTool = {
  kind: "tool",
  server: "recording",
  name: "alpha_only",
  shown: "tool alpha_only(query): Looks up an alpha value",
};
const sharedSkill = {
  kind: "skill",
  name: "shared-guide",
  shown: "skill shared-guide: Shared synthetic instructions",
};
const betaSkill = {
  kind: "skill",
  name: "beta-guide",
  shown: "skill beta-guide: Beta synthetic instructions",
};

const toolNames = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

function makeRecordingBackend() {
  const calls = [];
  return {
    calls,
    backend: {
      async search(args) {
        calls.push(["search", args]);
        return "synthetic search result";
      },
      async load(name) {
        calls.push(["load", name]);
        if (name === "alpha-belt")
          return {
            status: "loaded",
            items: [sharedTool, alphaTool, sharedSkill],
          };
        if (name === "beta-belt")
          return {
            status: "loaded",
            items: [sharedTool, sharedSkill, betaSkill],
          };
        return { status: "refused", message: `Unexpected belt: ${name}` };
      },
      async unload(items) {
        calls.push(["unload", items.map((item) => item.name).sort()]);
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, args]);
        return {
          content: [{ type: "text", text: `${server}/${name}:${args.query}` }],
        };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return `instructions for ${name}`;
      },
      async status(state) {
        const names = Object.keys(state.loads).sort();
        calls.push(["status", names]);
        return `Loaded: ${names.join(", ") || "nothing"}`;
      },
    },
  };
}

let requestId = 0;
async function send(server, method, params) {
  const id = `overlap-${++requestId}`;
  const message =
    params === undefined
      ? { jsonrpc: "2.0", id, method }
      : { jsonrpc: "2.0", id, method, params };
  const response = await server.handle(message);
  assert.ok(response);
  assert.equal(response.id, id);
  assert.equal(response.error, undefined);
  return response;
}

async function call(server, name, args = {}) {
  const response = await send(server, "tools/call", {
    name,
    arguments: args,
  });
  return response.result;
}

function text(result) {
  return result.content[0].text;
}

async function assertPublishedContract(server) {
  const initialized = await send(server, "initialize", {});
  assert.equal(initialized.result.capabilities.tools.listChanged, false);
  assert.equal(initialized.result.instructions, serverInstructions);
  assert.ok([...initialized.result.instructions].length <= 250);
  assert.doesNotMatch(initialized.result.instructions, /[\r\n]/);

  const listed = await send(server, "tools/list");
  assert.deepEqual(
    listed.result.tools.map((tool) => tool.name),
    toolNames,
  );
  assert.deepEqual(listed.result.tools, fixedTools(false));
}

async function loadBoth(server) {
  for (const name of ["alpha-belt", "beta-belt"]) {
    const result = await call(server, "load", { name });
    assert.equal(result.isError, undefined);
    assert.equal(JSON.parse(text(result)).status, "loaded");
    await assertPublishedContract(server);
  }
}

async function removeAlphaAndObserve(server, alreadyRemoved = false) {
  if (!alreadyRemoved) {
    const removed = await call(server, "unload", { name: "alpha-belt" });
    assert.equal(removed.isError, undefined);
    const detail = JSON.parse(text(removed));
    assert.deepEqual(detail.stillLoaded, [
      "beta-guide",
      "recording/shared_lookup",
      "shared-guide",
    ]);
    assert.deepEqual(detail.sharedKept, [
      "recording/shared_lookup",
      "shared-guide",
    ]);
  }
  assert.equal(
    text(await call(server, "status")),
    `Loaded: beta-belt\nOwn tools: ${ownToolTokens(false)} tokens`,
  );

  const sharedCall = await call(server, "run_tool", {
    name: "recording/shared_lookup",
    arguments: { query: "kept" },
  });
  assert.equal(text(sharedCall), "recording/shared_lookup:kept");
  assert.equal(
    text(await call(server, "read_skill", { name: "shared-guide" })),
    "instructions for shared-guide",
  );
  assert.equal(
    text(await call(server, "read_skill", { name: "beta-guide" })),
    "instructions for beta-guide",
  );

  const callsBeforeDenied = server.recording.calls.length;
  const alphaCall = await call(server, "run_tool", {
    name: "recording/alpha_only",
    arguments: { query: "blocked" },
  });
  assert.equal(alphaCall.isError, true);
  assert.equal(text(alphaCall), "recording/alpha_only is not loaded");
  const alphaSkill = await call(server, "read_skill", { name: "alpha-guide" });
  assert.equal(alphaSkill.isError, true);
  assert.equal(text(alphaSkill), "alpha-guide is not loaded");
  assert.equal(server.recording.calls.length, callsBeforeDenied);

  await assertPublishedContract(server);
  return {
    status: text(await call(server, "status")),
    sharedCall: text(sharedCall),
    sharedSkill: "instructions for shared-guide",
    betaSkill: "instructions for beta-guide",
    deniedTool: text(alphaCall),
    deniedSkill: text(alphaSkill),
  };
}

test("overlapping belt items survive removal and restart only while another belt owns them", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tools-overlap-restart-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const sessionId = "overlap-restart-primary";
  const untouchedSessionId = "overlap-restart-untouched";
  const recording = makeRecordingBackend();
  const open = (id) =>
    createServer({
      backend: recording.backend,
      root,
      sessionId: id,
      codeMode: false,
    });

  // Establish the continuous-run result in the primary session.
  const continuous = await open(sessionId);
  await assertPublishedContract(continuous);
  await loadBoth(continuous);
  const continuousResult = await removeAlphaAndObserve({
    ...continuous,
    recording,
  });

  // Clear the session, then repeat the same sequence with process-equivalent reopens.
  const cleared = await call(continuous, "unload");
  assert.equal(cleared.isError, undefined);
  assert.equal(
    text(await call(continuous, "status")),
    `Loaded: nothing\nOwn tools: ${ownToolTokens(false)} tokens`,
  );
  const untouched = await open(untouchedSessionId);
  await assertPublishedContract(untouched);
  assert.equal(
    text(await call(untouched, "status")),
    `Loaded: nothing\nOwn tools: ${ownToolTokens(false)} tokens`,
  );

  const beforeRestart = await open(sessionId);
  await assertPublishedContract(beforeRestart);
  await loadBoth(beforeRestart);
  const afterLoadRestart = await open(sessionId);
  await assertPublishedContract(afterLoadRestart);
  assert.equal(
    text(await call(afterLoadRestart, "status")),
    `Loaded: alpha-belt, beta-belt\nOwn tools: ${ownToolTokens(false)} tokens`,
  );

  const removedAfterRestart = await call(afterLoadRestart, "unload", {
    name: "alpha-belt",
  });
  assert.equal(removedAfterRestart.isError, undefined);
  const afterRemovalRestart = await open(sessionId);
  afterRemovalRestart.recording = recording;
  await assertPublishedContract(afterRemovalRestart);
  const restartedResult = await removeAlphaAndObserve(
    afterRemovalRestart,
    true,
  );
  assert.deepEqual(restartedResult, continuousResult);

  const stillUntouched = await open(untouchedSessionId);
  await assertPublishedContract(stillUntouched);
  assert.equal(
    text(await call(stillUntouched, "status")),
    `Loaded: nothing\nOwn tools: ${ownToolTokens(false)} tokens`,
  );
});
