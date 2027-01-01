import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";
import {
  describeSaveQuestionFirstUse,
  saveQuestionFirstUseContextView,
  submitSaveQuestionWithFirstUseContext,
} from "../packages/picker/src/save-question-first-use-context.ts";

const FIXED_START = Date.parse("2026-12-30T10:00:00.000Z");

function makeClock() {
  let step = 0;
  return () => new Date(FIXED_START + step++ * 1000);
}

function eventFiles() {
  const base = nodeEventFiles();
  if (process.platform !== "win32") return base;
  return {
    ...base,
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
  };
}

async function temporaryRoot(t) {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "ct-save-first-use-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function makeSkill(name, pathSuffix, commitChar) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example/skills",
    path: `skills/${pathSuffix}`,
    commit: commitChar.repeat(40),
  };
}

function makeTool(server, toolName, fpChar) {
  return {
    kind: "tool",
    server,
    package: `npm:@example/${server}@1.2.3`,
    tools: [
      {
        name: toolName,
        fingerprint: `sha256:${fpChar.repeat(64)}`,
      },
    ],
  };
}

function createRecordingWriter(behavior = "store") {
  const calls = [];
  async function put(text, origin) {
    calls.push({ text, origin });
    if (behavior === "exists") {
      return { status: "exists" };
    }
    if (behavior === "throw") {
      throw new Error("disk full");
    }
    const parsed = readBelt(text, "local");
    if (!parsed.ok) {
      return { status: "invalid", problems: parsed.problems };
    }
    return {
      status: "stored",
      entry: {
        id: "f".repeat(64),
        origin,
        storedAt: "2026-12-30T10:00:00.000Z",
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      },
    };
  }
  return { calls, put };
}

function parseCheckboxControls(html) {
  const controls = [];
  const labelPattern =
    /<label>(<input\b[^>]*type="checkbox"[^>]*>)([\s\S]*?)<\/label>/g;
  for (const match of html.matchAll(labelPattern)) {
    const input = match[1];
    const labelText = match[2].replace(/<[^>]+>/g, "").trim();
    const valueMatch = input.match(/\bvalue="([^"]+)"/);
    const describedByMatch = input.match(/\baria-describedby="([^"]+)"/);
    assert.ok(valueMatch, `Expected checkbox value attribute in ${input}`);
    assert.ok(
      describedByMatch,
      `Expected aria-describedby attribute on checkbox ${input}`,
    );
    const describedById = describedByMatch[1];
    const escapedId = describedById.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const descMatch = html.match(new RegExp(`id="${escapedId}"[^>]*>([^<]+)<`));
    assert.ok(
      descMatch,
      `Expected element with id="${describedById}" describing checkbox ${valueMatch[1]}`,
    );
    controls.push({
      value: valueMatch[1],
      checked: /\bchecked\b/.test(input),
      labelText,
      describedById,
      description: descMatch[1].trim(),
    });
  }
  return controls;
}

