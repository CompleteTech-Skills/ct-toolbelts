import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import { itemKey } from "../packages/server/src/unload-plan.ts";

const beltName = "restart-check";
const beltText = [
  "format_version: 1",
  `name: ${beltName}`,
  "version: 1.0.0",
  "description: Synthetic saved belt for restart unload coverage.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - check a synthetic project",
  "category: testing-and-quality",
  "items:",
  "  - kind: skill",
  "    name: alpha-guide",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/alpha-guide",
  `    commit: ${"a".repeat(40)}`,
  "  - kind: skill",
  "    name: beta-guide",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/beta-guide",
  `    commit: ${"b".repeat(40)}`,
  "  - kind: tool",
  "    server: fixture",
  "    package: npm:@example-org/fixture-tools@1.0.0",
  "    tools:",
  "      - name: alpha_action",
  `        fingerprint: sha256:${"c".repeat(64)}`,
  "      - name: beta_action",
  `        fingerprint: sha256:${"d".repeat(64)}`,
  "",
].join("\n");

function loadedItems(belt) {
  return belt.items.flatMap((item) =>
    item.kind === "skill"
      ? [
          {
            kind: "skill",
            name: item.name,
            shown: `skill ${item.name}: fixture instructions`,
          },
        ]
      : item.tools.map((tool) => ({
          kind: "tool",
          server: item.server,
          name: tool.name,
          shown: `tool ${item.server}/${tool.name}: fixture description`,
        })),
  );
}

function makeBackend(library, storedId) {
  const cleanupCalls = [];
  const callbacks = [];
  return {
    cleanupCalls,
    callbacks,
    value: {
      async search() {
        return "fixture only";
      },
      async load(name) {
        const entry = await library.get(storedId);
        if (!entry || entry.name !== name) {
          return { status: "refused", message: `${name} is not in fixture` };
        }
        const parsed = readBelt(entry.text, "local");
        if (!parsed.ok) {
          return { status: "refused", message: "saved fixture is unreadable" };
        }
        return { status: "loaded", items: loadedItems(parsed.belt) };
      },
      async unload(items) {
        cleanupCalls.push(items.map((item) => itemKey(item)));
      },
      async runTool(server, name, args) {
        callbacks.push(["tool", server, name, structuredClone(args)]);
        return {
          content: [{ type: "text", text: `ran ${server}/${name}` }],
        };
      },
      async readSkill(name, file) {
        callbacks.push(["skill", name, file]);
        return `read ${name}`;
      },
      async status() {
        return "fixture status";
      },
    },
  };
}

