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

const VALID_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const FIXED_TIME = "2026-12-30T10:00:00.000Z";
const FALLBACK_NAME = "my-belt";

const usedSkill = {
  ref: { kind: "skill", id: "skill:used" },
  item: {
    kind: "skill",
    name: "release-check",
    repo: "github.com/example-org/skills",
    path: "skills/release-check",
    commit: "a".repeat(40),
  },
};

const unusedSkill = {
  ref: { kind: "skill", id: "skill:unused" },
  item: {
    kind: "skill",
    name: "discarded-helper",
    repo: "github.com/example-org/skills",
    path: "skills/discarded-helper",
    commit: "b".repeat(40),
  },
};

const unusedTool = {
  ref: { kind: "tool", id: "tool:unused" },
  item: {
    kind: "tool",
    server: "docs-server",
    package: "npm:@example-org/docs-server@1.0.0",
    tools: [{ name: "search_docs", fingerprint: `sha256:${"1".repeat(64)}` }],
  },
};

const BASE_EVENTS = [
  {
    type: "load",
    item: usedSkill.ref,
    cause: "user",
    time: FIXED_TIME,
    round: 1,
  },
  {
    type: "use",
    item: usedSkill.ref,
    time: FIXED_TIME,
    round: 1,
  },
  {
    type: "load",
    item: unusedSkill.ref,
    cause: "automatic",
    time: FIXED_TIME,
    round: 1,
  },
  {
    type: "load",
    item: unusedTool.ref,
    cause: "user",
    time: FIXED_TIME,
    round: 1,
  },
];

function makeQuestion(job, takenNames = []) {
  return buildSaveQuestion({
    candidates: [usedSkill, unusedSkill, unusedTool],
    events: BASE_EVENTS,
    ...(job === undefined ? {} : { job }),
    takenNames,
  });
}

async function withTempLibrary(t) {
  const created = await mkdtemp(join(tmpdir(), "ct-save-name-fidelity-"));
  const root = await realpath(created);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const lib = openBeltLibrary({
    root,
    read: (text) => readBelt(text, "local"),
    now: () => new Date(FIXED_TIME),
  });
  return { root, lib };
}

function assertNoUnrelatedFieldsOrLeaks(belt, rawText, job, discardedTokens) {
  assert.deepEqual(Object.keys(belt).sort(), [
    "format_version",
    "items",
    "name",
    "version",
  ]);
  if (job && job.trim().length > 0) {
    assert.equal(rawText.includes(job), false);
  }
  for (const token of discardedTokens) {
    assert.equal(rawText.includes(token), false);
  }
}

test("punctuation job text flows through picker and temp library without leaking", async (t) => {
  const { lib } = await withTempLibrary(t);
  const job = "Ship v2.0: docs, API & CLI — (beta)!";
  const q = makeQuestion(job);

  assert.match(q.suggestedName, VALID_NAME);
  assert.equal(q.suggestedName, "ship-v2-0-docs-api-cli-beta");
  assert.equal(q.items[0].checked, true);
  assert.equal(q.items[1].checked, false);
  assert.equal(q.items[2].checked, false);

  const html = renderPage(saveQuestionView(q));
  assert.match(html, new RegExp(`name="name" value="${q.suggestedName}"`));
  assert.match(html, /name="selected" value="0" checked/);
  assert.doesNotMatch(html, /name="selected" value="1" checked/);
  assert.doesNotMatch(html, /name="selected" value="2" checked/);
  assert.match(html, /Used in this session/);
  assert.match(html, /Unused in this session/);

  let writes = 0;
  const submitted = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [q.suggestedName],
      selected: ["0"],
    },
    async (text, origin) => {
      writes += 1;
      assert.equal(origin, "saved");
      return lib.put(text, origin);
    },
  );

  assert.equal(writes, 1);
  assert.equal(submitted.result.status, "saved");
  const stored = await lib.get(submitted.result.id);
  assert.ok(stored);
  assert.equal(stored.name, q.suggestedName);
  assert.equal(stored.origin, "saved");

  const parsed = readBelt(stored.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, q.suggestedName);
  assert.equal(parsed.belt.items.length, 1);
  assert.equal(parsed.belt.items[0].kind, "skill");
  assert.equal(parsed.belt.items[0].name, "release-check");
  assertNoUnrelatedFieldsOrLeaks(parsed.belt, stored.text, job, [
    "discarded-helper",
    "docs-server",
    "search_docs",
  ]);
});

