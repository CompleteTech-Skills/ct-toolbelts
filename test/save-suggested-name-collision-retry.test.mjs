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
  NAME_TAKEN_MESSAGE,
  SAVE_QUESTION_ACTION,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";

const VALID_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const MAX_SUGGESTED_LENGTH = 40;
const FIXED_TIME = "2026-12-30T10:00:00.000Z";
const LATER_TIME = "2026-12-30T10:05:00.000Z";

const LONG_PREFIX = "alpha-beta-gamma-delta-epsilon-zeta-eta";
const FIRST_JOB = "Alpha Beta: Gamma, Delta & Epsilon (Zeta) Eta — One";
const SECOND_JOB = "ALPHA_BETA gamma.delta epsilon-zeta eta   two";

const SHARED_SERVER = "workspace-tools";
const SHARED_PACKAGE = "npm:@example-org/workspace-tools@2.3.1";

const skillOne = {
  ref: { kind: "skill", id: `skill:${LONG_PREFIX}-lint` },
  item: {
    kind: "skill",
    name: `${LONG_PREFIX}-lint`,
    repo: "github.com/example-org/skills",
    path: "skills/lint",
    commit: "1".repeat(40),
  },
};

const skillTwo = {
  ref: { kind: "skill", id: `skill:${LONG_PREFIX}-docs` },
  item: {
    kind: "skill",
    name: `${LONG_PREFIX}-docs`,
    repo: "github.com/example-org/skills",
    path: "skills/docs",
    commit: "2".repeat(40),
  },
};

const skillThree = {
  ref: { kind: "skill", id: `skill:${LONG_PREFIX}-audit` },
  item: {
    kind: "skill",
    name: `${LONG_PREFIX}-audit`,
    repo: "github.com/example-org/skills",
    path: "skills/audit",
    commit: "3".repeat(40),
  },
};

const toolRead = {
  ref: { kind: "tool", id: `tool:${SHARED_SERVER}/read_index` },
  item: {
    kind: "tool",
    server: SHARED_SERVER,
    package: SHARED_PACKAGE,
    tools: [{ name: "read_index", fingerprint: `sha256:${"a".repeat(64)}` }],
  },
};

const toolCheck = {
  ref: { kind: "tool", id: `tool:${SHARED_SERVER}/check_links` },
  item: {
    kind: "tool",
    server: SHARED_SERVER,
    package: SHARED_PACKAGE,
    tools: [{ name: "check_links", fingerprint: `sha256:${"b".repeat(64)}` }],
  },
};

const toolFormat = {
  ref: { kind: "tool", id: `tool:${SHARED_SERVER}/format_report` },
  item: {
    kind: "tool",
    server: SHARED_SERVER,
    package: SHARED_PACKAGE,
    tools: [{ name: "format_report", fingerprint: `sha256:${"c".repeat(64)}` }],
  },
};

function normalizedRaw(job) {
  return (job.toLowerCase().match(/[a-z0-9]+/g) ?? []).join("-");
}

function buildPair(takenNames = []) {
  const first = buildSaveQuestion({
    candidates: [skillOne, skillTwo, toolRead, toolCheck],
    events: [
      {
        type: "load",
        item: skillOne.ref,
        cause: "user",
        time: FIXED_TIME,
        round: 1,
      },
      { type: "use", item: skillOne.ref, time: FIXED_TIME, round: 1 },
      {
        type: "load",
        item: skillTwo.ref,
        cause: "automatic",
        time: FIXED_TIME,
        round: 1,
      },
      {
        type: "load",
        item: toolRead.ref,
        cause: "user",
        time: FIXED_TIME,
        round: 1,
      },
      { type: "use", item: toolRead.ref, time: FIXED_TIME, round: 1 },
      {
        type: "load",
        item: toolCheck.ref,
        cause: "user",
        time: FIXED_TIME,
        round: 1,
      },
    ],
    job: FIRST_JOB,
    takenNames,
  });

  const second = buildSaveQuestion({
    candidates: [skillOne, skillThree, toolCheck, toolFormat],
    events: [
      {
        type: "load",
        item: skillOne.ref,
        cause: "user",
        time: FIXED_TIME,
        round: 1,
      },
      {
        type: "load",
        item: skillThree.ref,
        cause: "user",
        time: FIXED_TIME,
        round: 1,
      },
      { type: "use", item: skillThree.ref, time: LATER_TIME, round: 2 },
      {
        type: "load",
        item: toolCheck.ref,
        cause: "user",
        time: FIXED_TIME,
        round: 1,
      },
      { type: "use", item: toolCheck.ref, time: LATER_TIME, round: 2 },
      {
        type: "load",
        item: toolFormat.ref,
        cause: "automatic",
        time: FIXED_TIME,
        round: 1,
      },
    ],
    job: SECOND_JOB,
    takenNames,
  });

  return { first, second };
}

