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

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

const skillSiteCheck = {
  kind: "skill",
  name: "site-check",
  repo: "github.com/example/skills",
  path: "skills/site-check",
  commit: COMMIT_A,
};

const skillUnused = {
  kind: "skill",
  name: "unused-helper",
  repo: "github.com/example/skills",
  path: "skills/unused-helper",
  commit: COMMIT_B,
};

const toolCheckLinks = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name: "check_links", fingerprint: FP_1 }],
};

const toolReadMeta = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name: "read_meta", fingerprint: FP_2 }],
};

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

function createFakeEventStore() {
  const events = [];
  let round = 1;
  let seq = 0;
  return {
    async record(input) {
      seq++;
      const time = new Date(Date.UTC(2026, 11, 30, 12, 0, seq)).toISOString();
      const stored = Object.freeze({ ...input, time, round });
      events.push(stored);
      if (input.type === "round-end") round++;
      return stored;
    },
    list() {
      return Object.freeze([...events]);
    },
  };
}

async function withTempDir(fn) {
  const raw = await mkdtemp(join(tmpdir(), "ct-round-save-dialog-"));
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

function candidates() {
  return [
    { ref: { kind: "skill", id: "skill:site-check" }, item: skillSiteCheck },
    { ref: { kind: "skill", id: "skill:unused" }, item: skillUnused },
    { ref: { kind: "tool", id: "tool:check_links" }, item: toolCheckLinks },
    { ref: { kind: "tool", id: "tool:read_meta" }, item: toolReadMeta },
  ];
}

async function recordTwoRoundsWithFourItems(coordinator) {
  await coordinator.record({
    type: "load",
    item: { kind: "skill", id: "skill:site-check" },
    cause: "user",
  });
  await coordinator.record({
    type: "use",
    item: { kind: "skill", id: "skill:site-check" },
  });
  await coordinator.record({
    type: "load",
    item: { kind: "skill", id: "skill:unused" },
    cause: "user",
  });
  await coordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
  });
  await coordinator.record({
    type: "use",
    item: { kind: "tool", id: "tool:check_links" },
  });
  await coordinator.record({
    type: "round-end",
  });
  await coordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:read_meta" },
    cause: "user",
  });
  await coordinator.record({
    type: "round-end",
  });
}

test("saves edited name and selection after two rounds without double-writing", async (t) => {
  await withTempDir(async (root) => {
    const library = openLibrary(root);
    let putCalls = 0;
    const trackedLibrary = {
      async put(text, origin) {
        putCalls++;
        return library.put(text, origin);
      },
    };
    const memoryFile = createMemoryFile(undefined);
    const memory = openSaveMemory(memoryFile);
    const events = createFakeEventStore();
    const views = [];

    const dialog = createRoundSaveDialog({
      library: trackedLibrary,
      prompt(view, question) {
        views.push({ html: renderPage(view), question });
        return {
          action: [SAVE_QUESTION_ACTION],
          choice: ["save"],
          name: ["my-site-bundle"],
          selected: ["0", "3"],
        };
      },
    });

    const coordinator = createRoundSaveCoordinator({
      project: "/projects/web",
      events,
      memory,
      beltItems: () => [],
      candidates,
      job: () => "Check website links",
      present: dialog.present,
      onAnswer: dialog.onAnswer,
    });

    await recordTwoRoundsWithFourItems(coordinator);

    assert.equal(views.length, 1);
    assert.equal(putCalls, 1);
    const html = views[0].html;
    assert.match(html, /name="name" value="check-website-links"/);
    // Used items are pre-checked; loaded-but-never-used items are unchecked.
    assert.match(html, /name="selected" value="0" checked/);
    assert.doesNotMatch(html, /name="selected" value="1" checked/);
    assert.match(html, /name="selected" value="2" checked/);
    assert.doesNotMatch(html, /name="selected" value="3" checked/);

    // Reopen library from disk and verify selected contents only.
    const reopened = openLibrary(root);
    const listed = await reopened.list();
    assert.equal(listed.unreadable.length, 0);
    assert.equal(listed.entries.length, 1);
    assert.equal(listed.entries[0].name, "my-site-bundle");
    assert.equal(listed.entries[0].origin, "saved");

    const parsed = readBelt(listed.entries[0].text, "local");
    assert.equal(parsed.ok, true);
    assert.equal(parsed.belt.name, "my-site-bundle");
    assert.equal(parsed.belt.items.length, 2);
    assert.equal(parsed.belt.items[0].kind, "skill");
    assert.equal(parsed.belt.items[0].name, "site-check");
    assert.equal(parsed.belt.items[1].kind, "tool");
    assert.equal(parsed.belt.items[1].server, "site-tools");
    assert.deepEqual(
      parsed.belt.items[1].tools.map((tool) => tool.name),
      ["read_meta"],
    );

    // Calling onAnswer again for the same question must not write a second time.
    await dialog.onAnswer(views[0].question, {
      choice: "save",
      name: "my-site-bundle",
      selected: [
        { kind: "skill", id: "skill:site-check" },
        { kind: "tool", id: "tool:read_meta" },
      ],
    });
    assert.equal(putCalls, 1);

    // SaveMemory recorded the set as asked and did not opt out.
    const stored = JSON.parse(memoryFile.snapshot());
    assert.equal(Object.values(stored.projects)[0].optedOut, false);
    assert.equal(Object.values(stored.projects)[0].asked.length, 1);
  });
});

