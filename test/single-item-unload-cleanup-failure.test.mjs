import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";

const beltText = `format_version: 1
name: site-review
version: 1.0.0
items:
  - kind: skill
    name: review-guide
    repo: github.com/example-org/skills
    path: skills/review-guide
    commit: ${"a".repeat(40)}
  - kind: tool
    server: site
    tools:
      - name: preview
        fingerprint: sha256:${"b".repeat(64)}
      - name: check_links
        fingerprint: sha256:${"c".repeat(64)}
`;

async function saveFixture(root) {
  const read = (text) => readBelt(text, "local");
  const library = openBeltLibrary({
    root,
    read,
    now: () => new Date("2026-12-30T00:00:00Z"),
  });
  const stored = await library.put(beltText, "saved");
  assert.equal(stored.status, "stored");
  const file = join(root, `${stored.entry.id}.json`);
  const original = await readFile(file);
  const entry = await library.get(stored.entry.id);
  const parsed = read(entry.text);
  assert.equal(parsed.ok, true);
  const [skill, group] = parsed.belt.items;
  return {
    name: entry.name,
    items: [
      { kind: "skill", name: skill.name, shown: "Review a site" },
      ...group.tools.map(({ name }) => ({
        kind: "tool",
        server: group.server,
        name,
        shown: `Site tool ${name}`,
      })),
    ],
    async checkSaved() {
      assert.deepEqual(await readFile(file), original);
    },
  };
}

async function request(server, name, args = {}) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  assert.equal(response.error, undefined);
  return response.result;
}

async function call(server, name, args) {
  const result = await request(server, name, args);
  const text = result.content[0].text;
  assert.equal(result.isError, undefined, text);
  return name === "load" || name === "unload" ? JSON.parse(text) : text;
}

async function checkStatus(server, expected) {
  const status = await call(server, "status");
  // The server appends its own tool cost after the backend's status line.
  assert.deepEqual(JSON.parse(status.split(/\r?\n/)[0]), expected);
}

test("a tool stays unloaded after cleanup fails and the same session reopens", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "single-cleanup-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const belt = await saveFixture(join(dir, "library"));
  const [guide, preview, links] = belt.items;
  const remaining = { [belt.name]: [guide, links] };
  const root = join(dir, "sessions");
  const sessionId = "site-check";
  const state = async () => (await openSession(root, sessionId)).state;
  const cleanupStarted = Promise.withResolvers();
  const finishCleanup = Promise.withResolvers();
  const cleanups = [];
  const calls = [];

  function openServer() {
    return createServer({
      root,
      sessionId,
      backend: {
        async load(name) {
          assert.equal(name, belt.name);
          return { status: "loaded", items: structuredClone(belt.items) };
        },
        async unload(items) {
          cleanups.push(structuredClone(items));
          if (
            items.some(
              (item) => item.server === "site" && item.name === "preview",
            )
          ) {
            cleanupStarted.resolve();
            await finishCleanup.promise;
            throw new Error("could not release site/preview");
          }
        },
        async status({ loads }) {
          return JSON.stringify(loads);
        },
        async runTool(server, name, args) {
          calls.push([server, name, args]);
          return { content: [{ type: "text", text: `Ran ${server}/${name}` }] };
        },
        async readSkill(name) {
          calls.push([name]);
          return "Check the links on each page.";
        },
      },
    });
  }

  const first = await openServer();
  const loaded = await call(first, "load", { name: belt.name });
  assert.equal(loaded.status, "loaded");
  assert.deepEqual(
    loaded.items.map((item) => item.name),
    ["review-guide", "site/preview", "site/check_links"],
  );
  await checkStatus(first, { [belt.name]: belt.items });
  const target = { name: "site/preview", arguments: {} };
  assert.equal(await call(first, "run_tool", target), "Ran site/preview");

  // Observe the saved session while the in-memory cleanup is still pending.
  const pending = call(first, "unload", { name: target.name });
  await Promise.race([cleanupStarted.promise, pending]);
  const duringCleanup = await state().finally(finishCleanup.resolve);
  const single = await pending;
  assert.deepEqual(cleanups, [[preview]]);
  assert.deepEqual(duringCleanup.loads, remaining);
  assert.equal(single.unloaded, target.name);
  assert.match(single.message, /Unloaded site\/preview\./);
  assert.match(
    single.message,
    /Cleanup failed: could not release site\/preview/,
  );
  assert.deepEqual(single.loads, remaining);
  assert.deepEqual(single.stillLoaded, ["review-guide", "site/check_links"]);
  assert.deepEqual(
    single.staysInContext.map((item) => item.name),
    [target.name],
  );
  await checkStatus(first, remaining);
  await belt.checkSaved();

  const reopened = await openServer();
  await checkStatus(reopened, remaining);
  const denied = await request(reopened, "run_tool", target);
  assert.equal(denied.isError, true);
  assert.equal(denied.content[0].text, "site/preview is not loaded");
  assert.deepEqual(calls, [["site", "preview", {}]]);
  assert.deepEqual(await state(), duringCleanup);

  assert.equal(
    await call(reopened, "run_tool", {
      name: "site/check_links",
      arguments: { page: "home" },
    }),
    "Ran site/check_links",
  );
  assert.equal(
    await call(reopened, "read_skill", { name: "review-guide" }),
    "Check the links on each page.",
  );
  assert.deepEqual(calls, [
    ["site", "preview", {}],
    ["site", "check_links", { page: "home" }],
    ["review-guide"],
  ]);
  assert.deepEqual(cleanups, [[preview]]);

  const whole = await call(reopened, "unload", { name: belt.name });
  assert.equal(whole.unloaded, belt.name);
  assert.doesNotMatch(whole.message, /Cleanup failed/);
  assert.deepEqual(whole.loads, {});
  assert.deepEqual(whole.stillLoaded, []);
  assert.deepEqual(cleanups, [[preview], [guide, links]]);
  await checkStatus(reopened, {});
  await belt.checkSaved();
});
