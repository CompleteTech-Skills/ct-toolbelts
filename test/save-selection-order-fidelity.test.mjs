import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";

const COMMIT_USED = "a".repeat(40);
const COMMIT_UNUSED = "b".repeat(40);
const FP_LOOKUP_A = `sha256:${"1".repeat(64)}`;
const FP_SUMMARY_A = `sha256:${"2".repeat(64)}`;
const FP_LOOKUP_B = `sha256:${"3".repeat(64)}`;
const FP_SUMMARY_B = `sha256:${"4".repeat(64)}`;
const FP_DELETE_A = `sha256:${"5".repeat(64)}`;

const candidates = [
  {
    ref: { kind: "skill", id: "skill:site-audit" },
    item: {
      kind: "skill",
      name: "site-audit",
      repo: "github.com/example/skills",
      path: "skills/site-audit",
      commit: COMMIT_USED,
    },
  },
  {
    ref: { kind: "tool", id: "tool:alpha-lookup" },
    item: {
      kind: "tool",
      server: "alpha-tools",
      package: "npm:@example/alpha-tools@1.2.3",
      tools: [{ name: "lookup", fingerprint: FP_LOOKUP_A }],
    },
  },
  {
    ref: { kind: "tool", id: "tool:beta-lookup" },
    item: {
      kind: "tool",
      server: "beta-tools",
      url: "https://example.com/beta-mcp",
      tools: [{ name: "lookup", fingerprint: FP_LOOKUP_B }],
    },
  },
  {
    ref: { kind: "skill", id: "skill:release-notes" },
    item: {
      kind: "skill",
      name: "release-notes",
      repo: "github.com/example/skills",
      path: "skills/release-notes",
      commit: COMMIT_UNUSED,
    },
  },
  {
    ref: { kind: "tool", id: "tool:alpha-summary" },
    item: {
      kind: "tool",
      server: "alpha-tools",
      package: "npm:@example/alpha-tools@1.2.3",
      tools: [{ name: "summary", fingerprint: FP_SUMMARY_A }],
    },
  },
  {
    ref: { kind: "tool", id: "tool:beta-summary" },
    item: {
      kind: "tool",
      server: "beta-tools",
      url: "https://example.com/beta-mcp",
      tools: [{ name: "summary", fingerprint: FP_SUMMARY_B }],
    },
  },
  {
    ref: { kind: "tool", id: "tool:alpha-delete" },
    item: {
      kind: "tool",
      server: "alpha-tools",
      package: "npm:@example/alpha-tools@1.2.3",
      tools: [{ name: "delete", fingerprint: FP_DELETE_A }],
    },
  },
];

function question() {
  const time = "2026-12-30T12:00:00.000Z";
  const usedIds = [
    "skill:site-audit",
    "tool:alpha-lookup",
    "tool:beta-lookup",
    "tool:alpha-summary",
  ];
  return buildSaveQuestion({
    candidates,
    events: usedIds.map((id) => {
      const candidate = candidates.find((entry) => entry.ref.id === id);
      return {
        type: "use",
        item: candidate.ref,
        time,
        round: 1,
      };
    }),
    job: "Prepare release notes",
    takenNames: [],
  });
}

