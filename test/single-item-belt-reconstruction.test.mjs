import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import { itemKey } from "../packages/server/src/unload-plan.ts";

const storedAt = "2026-05-01T10:00:00.000Z";
const laterAt = "2026-06-01T10:00:00.000Z";
const beltName = "mixed-reconstruct";

const syntheticBeltText = [
  "format_version: 1",
  `name: ${beltName}`,
  "version: 1.0.0",
  "description: Synthetic mixed belt for step-by-step single-item teardown and reconstruction checks.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - reconstruct a mixed belt after single-item removals",
  "category: testing-and-quality",
  "items:",
  "  - kind: skill",
  "    name: site-check",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/site-check",
  `    commit: ${"a".repeat(40)}`,
  "  - kind: skill",
  "    name: style-guide",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/style-guide",
  `    commit: ${"b".repeat(40)}`,
  "  - kind: tool",
  "    server: alpha",
  "    package: npm:@example-org/alpha-tools@1.0.0",
  "    tools:",
  "      - name: check_links",
  `        fingerprint: sha256:${"c".repeat(64)}`,
  "      - name: lookup",
  `        fingerprint: sha256:${"d".repeat(64)}`,
  "      - name: status",
  `        fingerprint: sha256:${"e".repeat(64)}`,
  "",
].join("\n");

const allMembers = [
  { kind: "tool", server: "alpha", name: "check_links" },
  { kind: "skill", name: "site-check" },
  { kind: "tool", server: "alpha", name: "lookup" },
  { kind: "skill", name: "style-guide" },
  { kind: "tool", server: "alpha", name: "status" },
];

const forwardOrder = allMembers.map((item) => itemKey(item));
const reverseOrder = [...forwardOrder].reverse();

const readForLibrary = (text, origin) =>
  readBelt(text, origin === "imported" ? "portable" : "local");

function displayName(item) {
  return item.kind === "tool" ? `${item.server}/${item.name}` : item.name;
}

function normalizeKeys(items) {
  return items.map((item) => itemKey(item)).sort();
}

function normalizeResponseItems(items) {
  return items
    .map((item) =>
      item.kind === "tool" ? `tool:${item.name}` : `skill:${item.name}`,
    )
    .sort();
}

function beltItemsToLoadedItems(belt) {
  const items = [];
  for (const item of belt.items) {
    if (item.kind === "skill") {
      items.push({
        kind: "skill",
        name: item.name,
        shown: `skill ${item.name}: Synthetic inert skill instructions`,
      });
    } else {
      for (const tool of item.tools) {
        items.push({
          kind: "tool",
          server: item.server,
          name: tool.name,
          shown: `tool ${item.server}/${tool.name}: Synthetic inert tool description`,
        });
      }
    }
  }
  return items;
}

async function makeTempDir(t, prefix) {
  const raw = await mkdtemp(join(tmpdir(), prefix));
  const resolved = await realpath(raw);
  t.after(() => rm(resolved, { recursive: true, force: true }));
  return resolved;
}

function makeInertBackend(library, storedId) {
  const calls = [];
  const unloaded = [];
  return {
    calls,
    unloaded,
    value: {
      async search(args) {
        calls.push(["search", args]);
        return "synthetic search result";
      },
      async load(name) {
        calls.push(["load", name]);
        const entry = await library.get(storedId);
        if (!entry || entry.name !== name) {
          return { status: "refused", message: `${name} is not in library` };
        }
        const parsed = readForLibrary(entry.text, entry.origin);
        if (!parsed.ok) {
          return { status: "refused", message: `${name} is unreadable` };
        }
        return {
          status: "loaded",
          items: beltItemsToLoadedItems(parsed.belt),
        };
      },
      async unload(items) {
        unloaded.push(items.map((item) => itemKey(item)));
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, args]);
        return {
          content: [{ type: "text", text: `inert ${server}/${name}` }],
        };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return `inert skill ${name}`;
      },
      async status(state) {
        const active = Object.values(state.loads)
          .flat()
          .map((item) => itemKey(item))
          .sort();
        return `Loaded: ${active.join(", ") || "none"}`;
      },
    },
  };
}

async function callTool(server, name, args = {}) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  return response.result;
}

async function callText(server, name, args = {}) {
  const result = await callTool(server, name, args);
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  return result.content[0].text;
}

