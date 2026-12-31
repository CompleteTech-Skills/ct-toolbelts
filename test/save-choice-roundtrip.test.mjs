import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { createRoundSaveDialog } from "../packages/picker/src/round-save-dialog.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";

const usedSkill = {
  kind: "skill",
  name: "used-skill",
  repo: "github.com/example/skills",
  path: "skills/used-skill",
  commit: "a".repeat(40),
  found_on: ["skills.sh"],
};
const unusedSkill = {
  kind: "skill",
  name: "unused-skill",
  repo: "github.com/example/skills",
  path: "skills/unused-skill",
  commit: "b".repeat(40),
  found_on: ["skillsmp"],
};
const usedTool = {
  kind: "tool",
  server: "first-tools",
  package: "npm:@example/first-tools@1.0.0",
  tools: [{ name: "used_tool", fingerprint: `sha256:${"1".repeat(64)}` }],
};
const unusedFirstServerTool = {
  kind: "tool",
  server: "first-tools",
  package: "npm:@example/first-tools@1.0.0",
  tools: [{ name: "unused_tool", fingerprint: `sha256:${"2".repeat(64)}` }],
};
const unusedSecondServerTool = {
  kind: "tool",
  server: "second-tools",
  package: "npm:@example/second-tools@2.0.0",
  tools: [{ name: "inspect_page", fingerprint: `sha256:${"3".repeat(64)}` }],
};

const candidates = [
  { ref: { kind: "skill", id: "skill:used" }, item: usedSkill },
  { ref: { kind: "skill", id: "skill:unused" }, item: unusedSkill },
  { ref: { kind: "tool", id: "tool:used" }, item: usedTool },
  {
    ref: { kind: "tool", id: "tool:unused-first" },
    item: unusedFirstServerTool,
  },
  {
    ref: { kind: "tool", id: "tool:unused-second" },
    item: unusedSecondServerTool,
  },
];

function createMemoryFile(initial) {
  let content = initial;
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
    snapshot() {
      return content;
    },
  };
}

function createEventStore() {
  const events = [];
  let round = 1;
  let sequence = 0;
  return {
    async record(input) {
      sequence++;
      const stored = Object.freeze({
        ...input,
        time: new Date(Date.UTC(2026, 11, 30, 12, 0, sequence)).toISOString(),
        round,
      });
      events.push(stored);
      if (input.type === "round-end") round++;
      return stored;
    },
    list() {
      return Object.freeze([...events]);
    },
  };
}

async function withTempDir(run) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "save-choice-roundtrip-")),
  );
  try {
    await run(dir);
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

async function recordMixedSession(coordinator) {
  for (const ref of candidates.map(({ ref }) => ref)) {
    await coordinator.record({ type: "load", item: ref, cause: "user" });
  }
  await coordinator.record({ type: "use", item: candidates[0].ref });
  await coordinator.record({ type: "use", item: candidates[2].ref });
  await coordinator.record({ type: "round-end" });
  await coordinator.record({ type: "round-end" });
}

test("save form round-trips only explicitly selected unused skills and tools", async () => {
  await withTempDir(async (root) => {
    const library = openLibrary(root);
    let writes = 0;
    const trackedLibrary = {
      async put(text, origin) {
        writes++;
        return library.put(text, origin);
      },
    };
    const views = [];
    const dialog = createRoundSaveDialog({
      library: trackedLibrary,
      prompt(view, question) {
        views.push({ html: renderPage(view), question });
        return {
          action: [SAVE_QUESTION_ACTION],
          choice: ["save"],
          name: ["unused-selection"],
          // Uncheck every used item and select only the three unused entries.
          selected: ["0", "2", "3"],
        };
      },
    });
    const coordinator = createRoundSaveCoordinator({
      project: "roundtrip-save",
      events: createEventStore(),
      memory: openSaveMemory(createMemoryFile(undefined)),
      beltItems: () => [],
      candidates: () => candidates,
      job: () => "Round trip save selection",
      present: dialog.present,
      onAnswer: dialog.onAnswer,
    });

    await recordMixedSession(coordinator);

    assert.equal(views.length, 1);
    const { html, question } = views[0];
    assert.match(html, /Used in this session/);
    assert.match(html, /Unused in this session/);
    assert.doesNotMatch(html, /name="selected" value="0" checked/);
    assert.match(html, /name="selected" value="1" checked/);
    assert.doesNotMatch(html, /name="selected" value="2" checked/);
    assert.doesNotMatch(html, /name="selected" value="3" checked/);
    assert.match(html, /name="selected" value="4" checked/);
    assert.deepEqual(
      question.items.map(({ checked }) => checked),
      [false, true, false, false, true],
    );

    assert.equal(writes, 1);
    const reopened = openLibrary(root);
    const listed = await reopened.list();
    assert.equal(listed.unreadable.length, 0);
    assert.equal(listed.entries.length, 1);
    assert.equal(listed.entries[0].name, "unused-selection");
    assert.equal(listed.entries[0].origin, "saved");
    const parsed = readBelt(listed.entries[0].text, "local");
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.belt.items, [
      unusedSkill,
      {
        kind: "tool",
        server: "first-tools",
        package: "npm:@example/first-tools@1.0.0",
        tools: unusedFirstServerTool.tools,
      },
      {
        kind: "tool",
        server: "second-tools",
        package: "npm:@example/second-tools@2.0.0",
        tools: unusedSecondServerTool.tools,
      },
    ]);
    assert.deepEqual(parsed.belt.items[0].found_on, ["skillsmp"]);
    assert.equal(parsed.belt.items[0].commit, "b".repeat(40));
    assert.deepEqual(
      parsed.belt.items
        .slice(1)
        .map((item) => ({ server: item.server, tools: item.tools })),
      [
        {
          server: "first-tools",
          tools: [
            { name: "unused_tool", fingerprint: `sha256:${"2".repeat(64)}` },
          ],
        },
        {
          server: "second-tools",
          tools: [
            { name: "inspect_page", fingerprint: `sha256:${"3".repeat(64)}` },
          ],
        },
      ],
    );
    assert.ok(
      parsed.belt.items.every(
        (item) => item.kind !== "skill" || item.name !== usedSkill.name,
      ),
    );
    assert.ok(
      parsed.belt.items.every(
        (item) =>
          item.kind !== "tool" ||
          !item.tools.some((tool) => tool.name === "used_tool"),
      ),
    );
  });
});

test("a non-save form answer completes the dialog without writing", async () => {
  await withTempDir(async (root) => {
    const library = openLibrary(root);
    let writes = 0;
    const dialog = createRoundSaveDialog({
      library: {
        async put(text, origin) {
          writes++;
          return library.put(text, origin);
        },
      },
      prompt() {
        return {
          action: [SAVE_QUESTION_ACTION],
          choice: ["not-now"],
          name: ["ignored"],
          selected: ["0", "1", "2", "3", "4"],
        };
      },
    });
    const coordinator = createRoundSaveCoordinator({
      project: "roundtrip-not-now",
      events: createEventStore(),
      memory: openSaveMemory(createMemoryFile(undefined)),
      beltItems: () => [],
      candidates: () => candidates,
      present: dialog.present,
      onAnswer: dialog.onAnswer,
    });

    await recordMixedSession(coordinator);

    assert.equal(writes, 0);
    assert.equal((await openLibrary(root).list()).entries.length, 0);
  });
});