async function withTempDir(fn) {
  const raw = await mkdtemp(join(tmpdir(), "ct-save-selection-order-"));
  const dir = await realpath(raw);
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function openLibrary(root) {
  return openBeltLibrary({
    root,
    read: (text) => readBelt(text, "local"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
}

function canonicalMembership(belt) {
  return belt.items
    .flatMap((item) =>
      item.kind === "skill"
        ? [`skill:${item.repo}:${item.path}:${item.commit}`]
        : item.tools.map(
            (tool) => `tool:${item.server}:${tool.name}:${tool.fingerprint}`,
          ),
    )
    .sort();
}

function canonicalTools(server) {
  return server.tools.map((tool) => `${tool.name}:${tool.fingerprint}`).sort();
}

test("save selection keeps membership and server groups across checkbox orders", async (t) => {
  const orders = [
    [0, 1, 2, 4, 5],
    [5, 4, 2, 1, 0],
    [2, 0, 5, 1, 4],
  ];
  const savedBelts = [];

  for (const [orderIndex, order] of orders.entries()) {
    await t.test(`submission order ${orderIndex + 1}`, async () => {
      await withTempDir(async (root) => {
        const library = openLibrary(root);
        const q = question();
        const html = renderPage(saveQuestionView(q));
        assert.match(html, /name="selected" value="0" checked/);
        assert.doesNotMatch(html, /name="selected" value="5" checked/);
        assert.doesNotMatch(html, /name="selected" value="6" checked/);

        const controls = order.map(String);
        // The beta summary control (index 5) starts unchecked and is deliberately added.
        const submission = await submitSaveQuestion(
          q,
          {
            action: [SAVE_QUESTION_ACTION],
            choice: ["save"],
            name: ["order-fidelity-belt"],
            selected: controls,
          },
          (text, origin) => library.put(text, origin),
        );
        assert.equal(submission.result.status, "saved");

        const reopened = openLibrary(root);
        const listed = await reopened.list();
        assert.equal(listed.unreadable.length, 0);
        assert.equal(listed.entries.length, 1);
        const parsed = readBelt(listed.entries[0].text, "local");
        assert.equal(parsed.ok, true);
        assert.equal(parsed.belt.name, "order-fidelity-belt");

        const belt = parsed.belt;
        assert.deepEqual(
          canonicalMembership(belt),
          [
            `skill:github.com/example/skills:skills/site-audit:${COMMIT_USED}`,
            `tool:alpha-tools:lookup:${FP_LOOKUP_A}`,
            `tool:alpha-tools:summary:${FP_SUMMARY_A}`,
            `tool:beta-tools:lookup:${FP_LOOKUP_B}`,
            `tool:beta-tools:summary:${FP_SUMMARY_B}`,
          ].sort(),
        );
        assert.equal(
          belt.items.filter((item) => item.kind === "skill").length,
          1,
        );
        const servers = belt.items.filter((item) => item.kind === "tool");
        assert.deepEqual(servers.map((item) => item.server).sort(), [
          "alpha-tools",
          "beta-tools",
        ]);
        assert.deepEqual(
          canonicalTools(servers.find((item) => item.server === "alpha-tools")),
          [`lookup:${FP_LOOKUP_A}`, `summary:${FP_SUMMARY_A}`].sort(),
        );
        assert.deepEqual(
          canonicalTools(servers.find((item) => item.server === "beta-tools")),
          [`lookup:${FP_LOOKUP_B}`, `summary:${FP_SUMMARY_B}`].sort(),
        );
        assert.equal(
          servers
            .find((item) => item.server === "alpha-tools")
            .tools.some((tool) => tool.name === "delete"),
          false,
        );
        assert.equal(
          belt.items.some(
            (item) =>
              item.kind === "skill" && item.path === "skills/release-notes",
          ),
          false,
        );
        savedBelts.push(belt);
      });
    });
  }

  assert.equal(savedBelts.length, orders.length);
  for (const belt of savedBelts.slice(1)) {
    assert.deepEqual(
      canonicalMembership(belt),
      canonicalMembership(savedBelts[0]),
    );
    assert.deepEqual(
      belt.items
        .filter((item) => item.kind === "tool")
        .map((item) => item.server)
        .sort(),
      savedBelts[0].items
        .filter((item) => item.kind === "tool")
        .map((item) => item.server)
        .sort(),
    );
  }
});

test("rendering, declining, and opting out do not write a belt", async (t) => {
  for (const choice of ["not-now", "never-in-project"]) {
    await t.test(choice, async () => {
      await withTempDir(async (root) => {
        const library = openLibrary(root);
        const q = question();
        renderPage(saveQuestionView(q));
        const result = await submitSaveQuestion(
          q,
          {
            action: [SAVE_QUESTION_ACTION],
            choice: [choice],
            name: [q.suggestedName],
            selected: ["0", "1", "2", "4", "5"],
          },
          (text, origin) => library.put(text, origin),
        );
        assert.equal(
          result.result.status,
          choice === "not-now" ? "not-saved" : "opt-out",
        );
        const reopened = openLibrary(root);
        const listed = await reopened.list();
        assert.equal(listed.entries.length, 0);
        assert.equal(listed.unreadable.length, 0);
      });
    });
  }
});
