import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { createRoundSaveDialog } from "../packages/picker/src/round-save-dialog.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionAnswer,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const TIME = "2026-12-30T10:00:00.000Z";

const skillUsed = {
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

const toolLinks = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name: "check_links", fingerprint: FP_1 }],
};

function makeCandidates() {
  return [
    { ref: { kind: "skill", id: "skill:site-check" }, item: skillUsed },
    { ref: { kind: "skill", id: "skill:unused" }, item: skillUnused },
    { ref: { kind: "tool", id: "tool:check_links" }, item: toolLinks },
  ];
}

function makeQuestion() {
  return buildSaveQuestion({
    candidates: makeCandidates(),
    events: [
      {
        type: "load",
        item: { kind: "skill", id: "skill:site-check" },
        cause: "user",
        time: TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:site-check" },
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:unused" },
        cause: "user",
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:check_links" },
        cause: "user",
        time: TIME,
        round: 1,
      },
    ],
    job: "Docs search",
    takenNames: [],
  });
}

function createMemoryLibrary() {
  const entries = [];
  const names = new Set();
  return {
    entries,
    async put(text, origin) {
      const parsed = readBelt(text, "local");
      if (!parsed.ok) {
        return { status: "invalid", problems: parsed.problems };
      }
      const key = parsed.belt.name.toLowerCase();
      if (names.has(key)) {
        return { status: "exists" };
      }
      names.add(key);
      const entry = {
        id: String(entries.length + 1).padStart(64, "0"),
        origin,
        storedAt: TIME,
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      };
      entries.push(entry);
      return { status: "stored", entry };
    },
  };
}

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
  await coordinator.record({ type: "round-end" });
}

test("saveQuestionAnswer rejects repeated name fields on Save and preserves omitted fallback", () => {
  const q = makeQuestion();

  assert.deepEqual(
    saveQuestionAnswer(q, {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      selected: ["0"],
    }),
    {
      choice: "save",
      name: q.suggestedName,
      selected: [q.items[0].ref],
    },
  );

  assert.deepEqual(
    saveQuestionAnswer(q, {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [],
      selected: ["0"],
    }),
    {
      choice: "save",
      name: q.suggestedName,
      selected: [q.items[0].ref],
    },
  );

  assert.deepEqual(
    saveQuestionAnswer(q, {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["custom-name"],
      selected: ["1"],
    }),
    {
      choice: "save",
      name: "custom-name",
      selected: [q.items[1].ref],
    },
  );

  for (const repeated of [
    ["first-name", "second-name"],
    ["same-name", "same-name"],
    ["first-name", ""],
    ["", ""],
  ]) {
    const answer = saveQuestionAnswer(q, {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: repeated,
      selected: ["1", "2"],
    });
    assert.deepEqual(answer, {
      choice: "save",
      name: null,
      selected: [q.items[1].ref, q.items[2].ref],
    });
  }

  for (const choice of ["not-now", "never-in-project"]) {
    const answer = saveQuestionAnswer(q, {
      action: [SAVE_QUESTION_ACTION],
      choice: [choice],
      name: ["first-name", "second-name"],
      selected: ["0"],
    });
    assert.equal(answer.choice, choice);
  }
});

test("submitSaveQuestion rejects repeated names without writing and keeps selection intact", async () => {
  const q = makeQuestion();
  const library = createMemoryLibrary();

  for (const repeated of [
    ["first-name", "second-name"],
    ["same-name", "same-name"],
    ["first-name", ""],
    ["", ""],
  ]) {
    const submitted = await submitSaveQuestion(
      q,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["save"],
        name: repeated,
        selected: ["1", "2"],
      },
      (text, origin) => library.put(text, origin),
    );
    assert.equal(submitted.result.status, "invalid");
    assert.equal(library.entries.length, 0);
    assert.match(submitted.result.problems.join(" "), /one belt name/i);

    const html = renderPage(submitted.view);
    assert.match(html, /name="name" value="" maxlength="64" required/);
    assert.doesNotMatch(html, /name="name" value="docs-search"/);
    assert.doesNotMatch(html, /name="selected" value="0" checked/);
    assert.match(html, /name="selected" value="1" checked/);
    assert.match(html, /name="selected" value="2" checked/);
  }

  const corrected = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["corrected-bundle"],
      selected: ["1", "2"],
    },
    (text, origin) => library.put(text, origin),
  );
  assert.equal(corrected.result.status, "saved");
  assert.equal(library.entries.length, 1);
  assert.equal(library.entries[0].name, "corrected-bundle");
  const parsed = readBelt(library.entries[0].text, "local");
  assert.equal(parsed.ok, true);
  assert.deepEqual(
    parsed.belt.items.map((item) => item.kind),
    ["skill", "tool"],
  );
  assert.equal(parsed.belt.items[0].name, "unused-helper");
  assert.equal(parsed.belt.items[1].server, "site-tools");
});

test("submitSaveQuestion keeps empty selection problem alongside multiple names", async () => {
  const q = makeQuestion();
  const library = createMemoryLibrary();

  const submitted = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["one", "two"],
      selected: [],
    },
    (text, origin) => library.put(text, origin),
  );
  assert.equal(submitted.result.status, "invalid");
  assert.equal(library.entries.length, 0);
  const text = submitted.result.problems.join(" ");
  assert.match(text, /one belt name/i);
  assert.match(text, /Select at least one item/i);
});

