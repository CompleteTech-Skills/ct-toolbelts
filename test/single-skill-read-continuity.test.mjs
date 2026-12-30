import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";

const beltName = "synthetic-reading-belt";
const alpha = {
  kind: "skill",
  name: "alpha-notes",
  shown: "skill alpha-notes: Synthetic alpha instructions",
};
const beta = {
  kind: "skill",
  name: "beta-guide",
  shown: "skill beta-guide: Synthetic beta instructions",
};
const files = {
  "alpha-notes": {
    "references/alpha.md": "Synthetic alpha shipped file.",
  },
  "beta-guide": {
    "references/beta.md": "Synthetic beta shipped file.",
  },
};

function makeBackend() {
  const calls = [];
  return {
    calls,
    value: {
      async search() {
        return "synthetic results";
      },
      async load(name) {
        calls.push(["load", name]);
        if (name === beltName)
          return { status: "loaded", items: [alpha, beta] };
        if (name === alpha.name) return { status: "loaded", items: [alpha] };
        return { status: "refused", message: `${name} is unavailable` };
      },
      async unload(items) {
        calls.push(["unload", items.map((item) => item.name)]);
      },
      async runTool() {
        throw new Error("the synthetic belt has no tools");
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        if (file === undefined) return `Synthetic ${name} instructions.`;
        const result = files[name]?.[file];
        if (result === undefined)
          throw new Error(`${file} is not shipped with ${name}`);
        return result;
      },
      async status(state) {
        const loaded = Object.keys(state.loads).join(", ") || "nothing";
        const items = Object.values(state.loads)
          .flat()
          .map((item) => item.name);
        return `Loaded: ${loaded}\nSkills: ${items.join(", ") || "nothing"}`;
      },
    },
  };
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "single-skill-read-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function call(server, name, args = {}) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  return response.result;
}

async function callText(server, name, args = {}) {
  const result = await call(server, name, args);
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  return result.content[0].text;
}

async function callJson(server, name, args = {}) {
  return JSON.parse(await callText(server, name, args));
}

function makeServer(root, backend) {
  return createServer({
    backend: backend.value,
    root,
    sessionId: "same-session",
  });
}

test("unloading one skill preserves sibling reads across reopen and explicit reload", async (t) => {
  const root = await makeRoot(t);
  const firstBackend = makeBackend();
  const firstServer = await makeServer(root, firstBackend);

  const loaded = await callJson(firstServer, "load", { name: beltName });
  assert.equal(loaded.status, "loaded");
  assert.deepEqual(
    loaded.items.map((item) => item.name),
    [alpha.name, beta.name],
  );
  assert.match(
    await callText(firstServer, "status"),
    /Skills: alpha-notes, beta-guide/,
  );
  assert.equal(
    await callText(firstServer, "read_skill", { name: alpha.name }),
    `Synthetic ${alpha.name} instructions.`,
  );
  assert.equal(
    await callText(firstServer, "read_skill", {
      name: alpha.name,
      file: "references/alpha.md",
    }),
    "Synthetic alpha shipped file.",
  );
  assert.equal(
    await callText(firstServer, "read_skill", { name: beta.name }),
    `Synthetic ${beta.name} instructions.`,
  );
  assert.equal(
    await callText(firstServer, "read_skill", {
      name: beta.name,
      file: "references/beta.md",
    }),
    "Synthetic beta shipped file.",
  );

  const unloaded = await callJson(firstServer, "unload", {
    name: `skill:${alpha.name}`,
  });
  assert.deepEqual(unloaded.stillLoaded, [beta.name]);
  assert.deepEqual(unloaded.sharedKept, []);
  assert.match(await callText(firstServer, "status"), /Skills: beta-guide/);

  const reopenedBackend = makeBackend();
  const reopenedServer = await makeServer(root, reopenedBackend);
  assert.match(await callText(reopenedServer, "status"), /Skills: beta-guide/);
  const removedRead = await call(reopenedServer, "read_skill", {
    name: alpha.name,
  });
  assert.equal(removedRead.isError, true);
  assert.match(removedRead.content[0].text, /alpha-notes is not loaded/);
  assert.deepEqual(reopenedBackend.calls, []);
  assert.equal(
    await callText(reopenedServer, "read_skill", { name: beta.name }),
    `Synthetic ${beta.name} instructions.`,
  );
  assert.equal(
    await callText(reopenedServer, "read_skill", {
      name: beta.name,
      file: "references/beta.md",
    }),
    "Synthetic beta shipped file.",
  );
  assert.match(await callText(reopenedServer, "status"), /Skills: beta-guide/);

  const reloaded = await callJson(reopenedServer, "load", { name: alpha.name });
  assert.equal(reloaded.status, "loaded");
  assert.deepEqual(
    reloaded.items.map((item) => item.name),
    [alpha.name],
  );
  assert.match(
    await callText(reopenedServer, "status"),
    /Skills: beta-guide, alpha-notes/,
  );
  assert.equal(
    await callText(reopenedServer, "read_skill", { name: alpha.name }),
    `Synthetic ${alpha.name} instructions.`,
  );
  assert.equal(
    await callText(reopenedServer, "read_skill", {
      name: alpha.name,
      file: "references/alpha.md",
    }),
    "Synthetic alpha shipped file.",
  );
  assert.equal(
    await callText(reopenedServer, "read_skill", { name: beta.name }),
    `Synthetic ${beta.name} instructions.`,
  );
  assert.match(
    await callText(reopenedServer, "status"),
    /Skills: beta-guide, alpha-notes/,
  );

  const state = (await openSession(root, "same-session")).state;
  assert.deepEqual(
    Object.keys(state.loads).sort(),
    [alpha.name, beltName].sort(),
  );
  assert.equal(
    Object.values(state.loads)
      .flat()
      .filter((item) => item.name === beta.name).length,
    1,
  );
  assert.equal(
    Object.values(state.loads)
      .flat()
      .filter((item) => item.name === alpha.name).length,
    1,
  );
});