test("shows first recorded round beside each initially checked item and preserves draft edits", () => {
  const usedRound1 = makeSkill("lint-check", "lint-check", "a");
  const unusedSkill = makeSkill("format-check", "format-check", "b");
  const usedRound3 = makeTool("docs-server", "search_docs", "1");

  const ref1 = { kind: "skill", id: "skill:lint" };
  const ref2 = { kind: "skill", id: "skill:format" };
  const ref3 = { kind: "tool", id: "tool:docs" };

  const time = "2026-12-30T10:00:00.000Z";
  const events = [
    { type: "load", item: ref1, cause: "user", time, round: 1 },
    { type: "use", item: ref1, time, round: 1 },
    { type: "round-end", time, round: 1 },
    { type: "load", item: ref2, cause: "automatic", time, round: 2 },
    { type: "round-end", time, round: 2 },
    { type: "load", item: ref3, cause: "user", time, round: 3 },
    { type: "use", item: ref3, time, round: 3 },
  ];

  const question = buildSaveQuestion({
    candidates: [
      { ref: ref1, item: usedRound1 },
      { ref: ref2, item: unusedSkill },
      { ref: ref3, item: usedRound3 },
    ],
    events,
    job: "Docs review",
    takenNames: [],
  });

  // Initial view matches question defaults and shows first-use rounds.
  const initialHtml = renderPage(
    saveQuestionFirstUseContextView(question, events),
  );
  const initialControls = parseCheckboxControls(initialHtml);
  assert.equal(initialControls.length, 3);
  assert.equal(new Set(initialControls.map((c) => c.describedById)).size, 3);

  assert.equal(initialControls[0].checked, true);
  assert.equal(
    initialControls[0].description,
    "Used in this session (first used in round 1)",
  );

  assert.equal(initialControls[1].checked, false);
  assert.equal(initialControls[1].description, "Unused in this session");

  assert.equal(initialControls[2].checked, true);
  assert.equal(
    initialControls[2].description,
    "Used in this session (first used in round 3)",
  );

  // User edits draft name, deselects ref1 (used), and manually checks ref2 (unused).
  const editedContext = describeSaveQuestionFirstUse(question, events, {
    name: "custom-draft",
    selected: [ref2, ref3],
  });
  assert.equal(editedContext.suggestedName, "docs-review");
  assert.deepEqual(
    editedContext.items.map((item) => ({
      status: item.status,
      initiallyChecked: item.initiallyChecked,
      selected: item.selected,
      firstUseRound: item.firstUseRound,
      description: item.description,
    })),
    [
      {
        status: "used-deselected",
        initiallyChecked: true,
        selected: false,
        firstUseRound: 1,
        description:
          "Used in this session (first used in round 1) — deselected",
      },
      {
        status: "unused-selected",
        initiallyChecked: false,
        selected: true,
        firstUseRound: null,
        description: "Unused in this session — manually checked",
      },
      {
        status: "used-selected",
        initiallyChecked: true,
        selected: true,
        firstUseRound: 3,
        description: "Used in this session (first used in round 3)",
      },
    ],
  );

  const editedHtml = renderPage(
    saveQuestionFirstUseContextView(question, events, {
      name: "custom-draft",
      selected: [ref2, ref3],
    }),
  );
  assert.match(editedHtml, /name="name" value="custom-draft"/);
  const editedControls = parseCheckboxControls(editedHtml);
  assert.equal(editedControls[0].checked, false);
  assert.equal(
    editedControls[0].description,
    "Used in this session (first used in round 1) — deselected",
  );
  assert.equal(editedControls[1].checked, true);
  assert.equal(
    editedControls[1].description,
    "Unused in this session — manually checked",
  );
  assert.equal(editedControls[2].checked, true);
  assert.equal(
    editedControls[2].description,
    "Used in this session (first used in round 3)",
  );

  // Inputs are not mutated.
  assert.equal(question.items[0].checked, true);
  assert.equal(question.items[1].checked, false);
  assert.equal(question.items[2].checked, true);
  assert.ok(Object.isFrozen(editedContext));
  assert.ok(Object.isFrozen(editedContext.items));
});

test("omits round when first use cannot be identified in supplied history", () => {
  const skillA = makeSkill("missing-event", "missing-event", "a");
  const skillB = makeSkill("bad-round", "bad-round", "b");
  const refA = { kind: "skill", id: "skill:missing" };
  const refB = { kind: "skill", id: "skill:bad-round" };

  const question = {
    suggestedName: "history-gap",
    items: [
      { ref: refA, label: "missing-event", checked: true, item: skillA },
      { ref: refB, label: "bad-round", checked: true, item: skillB },
    ],
    choices: ["save", "not-now", "never-in-project"],
  };

  const malformedEvents = [
    { type: "use", item: refB, time: "2026-12-30T10:00:00.000Z", round: 0 },
    { type: "use", item: refB, time: "2026-12-30T10:00:01.000Z", round: -2 },
    { type: "use", item: refB, time: "2026-12-30T10:00:02.000Z", round: 1.5 },
    {
      type: "use",
      item: refB,
      time: "2026-12-30T10:00:03.000Z",
      round: Number.NaN,
    },
  ];

  const context = describeSaveQuestionFirstUse(question, malformedEvents, {
    selected: [refB],
  });
  assert.equal(context.items[0].firstUseRound, null);
  assert.equal(context.items[0].status, "used-deselected");
  assert.equal(
    context.items[0].description,
    "Used in this session — deselected",
  );
  assert.doesNotMatch(context.items[0].description, /round/i);

  assert.equal(context.items[1].firstUseRound, null);
  assert.equal(context.items[1].status, "used-selected");
  assert.equal(context.items[1].description, "Used in this session");
  assert.doesNotMatch(context.items[1].description, /round/i);
});

