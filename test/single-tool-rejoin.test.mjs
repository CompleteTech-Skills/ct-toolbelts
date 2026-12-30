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
const beltName = "mixed-rejoin";
const singleToolLoadName = "alpha/lookup";

const syntheticBeltText = [
  "format_version: 1",
  `name: ${beltName}`,
  "version: 1.0.0",
  "description: Synthetic mixed belt for single qualified tool rejoin checks.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - check a synthetic fixture",
  "category: testing-and-quality",
  "items:",
  "  - kind: skill",
  "    name: site-check",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/site-check",
  `    commit: ${"a".repeat(40)}`,
  "  - kind: tool",
  "    server: alpha",
  "    package: npm:@example-org/alpha-tools@1.0.0",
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
  "      - name: summarize",
  `        fingerprint: sha256:${"e".repeat(64)}`,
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

function makeStubBackend(library, storedId) {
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
        if (name === singleToolLoadName) {
          return {
            status: "loaded",
            items: [
              {
                kind: "tool",
                server: "alpha",
                name: "lookup",
                shown: "tool alpha/lookup: Synthetic independent tool load",
              },
            ],
          };
        }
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

const itemLabel = (item) =>
  item.kind === "tool"
    ? `tool:${item.server}/${item.name}`
    : `skill:${item.name}`;

test("removing one qualified tool, loading it independently, and unloading the belt preserves only the independent load across reopen", async (t) => {
  const libraryRoot = await makeTempDir(t, "single-rejoin-lib-");
  const sessionRoot = await makeTempDir(t, "single-rejoin-session-");

  const library = openBeltLibrary({
    root: libraryRoot,
    read: readForLibrary,
    now: () => new Date(storedAt),
  });
  const stored = await library.put(syntheticBeltText, "saved");
  assert.equal(stored.status, "stored");
  assert.equal(stored.entry.text, syntheticBeltText);

  const beltFilePath = join(libraryRoot, `${stored.entry.id}.json`);
  const rawBeltFileBefore = await readFile(beltFilePath, "utf8");

  const firstBackend = makeStubBackend(library, stored.entry.id);
  const firstServer = await createServer({
    backend: firstBackend.value,
    root: sessionRoot,
    sessionId: "rejoin-session",
  });

  // Load the mixed fixture belt containing a skill and two servers sharing "lookup".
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
      "tool:beta/summarize",
    ],
  );

  // Ambiguous short-name calls must be refused without backend side effects.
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

  // Remove only alpha/lookup through the normal server handler.
  const removed = await callJson(firstServer, "unload", {
    name: "alpha/lookup",
  });
  assert.equal(removed.unloaded, "alpha/lookup");
  assert.deepEqual(removed.sharedKept, []);
  assert.deepEqual(removed.stillLoaded, [
    "alpha/check_links",
    "beta/lookup",
    "beta/summarize",
    "site-check",
  ]);
  assert.equal(firstBackend.unloaded.length, 1);
  assert.deepEqual(firstBackend.unloaded[0].map(itemLabel), [
    "tool:alpha/lookup",
  ]);

  // Qualified call to the removed tool is refused with no backend call.
  const refusedAfterRemove = await callTool(firstServer, "run_tool", {
    name: "alpha/lookup",
    arguments: {},
  });
  assert.equal(refusedAfterRemove.isError, true);
  assert.match(refusedAfterRemove.content[0].text, /not loaded/i);
  assert.deepEqual(
    firstBackend.calls.filter(([kind]) => kind === "runTool"),
    [],
  );

  // Surviving sibling tools, same-named beta/lookup, short "lookup", and skill still work.
  assert.equal(
    await callText(firstServer, "run_tool", {
      name: "alpha/check_links",
      arguments: { target: "index" },
    }),
    "ran alpha/check_links",
  );
  assert.equal(
    await callText(firstServer, "run_tool", {
      name: "beta/lookup",
      arguments: { key: "one" },
    }),
    "ran beta/lookup",
  );
  assert.equal(
    await callText(firstServer, "run_tool", {
      name: "lookup",
      arguments: { key: "two" },
    }),
    "ran beta/lookup",
  );
  assert.equal(
    await callText(firstServer, "run_tool", {
      name: "beta/summarize",
      arguments: { text: "ok" },
    }),
    "ran beta/summarize",
  );
  assert.equal(
    await callText(firstServer, "read_skill", {
      name: "site-check",
    }),
    "synthetic skill site-check",
  );

  // Load alpha/lookup independently through the stub.
  const rejoined = await callJson(firstServer, "load", {
    name: singleToolLoadName,
  });
  assert.equal(rejoined.status, "loaded");
  assert.deepEqual(
    rejoined.items.map((item) => item.name),
    ["alpha/lookup"],
  );

  // Both alpha/lookup and beta/lookup work, and unqualified "lookup" is ambiguous again.
  const ambiguousAgain = await callTool(firstServer, "run_tool", {
    name: "lookup",
    arguments: {},
  });
  assert.equal(ambiguousAgain.isError, true);
  assert.match(ambiguousAgain.content[0].text, /ambiguous/i);

  assert.equal(
    await callText(firstServer, "run_tool", {
      name: "alpha/lookup",
      arguments: { key: "rejoined" },
    }),
    "ran alpha/lookup",
  );
  assert.equal(
    await callText(firstServer, "run_tool", {
      name: "beta/lookup",
      arguments: { key: "still-beta" },
    }),
    "ran beta/lookup",
  );

  // Unload the original belt; only the belt's surviving items leave.
  const beltUnloaded = await callJson(firstServer, "unload", {
    name: beltName,
  });
  assert.equal(beltUnloaded.unloaded, beltName);
  assert.deepEqual(beltUnloaded.sharedKept, []);
  assert.deepEqual(beltUnloaded.stillLoaded, ["alpha/lookup"]);
  assert.equal(firstBackend.unloaded.length, 2);
  assert.deepEqual(firstBackend.unloaded[1].map(itemLabel), [
    "skill:site-check",
    "tool:alpha/check_links",
    "tool:beta/lookup",
    "tool:beta/summarize",
  ]);

  // Reopen the session with a fresh server instance.
  const reopenedBackend = makeStubBackend(library, stored.entry.id);
  const reopenedServer = await createServer({
    backend: reopenedBackend.value,
    root: sessionRoot,
    sessionId: "rejoin-session",
  });

  // Only the independent alpha/lookup load remains callable.
  for (const goneTool of [
    "alpha/check_links",
    "beta/lookup",
    "beta/summarize",
  ]) {
    const refused = await callTool(reopenedServer, "run_tool", {
      name: goneTool,
      arguments: {},
    });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /not loaded/i);
  }
  const refusedSkill = await callTool(reopenedServer, "read_skill", {
    name: "site-check",
  });
  assert.equal(refusedSkill.isError, true);
  assert.match(refusedSkill.content[0].text, /not loaded/i);
  assert.deepEqual(reopenedBackend.calls, []);

  assert.equal(
    await callText(reopenedServer, "run_tool", {
      name: "alpha/lookup",
      arguments: { key: "after-reopen" },
    }),
    "ran alpha/lookup",
  );
  // With beta/lookup unloaded, short "lookup" now uniquely resolves to alpha/lookup.
  assert.equal(
    await callText(reopenedServer, "run_tool", {
      name: "lookup",
      arguments: { key: "short-after-reopen" },
    }),
    "ran alpha/lookup",
  );
  assert.deepEqual(reopenedBackend.calls, [
    ["runTool", "alpha", "lookup", { key: "after-reopen" }],
    ["runTool", "alpha", "lookup", { key: "short-after-reopen" }],
  ]);

  // Confirm persisted session state holds only the independent load.
  const persisted = await openSession(sessionRoot, "rejoin-session");
  assert.deepEqual(Object.keys(persisted.state.loads), [singleToolLoadName]);
  assert.deepEqual(persisted.state.loads[singleToolLoadName].map(itemLabel), [
    "tool:alpha/lookup",
  ]);

  // Confirm the original library text and file on disk never changed.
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
  assert.equal(reopenedEntry.version, "1.0.0");
  assert.equal(reopenedEntry.origin, "saved");
  assert.equal(reopenedEntry.storedAt, storedAt);

  const rawBeltFileAfter = await readFile(beltFilePath, "utf8");
  assert.equal(rawBeltFileAfter, rawBeltFileBefore);
  assert.deepEqual(await readdir(libraryRoot), [`${stored.entry.id}.json`]);
});