async function callJson(server, name, args = {}) {
  return JSON.parse(await callText(server, name, args));
}

async function setupLibrary(t) {
  const libraryRoot = await makeTempDir(t, "belt-reconstruct-lib-");
  const sessionRoot = await makeTempDir(t, "belt-reconstruct-sessions-");

  const library = openBeltLibrary({
    root: libraryRoot,
    read: readForLibrary,
    now: () => new Date(storedAt),
  });
  const stored = await library.put(syntheticBeltText, "saved");
  assert.equal(stored.status, "stored");

  const beltFilePath = join(libraryRoot, `${stored.entry.id}.json`);
  const originalBytes = await readFile(beltFilePath);
  const originalFiles = await readdir(libraryRoot);

  return {
    libraryRoot,
    sessionRoot,
    library,
    stored,
    beltFilePath,
    originalBytes,
    originalFiles,
  };
}

async function assertLibraryFileUnchanged(fixture) {
  const currentBytes = await readFile(fixture.beltFilePath);
  assert.deepEqual(currentBytes, fixture.originalBytes);
  assert.deepEqual(await readdir(fixture.libraryRoot), fixture.originalFiles);
}

async function assertAddressability(server, backend, surviving, removed) {
  const callsBefore = backend.calls.length;

  for (const item of removed) {
    if (item.kind === "tool") {
      const target = displayName(item);
      const res = await callTool(server, "run_tool", {
        name: target,
        arguments: { check: "removed" },
      });
      assert.equal(res.isError, true, `${target} should be unavailable`);
      assert.match(res.content[0].text, /not loaded/i);
    } else {
      const res = await callTool(server, "read_skill", { name: item.name });
      assert.equal(res.isError, true, `${item.name} should be unavailable`);
      assert.match(res.content[0].text, /not loaded/i);
    }
    const unloadRes = await callTool(server, "unload", { name: itemKey(item) });
    assert.equal(
      unloadRes.isError,
      true,
      `${itemKey(item)} should not unload twice`,
    );
    assert.match(unloadRes.content[0].text, /not loaded/i);
  }

  // Refused calls for removed targets must not reach the inert backend.
  assert.equal(backend.calls.length, callsBefore);

  const expectedCalls = [];
  for (const item of surviving) {
    if (item.kind === "tool") {
      const target = displayName(item);
      const text = await callText(server, "run_tool", {
        name: target,
        arguments: { check: "surviving" },
      });
      assert.equal(text, `inert ${target}`);
      expectedCalls.push([
        "runTool",
        item.server,
        item.name,
        { check: "surviving" },
      ]);
    } else {
      const text = await callText(server, "read_skill", { name: item.name });
      assert.equal(text, `inert skill ${item.name}`);
      expectedCalls.push(["readSkill", item.name, undefined]);
    }
  }

  assert.deepEqual(backend.calls.slice(callsBefore), expectedCalls);
}

async function runTeardownAndRestore(fixture, sessionId, removalOrder) {
  const memberByKey = new Map(allMembers.map((item) => [itemKey(item), item]));
  const backend = makeInertBackend(fixture.library, fixture.stored.entry.id);
  const server = await createServer({
    backend: backend.value,
    root: fixture.sessionRoot,
    sessionId,
  });

  const initialLoad = await callJson(server, "load", { name: beltName });
  assert.equal(initialLoad.status, "loaded");
  const initialMembership = normalizeResponseItems(initialLoad.items);
  const expectedMembership = normalizeKeys(allMembers);
  assert.deepEqual(initialMembership, expectedMembership);

  const remainingKeys = new Set(expectedMembership);
  const removedKeys = [];

  for (let i = 0; i < removalOrder.length; i += 1) {
    const key = removalOrder[i];
    const unloadedBefore = backend.unloaded.length;

    const result = await callJson(server, "unload", { name: key });
    assert.equal(result.unloaded, key);
    assert.deepEqual(result.sharedKept, []);
    assert.deepEqual(backend.unloaded.slice(unloadedBefore), [[key]]);

    remainingKeys.delete(key);
    removedKeys.push(key);

    const surviving = [...remainingKeys].sort().map((k) => memberByKey.get(k));
    const removed = removedKeys.map((k) => memberByKey.get(k));
    const expectedStillLoaded = surviving.map(displayName).sort();
    assert.deepEqual(result.stillLoaded, expectedStillLoaded);

    const persisted = await openSession(fixture.sessionRoot, sessionId);
    if (remainingKeys.size === 0) {
      assert.deepEqual(persisted.state.loads, {});
    } else {
      assert.deepEqual(
        normalizeKeys(persisted.state.loads[beltName] ?? []),
        [...remainingKeys].sort(),
      );
    }

    await assertAddressability(server, backend, surviving, removed);
    await assertLibraryFileUnchanged(fixture);
  }

  // Requesting the original belt restores the full saved membership.
  const restored = await callJson(server, "load", { name: beltName });
  assert.equal(restored.status, "loaded");
  const restoredMembership = normalizeResponseItems(restored.items);
  assert.deepEqual(restoredMembership, expectedMembership);

  const afterRestore = await openSession(fixture.sessionRoot, sessionId);
  assert.deepEqual(
    normalizeKeys(afterRestore.state.loads[beltName] ?? []),
    expectedMembership,
  );

  await assertAddressability(server, backend, allMembers, []);
  await assertLibraryFileUnchanged(fixture);

  return {
    initialMembership,
    restoredMembership,
    bytesAfter: await readFile(fixture.beltFilePath),
  };
}

