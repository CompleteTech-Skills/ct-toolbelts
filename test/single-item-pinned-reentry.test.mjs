import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";

const storedAt = "2026-04-05T06:07:08.000Z";
const laterAt = "2026-09-10T11:12:13.000Z";
const beltName = "mixed-pinned";
const pinAgent = "codex";

const syntheticBeltText = [
  "format_version: 1",
  `name: ${beltName}`,
  "version: 1.4.0",
  "description: Synthetic mixed belt for pinned single-item unload reentry checks.",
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
  "  - kind: skill",
  "    name: style-guide",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/style-guide",
  `    commit: ${"b".repeat(40)}`,
  "  - kind: tool",
  "    server: alpha",
  "    package: npm:@example-org/alpha-tools@1.2.3",
  "    tools:",
  "      - name: lookup",
  `        fingerprint: sha256:${"c".repeat(64)}`,
  "      - name: check_links",
  `        fingerprint: sha256:${"d".repeat(64)}`,
  "  - kind: tool",
  "    server: beta",
  "    package: npm:@example-org/beta-tools@2.0.0",
  "    tools:",
  "      - name: lookup",
  `        fingerprint: sha256:${"e".repeat(64)}`,
  "",
].join("\n");

const allMemberKeys = [
  "skill:site-check",
  "skill:style-guide",
  "tool:alpha/lookup",
  "tool:alpha/check_links",
  "tool:beta/lookup",
];

const readForLibrary = (text, origin) =>
  readBelt(text, origin === "imported" ? "portable" : "local");

function itemIdentity(item) {
  return item.kind === "tool"
    ? `tool:${item.server}/${item.name}`
    : `skill:${item.name}`;
}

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

function makeFakeBackend(library, storedId) {
  const calls = [];
  const loadCauses = [];
  const unloaded = [];
  return {
    calls,
    loadCauses,
    unloaded,
    value: {
      async search(args) {
        calls.push(["search", args]);
        return "synthetic search result";
      },
      async load(name, options) {
        loadCauses.push([name, options?.cause ?? "user"]);
        calls.push(["load", name, options?.cause ?? "user"]);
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
        unloaded.push(items.map(itemIdentity));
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
        const active = Object.values(state.loads)
          .flat()
          .map(itemIdentity)
          .sort();
        return `Loaded: ${active.join(", ") || "none"}`;
      },
    },
  };
}

async function send(server, method, params) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method,
    ...(params === undefined ? {} : { params }),
  });
  return response.result;
}