test("keeps first recorded round across automatic reload and reuse after unload", async (t) => {
  const root = await temporaryRoot(t);
  const now = makeClock();
  const session = await openSessionEvents({
    root: path.join(root, "events"),
    sessionId: "reload-and-reuse",
    files: eventFiles(),
    now,
  });

  const reloadedRef = { kind: "skill", id: "skill:reloaded" };
  const reusedRef = { kind: "tool", id: "tool:reused" };

  // Round 1: both items are loaded and used.
  await session.record({ type: "load", item: reloadedRef, cause: "user" });
  await session.record({ type: "use", item: reloadedRef });
  await session.record({ type: "load", item: reusedRef, cause: "user" });
  await session.record({ type: "use", item: reusedRef });
  await session.record({ type: "round-end" });

  // Round 2: automatic reload for the skill, unload for the tool.
  await session.record({ type: "load", item: reloadedRef, cause: "automatic" });
  await session.record({ type: "unload", item: reusedRef });
  await session.record({ type: "round-end" });

  // Round 3: reload and attempt reuse of the tool after unload.
  await session.record({ type: "load", item: reusedRef, cause: "automatic" });
  const duplicateUse = await session.record({ type: "use", item: reusedRef });
  assert.equal(duplicateUse, null);

  const candidates = [
    { ref: reloadedRef, item: makeSkill("reloaded", "reloaded", "a") },
    { ref: reusedRef, item: makeTool("reuse-server", "run_task", "2") },
  ];
  const recordedEvents = session.list();
  const question = buildSaveQuestion({
    candidates,
    events: recordedEvents,
    job: "Reload test",
    takenNames: [],
  });

  const fromStore = describeSaveQuestionFirstUse(question, recordedEvents);
  assert.equal(fromStore.items[0].firstUseRound, 1);
  assert.equal(fromStore.items[1].firstUseRound, 1);

  // Even when an external/un-deduplicated event list records a later reuse in
  // round 3 (or out of order), the earliest valid round (1) is reported.
  const withLaterReuse = [
    {
      type: "use",
      item: reusedRef,
      time: "2026-12-30T10:05:00.000Z",
      round: 3,
    },
    ...recordedEvents,
    {
      type: "use",
      item: reloadedRef,
      time: "2026-12-30T10:06:00.000Z",
      round: 4,
    },
  ];
  const fromUncompacted = describeSaveQuestionFirstUse(
    question,
    withLaterReuse,
  );
  assert.equal(fromUncompacted.items[0].firstUseRound, 1);
  assert.equal(
    fromUncompacted.items[0].description,
    "Used in this session (first used in round 1)",
  );
  assert.equal(fromUncompacted.items[1].firstUseRound, 1);
  assert.equal(
    fromUncompacted.items[1].description,
    "Used in this session (first used in round 1)",
  );
});