async function withTempLibrary(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "ct-save-name-collision-retry-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const open = () =>
    openBeltLibrary({
      root,
      read: (text) => readBelt(text, "local"),
      now: () => new Date(FIXED_TIME),
    });
  return { root, open };
}

function checkedIndexes(question) {
  return question.items.flatMap((item, index) =>
    item.checked ? [String(index)] : [],
  );
}

test("colliding suggestions after normalization and cap preserve first entry, keep second choices, and retry cleanly", async (t) => {
  const temp = await withTempLibrary(t);
  const lib = temp.open();
  const takenNames = [];
  const { first, second } = buildPair(takenNames);

  const rawFirst = normalizedRaw(FIRST_JOB);
  const rawSecond = normalizedRaw(SECOND_JOB);
  assert.notEqual(FIRST_JOB, SECOND_JOB);
  assert.notEqual(rawFirst, rawSecond);
  assert.ok(rawFirst.length > MAX_SUGGESTED_LENGTH);
  assert.ok(rawSecond.length > MAX_SUGGESTED_LENGTH);
  assert.equal(first.suggestedName, LONG_PREFIX);
  assert.equal(second.suggestedName, LONG_PREFIX);
  assert.equal(first.suggestedName, second.suggestedName);
  assert.match(first.suggestedName, VALID_NAME);

  assert.deepEqual(
    first.items.map(({ checked }) => checked),
    [true, false, true, false],
  );
  assert.deepEqual(
    second.items.map(({ checked }) => checked),
    [false, true, true, false],
  );

  let firstWrites = 0;
  const firstSaved = await submitSaveQuestion(
    first,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [first.suggestedName],
      selected: checkedIndexes(first),
    },
    async (text, origin) => {
      firstWrites += 1;
      assert.equal(origin, "saved");
      return lib.put(text, origin);
    },
  );
  assert.equal(firstWrites, 1);
  assert.equal(firstSaved.result.status, "saved");
  const firstId = firstSaved.result.id;
  const firstBefore = await lib.get(firstId);
  assert.ok(firstBefore);
  assert.equal(firstBefore.name, first.suggestedName);

  let secondWrites = 0;
  const conflicted = await submitSaveQuestion(
    second,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [second.suggestedName],
      selected: checkedIndexes(second),
    },
    async (text, origin) => {
      secondWrites += 1;
      assert.equal(origin, "saved");
      return lib.put(text, origin);
    },
  );
  assert.equal(secondWrites, 1);
  assert.equal(conflicted.result.status, "name-taken");

  const afterConflict = await lib.list();
  assert.deepEqual(afterConflict.unreadable, []);
  assert.equal(afterConflict.entries.length, 1);
  const firstAfterConflict = await lib.get(firstId);
  assert.ok(firstAfterConflict);
  assert.equal(firstAfterConflict.text, firstBefore.text);

  const retryHtml = renderPage(conflicted.view);
  assert.match(retryHtml, new RegExp(NAME_TAKEN_MESSAGE));
  assert.match(retryHtml, new RegExp(`name="name" value="${LONG_PREFIX}"`));
  assert.doesNotMatch(retryHtml, /name="selected" value="0" checked/);
  assert.match(retryHtml, /name="selected" value="1" checked/);
  assert.match(retryHtml, /name="selected" value="2" checked/);
  assert.doesNotMatch(retryHtml, /name="selected" value="3" checked/);
  assert.match(retryHtml, /Used in this session/);
  assert.match(retryHtml, /Unused in this session/);
  assert.deepEqual(
    second.items.map(({ checked }) => checked),
    [false, true, true, false],
  );

  const retryName = `${LONG_PREFIX}-retry`;
  assert.match(retryName, VALID_NAME);
  assert.notEqual(retryName, first.suggestedName);

  let retryWrites = 0;
  const retried = await submitSaveQuestion(
    second,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [retryName],
      selected: checkedIndexes(second),
    },
    async (text, origin) => {
      retryWrites += 1;
      assert.equal(origin, "saved");
      return lib.put(text, origin);
    },
  );
  assert.equal(retryWrites, 1);
  assert.equal(retried.result.status, "saved");
  assert.notEqual(retried.result.id, firstId);

  const reopened = temp.open();
  const listed = await reopened.list();
  assert.deepEqual(listed.unreadable, []);
  assert.equal(listed.entries.length, 2);

  const storedFirst = await reopened.get(firstId);
  const storedSecond = await reopened.get(retried.result.id);
  assert.ok(storedFirst);
  assert.ok(storedSecond);
  assert.equal(storedFirst.text, firstBefore.text);
  assert.equal(storedFirst.origin, "saved");
  assert.equal(storedSecond.origin, "saved");

  const parsedFirst = readBelt(storedFirst.text, "local");
  const parsedSecond = readBelt(storedSecond.text, "local");
  assert.equal(parsedFirst.ok, true);
  assert.equal(parsedSecond.ok, true);
  assert.equal(parsedFirst.belt.name, first.suggestedName);
  assert.equal(parsedFirst.belt.version, "1.0.0");
  assert.deepEqual(parsedFirst.belt.items, [skillOne.item, toolRead.item]);
  assert.equal(parsedSecond.belt.name, retryName);
  assert.equal(parsedSecond.belt.version, "1.0.0");
  assert.deepEqual(parsedSecond.belt.items, [skillThree.item, toolCheck.item]);
});