async function callTool(server, name, args = {}) {
  return send(server, "tools/call", { name, arguments: args });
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

async function setupFixture(t) {
  const libraryRoot = await makeTempDir(t, "pin-reentry-lib-");
  const settingsRoot = await makeTempDir(t, "pin-reentry-settings-");
  const projectRoot = await makeTempDir(t, "pin-reentry-project-");
  const sessionRoot = await makeTempDir(t, "pin-reentry-sessions-");

  const library = openBeltLibrary({
    root: libraryRoot,
    read: readForLibrary,
    now: () => new Date(storedAt),
  });
  const stored = await library.put(syntheticBeltText, "saved");
  assert.equal(stored.status, "stored");

  const pinStore = openPinStore(nodePinFile(settingsRoot, projectRoot));
  const savedPins = await pinStore.pin({
    belt: beltName,
    project: projectRoot,
    madeIn: pinAgent,
    alsoIn: ["claude-code"],
  });
  assert.equal(savedPins.length, 2);

  const beltFilePath = join(libraryRoot, `${stored.entry.id}.json`);
  const pinFilePath = join(settingsRoot, "pins.json");

  return {
    libraryRoot,
    settingsRoot,
    projectRoot,
    sessionRoot,
    library,
    stored,
    pinStore,
    savedPins,
    beltFilePath,
    pinFilePath,
    rawBeltBefore: await readFile(beltFilePath, "utf8"),
    rawPinsBefore: await readFile(pinFilePath, "utf8"),
    libraryFilesBefore: await readdir(libraryRoot),
    settingsFilesBefore: await readdir(settingsRoot),
  };
}

async function assertRecordsUnchanged(fixture) {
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
  assert.equal(
    await readFile(fixture.beltFilePath, "utf8"),
    fixture.rawBeltBefore,
  );
  assert.deepEqual(
    await readdir(fixture.libraryRoot),
    fixture.libraryFilesBefore,
  );

  const reopenedPinStore = openPinStore(
    nodePinFile(fixture.settingsRoot, fixture.projectRoot),
  );
  assert.deepEqual(await reopenedPinStore.list(), fixture.savedPins);
  assert.equal(
    await readFile(fixture.pinFilePath, "utf8"),
    fixture.rawPinsBefore,
  );
  assert.deepEqual(
    await readdir(fixture.settingsRoot),
    fixture.settingsFilesBefore,
  );

  return { reopenedLibrary, reopenedPinStore };
}

test("removing a single item from an automatically loaded pinned belt stays scoped to that session", async (t) => {
  await t.test(
    "removing a tool keeps siblings usable across reopen and preserves full fresh pinned startup",
    async (sub) => {
      const fixture = await setupFixture(sub);
      const pinnedBelts = await fixture.pinStore.forSession(
        pinAgent,
        fixture.projectRoot,
      );
      assert.deepEqual(pinnedBelts, [beltName]);

      // Start session one via automatic pinned startup.
      const startupBackend = makeFakeBackend(
        fixture.library,
        fixture.stored.entry.id,
      );
      const startupServer = await createServer({
        backend: startupBackend.value,
        root: fixture.sessionRoot,
        sessionId: "pinned-tool-session-1",
        pinned: { belts: pinnedBelts },
      });
      const initResult = await send(startupServer, "initialize", {});
      assert.match(
        initResult.instructions,
        /Pinned tools; definitions unavailable in normal mode: alpha\/lookup, alpha\/check_links\./,
      );
      assert.deepEqual(startupBackend.loadCauses, [[beltName, "automatic"]]);

      // Ambiguous unqualified tool unload and run must be refused without side effects.
      const ambiguousRun = await callTool(startupServer, "run_tool", {
        name: "lookup",
        arguments: {},
      });
      assert.equal(ambiguousRun.isError, true);
      assert.match(ambiguousRun.content[0].text, /ambiguous/i);

      const ambiguousUnload = await callTool(startupServer, "unload", {
        name: "lookup",
      });
      assert.equal(ambiguousUnload.isError, true);
      assert.match(ambiguousUnload.content[0].text, /ambiguous/i);
      assert.deepEqual(startupBackend.unloaded, []);
      assert.deepEqual(
        startupBackend.calls.filter(([kind]) => kind === "runTool"),
        [],
      );

      // Remove only alpha/lookup.
      const unloaded = await callJson(startupServer, "unload", {
        name: "alpha/lookup",
      });
      assert.equal(unloaded.unloaded, "alpha/lookup");
      assert.deepEqual(unloaded.sharedKept, []);
      assert.deepEqual(unloaded.stillLoaded, [
        "alpha/check_links",
        "beta/lookup",
        "site-check",
        "style-guide",
      ]);
      assert.deepEqual(startupBackend.unloaded, [["tool:alpha/lookup"]]);

      // Reopen the same session without re-running automatic startup.
      const reopenedBackend = makeFakeBackend(
        fixture.library,
        fixture.stored.entry.id,
      );
      const reopenedServer = await createServer({
        backend: reopenedBackend.value,
        root: fixture.sessionRoot,
        sessionId: "pinned-tool-session-1",
      });

      const refusedRemoved = await callTool(reopenedServer, "run_tool", {
        name: "alpha/lookup",
        arguments: {},
      });
      assert.equal(refusedRemoved.isError, true);
      assert.match(refusedRemoved.content[0].text, /not loaded/i);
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
          arguments: { key: "k1" },
        }),
        "ran beta/lookup",
      );
      assert.equal(
        await callText(reopenedServer, "run_tool", {
          name: "lookup",
          arguments: { key: "k2" },
        }),
        "ran beta/lookup",
      );
      assert.equal(
        await callText(reopenedServer, "read_skill", { name: "site-check" }),
        "synthetic skill site-check",
      );
      assert.equal(
        await callText(reopenedServer, "read_skill", { name: "style-guide" }),
        "synthetic skill style-guide",
      );

      const persisted = await openSession(
        fixture.sessionRoot,
        "pinned-tool-session-1",
      );
      assert.deepEqual(persisted.state.loads[beltName].map(itemIdentity), [
        "skill:site-check",
        "skill:style-guide",
        "tool:alpha/check_links",
        "tool:beta/lookup",
      ]);

      // Verify saved belt and pin records are untouched before fresh session startup.
      const { reopenedLibrary, reopenedPinStore } =
        await assertRecordsUnchanged(fixture);

      // Simulate a fresh session using the reopened library and pin records.
      const freshPins = await reopenedPinStore.forSession(
        pinAgent,
        fixture.projectRoot,
      );
      assert.deepEqual(freshPins, [beltName]);
      const freshBackend = makeFakeBackend(
        reopenedLibrary,
        fixture.stored.entry.id,
      );
      const freshServer = await createServer({
        backend: freshBackend.value,
        root: fixture.sessionRoot,
        sessionId: "pinned-tool-session-2",
        pinned: { belts: freshPins },
      });
      assert.deepEqual(freshBackend.loadCauses, [[beltName, "automatic"]]);

      const freshSession = await openSession(
        fixture.sessionRoot,
        "pinned-tool-session-2",
      );
      assert.deepEqual(
        freshSession.state.loads[beltName].map(itemIdentity),
        allMemberKeys,
      );
      assert.equal(
        await callText(freshServer, "run_tool", {
          name: "alpha/lookup",
          arguments: { key: "fresh" },
        }),
        "ran alpha/lookup",
      );
      assert.equal(
        await callText(freshServer, "read_skill", { name: "site-check" }),
        "synthetic skill site-check",
      );
      const freshAmbiguous = await callTool(freshServer, "run_tool", {
        name: "lookup",
        arguments: {},
      });
      assert.equal(freshAmbiguous.isError, true);
      assert.match(freshAmbiguous.content[0].text, /ambiguous/i);

      await assertRecordsUnchanged(fixture);
    },
  );

  await t.test(
    "removing a skill keeps siblings usable across reopen and preserves full fresh pinned startup",
    async (sub) => {
      const fixture = await setupFixture(sub);
      const pinnedBelts = await fixture.pinStore.forSession(
        pinAgent,
        fixture.projectRoot,
      );
      assert.deepEqual(pinnedBelts, [beltName]);

      // Start session one via automatic pinned startup.
      const startupBackend = makeFakeBackend(
        fixture.library,
        fixture.stored.entry.id,
      );
      const startupServer = await createServer({
        backend: startupBackend.value,
        root: fixture.sessionRoot,
        sessionId: "pinned-skill-session-1",
        pinned: { belts: pinnedBelts },
      });
      const initResult = await send(startupServer, "initialize", {});
      assert.match(
        initResult.instructions,
        /Pinned tools; definitions unavailable in normal mode: alpha\/lookup, alpha\/check_links\./,
      );
      assert.deepEqual(startupBackend.loadCauses, [[beltName, "automatic"]]);

      // Remove only the site-check skill.
      const unloaded = await callJson(startupServer, "unload", {
        name: "site-check",
      });
      assert.equal(unloaded.unloaded, "site-check");
      assert.deepEqual(unloaded.sharedKept, []);
      assert.deepEqual(unloaded.stillLoaded, [
        "alpha/check_links",
        "alpha/lookup",
        "beta/lookup",
        "style-guide",
      ]);
      assert.deepEqual(startupBackend.unloaded, [["skill:site-check"]]);

      // Reopen the same session without re-running automatic startup.
      const reopenedBackend = makeFakeBackend(
        fixture.library,
        fixture.stored.entry.id,
      );
      const reopenedServer = await createServer({
        backend: reopenedBackend.value,
        root: fixture.sessionRoot,
        sessionId: "pinned-skill-session-1",
      });

      const refusedRemoved = await callTool(reopenedServer, "read_skill", {
        name: "site-check",
      });
      assert.equal(refusedRemoved.isError, true);
      assert.match(refusedRemoved.content[0].text, /not loaded/i);
      assert.deepEqual(reopenedBackend.calls, []);

      assert.equal(
        await callText(reopenedServer, "read_skill", { name: "style-guide" }),
        "synthetic skill style-guide",
      );
      assert.equal(
        await callText(reopenedServer, "run_tool", {
          name: "alpha/lookup",
          arguments: { key: "k1" },
        }),
        "ran alpha/lookup",
      );
      assert.equal(
        await callText(reopenedServer, "run_tool", {
          name: "alpha/check_links",
          arguments: {},
        }),
        "ran alpha/check_links",
      );
      assert.equal(
        await callText(reopenedServer, "run_tool", {
          name: "beta/lookup",
          arguments: {},
        }),
        "ran beta/lookup",
      );

      const statusText = await callText(reopenedServer, "status", {});
      assert.doesNotMatch(statusText, /skill:site-check/);
      assert.match(statusText, /skill:style-guide/);

      const persisted = await openSession(
        fixture.sessionRoot,
        "pinned-skill-session-1",
      );
      assert.deepEqual(persisted.state.loads[beltName].map(itemIdentity), [
        "skill:style-guide",
        "tool:alpha/lookup",
        "tool:alpha/check_links",
        "tool:beta/lookup",
      ]);

      // Verify saved belt and pin records are untouched before fresh session startup.
      const { reopenedLibrary, reopenedPinStore } =
        await assertRecordsUnchanged(fixture);

      // Simulate a fresh session using the reopened library and pin records.
      const freshPins = await reopenedPinStore.forSession(
        pinAgent,
        fixture.projectRoot,
      );
      assert.deepEqual(freshPins, [beltName]);
      const freshBackend = makeFakeBackend(
        reopenedLibrary,
        fixture.stored.entry.id,
      );
      const freshServer = await createServer({
        backend: freshBackend.value,
        root: fixture.sessionRoot,
        sessionId: "pinned-skill-session-2",
        pinned: { belts: freshPins },
      });
      assert.deepEqual(freshBackend.loadCauses, [[beltName, "automatic"]]);

      const freshSession = await openSession(
        fixture.sessionRoot,
        "pinned-skill-session-2",
      );
      assert.deepEqual(
        freshSession.state.loads[beltName].map(itemIdentity),
        allMemberKeys,
      );
      assert.equal(
        await callText(freshServer, "read_skill", { name: "site-check" }),
        "synthetic skill site-check",
      );
      assert.equal(
        await callText(freshServer, "read_skill", { name: "style-guide" }),
        "synthetic skill style-guide",
      );
      assert.equal(
        await callText(freshServer, "run_tool", {
          name: "alpha/lookup",
          arguments: {},
        }),
        "ran alpha/lookup",
      );

      await assertRecordsUnchanged(fixture);
    },
  );
});
