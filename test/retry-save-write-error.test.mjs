import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { createRoundSaveDialog } from "../packages/picker/src/round-save-dialog.ts";
import {
  SAVE_QUESTION_ACTION,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FIXED_TIME = "2026-12-30T12:00:00.000Z";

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

function createFixtureStore(initialEntries = []) {
  const stored = new Map();
  for (const item of initialEntries) {
    stored.set(item.name, item);
  }
  const calls = [];
  return {
    calls,
    stored,
    entry(text, origin = "saved") {
      const parsed = readBelt(text, "local");
      assert.equal(parsed.ok, true);
      return {
        id: "d".repeat(64),
        origin,
        storedAt: FIXED_TIME,
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      };
    },
    async put(text, origin) {
      calls.push({ text, origin });
      const parsed = readBelt(text, "local");
      if (!parsed.ok) {
        return { status: "invalid", problems: parsed.problems };
      }
      const existing = stored.get(parsed.belt.name);
      if (existing) {
        return { status: "exists", entry: existing };
      }
      const entry = this.entry(text, origin);
      stored.set(entry.name, entry);
      return { status: "stored", entry };
    },
  };
}

function candidates() {
  return [
    { ref: { kind: "skill", id: "skill:site-check" }, item: skillSiteCheck },
    { ref: { kind: "skill", id: "skill:unused" }, item: skillUnused },
    { ref: { kind: "tool", id: "tool:check_links" }, item: toolCheckLinks },
    { ref: { kind: "tool", id: "tool:read_meta" }, item: toolReadMeta },
  ];
}

async function recordTwoRounds(coordinator) {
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
  await coordinator.record({ type: "round-end" });
  await coordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:read_meta" },
    cause: "user",
  });
  await coordinator.record({ type: "round-end" });
}

test("retries in the same dialog after a rejected put and avoids duplicate writes", async () => {
  const store = createFixtureStore();
  let failOnce = true;
  const library = {
    async put(text, origin) {
      if (failOnce) {
        failOnce = false;
        store.calls.push({ text, origin, failed: true });
        throw new Error("EACCES: permission denied, open '/private/path/belt'");
      }
      return store.put(text, origin);
    },
  };

  const memoryFile = createMemoryFile(undefined);
  const memory = openSaveMemory(memoryFile);
  const events = createFakeEventStore();
  const prompts = [];
  const responses = [
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["my-retried-belt"],
      selected: ["1", "3"],
    },
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["my-retried-belt"],
      selected: ["1", "3"],
    },
  ];

  const dialog = createRoundSaveDialog({
    library,
    prompt(view, question) {
      prompts.push({
        html: renderPage(view),
        announcement: view.announcement,
        putCountAtPrompt: store.calls.length,
        question,
      });
      return responses.shift();
    },
  });

  const coordinator = createRoundSaveCoordinator({
    project: "/projects/retry",
    events,
    memory,
    beltItems: () => [],
    candidates,
    job: () => "Check website links",
    present: dialog.present,
    onAnswer: dialog.onAnswer,
  });

  await recordTwoRounds(coordinator);

  assert.equal(prompts.length, 2);
  // First prompt has no prior writes; second prompt follows exactly one failed attempt.
  assert.equal(prompts[0].putCountAtPrompt, 0);
  assert.equal(prompts[1].putCountAtPrompt, 1);
  assert.equal(store.calls.length, 2);

  // Retry view keeps a useful message without leaking raw paths or claiming success.
  const retryAnnouncement = prompts[1].announcement ?? "";
  assert.match(retryAnnouncement, /could not be saved/i);
  assert.match(retryAnnouncement, /nothing was saved/i);
  assert.match(retryAnnouncement, /try again/i);
  assert.doesNotMatch(retryAnnouncement, /belt saved/i);
  assert.doesNotMatch(retryAnnouncement, /\/private\/path/);

  const retryHtml = prompts[1].html;
  assert.match(retryHtml, /role="status"/);
  assert.match(retryHtml, /value="my-retried-belt"/);
  assert.doesNotMatch(retryHtml, /name="selected" value="0" checked/);
  assert.match(retryHtml, /name="selected" value="1" checked/);
  assert.doesNotMatch(retryHtml, /name="selected" value="2" checked/);
  assert.match(retryHtml, /name="selected" value="3" checked/);

  // Explicit resubmission stored the edited belt and exact selection.
  assert.equal(store.stored.size, 1);
  const saved = store.stored.get("my-retried-belt");
  assert.ok(saved);
  const parsed = readBelt(saved.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, "my-retried-belt");
  assert.deepEqual(
    parsed.belt.items.map((item) => item.kind),
    ["skill", "tool"],
  );
  assert.equal(parsed.belt.items[0].name, "unused-helper");
  assert.deepEqual(
    parsed.belt.items[1].tools.map((tool) => tool.name),
    ["read_meta"],
  );

  // Calling onAnswer again for the settled question must not write a second time.
  await dialog.onAnswer(prompts[0].question, {
    choice: "save",
    name: "my-retried-belt",
    selected: [
      { kind: "skill", id: "skill:unused" },
      { kind: "tool", id: "tool:read_meta" },
    ],
  });
  assert.equal(store.calls.length, 2);

  const next = await coordinator.check();
  assert.deepEqual(next, { status: "skipped", reason: "already-asked" });
});