test("tearing down a mixed belt one item at a time and restoring matches across forward, reverse, and empty-session reloads", async (t) => {
  const fixture = await setupLibrary(t);
  const expectedMembership = normalizeKeys(allMembers);

  let forwardResult;
  let reverseResult;
  let emptyReloadMembership;

  await t.test(
    "forward order removes same-server tools around an intervening skill removal, then restores",
    async () => {
      forwardResult = await runTeardownAndRestore(
        fixture,
        "reconstruct-forward",
        forwardOrder,
      );
      assert.deepEqual(forwardResult.restoredMembership, expectedMembership);
    },
  );

  await t.test(
    "reverse order removes the same items in opposite order, then restores",
    async () => {
      reverseResult = await runTeardownAndRestore(
        fixture,
        "reconstruct-reverse",
        reverseOrder,
      );
      assert.deepEqual(reverseResult.restoredMembership, expectedMembership);
    },
  );

  await t.test(
    "an empty session reloads the full belt from the unchanged library document",
    async () => {
      const reopenedLibrary = openBeltLibrary({
        root: fixture.libraryRoot,
        read: readForLibrary,
        now: () => new Date(laterAt),
      });
      const listing = await reopenedLibrary.list();
      assert.deepEqual(listing.unreadable, []);
      assert.equal(listing.entries.length, 1);
      assert.deepEqual(
        await reopenedLibrary.get(fixture.stored.entry.id),
        fixture.stored.entry,
      );

      const emptySession = await openSession(
        fixture.sessionRoot,
        "reconstruct-empty",
      );
      assert.deepEqual(emptySession.state.loads, {});

      const freshBackend = makeInertBackend(
        reopenedLibrary,
        fixture.stored.entry.id,
      );
      const freshServer = await createServer({
        backend: freshBackend.value,
        root: fixture.sessionRoot,
        sessionId: "reconstruct-empty",
      });

      const reloaded = await callJson(freshServer, "load", { name: beltName });
      assert.equal(reloaded.status, "loaded");
      emptyReloadMembership = normalizeResponseItems(reloaded.items);
      assert.deepEqual(emptyReloadMembership, expectedMembership);

      const persisted = await openSession(
        fixture.sessionRoot,
        "reconstruct-empty",
      );
      assert.deepEqual(
        normalizeKeys(persisted.state.loads[beltName] ?? []),
        expectedMembership,
      );

      await assertAddressability(freshServer, freshBackend, allMembers, []);
      await assertLibraryFileUnchanged(fixture);
    },
  );

  assert.deepEqual(
    forwardResult.restoredMembership,
    reverseResult.restoredMembership,
  );
  assert.deepEqual(forwardResult.restoredMembership, emptyReloadMembership);
  assert.deepEqual(forwardResult.bytesAfter, fixture.originalBytes);
  assert.deepEqual(reverseResult.bytesAfter, fixture.originalBytes);
  await assertLibraryFileUnchanged(fixture);
});
