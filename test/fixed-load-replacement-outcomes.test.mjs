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

const originalTool = {
  kind: "tool",
  server: "shared",
  name: "format_text",
  shown: "tool format_text(text): Formats text",
};
const originalSkill = {
  kind: "skill",
  name: "old-guide",
  shown: "skill old-guide: Original guide",
};
const proposedTool = {
  kind: "tool",
  server: "replacement",
  name: "summarize",
  shown: "tool summarize(text): Summarizes text",
};
const proposedSkill = {
  kind: "skill",
  name: "new-guide",
  shown: "skill new-guide: New guide",
};

let requestId = 0;
async function send(server, name, args = {}) {
  const id = `replace-${++requestId}`;
  const response = await server.handle({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  });
  assert.ok(response);
  assert.equal(response.error, undefined);
  return response.result;
}

async function listed(server) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: `list-${++requestId}`,
    method: "tools/list",
  });
  assert.ok(response);
  return response.result.tools;
}

const text = (result) => result.content[0].text;
const ok = (result) => {
  assert.notEqual(result.isError, true, text(result));
  return text(result);
};
const notLoaded = (result, name) => {
  assert.equal(result.isError, true);
  assert.equal(text(result), `${name} is not loaded`);
};

function backendFor(outcome) {
  const calls = [];
  let targetLoads = 0;
  return {
    calls,
    backend: {
      async search() {
        throw new Error("unexpected search");
      },
      async load(name) {
        calls.push(["load", name]);
        if (name === "owner-belt")
          return { status: "loaded", items: [originalTool, originalSkill] };
        if (name === "shared-belt")
          return { status: "loaded", items: [originalTool] };
        if (name !== "owner-belt-replace")
          throw new Error(`unexpected belt: ${name}`);
        targetLoads += 1;
        if (targetLoads === 1)
          return { status: "loaded", items: [originalTool, originalSkill] };
        if (targetLoads === 2) {
          if (outcome === "throws")
            throw new Error("synthetic backend failure");
          return outcome === "waiting"
            ? { status: "waiting", message: "Waiting for approval." }
            : { status: "refused", message: "Approval refused." };
        }
        return { status: "loaded", items: [proposedTool, proposedSkill] };
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, args]);
        return { content: [{ type: "text", text: `${server}/${name}` }] };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return `Instructions for ${name}.`;
      },
      async status(state) {
        calls.push(["status", Object.keys(state.loads).sort()]);
        return `Loaded: ${Object.keys(state.loads).sort().join(", ") || "nothing"}`;
      },
    },
  };
}

for (const outcome of ["waiting", "refused", "throws"]) {
  test(`replacing a loaded belt after a ${outcome} attempt preserves membership across reopen`, async (t) => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "fixed-load-replacement-")),
    );
    t.after(() => rm(root, { recursive: true, force: true }));
    const sessionId = `replacement-${outcome}`;
    const synthetic = backendFor(outcome);
    const expectedTools = fixedTools(false);
    const initial = await createServer({
      backend: synthetic.backend,
      root,
      sessionId,
    });

    assert.deepEqual(await listed(initial), expectedTools);
    for (const belt of ["owner-belt-replace", "shared-belt"]) {
      const loaded = JSON.parse(
        ok(await send(initial, "load", { name: belt })),
      );
      assert.equal(loaded.status, "loaded");
    }
    assert.equal(
      ok(await send(initial, "status")),
      `Loaded: owner-belt-replace, shared-belt\nOwn tools: ${ownToolTokens(false)} tokens`,
    );
    assert.equal(
      ok(
        await send(initial, "run_tool", {
          name: "shared/format_text",
          arguments: { text: "before" },
        }),
      ),
      "shared/format_text",
    );
    assert.equal(
      ok(await send(initial, "read_skill", { name: "old-guide" })),
      "Instructions for old-guide.",
    );

    const failedAttempt = await send(initial, "load", {
      name: "owner-belt-replace",
    });
    if (outcome === "throws") {
      assert.equal(failedAttempt.isError, true);
      assert.match(text(failedAttempt), /synthetic backend failure/);
    } else {
      assert.deepEqual(JSON.parse(ok(failedAttempt)), {
        status: outcome,
        message:
          outcome === "waiting" ? "Waiting for approval." : "Approval refused.",
      });
    }
    assert.equal(
      ok(await send(initial, "status")),
      `Loaded: owner-belt-replace, shared-belt\nOwn tools: ${ownToolTokens(false)} tokens`,
    );
    assert.equal(
      ok(
        await send(initial, "run_tool", {
          name: "shared/format_text",
          arguments: { text: "retained" },
        }),
      ),
      "shared/format_text",
    );
    assert.equal(
      ok(await send(initial, "read_skill", { name: "old-guide" })),
      "Instructions for old-guide.",
    );
    notLoaded(
      await send(initial, "run_tool", {
        name: "replacement/summarize",
        arguments: {},
      }),
      "replacement/summarize",
    );
    notLoaded(
      await send(initial, "read_skill", { name: "new-guide" }),
      "new-guide",
    );
    assert.deepEqual(await listed(initial), expectedTools);

    const reopened = await createServer({
      backend: synthetic.backend,
      root,
      sessionId,
    });
    assert.deepEqual(await listed(reopened), expectedTools);
    assert.equal(
      ok(await send(reopened, "status")),
      `Loaded: owner-belt-replace, shared-belt\nOwn tools: ${ownToolTokens(false)} tokens`,
    );
    assert.equal(
      ok(
        await send(reopened, "run_tool", {
          name: "shared/format_text",
          arguments: { text: "reopened" },
        }),
      ),
      "shared/format_text",
    );
    assert.equal(
      ok(await send(reopened, "read_skill", { name: "old-guide" })),
      "Instructions for old-guide.",
    );
    notLoaded(
      await send(reopened, "run_tool", {
        name: "replacement/summarize",
        arguments: {},
      }),
      "replacement/summarize",
    );
    notLoaded(
      await send(reopened, "read_skill", { name: "new-guide" }),
      "new-guide",
    );

    const retried = JSON.parse(
      ok(await send(reopened, "load", { name: "owner-belt-replace" })),
    );
    assert.equal(retried.status, "loaded");
    assert.deepEqual(
      retried.items.map(({ kind, name }) => [kind, name]),
      [
        ["tool", "replacement/summarize"],
        ["skill", "new-guide"],
      ],
    );
    assert.equal(
      ok(await send(reopened, "status")),
      `Loaded: owner-belt-replace, shared-belt\nOwn tools: ${ownToolTokens(false)} tokens`,
    );
    assert.equal(
      ok(
        await send(reopened, "run_tool", {
          name: "replacement/summarize",
          arguments: { text: "after" },
        }),
      ),
      "replacement/summarize",
    );
    assert.equal(
      ok(await send(reopened, "read_skill", { name: "new-guide" })),
      "Instructions for new-guide.",
    );
    notLoaded(
      await send(reopened, "read_skill", { name: "old-guide" }),
      "old-guide",
    );
    assert.equal(
      ok(
        await send(reopened, "run_tool", {
          name: "shared/format_text",
          arguments: { text: "still-shared" },
        }),
      ),
      "shared/format_text",
    );
    assert.deepEqual(await listed(reopened), expectedTools);
    assert.deepEqual(
      synthetic.calls.filter(([kind]) => kind === "load"),
      [
        ["load", "owner-belt-replace"],
        ["load", "shared-belt"],
        ["load", "owner-belt-replace"],
        ["load", "owner-belt-replace"],
      ],
    );
  });
}
