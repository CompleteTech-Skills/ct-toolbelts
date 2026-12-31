import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";

const sharedItem = {
  kind: "skill",
  name: "empty-belt",
  shown: "Synthetic skill named after the empty belt.",
};

async function withRoot(run) {
  const raw = await mkdtemp(join(tmpdir(), "pinned-empty-fallback-"));
  const root = await realpath(raw);
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function start(root, sessionId, laterSuccess) {
  const calls = [];
  const backend = {
    async load(name, options) {
      calls.push({ name, cause: options?.cause });
      if (name === "empty-belt") return { status: "loaded", items: [] };
      if (name === "refused-belt") {
        return { status: "refused", message: "Synthetic refusal." };
      }
      if (laterSuccess && name === "payload-belt") {
        return { status: "loaded", items: [sharedItem] };
      }
      throw new Error(`Unexpected synthetic belt: ${name}`);
    },
    async status(state) {
      return `Loaded: ${Object.keys(state.loads).join(", ") || "nothing"}`;
    },
    async unload() {},
    async runTool() {
      throw new Error("No tools in this fixture.");
    },
    async readSkill() {
      return "Synthetic skill text.";
    },
    async search() {
      return "No results.";
    },
  };
  const server = await createServer({
    backend,
    root,
    sessionId,
    pinned: {
      belts: laterSuccess
        ? ["empty-belt", "refused-belt", "payload-belt"]
        : ["empty-belt", "refused-belt"],
    },
  });
  const handle = (message) => server.handle(message);
  const initialized = await handle({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {},
  });
  const status = await handle({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "status", arguments: {} },
  });
  const state = (await openSession(root, sessionId)).state;
  return {
    calls,
    instructions: initialized.result.instructions,
    status: status.result.content[0].text,
    state,
  };
}

test("empty pinned results keep startup usable and a later success supplies its item name", async () => {
  await withRoot(async (root) => {
    const emptyOnly = await start(root, "empty-only", false);
    assert.deepEqual(emptyOnly.calls, [
      { name: "empty-belt", cause: "automatic" },
      { name: "refused-belt", cause: "automatic" },
    ]);
    assert.deepEqual(emptyOnly.state.loads, { "empty-belt": [] });
    assert.match(emptyOnly.status, /^Loaded: empty-belt\nOwn tools:/);
    assert.match(
      emptyOnly.instructions,
      /Not loaded: refused-belt \(refused\)/,
    );
    assert.doesNotMatch(emptyOnly.instructions, /empty-belt/);

    const withLaterSuccess = await start(root, "later-success", true);
    assert.deepEqual(withLaterSuccess.calls, [
      { name: "empty-belt", cause: "automatic" },
      { name: "refused-belt", cause: "automatic" },
      { name: "payload-belt", cause: "automatic" },
    ]);
    assert.deepEqual(withLaterSuccess.state.loads, {
      "empty-belt": [],
      "payload-belt": [sharedItem],
    });
    assert.match(
      withLaterSuccess.status,
      /^Loaded: empty-belt, payload-belt\nOwn tools:/,
    );
    assert.match(withLaterSuccess.instructions, /Already loaded: empty-belt/);
    assert.match(
      withLaterSuccess.instructions,
      /Not loaded: refused-belt \(refused\)/,
    );
    assert.doesNotMatch(withLaterSuccess.instructions, /payload-belt/);
    assert.equal(
      withLaterSuccess.calls.some(({ cause }) => cause === "user"),
      false,
    );
  });
});