test("non-Latin and empty usable job text produce valid names or the existing fallback", async (t) => {
  const cases = [
    { label: "empty string", job: "", expected: FALLBACK_NAME },
    { label: "undefined job", job: undefined, expected: FALLBACK_NAME },
    { label: "whitespace only", job: "   \t\r\n  ", expected: FALLBACK_NAME },
    {
      label: "punctuation only",
      job: "— !@# $%^ &*()...",
      expected: FALLBACK_NAME,
    },
    {
      label: "non-Latin only",
      job: "日本語テスト の 作業",
      expected: FALLBACK_NAME,
    },
    {
      label: "mixed non-Latin and Latin",
      job: "日本語 release チェック 🚀 café",
      expected: "release-caf",
    },
    {
      label: "Cyrillic and digits",
      job: "Проверка релиза 2026",
      expected: "2026",
    },
  ];

  for (const entry of cases) {
    const q = makeQuestion(entry.job);
    assert.equal(q.suggestedName, entry.expected, entry.label);
    assert.match(q.suggestedName, VALID_NAME, entry.label);
  }

  const { lib } = await withTempLibrary(t);
  const nonLatinJob = "日本語の配布チェック — !!!";
  const q = makeQuestion(nonLatinJob);
  assert.equal(q.suggestedName, FALLBACK_NAME);

  const html = renderPage(saveQuestionView(q));
  assert.match(html, new RegExp(`name="name" value="${FALLBACK_NAME}"`));

  const submitted = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [q.suggestedName],
      selected: ["0"],
    },
    (text, origin) => lib.put(text, origin),
  );
  assert.equal(submitted.result.status, "saved");
  const stored = await lib.get(submitted.result.id);
  assert.ok(stored);
  assert.equal(stored.name, FALLBACK_NAME);
  const parsed = readBelt(stored.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, FALLBACK_NAME);
  assertNoUnrelatedFieldsOrLeaks(parsed.belt, stored.text, nonLatinJob, [
    "discarded-helper",
    "docs-server",
  ]);
});

test("long job text stays within suggested length and valid 64-character edit wins", async (t) => {
  const { lib } = await withTempLibrary(t);
  const longJob =
    "alpha-beta-gamma-delta-epsilon-zeta-eta-theta-iota-kappa-lambda-mu";
  const q = makeQuestion(longJob);

  assert.match(q.suggestedName, VALID_NAME);
  assert.ok(q.suggestedName.length <= 40);
  assert.equal(q.suggestedName.endsWith("-"), false);
  assert.equal(q.suggestedName, "alpha-beta-gamma-delta-epsilon-zeta-eta");

  const maxLengthName = `a${"b".repeat(62)}z`;
  assert.equal(maxLengthName.length, 64);
  assert.match(maxLengthName, VALID_NAME);

  const tooLongName = `${maxLengthName}x`;
  assert.equal(tooLongName.length, 65);

  let writes = 0;
  const rejected = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [tooLongName],
      selected: ["0"],
    },
    async () => {
      writes += 1;
      throw new Error("over-length name must not write");
    },
  );
  assert.equal(rejected.result.status, "invalid");
  assert.equal(writes, 0);
  assert.equal((await lib.list()).entries.length, 0);

  const accepted = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [maxLengthName],
      selected: ["0"],
    },
    async (text, origin) => {
      writes += 1;
      return lib.put(text, origin);
    },
  );
  assert.equal(writes, 1);
  assert.equal(accepted.result.status, "saved");
  const stored = await lib.get(accepted.result.id);
  assert.ok(stored);
  assert.equal(stored.name, maxLengthName);
  const parsed = readBelt(stored.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, maxLengthName);
  assertNoUnrelatedFieldsOrLeaks(parsed.belt, stored.text, longJob, [
    "discarded-helper",
    "docs-server",
  ]);
});