test("dismissal after a rejected put saves nothing and does not opt out", async () => {
  const store = createFixtureStore();
  const library = {
    async put(text, origin) {
      store.calls.push({ text, origin, failed: true });
      throw new Error("ENOSPC: no space left on device");
    },
  };

  const memoryFile = createMemoryFile(undefined);
  const memory = openSaveMemory(memoryFile);
  const events = createFakeEventStore();
  const prompts = [];
  const responses = [
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["dismiss-after-error"],
      selected: ["0", "2"],
    },
    undefined,
  ];

  const dialog = createRoundSaveDialog({
    library,
    prompt(view, question) {
      prompts.push({
        html: renderPage(view),
        announcement: view.announcement,
        question,
      });
      return responses.shift();
    },
  });

  const coordinator = createRoundSaveCoordinator({
    project: "/projects/dismiss-after-error",
    events,
    memory,
    beltItems: () => [],
    candidates,
    present: dialog.present,
    onAnswer: dialog.onAnswer,
  });

  await recordTwoRounds(coordinator);

  assert.equal(prompts.length, 2);
  assert.equal(store.calls.length, 1);
  assert.equal(store.stored.size, 0);
  assert.match(prompts[1].announcement ?? "", /could not be saved/i);
  assert.match(prompts[1].html, /value="dismiss-after-error"/);

  // Calling onAnswer after dismissal must not trigger another write.
  await dialog.onAnswer(prompts[0].question, {
    choice: "save",
    name: "dismiss-after-error",
    selected: [{ kind: "skill", id: "skill:site-check" }],
  });
  assert.equal(store.calls.length, 1);

  const savedMemory = JSON.parse(memoryFile.snapshot());
  assert.equal(Object.values(savedMemory.projects)[0].optedOut, false);
  assert.equal(Object.values(savedMemory.projects)[0].asked.length, 1);

  const next = await coordinator.check();
  assert.deepEqual(next, { status: "skipped", reason: "already-asked" });
});

test("retry after a rejected put handles an existing name conflict in the same dialog", async () => {
  const existingText = JSON.stringify({
    format_version: 1,
    name: "taken-belt",
    version: "1.0.0",
    items: [skillSiteCheck],
  });
  const seed = createFixtureStore();
  const store = createFixtureStore([seed.entry(existingText, "saved")]);
  let failOnce = true;
  const library = {
    async put(text, origin) {
      if (failOnce) {
        failOnce = false;
        store.calls.push({ text, origin, failed: true });
        throw new Error("EROFS: read-only file system");
      }
      return store.put(text, origin);
    },
  };

  const memory = openSaveMemory(createMemoryFile(undefined));
  const events = createFakeEventStore();
  const prompts = [];
  const responses = [
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["taken-belt"],
      selected: ["0", "3"],
    },
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["taken-belt"],
      selected: ["0", "3"],
    },
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["fresh-belt"],
      selected: ["0", "3"],
    },
  ];

  const dialog = createRoundSaveDialog({
    library,
    prompt(view, question) {
      prompts.push({
        html: renderPage(view),
        announcement: view.announcement,
        question,
      });
      return responses.shift();
    },
  });

  const coordinator = createRoundSaveCoordinator({
    project: "/projects/conflict-after-error",
    events,
    memory,
    beltItems: () => [],
    candidates,
    takenNames: () => ["taken-belt"],
    present: dialog.present,
    onAnswer: dialog.onAnswer,
  });

  await recordTwoRounds(coordinator);

  assert.equal(prompts.length, 3);
  assert.equal(store.calls.length, 3);
  assert.match(prompts[1].announcement ?? "", /could not be saved/i);
  assert.match(prompts[1].html, /value="taken-belt"/);
  assert.match(prompts[1].html, /name="selected" value="0" checked/);
  assert.doesNotMatch(prompts[1].html, /name="selected" value="1" checked/);
  assert.doesNotMatch(prompts[1].html, /name="selected" value="2" checked/);
  assert.match(prompts[1].html, /name="selected" value="3" checked/);

  assert.match(prompts[2].announcement ?? "", /already taken/i);
  assert.match(prompts[2].html, /value="taken-belt"/);
  assert.match(prompts[2].html, /name="selected" value="0" checked/);
  assert.match(prompts[2].html, /name="selected" value="3" checked/);

  assert.equal(store.stored.has("taken-belt"), true);
  assert.equal(store.stored.has("fresh-belt"), true);

  await dialog.onAnswer(prompts[0].question, {
    choice: "save",
    name: "fresh-belt",
    selected: [
      { kind: "skill", id: "skill:site-check" },
      { kind: "tool", id: "tool:read_meta" },
    ],
  });
  assert.equal(store.calls.length, 3);
});