test("keeps validation and name-collision retries in the same question", async () => {
  await withTempDir(async (root) => {
    const library = openLibrary(root);
    const existing = JSON.stringify({
      format_version: 1,
      name: "taken-belt",
      version: "1.0.0",
      items: [skillSiteCheck],
    });
    const seeded = await library.put(existing, "saved");
    assert.equal(seeded.status, "stored");

    let putCalls = 0;
    const trackedLibrary = {
      async put(text, origin) {
        putCalls++;
        return library.put(text, origin);
      },
    };
    const memory = openSaveMemory(createMemoryFile(undefined));
    const events = createFakeEventStore();
    const seen = [];
    const responses = [
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["save"],
        name: ["bad name"],
        selected: ["0", "2"],
      },
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["save"],
        name: ["taken-belt"],
        selected: ["0", "2"],
      },
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["save"],
        name: ["fresh-belt"],
        selected: ["0", "2"],
      },
    ];

    const dialog = createRoundSaveDialog({
      library: trackedLibrary,
      prompt(view) {
        seen.push({
          html: renderPage(view),
          announcement: view.announcement,
        });
        return responses.shift();
      },
    });

    const coordinator = createRoundSaveCoordinator({
      project: "/projects/web",
      events,
      memory,
      beltItems: () => [],
      candidates,
      takenNames: () => ["taken-belt"],
      job: () => "Taken belt",
      present: dialog.present,
      onAnswer: dialog.onAnswer,
    });

    await recordTwoRoundsWithFourItems(coordinator);

    assert.equal(seen.length, 3);
    assert.equal(putCalls, 2);
    // First retry preserves invalid name and selection.
    assert.match(seen[1].announcement ?? "", /Invalid belt name\./);
    assert.match(seen[1].html, /value="bad name"/);
    assert.match(seen[1].html, /name="selected" value="0" checked/);
    assert.match(seen[1].html, /name="selected" value="2" checked/);
    // Second retry preserves colliding name and selection.
    assert.match(seen[2].announcement ?? "", /already taken/);
    assert.match(seen[2].html, /value="taken-belt"/);
    assert.match(seen[2].html, /name="selected" value="0" checked/);
    assert.match(seen[2].html, /name="selected" value="2" checked/);

    const reopened = openLibrary(root);
    const listed = await reopened.list();
    assert.deepEqual(
      listed.entries.map((entry) => entry.name),
      ["fresh-belt", "taken-belt"],
    );

    // Repeating check does not re-prompt for the same set.
    const next = await coordinator.check();
    assert.deepEqual(next, { status: "skipped", reason: "already-asked" });
    assert.equal(seen.length, 3);
  });
});