test("distinguishes equal ids across skill, tool, and belt kinds", () => {
  const sharedId = "shared-entry";
  const skillRef = { kind: "skill", id: sharedId };
  const toolRef = { kind: "tool", id: sharedId };
  const beltRef = { kind: "belt", id: sharedId };

  const time = "2026-12-30T10:00:00.000Z";
  const events = [
    { type: "load", item: skillRef, cause: "user", time, round: 1 },
    { type: "use", item: skillRef, time, round: 1 },
    { type: "round-end", time, round: 1 },
    { type: "round-end", time, round: 2 },
    { type: "load", item: toolRef, cause: "user", time, round: 3 },
    { type: "use", item: toolRef, time, round: 3 },
    { type: "load", item: beltRef, cause: "automatic", time, round: 3 },
  ];

  const question = buildSaveQuestion({
    candidates: [
      { ref: skillRef, item: makeSkill("shared-skill", "shared-skill", "a") },
      { ref: toolRef, item: makeTool("shared-server", "run", "3") },
      { ref: beltRef, item: makeSkill("shared-belt", "shared-belt", "c") },
    ],
    events,
    job: "Kind separation",
    takenNames: [],
  });

  const context = describeSaveQuestionFirstUse(question, events, {
    selected: [skillRef, beltRef],
  });

  assert.equal(context.items[0].firstUseRound, 1);
  assert.equal(context.items[0].status, "used-selected");
  assert.equal(
    context.items[0].description,
    "Used in this session (first used in round 1)",
  );

  assert.equal(context.items[1].firstUseRound, 3);
  assert.equal(context.items[1].status, "used-deselected");
  assert.equal(
    context.items[1].description,
    "Used in this session (first used in round 3) — deselected",
  );

  assert.equal(context.items[2].firstUseRound, null);
  assert.equal(context.items[2].status, "unused-selected");
  assert.equal(
    context.items[2].description,
    "Unused in this session — manually checked",
  );
});

test("unanswered dialog keeps original defaults when another round arrives", async (t) => {
  const root = await temporaryRoot(t);
  const now = makeClock();
  const session = await openSessionEvents({
    root: path.join(root, "events"),
    sessionId: "unanswered-dialog",
    files: eventFiles(),
    now,
  });

  const earlyRef = { kind: "skill", id: "skill:early" };
  const lateRef = { kind: "tool", id: "tool:late" };
  const candidates = [
    { ref: earlyRef, item: makeSkill("early-skill", "early-skill", "a") },
    { ref: lateRef, item: makeTool("late-server", "late_tool", "4") },
  ];

  // Round 1: only earlyRef is used.
  await session.record({ type: "load", item: earlyRef, cause: "user" });
  await session.record({ type: "load", item: lateRef, cause: "user" });
  await session.record({ type: "use", item: earlyRef });
  await session.record({ type: "round-end" });

  // Dialog opens with a snapshot from round 1.
  const dialogEvents = session.list();
  const question = buildSaveQuestion({
    candidates,
    events: dialogEvents,
    job: "Open dialog",
    takenNames: [],
  });

  // While the dialog sits unanswered, round 2 arrives and uses lateRef.
  await session.record({ type: "use", item: lateRef });
  await session.record({ type: "round-end" });
  const liveEvents = session.list();

  // Captured snapshot shows earlyRef used in round 1 and lateRef unused.
  const snapshotContext = describeSaveQuestionFirstUse(question, dialogEvents);
  assert.equal(snapshotContext.items[0].firstUseRound, 1);
  assert.equal(snapshotContext.items[0].status, "used-selected");
  assert.equal(snapshotContext.items[1].firstUseRound, null);
  assert.equal(snapshotContext.items[1].status, "unused-unselected");

  // Even if live events are passed against the unanswered question, the
  // question's original defaults remain authoritative and no round is attached
  // to the item that was originally unchecked.
  const liveContext = describeSaveQuestionFirstUse(question, liveEvents);
  assert.equal(liveContext.items[0].firstUseRound, 1);
  assert.equal(liveContext.items[0].initiallyChecked, true);
  assert.equal(liveContext.items[1].initiallyChecked, false);
  assert.equal(liveContext.items[1].firstUseRound, null);
  assert.equal(liveContext.items[1].status, "unused-unselected");
  assert.equal(liveContext.items[1].description, "Unused in this session");
});