test("project opt-out after a rejected put records opt-out and writes nothing", async () => {
  const store = createFixtureStore();
  const library = {
    async put(text, origin) {
      store.calls.push({ text, origin, failed: true });
      throw new Error("EIO: input/output error");
    },
  };

  const memoryFile = createMemoryFile(undefined);
  const memory = openSaveMemory(memoryFile);
  const events = createFakeEventStore();
  const prompts = [];
  const responses = [
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["optout-after-error"],
      selected: ["0", "2"],
    },
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["never-in-project"],
      name: ["optout-after-error"],
      selected: ["0", "2"],
    },
  ];

  const dialog = createRoundSaveDialog({
    library,
    prompt(view, question) {
      prompts.push({
        html: renderPage(view),
        announcement: view.announcement,
        question,
      });
      return responses.shift();
    },
  });

  const coordinator = createRoundSaveCoordinator({
    project: "/projects/optout-after-error",
    events,
    memory,
    beltItems: () => [],
    candidates,
    present: dialog.present,
    onAnswer: dialog.onAnswer,
  });

  await recordTwoRounds(coordinator);

  assert.equal(prompts.length, 2);
  assert.equal(store.calls.length, 1);
  assert.equal(store.stored.size, 0);

  const savedMemory = JSON.parse(memoryFile.snapshot());
  assert.equal(Object.values(savedMemory.projects)[0].optedOut, true);

  await dialog.onAnswer(prompts[0].question, {
    choice: "save",
    name: "optout-after-error",
    selected: [{ kind: "skill", id: "skill:site-check" }],
  });
  assert.equal(store.calls.length, 1);

  const later = await coordinator.check();
  assert.deepEqual(later, { status: "skipped", reason: "opted-out" });
});

test("submitSaveQuestion handles synchronous throws and non-Error rejections without losing form state", async () => {
  const q = buildSaveQuestion({
    candidates: candidates(),
    events: [
      {
        type: "load",
        item: { kind: "skill", id: "skill:site-check" },
        cause: "user",
        time: FIXED_TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:site-check" },
        time: FIXED_TIME,
        round: 1,
      },
    ],
    job: "Docs check",
    takenNames: [],
  });

  for (const putImpl of [
    () => {
      throw new Error("sync boom");
    },
    async () => {
      throw "non-error failure";
    },
  ]) {
    let calls = 0;
    const submitted = await submitSaveQuestion(
      q,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["save"],
        name: ["kept-name"],
        selected: ["1", "3"],
      },
      () => {
        calls++;
        return putImpl();
      },
    );
    assert.equal(calls, 1);
    assert.equal(submitted.result.status, "invalid");
    const html = renderPage(submitted.view);
    assert.match(submitted.view.announcement ?? "", /could not be saved/i);
    assert.match(submitted.view.announcement ?? "", /nothing was saved/i);
    assert.match(submitted.view.announcement ?? "", /try again/i);
    assert.match(html, /value="kept-name"/);
    assert.doesNotMatch(html, /name="selected" value="0" checked/);
    assert.match(html, /name="selected" value="1" checked/);
    assert.doesNotMatch(html, /name="selected" value="2" checked/);
    assert.match(html, /name="selected" value="3" checked/);
  }
});