test("person's valid edit wins and discarded candidates do not leak into saved belt", async (t) => {
  const { lib } = await withTempLibrary(t);
  const job = "Internal Notes: secret-job-marker 日本語!";
  const q = makeQuestion(job);
  const editedName = "Custom.Name_1-Final";

  const submitted = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [editedName],
      selected: ["2"],
    },
    (text, origin) => lib.put(text, origin),
  );
  assert.equal(submitted.result.status, "saved");

  const listed = await lib.list();
  assert.equal(listed.entries.length, 1);
  assert.equal(listed.entries[0].name, editedName);

  const stored = await lib.get(submitted.result.id);
  assert.ok(stored);
  assert.equal(stored.name, editedName);

  const parsed = readBelt(stored.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, editedName);
  assert.equal(parsed.belt.items.length, 1);
  assert.equal(parsed.belt.items[0].kind, "tool");
  assert.equal(parsed.belt.items[0].server, "docs-server");
  assertNoUnrelatedFieldsOrLeaks(parsed.belt, stored.text, job, [
    "secret-job-marker",
    "release-check",
    "discarded-helper",
    q.suggestedName,
  ]);
});

test("corrected invalid edit saves cleanly after rejecting the invalid attempt", async (t) => {
  const { lib } = await withTempLibrary(t);
  const job = "Audit: API & docs (日本語)";
  const q = makeQuestion(job);

  let writes = 0;
  const firstAttempt = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["invalid name!"],
      selected: ["0", "2"],
    },
    async () => {
      writes += 1;
      throw new Error("invalid name must not write");
    },
  );
  assert.equal(firstAttempt.result.status, "invalid");
  assert.equal(writes, 0);
  const errorHtml = renderPage(firstAttempt.view);
  assert.match(errorHtml, /value="invalid name!"/);
  assert.match(errorHtml, /value="0" checked/);
  assert.match(errorHtml, /value="2" checked/);
  assert.match(errorHtml, /Invalid belt name\./);
  assert.equal((await lib.list()).entries.length, 0);

  const correctedName = "corrected-belt.v1";
  const secondAttempt = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [correctedName],
      selected: ["0", "2"],
    },
    async (text, origin) => {
      writes += 1;
      return lib.put(text, origin);
    },
  );
  assert.equal(writes, 1);
  assert.equal(secondAttempt.result.status, "saved");
  const stored = await lib.get(secondAttempt.result.id);
  assert.ok(stored);
  assert.equal(stored.name, correctedName);

  const parsed = readBelt(stored.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, correctedName);
  assert.deepEqual(
    parsed.belt.items.map((item) => item.kind),
    ["skill", "tool"],
  );
  assertNoUnrelatedFieldsOrLeaks(parsed.belt, stored.text, job, [
    "invalid name!",
    "discarded-helper",
  ]);
});

test("dismissal and unknown choice write nothing to the temporary library", async (t) => {
  const { lib } = await withTempLibrary(t);
  const q = makeQuestion("Release checklist — 日本語");

  let writes = 0;
  const put = async (text, origin) => {
    writes += 1;
    return lib.put(text, origin);
  };

  for (const [choice, expected] of [
    ["not-now", "not-saved"],
    ["never-in-project", "opt-out"],
    ["unexpected", "not-saved"],
  ]) {
    const submitted = await submitSaveQuestion(
      q,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: [choice],
        name: [q.suggestedName],
        selected: ["0"],
      },
      put,
    );
    assert.equal(submitted.result.status, expected);
  }

  assert.equal(writes, 0);
  const listed = await lib.list();
  assert.deepEqual(listed.entries, []);
  assert.deepEqual(listed.unreadable, []);
});