test("reviewing evidence never writes and only explicit save reaches the handler", async (t) => {
  const root = await temporaryRoot(t);
  const now = makeClock();
  const library = openBeltLibrary({
    root: path.join(root, "library"),
    read: readBelt,
    now,
  });

  let putCalls = 0;
  const put = async (text, origin) => {
    putCalls += 1;
    return library.put(text, origin);
  };

  const refUsed = { kind: "skill", id: "skill:used" };
  const refUnused = { kind: "skill", id: "skill:unused" };
  const usedSkill = makeSkill("used-skill", "used-skill", "a");
  const unusedSkill = makeSkill("unused-skill", "unused-skill", "b");

  const events = [
    {
      type: "load",
      item: refUsed,
      cause: "user",
      time: "2026-12-30T10:00:00.000Z",
      round: 1,
    },
    {
      type: "use",
      item: refUsed,
      time: "2026-12-30T10:00:01.000Z",
      round: 1,
    },
    {
      type: "load",
      item: refUnused,
      cause: "automatic",
      time: "2026-12-30T10:00:02.000Z",
      round: 1,
    },
  ];
  const question = buildSaveQuestion({
    candidates: [
      { ref: refUsed, item: usedSkill },
      { ref: refUnused, item: unusedSkill },
    ],
    events,
    job: "Explicit save",
    takenNames: [],
  });

  // Reviewing context and rendering views never writes.
  describeSaveQuestionFirstUse(question, events);
  renderPage(saveQuestionFirstUseContextView(question, events));
  renderPage(
    saveQuestionFirstUseContextView(question, events, {
      name: "draft-name",
      selected: [refUnused],
    }),
  );
  assert.equal(putCalls, 0);

  // Non-save choices and invalid actions never write.
  for (const [values, expectedStatus] of [
    [
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["not-now"],
        name: ["no-write"],
        selected: ["0", "1"],
      },
      "not-saved",
    ],
    [
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["never-in-project"],
        name: ["no-write"],
        selected: ["0", "1"],
      },
      "opt-out",
    ],
    [
      {
        action: ["other-action"],
        choice: ["save"],
        name: ["no-write"],
        selected: ["0"],
      },
      "not-saved",
    ],
  ]) {
    const submitted = await submitSaveQuestionWithFirstUseContext(
      question,
      events,
      values,
      put,
    );
    assert.equal(submitted.result.status, expectedStatus);
  }
  assert.equal(putCalls, 0);

  // Validation errors keep draft name, manual checkboxes, and first-use round.
  const invalid = await submitSaveQuestionWithFirstUseContext(
    question,
    events,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["bad name"],
      selected: ["1"],
    },
    put,
  );
  assert.equal(invalid.result.status, "invalid");
  assert.equal(putCalls, 0);
  const invalidHtml = renderPage(invalid.view);
  assert.match(invalidHtml, /name="name" value="bad name"/);
  const invalidControls = parseCheckboxControls(invalidHtml);
  assert.equal(invalidControls[0].checked, false);
  assert.equal(
    invalidControls[0].description,
    "Used in this session (first used in round 1) — deselected",
  );
  assert.equal(invalidControls[1].checked, true);
  assert.equal(
    invalidControls[1].description,
    "Unused in this session — manually checked",
  );

  // Name conflict keeps draft name, manual checkboxes, and first-use round.
  const conflictWriter = createRecordingWriter("exists");
  const conflict = await submitSaveQuestionWithFirstUseContext(
    question,
    events,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["taken-belt"],
      selected: ["1"],
    },
    conflictWriter.put,
  );
  assert.equal(conflict.result.status, "name-taken");
  assert.equal(conflictWriter.calls.length, 1);
  const conflictControls = parseCheckboxControls(renderPage(conflict.view));
  assert.equal(conflictControls[0].checked, false);
  assert.equal(
    conflictControls[0].description,
    "Used in this session (first used in round 1) — deselected",
  );
  assert.equal(conflictControls[1].checked, true);
  assert.equal(
    conflictControls[1].description,
    "Unused in this session — manually checked",
  );

  // Library is still empty before an explicit valid save.
  assert.deepEqual((await library.list()).entries, []);

  // Explicit valid save writes exactly the chosen items.
  const saved = await submitSaveQuestionWithFirstUseContext(
    question,
    events,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["saved-belt"],
      selected: ["1"],
    },
    put,
  );
  assert.equal(saved.result.status, "saved");
  assert.equal(putCalls, 1);

  const stored = await library.get(saved.result.id);
  assert.ok(stored);
  const parsed = readBelt(stored.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, "saved-belt");
  assert.deepEqual(parsed.belt.items, [unusedSkill]);
});