async function makeRoot(t, prefix) {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function callRaw(server, name, args = {}) {
  return server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
}

async function callText(server, name, args = {}) {
  const response = await callRaw(server, name, args);
  assert.equal(
    response.result.isError,
    undefined,
    response.result.content?.[0]?.text,
  );
  return response.result.content[0].text;
}

async function callJson(server, name, args = {}) {
  return JSON.parse(await callText(server, name, args));
}

test("single member removal survives restart before unloading its saved parent belt", async (t) => {
  for (const removed of [
    { kind: "skill", key: "skill:alpha-guide", name: "alpha-guide" },
    {
      kind: "tool",
      key: "tool:fixture/alpha_action",
      name: "fixture/alpha_action",
    },
  ]) {
    await t.test(`removed ${removed.kind}`, async (t) => {
      const libraryRoot = await makeRoot(t, "single-member-library-");
      const sessionRoot = await makeRoot(t, "single-member-session-");
      const library = openBeltLibrary({
        root: libraryRoot,
        read: (text) => readBelt(text, "local"),
        now: () => new Date("2026-12-30T00:00:00.000Z"),
      });
      const stored = await library.put(beltText, "saved");
      assert.equal(stored.status, "stored");
      assert.equal(stored.entry.origin, "saved");
      const beltFile = join(libraryRoot, `${stored.entry.id}.json`);
      const savedBytes = await readFile(beltFile);

      const firstBackend = makeBackend(library, stored.entry.id);
      const firstServer = await createServer({
        backend: firstBackend.value,
        root: sessionRoot,
        sessionId: "same-session",
      });
      const loaded = await callJson(firstServer, "load", { name: beltName });
      assert.equal(loaded.status, "loaded");
      assert.deepEqual(
        loaded.items.map((item) =>
          item.kind === "tool" ? `tool:${item.name}` : `skill:${item.name}`,
        ),
        [
          "skill:alpha-guide",
          "skill:beta-guide",
          "tool:fixture/alpha_action",
          "tool:fixture/beta_action",
        ],
      );

      const single = await callJson(firstServer, "unload", {
        name: removed.name,
      });
      assert.equal(single.unloaded, removed.name);
      assert.deepEqual(firstBackend.cleanupCalls, [[removed.key]]);
      assert.equal(
        (await openSession(sessionRoot, "same-session")).state.loads[beltName]
          .length,
        3,
      );
      assert.deepEqual(await readFile(beltFile), savedBytes);
      assert.equal((await library.get(stored.entry.id)).origin, "saved");

      const reopenedBackend = makeBackend(library, stored.entry.id);
      const reopenedServer = await createServer({
        backend: reopenedBackend.value,
        root: sessionRoot,
        sessionId: "same-session",
      });
      const removedCall =
        removed.kind === "skill"
          ? await callRaw(reopenedServer, "read_skill", { name: "alpha-guide" })
          : await callRaw(reopenedServer, "run_tool", {
              name: "fixture/alpha_action",
              arguments: {},
            });
      assert.equal(removedCall.result.isError, true);
      assert.deepEqual(reopenedBackend.callbacks, []);

      for (const name of ["alpha-guide", "beta-guide"]) {
        if (removed.kind === "skill" && name === removed.name) continue;
        assert.equal(
          await callText(reopenedServer, "read_skill", { name }),
          `read ${name}`,
        );
      }
      for (const name of ["alpha_action", "beta_action"]) {
        const qualifiedName = `fixture/${name}`;
        if (removed.kind === "tool" && qualifiedName === removed.name) continue;
        assert.equal(
          await callText(reopenedServer, "run_tool", {
            name: qualifiedName,
            arguments: { probe: "reopened" },
          }),
          `ran ${qualifiedName}`,
        );
      }
      const expectedCallbacks = [
        ...(removed.kind === "skill"
          ? [["skill", "beta-guide", undefined]]
          : [
              ["skill", "alpha-guide", undefined],
              ["skill", "beta-guide", undefined],
            ]),
        ...(removed.kind === "tool"
          ? [["tool", "fixture", "beta_action", { probe: "reopened" }]]
          : [
              ["tool", "fixture", "alpha_action", { probe: "reopened" }],
              ["tool", "fixture", "beta_action", { probe: "reopened" }],
            ]),
      ];
      assert.deepEqual(reopenedBackend.callbacks, expectedCallbacks);

      const parent = await callJson(reopenedServer, "unload", {
        name: beltName,
      });
      assert.deepEqual(parent.loads, {});
      const remainingKeys = [
        "skill:alpha-guide",
        "skill:beta-guide",
        "tool:fixture/alpha_action",
        "tool:fixture/beta_action",
      ].filter((key) => key !== removed.key);
      assert.deepEqual(firstBackend.cleanupCalls, [[removed.key]]);
      assert.deepEqual(reopenedBackend.cleanupCalls, [remainingKeys]);
      assert.equal(
        new Set(
          [
            ...firstBackend.cleanupCalls,
            ...reopenedBackend.cleanupCalls,
          ].flat(),
        ).size,
        4,
      );
      assert.deepEqual(await readFile(beltFile), savedBytes);
      const finalEntry = await library.get(stored.entry.id);
      assert.equal(finalEntry.origin, "saved");
      assert.equal(finalEntry.text, beltText);
      assert.deepEqual(await readFile(beltFile), savedBytes);
    });
  }
});
