import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";

const firstStoredAt = "2026-04-05T06:07:08.000Z";
const replacementStoredAt = "2026-09-10T11:12:13.000Z";
const beltName = "mixed-check";

const originalText = [
  "format_version: 1",
  `name: ${beltName}`,
  "version: 1.2.0",
  "description: Synthetic original mixed belt.",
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
  "  - kind: tool",
  "    server: beta",
  "    package: npm:@example-org/beta-tools@2.0.0",
  "    tools:",
  "      - name: check_links",
  `        fingerprint: sha256:${"c".repeat(64)}`,
  "",
].join("\n");

const replacementText = [
  "format_version: 1",
  `name: ${beltName}`,
  "version: 2.0.0",
  "description: Synthetic replacement mixed belt.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - check a synthetic site",
  "category: testing-and-quality",
  "items:",
  "  - kind: skill",
  "    name: site-check",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/site-check",
  `    commit: ${"d".repeat(40)}`,
  "  - kind: tool",
  "    server: beta",
  "    package: npm:@example-org/beta-tools@2.0.0",
  "    tools:",
  "      - name: check_links",
  `        fingerprint: sha256:${"e".repeat(64)}`,
  "  - kind: tool",
  "    server: gamma",
  "    package: npm:@example-org/gamma-tools@3.0.0",
  "    tools:",
  "      - name: new_item",
  `        fingerprint: sha256:${"f".repeat(64)}`,
  "",
].join("\n");

const readForLibrary = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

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
  const unloaded = [];
  return {
    unloaded,
    value: {
      async search() {
        return "synthetic search result";
      },
      async load(name) {
        const entry = await library.get(storedId);
        if (!entry || entry.name !== name) {
          return { status: "refused", message: `${name} is not in library` };
        }
        const parsed = readForLibrary(entry.text, entry.origin);
        if (!parsed.ok) {
          return { status: "refused", message: `${name} is unreadable` };
        }
        return { status: "loaded", items: beltItemsToLoadedItems(parsed.belt) };
      },
      async unload(items) {
        unloaded.push(items);
      },
      async runTool(server, name) {
        return { content: [{ type: "text", text: `ran ${server}/${name}` }] };
      },
      async readSkill(name) {
        return `synthetic skill ${name}`;
      },
      async status(state) {
        return `Loaded: ${Object.keys(state.loads).join(", ") || "nothing"}`;
      },
    },
  };
}

async function callJson(server, name, args = {}) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  const result = response.result;
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  return JSON.parse(result.content[0].text);
}

async function makeTempDir(t, prefix) {
  const raw = await mkdtemp(join(tmpdir(), prefix));
  const resolved = await realpath(raw);
  t.after(() => rm(resolved, { recursive: true, force: true }));
  return resolved;
}

const loadedItemNames = (items) =>
  items.map((item) =>
    item.kind === "tool"
      ? `tool:${item.name.startsWith(`${item.server}/`) ? item.name : `${item.server}/${item.name}`}`
      : `skill:${item.name}`,
  );

test("selective removal keeps original siblings while an independent handle replaces the saved belt", async (t) => {
  const libraryRoot = await makeTempDir(t, "sibling-version-lib-");
  const sessionRoot = await makeTempDir(t, "sibling-version-session-");
  const library = openBeltLibrary({
    root: libraryRoot,
    read: readForLibrary,
    now: () => new Date(firstStoredAt),
  });
  const saved = await library.put(originalText, "saved");
  assert.equal(saved.status, "stored");
  assert.equal(saved.entry.origin, "saved");
  assert.equal(saved.entry.version, "1.2.0");

  const backend = makeLibraryBackend(library, saved.entry.id);
  const server = await createServer({
    backend: backend.value,
    root: sessionRoot,
    sessionId: "session-one",
  });
  const loaded = await callJson(server, "load", { name: beltName });
  assert.equal(loaded.status, "loaded");
  assert.deepEqual(loadedItemNames(loaded.items), [
    "skill:site-check",
    "tool:alpha/lookup",
    "tool:beta/check_links",
  ]);

  const independentLibrary = openBeltLibrary({
    root: libraryRoot,
    read: readForLibrary,
    now: () => new Date(replacementStoredAt),
  });
  const replacement = await independentLibrary.put(replacementText, "saved", {
    replace: true,
  });
  assert.equal(replacement.status, "stored");
  assert.equal(replacement.entry.id, saved.entry.id);
  assert.equal(replacement.entry.origin, "saved");
  assert.equal(replacement.entry.version, "2.0.0");
  assert.equal(replacement.entry.text, replacementText);

  const unloaded = await callJson(server, "unload", { name: "alpha/lookup" });
  assert.equal(unloaded.unloaded, "alpha/lookup");
  assert.deepEqual(unloaded.stillLoaded, ["beta/check_links", "site-check"]);
  assert.equal(backend.unloaded.length, 1);
  assert.deepEqual(
    backend.unloaded[0].map((item) => `${item.server}/${item.name}`),
    ["alpha/lookup"],
  );

  const session = await openSession(sessionRoot, "session-one");
  assert.deepEqual(loadedItemNames(session.state.loads[beltName]), [
    "skill:site-check",
    "tool:beta/check_links",
  ]);
  assert.equal(
    session.state.loads[beltName].some(
      (item) => item.kind === "tool" && item.server === "gamma",
    ),
    false,
  );

  const reopenedLibrary = openBeltLibrary({
    root: libraryRoot,
    read: readForLibrary,
    now: () => new Date("2027-01-01T00:00:00.000Z"),
  });
  const reopenedEntry = await reopenedLibrary.get(saved.entry.id);
  assert.deepEqual(reopenedEntry, replacement.entry);
  assert.equal(reopenedEntry.text, replacementText);
  assert.equal(reopenedEntry.origin, "saved");
  assert.equal(reopenedEntry.version, "2.0.0");
  assert.equal(reopenedEntry.storedAt, replacementStoredAt);

  const nextBackend = makeLibraryBackend(reopenedLibrary, saved.entry.id);
  const nextServer = await createServer({
    backend: nextBackend.value,
    root: sessionRoot,
    sessionId: "session-two",
  });
  const nextLoad = await callJson(nextServer, "load", { name: beltName });
  assert.equal(nextLoad.status, "loaded");
  assert.deepEqual(loadedItemNames(nextLoad.items), [
    "skill:site-check",
    "tool:beta/check_links",
    "tool:gamma/new_item",
  ]);
});