test("not-now before saving and after a colliding suggestion writes nothing to the library", async (t) => {
  const temp = await withTempLibrary(t);
  const lib = temp.open();
  const { first, second } = buildPair([]);

  let freshDismissWrites = 0;
  const freshDismiss = await submitSaveQuestion(
    second,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["not-now"],
      name: [second.suggestedName],
      selected: checkedIndexes(second),
    },
    async (text, origin) => {
      freshDismissWrites += 1;
      return lib.put(text, origin);
    },
  );
  assert.equal(freshDismissWrites, 0);
  assert.equal(freshDismiss.result.status, "not-saved");
  assert.deepEqual((await lib.list()).entries, []);

  const firstSaved = await submitSaveQuestion(
    first,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [first.suggestedName],
      selected: checkedIndexes(first),
    },
    (text, origin) => lib.put(text, origin),
  );
  assert.equal(firstSaved.result.status, "saved");
  const firstBefore = await lib.get(firstSaved.result.id);
  assert.ok(firstBefore);

  let conflictWrites = 0;
  const conflicted = await submitSaveQuestion(
    second,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [second.suggestedName],
      selected: checkedIndexes(second),
    },
    async (text, origin) => {
      conflictWrites += 1;
      return lib.put(text, origin);
    },
  );
  assert.equal(conflictWrites, 1);
  assert.equal(conflicted.result.status, "name-taken");

  let followUpWrites = 0;
  const dismissed = await submitSaveQuestion(
    second,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["not-now"],
      name: [second.suggestedName],
      selected: checkedIndexes(second),
    },
    async (text, origin) => {
      followUpWrites += 1;
      return lib.put(text, origin);
    },
  );
  assert.equal(followUpWrites, 0);
  assert.equal(dismissed.result.status, "not-saved");

  const reopened = temp.open();
  const listed = await reopened.list();
  assert.deepEqual(listed.unreadable, []);
  assert.equal(listed.entries.length, 1);
  const storedFirst = await reopened.get(firstSaved.result.id);
  assert.ok(storedFirst);
  assert.equal(storedFirst.text, firstBefore.text);
});
