import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";

const storedAt = "2026-04-05T06:07:08.000Z";
const laterAt = "2026-09-10T11:12:13.000Z";
const beltName = "mixed-check";

const syntheticBeltText = [
  "format_version: 1",
  `name: ${beltName}`,
  "version: 1.2.0",
  "description: Synthetic mixed belt for single-item unload persistence checks.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - check a synthetic site",
  "category: testing-and-quality",
  "items:",
  "  - kind: skill",
  "    name: site-check",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/site-check",
  `    commit: ${"a".repeat(40)}`,
  "  - kind: tool",
  "    server: alpha",
  "    package: npm:@example-org/alpha-tools@1.2.3",
  "    tools:",
  "      - name: lookup",
  `        fingerprint: sha256:${"b".repeat(64)}`,
  "      - name: check_links",
  `        fingerprint: sha256:${"c".repeat(64)}`,
  "  - kind: tool",
  "    server: beta",
  "    package: npm:@example-org/beta-tools@2.0.0",
  "    tools:",
  "      - name: lookup",
  `        fingerprint: sha256:${"d".repeat(64)}`,
  "",
].join("\n");

const readForLibrary = (text, origin) =>
  readBelt(text, origin === "imported" ? "portable" : "local");

function beltItemsToLoadedItems(belt) {
  const items = [];
  for (const item of belt.items) {
    if (item.kind === "skill") {
      items.push({
        kind: "skill",
        name: item.name,
        shown: `skill ${item.name}: Synthetic instructions`,
      });
    } else {
      for (const tool of item.tools) {
        items.push({
          kind: "tool",
          server: item.server,
          name: tool.name,
          shown: `tool ${item.server}/${tool.name}: Synthetic tool`,
        });
      }
    }
  }
  return items;
}

