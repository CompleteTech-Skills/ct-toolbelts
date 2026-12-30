import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openSession } from "../packages/server/src/session-state.ts";

const sessionPath = (root, id) =>
  join(root, `${createHash("sha256").update(id).digest("hex")}.json`);

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "consistent-session-records-"));
  try {
    await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("reopens matching skill and qualified tool context entries", async () => {
  await withRoot(async (root) => {
    const session = await openSession(root, "normal");
    session.state.loads = {
      belt: [
        { kind: "skill", name: "guide", shown: "Guide text" },
        {
          kind: "tool",
          server: "alpha",
          name: "search_docs",
          shown: "Search docs",
        },
      ],
    };
    session.state.inContext = {
      "skill:guide": { kind: "skill", name: "guide", tokens: 3 },
      "tool:alpha/search_docs": {
        kind: "tool",
        name: "alpha/search_docs",
        tokens: 4,
      },
    };
    session.state.contextParts = {
      "skill:guide": { shown: 10, instructions: 2 },
    };
    session.state.contextPartsUnit = "characters";
    await session.save();

    const reopened = await openSession(root, "normal");
    assert.deepEqual(reopened.state, session.state);
  });
});

test("retained skill text remains valid after its load is removed", async () => {
  await withRoot(async (root) => {
    const path = sessionPath(root, "retained");
    const state = {
      loads: {},
      inContext: {
        "skill:unloaded": { kind: "skill", name: "unloaded", tokens: 20 },
      },
      contextParts: {
        "skill:unloaded": { instructions: 80, "file:guide.md": 1 },
      },
      contextPartsUnit: "characters",
    };
    await writeFile(path, JSON.stringify(state));

    assert.deepEqual((await openSession(root, "retained")).state, state);
  });
});

test("rejects mismatched inContext identities without changing the file", async (t) => {
  const mismatches = [
    [
      "skill key and name",
      "skill:expected",
      { kind: "skill", name: "actual", tokens: 1 },
    ],
    [
      "tool key and qualified name",
      "tool:alpha/search",
      { kind: "tool", name: "beta/search", tokens: 1 },
    ],
    [
      "tool key and kind",
      "tool:alpha/search",
      { kind: "skill", name: "search", tokens: 1 },
    ],
  ];

  for (const [label, key, entry] of mismatches) {
    await t.test(label, async () => {
      await withRoot(async (root) => {
        const path = sessionPath(root, label);
        const original = JSON.stringify({
          loads: {},
          inContext: { [key]: entry },
        });
        await writeFile(path, original);

        await assert.rejects(openSession(root, label), /invalid session state/);
        assert.equal(await readFile(path, "utf8"), original);
      });
    });
  }
});

test("rejects malformed skill context parts and preserves supported legacy records", async (t) => {
  const malformed = [
    ["parts for a missing retained skill", { "skill:missing": { shown: 1 } }],
    ["parts attached to a tool", { "tool:alpha/search": { shown: 1 } }],
    ["non-finite part size", { "skill:kept": { shown: Number.NaN } }],
    ["non-record part value", { "skill:kept": null }],
  ];

  for (const [label, contextParts] of malformed) {
    await t.test(label, async () => {
      await withRoot(async (root) => {
        const path = sessionPath(root, label);
        const state = {
          loads: {},
          inContext: {
            "skill:kept": { kind: "skill", name: "kept", tokens: 1 },
            "tool:alpha/search": {
              kind: "tool",
              name: "alpha/search",
              tokens: 1,
            },
          },
          contextParts,
          contextPartsUnit: "characters",
        };
        const original = JSON.stringify(state);
        await writeFile(path, original);

        await assert.rejects(openSession(root, label), /invalid session state/);
        assert.equal(await readFile(path, "utf8"), original);
      });
    });
  }

  await withRoot(async (root) => {
    const path = sessionPath(root, "legacy");
    const legacy = {
      loads: {},
      inContext: {
        "skill:old": { kind: "skill", name: "old", tokens: 2 },
      },
    };
    await writeFile(path, JSON.stringify(legacy));
    assert.deepEqual((await openSession(root, "legacy")).state, legacy);
  });
});