test("submitSaveQuestion preserves omitted-name fallback and non-save independence", async () => {
  const q = makeQuestion();

  for (const values of [
    { action: [SAVE_QUESTION_ACTION], choice: ["save"], selected: ["0"] },
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [],
      selected: ["0"],
    },
  ]) {
    const library = createMemoryLibrary();
    const submitted = await submitSaveQuestion(q, values, (text, origin) =>
      library.put(text, origin),
    );
    assert.equal(submitted.result.status, "saved");
    assert.equal(library.entries.length, 1);
    assert.equal(library.entries[0].name, q.suggestedName);
  }

  const library = createMemoryLibrary();
  const invalidAction = await submitSaveQuestion(
    q,
    {
      action: ["other-action"],
      choice: ["save"],
      name: ["one", "two"],
      selected: ["0"],
    },
    (text, origin) => library.put(text, origin),
  );
  assert.equal(invalidAction.result.status, "not-saved");
  assert.equal(library.entries.length, 0);

  for (const [choice, expected] of [
    ["not-now", "not-saved"],
    ["never-in-project", "opt-out"],
  ]) {
    const submitted = await submitSaveQuestion(
      q,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: [choice],
        name: ["one", "one"],
        selected: ["0"],
      },
      (text, origin) => library.put(text, origin),
    );
    assert.equal(submitted.result.status, expected);
    assert.equal(library.entries.length, 0);
  }
});

test("round dialog retries repeated names with zero writes and saves once after correction", async () => {
  const library = createMemoryLibrary();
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
      name: ["first-belt", "second-belt"],
      selected: ["0", "2"],
    },
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["same-belt", "same-belt"],
      selected: ["0", "2"],
    },
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["corrected-belt"],
      selected: ["1", "2"],
    },
  ];

  let lastQuestion;
  const dialog = createRoundSaveDialog({
    library: trackedLibrary,
    prompt(view, question) {
      lastQuestion = question;
      seen.push({
        html: renderPage(view),
        announcement: view.announcement,
        putCallsAtPrompt: putCalls,
      });
      return responses.shift();
    },
  });

  const coordinator = createRoundSaveCoordinator({
    project: "/projects/cardinality",
    events,
    memory,
    beltItems: () => [],
    candidates: makeCandidates,
    job: () => "Docs search",
    present: dialog.present,
    onAnswer: dialog.onAnswer,
  });

  await recordTwoRounds(coordinator);

  assert.equal(seen.length, 3);
  assert.equal(seen[0].putCallsAtPrompt, 0);
  assert.equal(seen[1].putCallsAtPrompt, 0);
  assert.equal(seen[2].putCallsAtPrompt, 0);
  assert.equal(putCalls, 1);

  for (const retry of [seen[1], seen[2]]) {
    assert.match(retry.announcement ?? "", /one belt name/i);
    assert.match(retry.html, /name="name" value="" maxlength="64" required/);
    assert.match(retry.html, /name="selected" value="0" checked/);
    assert.doesNotMatch(retry.html, /name="selected" value="1" checked/);
    assert.match(retry.html, /name="selected" value="2" checked/);
  }

  assert.equal(library.entries.length, 1);
  assert.equal(library.entries[0].name, "corrected-belt");
  const parsed = readBelt(library.entries[0].text, "local");
  assert.equal(parsed.ok, true);
  assert.deepEqual(
    parsed.belt.items.map((item) => item.kind),
    ["skill", "tool"],
  );
  assert.equal(parsed.belt.items[0].name, "unused-helper");
  assert.equal(parsed.belt.items[1].server, "site-tools");

  await dialog.onAnswer(lastQuestion, {
    choice: "save",
    name: "corrected-belt",
    selected: [
      { kind: "skill", id: "skill:unused" },
      { kind: "tool", id: "tool:check_links" },
    ],
  });
  assert.equal(putCalls, 1);
});

test("round dialog leaves not-now and project opt-out independent of repeated names", async () => {
  for (const [choice, expectedOptOut, expectedReason] of [
    ["not-now", false, "already-asked"],
    ["never-in-project", true, "opted-out"],
  ]) {
    const library = createMemoryLibrary();
    const memoryFile = createMemoryFile(undefined);
    const memory = openSaveMemory(memoryFile);
    const events = createFakeEventStore();
    let prompts = 0;

    const dialog = createRoundSaveDialog({
      library,
      prompt() {
        prompts++;
        return {
          action: [SAVE_QUESTION_ACTION],
          choice: [choice],
          name: ["one", "two"],
          selected: ["0"],
        };
      },
    });

    const coordinator = createRoundSaveCoordinator({
      project: `/projects/${choice}`,
      events,
      memory,
      beltItems: () => [],
      candidates: makeCandidates,
      present: dialog.present,
      onAnswer: dialog.onAnswer,
    });

    await recordTwoRounds(coordinator);

    assert.equal(prompts, 1);
    assert.equal(library.entries.length, 0);
    const stored = JSON.parse(memoryFile.snapshot());
    assert.equal(Object.values(stored.projects)[0].optedOut, expectedOptOut);
    const again = await coordinator.check();
    assert.deepEqual(again, { status: "skipped", reason: expectedReason });
  }
});