function makeLibraryBackend(library, storedId) {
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
        unloaded.push(items);
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, args]);
        return {
          content: [{ type: "text", text: `ran ${server}/${name}` }],
        };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return `synthetic skill ${name}`;
      },
      async status(state) {
        const names = Object.keys(state.loads);
        return `Loaded: ${names.join(", ") || "nothing"}`;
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

async function makeTempDir(t, prefix) {
  const raw = await mkdtemp(join(tmpdir(), prefix));
  const resolved = await realpath(raw);
  t.after(() => rm(resolved, { recursive: true, force: true }));
  return resolved;
}

test("unloading one qualified tool from a saved mixed belt persists only in the session and leaves the library record unchanged", async (t) => {
  const libraryRoot = await makeTempDir(t, "single-unload-lib-");
  const sessionRoot = await makeTempDir(t, "single-unload-session-");

  const library = openBeltLibrary({
    root: libraryRoot,
    read: readForLibrary,
    now: () => new Date(storedAt),
  });
  const stored = await library.put(syntheticBeltText, "saved");
  assert.equal(stored.status, "stored");
  assert.equal(stored.entry.origin, "saved");
  assert.equal(stored.entry.version, "1.2.0");
  assert.equal(stored.entry.storedAt, storedAt);
  assert.equal(stored.entry.text, syntheticBeltText);

  const beltFilePath = join(libraryRoot, `${stored.entry.id}.json`);
  const rawBeltFileBefore = await readFile(beltFilePath, "utf8");

  const firstBackend = makeLibraryBackend(library, stored.entry.id);
  const firstServer = await createServer({
    backend: firstBackend.value,
    root: sessionRoot,
    sessionId: "session-one",
  });

  const loaded = await callJson(firstServer, "load", { name: beltName });
  assert.equal(loaded.status, "loaded");
  assert.deepEqual(
    loaded.items.map((item) =>
      item.kind === "tool" ? `tool:${item.name}` : `skill:${item.name}`,
    ),
    [
      "skill:site-check",
      "tool:alpha/lookup",
      "tool:alpha/check_links",
      "tool:beta/lookup",
    ],
  );

  // Ambiguous unqualified tool run and unload must be refused without side effects.
  const ambiguousRun = await callTool(firstServer, "run_tool", {
    name: "lookup",
    arguments: {},
  });
  assert.equal(ambiguousRun.isError, true);
  assert.match(ambiguousRun.content[0].text, /ambiguous/i);

  const ambiguousUnload = await callTool(firstServer, "unload", {
    name: "lookup",
  });
  assert.equal(ambiguousUnload.isError, true);
  assert.match(ambiguousUnload.content[0].text, /ambiguous/i);
  assert.equal(firstBackend.unloaded.length, 0);
  assert.deepEqual(
    firstBackend.calls.filter(([kind]) => kind === "runTool"),
    [],
  );

  // Unload only the qualified alpha/lookup tool.
  const unloaded = await callJson(firstServer, "unload", {
    name: "alpha/lookup",
  });
  assert.equal(unloaded.unloaded, "alpha/lookup");
  assert.deepEqual(unloaded.sharedKept, []);
  assert.deepEqual(unloaded.stillLoaded, [
    "alpha/check_links",
    "beta/lookup",
    "site-check",
  ]);
  assert.equal(firstBackend.unloaded.length, 1);
  assert.deepEqual(
    firstBackend.unloaded[0].map((item) => `${item.server}/${item.name}`),
    ["alpha/lookup"],
  );

  // Reopen the same session with a fresh server instance.
  const reopenedBackend = makeLibraryBackend(library, stored.entry.id);
  const reopenedServer = await createServer({
    backend: reopenedBackend.value,
    root: sessionRoot,
    sessionId: "session-one",
  });

  const refusedUnloaded = await callTool(reopenedServer, "run_tool", {
    name: "alpha/lookup",
    arguments: {},
  });
  assert.equal(refusedUnloaded.isError, true);
  assert.match(refusedUnloaded.content[0].text, /not loaded/i);
  assert.deepEqual(reopenedBackend.calls, []);

  assert.equal(
    await callText(reopenedServer, "run_tool", {
      name: "alpha/check_links",
      arguments: { url: "https://example.invalid" },
    }),
    "ran alpha/check_links",
  );
  assert.equal(
    await callText(reopenedServer, "run_tool", {
      name: "beta/lookup",
      arguments: { key: "k" },
    }),
    "ran beta/lookup",
  );
  // With alpha/lookup removed, unqualified "lookup" uniquely resolves to beta/lookup.
  assert.equal(
    await callText(reopenedServer, "run_tool", {
      name: "lookup",
      arguments: { key: "k2" },
    }),
    "ran beta/lookup",
  );
  assert.equal(
    await callText(reopenedServer, "read_skill", {
      name: "site-check",
    }),
    "synthetic skill site-check",
  );
  assert.deepEqual(reopenedBackend.calls, [
    ["runTool", "alpha", "check_links", { url: "https://example.invalid" }],
    ["runTool", "beta", "lookup", { key: "k" }],
    ["runTool", "beta", "lookup", { key: "k2" }],
    ["readSkill", "site-check", undefined],
  ]);

  const persistedSession = await openSession(sessionRoot, "session-one");
  assert.deepEqual(
    persistedSession.state.loads[beltName].map((item) =>
      item.kind === "tool"
        ? `tool:${item.server}/${item.name}`
        : `skill:${item.name}`,
    ),
    ["skill:site-check", "tool:alpha/check_links", "tool:beta/lookup"],
  );

  // Reopen the library independently with a different clock and verify the full record is unchanged.
  const reopenedLibrary = openBeltLibrary({
    root: libraryRoot,
    read: readForLibrary,
    now: () => new Date(laterAt),
  });
  const listing = await reopenedLibrary.list();
  assert.deepEqual(listing.unreadable, []);
  assert.equal(listing.entries.length, 1);

  const reopenedEntry = await reopenedLibrary.get(stored.entry.id);
  assert.deepEqual(reopenedEntry, stored.entry);
  assert.equal(reopenedEntry.text, syntheticBeltText);
  assert.equal(reopenedEntry.version, "1.2.0");
  assert.equal(reopenedEntry.origin, "saved");
  assert.equal(reopenedEntry.storedAt, storedAt);

  const rawBeltFileAfter = await readFile(beltFilePath, "utf8");
  assert.equal(rawBeltFileAfter, rawBeltFileBefore);
  assert.deepEqual(await readdir(libraryRoot), [`${stored.entry.id}.json`]);

  // A fresh session loading that saved belt recovers every member.
  const freshBackend = makeLibraryBackend(reopenedLibrary, stored.entry.id);
  const freshServer = await createServer({
    backend: freshBackend.value,
    root: sessionRoot,
    sessionId: "session-two",
  });

  const recovered = await callJson(freshServer, "load", { name: beltName });
  assert.equal(recovered.status, "loaded");
  assert.deepEqual(
    recovered.items.map((item) =>
      item.kind === "tool" ? `tool:${item.name}` : `skill:${item.name}`,
    ),
    [
      "skill:site-check",
      "tool:alpha/lookup",
      "tool:alpha/check_links",
      "tool:beta/lookup",
    ],
  );
  assert.equal(
    await callText(freshServer, "run_tool", {
      name: "alpha/lookup",
      arguments: { key: "fresh" },
    }),
    "ran alpha/lookup",
  );
  assert.equal(
    await callText(freshServer, "run_tool", {
      name: "alpha/check_links",
      arguments: {},
    }),
    "ran alpha/check_links",
  );
  assert.equal(
    await callText(freshServer, "run_tool", {
      name: "beta/lookup",
      arguments: {},
    }),
    "ran beta/lookup",
  );
  assert.equal(
    await callText(freshServer, "read_skill", {
      name: "site-check",
    }),
    "synthetic skill site-check",
  );
  const freshAmbiguous = await callTool(freshServer, "run_tool", {
    name: "lookup",
    arguments: {},
  });
  assert.equal(freshAmbiguous.isError, true);
  assert.match(freshAmbiguous.content[0].text, /ambiguous/i);
});