test("dismissal saves nothing and does not opt out the project", async () => {
  await withTempDir(async (root) => {
    const library = openLibrary(root);
    let putCalls = 0;
    const trackedLibrary = {
      async put(text, origin) {
        putCalls++;
        return library.put(text, origin);
      },
    };
    const memoryFile = createMemoryFile(undefined);
    const memory = openSaveMemory(memoryFile);
    const events = createFakeEventStore();
    let prompts = 0;

    const dialog = createRoundSaveDialog({
      library: trackedLibrary,
      prompt() {
        prompts++;
        return undefined;
      },
    });

    const coordinator = createRoundSaveCoordinator({
      project: "/projects/dismiss",
      events,
      memory,
      beltItems: () => [],
      candidates,
      present: dialog.present,
      onAnswer: dialog.onAnswer,
    });

    await recordTwoRoundsWithFourItems(coordinator);

    assert.equal(prompts, 1);
    assert.equal(putCalls, 0);
    assert.equal((await library.list()).entries.length, 0);
    const stored = JSON.parse(memoryFile.snapshot());
    assert.equal(Object.values(stored.projects)[0].optedOut, false);
    assert.equal(Object.values(stored.projects)[0].asked.length, 1);

    const again = await coordinator.check();
    assert.deepEqual(again, { status: "skipped", reason: "already-asked" });
  });
});

test("project opt-out saves nothing and is returned to the coordinator", async () => {
  await withTempDir(async (root) => {
    const library = openLibrary(root);
    let putCalls = 0;
    const trackedLibrary = {
      async put(text, origin) {
        putCalls++;
        return library.put(text, origin);
      },
    };
    const memoryFile = createMemoryFile(undefined);
    const memory = openSaveMemory(memoryFile);
    const events = createFakeEventStore();
    let prompts = 0;

    const dialog = createRoundSaveDialog({
      library: trackedLibrary,
      prompt() {
        prompts++;
        return {
          action: [SAVE_QUESTION_ACTION],
          choice: ["never-in-project"],
          name: ["ignored-name"],
          selected: ["0", "2"],
        };
      },
    });

    const coordinator = createRoundSaveCoordinator({
      project: "/projects/optout",
      events,
      memory,
      beltItems: () => [],
      candidates,
      present: dialog.present,
      onAnswer: dialog.onAnswer,
    });

    await recordTwoRoundsWithFourItems(coordinator);

    assert.equal(prompts, 1);
    assert.equal(putCalls, 0);
    assert.equal((await library.list()).entries.length, 0);
    const stored = JSON.parse(memoryFile.snapshot());
    assert.equal(Object.values(stored.projects)[0].optedOut, true);

    const later = await coordinator.check();
    assert.deepEqual(later, { status: "skipped", reason: "opted-out" });
  });
});

test("not-now saves nothing and does not opt out the project", async () => {
  await withTempDir(async (root) => {
    const library = openLibrary(root);
    let putCalls = 0;
    const trackedLibrary = {
      async put(text, origin) {
        putCalls++;
        return library.put(text, origin);
      },
    };
    const memoryFile = createMemoryFile(undefined);
    const memory = openSaveMemory(memoryFile);
    const events = createFakeEventStore();

    const dialog = createRoundSaveDialog({
      library: trackedLibrary,
      prompt() {
        return {
          action: [SAVE_QUESTION_ACTION],
          choice: ["not-now"],
          name: ["ignored-name"],
          selected: ["0"],
        };
      },
    });

    const coordinator = createRoundSaveCoordinator({
      project: "/projects/not-now",
      events,
      memory,
      beltItems: () => [],
      candidates,
      present: dialog.present,
      onAnswer: dialog.onAnswer,
    });

    await recordTwoRoundsWithFourItems(coordinator);

    assert.equal(putCalls, 0);
    assert.equal((await library.list()).entries.length, 0);
    const stored = JSON.parse(memoryFile.snapshot());
    assert.equal(Object.values(stored.projects)[0].optedOut, false);
  });
});

test("validates required dialog options", () => {
  assert.throws(
    () => createRoundSaveDialog({ library: {}, prompt: () => undefined }),
    TypeError,
  );
  assert.throws(
    () =>
      createRoundSaveDialog({
        library: { put: async () => ({ status: "invalid", problems: [] }) },
        prompt: null,
      }),
    TypeError,
  );
});
