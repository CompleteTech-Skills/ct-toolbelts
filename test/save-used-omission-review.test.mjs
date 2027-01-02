import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";
import {
  buildSaveUsedOmissionReview,
  returnToOmittedChoice,
  saveItemCheckboxId,
  saveUsedOmissionReviewView,
  submitSaveUsedOmissionReview,
} from "../packages/picker/src/save-used-omission-review.ts";

const FIXED_START = Date.parse("2026-12-30T10:00:00.000Z");

function makeClock() {
  let step = 0;
  return () => new Date(FIXED_START + step++ * 1000);
}

async function temporaryRoot(t) {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "ct-save-omission-review-")),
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

function parseCheckboxes(html) {
  const boxes = [];
  const pattern =
    /<label>(<input\b[^>]*type="checkbox"[^>]*>)([\s\S]*?)<\/label>/g;
  for (const match of html.matchAll(pattern)) {
    const input = match[1];
    const idMatch = input.match(/\bid="([^"]+)"/);
    const valueMatch = input.match(/\bvalue="([^"]+)"/);
    assert.ok(idMatch, `Expected id attribute on checkbox ${input}`);
    assert.ok(valueMatch, `Expected value attribute on checkbox ${input}`);
    boxes.push({
      id: idMatch[1],
      value: valueMatch[1],
      checked: /\bchecked\b/.test(input),
      labelText: match[2].replace(/<[^>]+>/g, "").trim(),
    });
  }
  return boxes;
}

function parseReturnButtons(html) {
  const buttons = [];
  const pattern =
    /<button\b([^>]*value="return-to-omitted:[^"]*"[^>]*)>([\s\S]*?)<\/button>/g;
  for (const match of html.matchAll(pattern)) {
    const attrs = match[1];
    const valueMatch = attrs.match(/\bvalue="([^"]+)"/);
    assert.ok(valueMatch);
    buttons.push({
      value: valueMatch[1],
      formnovalidate: /\bformnovalidate\b/.test(attrs),
      type: (attrs.match(/\btype="([^"]+)"/) ?? [])[1] ?? null,
      text: match[2].replace(/<[^>]+>/g, "").trim(),
    });
  }
  return buttons;
}

test("lists unchecked used items in order of first use and keeps unused suggestions separate", () => {
  const refR3 = { kind: "skill", id: "skill:late" };
  const refUnusedUnchecked = { kind: "skill", id: "skill:unused-off" };
  const refR1 = { kind: "tool", id: "tool:early" };
  const refUnusedChecked = { kind: "skill", id: "skill:unused-on" };
  const refR2Kept = { kind: "skill", id: "skill:kept" };
  const time = "2026-12-30T10:00:00.000Z";

  const events = [
    { type: "load", item: refR1, cause: "user", time, round: 1 },
    { type: "use", item: refR1, time, round: 1 },
    {
      type: "load",
      item: refUnusedUnchecked,
      cause: "automatic",
      time,
      round: 1,
    },
    { type: "round-end", time, round: 1 },
    { type: "load", item: refR2Kept, cause: "user", time, round: 2 },
    { type: "use", item: refR2Kept, time, round: 2 },
    {
      type: "load",
      item: refUnusedChecked,
      cause: "automatic",
      time,
      round: 2,
    },
    { type: "round-end", time, round: 2 },
    { type: "load", item: refR3, cause: "user", time, round: 3 },
    { type: "use", item: refR3, time, round: 3 },
  ];

  // Question order intentionally puts round 3 before round 1.
  const question = buildSaveQuestion({
    candidates: [
      { ref: refR3, item: makeSkill("late-skill", "late", "a") },
      {
        ref: refUnusedUnchecked,
        item: makeSkill("unused-off", "unused-off", "b"),
      },
      { ref: refR1, item: makeTool("early-server", "fetch", "1") },
      { ref: refUnusedChecked, item: makeSkill("unused-on", "unused-on", "c") },
      { ref: refR2Kept, item: makeSkill("kept-skill", "kept", "d") },
    ],
    events,
    job: "Omission order",
    takenNames: [],
  });

  const review = buildSaveUsedOmissionReview(question, events, {
    name: "my-draft",
    selected: [refUnusedChecked, refR2Kept],
  });

  assert.equal(review.suggestedName, "omission-order");
  assert.ok(Object.isFrozen(review));
  assert.ok(Object.isFrozen(review.omittedUsed));
  assert.ok(Object.isFrozen(review.unusedSuggestions));

  assert.deepEqual(
    review.omittedUsed.map((item) => ({
      ref: item.ref,
      index: item.index,
      firstUseRound: item.firstUseRound,
      roundEvidence: item.roundEvidence,
      focusTargetId: item.focusTargetId,
      returnChoice: item.returnChoice,
    })),
    [
      {
        ref: refR1,
        index: 2,
        firstUseRound: 1,
        roundEvidence: "recorded",
        focusTargetId: saveItemCheckboxId(2),
        returnChoice: returnToOmittedChoice(2),
      },
      {
        ref: refR3,
        index: 0,
        firstUseRound: 3,
        roundEvidence: "recorded",
        focusTargetId: saveItemCheckboxId(0),
        returnChoice: returnToOmittedChoice(0),
      },
    ],
  );

  // Both unchecked unused and manually checked unused stay in unusedSuggestions.
  assert.deepEqual(
    review.unusedSuggestions.map((item) => ({
      ref: item.ref,
      selected: item.selected,
      status: item.status,
    })),
    [
      { ref: refUnusedUnchecked, selected: false, status: "unused-unselected" },
      { ref: refUnusedChecked, selected: true, status: "unused-selected" },
    ],
  );

  const html = renderPage(
    saveUsedOmissionReviewView(question, events, {
      name: "my-draft",
      selected: [refUnusedChecked, refR2Kept],
    }),
  );
  assert.match(html, /aria-label="Omitted used items"/);
  assert.match(html, /aria-label="Unused suggestions"/);
  const buttons = parseReturnButtons(html);
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].value, returnToOmittedChoice(2));
  assert.equal(buttons[1].value, returnToOmittedChoice(0));
  assert.equal(buttons[0].type, "submit");
  assert.equal(buttons[0].formnovalidate, true);

  // Omitted section appears strictly before unused suggestions and does not list unused items.
  const omittedStart = html.indexOf('aria-label="Omitted used items"');
  const unusedStart = html.indexOf('aria-label="Unused suggestions"');
  assert.ok(omittedStart > 0 && unusedStart > omittedStart);
  const omittedSection = html.slice(omittedStart, unusedStart);
  assert.doesNotMatch(omittedSection, /unused-off/);
  assert.doesNotMatch(omittedSection, /unused-on/);

  // Original question is not mutated.
  assert.equal(question.items[0].checked, true);
  assert.equal(question.items[2].checked, true);
});

test("orders first uses tied within the same round deterministically and flags ties", () => {
  const refFirst = { kind: "skill", id: "skill:first-in-r2" };
  const refSecond = { kind: "skill", id: "skill:second-in-r2" };
  const refR1 = { kind: "skill", id: "skill:r1" };
  const time = "2026-12-30T10:00:00.000Z";

  const events = [
    { type: "load", item: refR1, cause: "user", time, round: 1 },
    { type: "use", item: refR1, time, round: 1 },
    { type: "round-end", time, round: 1 },
    { type: "load", item: refFirst, cause: "user", time, round: 2 },
    { type: "load", item: refSecond, cause: "user", time, round: 2 },
    { type: "use", item: refFirst, time, round: 2 },
    { type: "use", item: refSecond, time, round: 2 },
  ];

  // Reverse the candidates order so question index differs from event order.
  const question = buildSaveQuestion({
    candidates: [
      { ref: refSecond, item: makeSkill("second", "second", "b") },
      { ref: refFirst, item: makeSkill("first", "first", "a") },
      { ref: refR1, item: makeSkill("early", "early", "c") },
    ],
    events,
    job: "Tied round",
    takenNames: [],
  });

  const review = buildSaveUsedOmissionReview(question, events, {
    selected: [],
  });

  assert.deepEqual(
    review.omittedUsed.map((item) => ({
      ref: item.ref,
      firstUseRound: item.firstUseRound,
      tiedInRound: item.tiedInRound,
    })),
    [
      { ref: refR1, firstUseRound: 1, tiedInRound: false },
      { ref: refFirst, firstUseRound: 2, tiedInRound: true },
      { ref: refSecond, firstUseRound: 2, tiedInRound: true },
    ],
  );

  const html = renderPage(
    saveUsedOmissionReviewView(question, events, { selected: [] }),
  );
  assert.match(html, /same round/i);
});

test("places omitted used items with missing round evidence after recorded rounds", () => {
  const refMissing = { kind: "skill", id: "skill:missing-round" };
  const refMalformed = { kind: "skill", id: "skill:bad-round" };
  const refKnown = { kind: "skill", id: "skill:known-round" };

  const question = {
    suggestedName: "missing-evidence",
    items: [
      {
        ref: refMissing,
        label: "missing-round",
        checked: true,
        item: makeSkill("missing-round", "missing", "a"),
      },
      {
        ref: refMalformed,
        label: "bad-round",
        checked: true,
        item: makeSkill("bad-round", "bad", "b"),
      },
      {
        ref: refKnown,
        label: "known-round",
        checked: true,
        item: makeSkill("known-round", "known", "c"),
      },
    ],
    choices: ["save", "not-now", "never-in-project"],
  };

  const events = [
    {
      type: "use",
      item: refMalformed,
      time: "2026-12-30T10:00:00.000Z",
      round: 0,
    },
    {
      type: "use",
      item: refMalformed,
      time: "2026-12-30T10:00:01.000Z",
      round: -1,
    },
    {
      type: "use",
      item: refMalformed,
      time: "2026-12-30T10:00:02.000Z",
      round: 1.5,
    },
    {
      type: "use",
      item: refKnown,
      time: "2026-12-30T10:00:03.000Z",
      round: 2,
    },
  ];

  const review = buildSaveUsedOmissionReview(question, events, {
    selected: [],
  });
  assert.deepEqual(
    review.omittedUsed.map((item) => ({
      ref: item.ref,
      firstUseRound: item.firstUseRound,
      roundEvidence: item.roundEvidence,
      tiedInRound: item.tiedInRound,
    })),
    [
      {
        ref: refKnown,
        firstUseRound: 2,
        roundEvidence: "recorded",
        tiedInRound: false,
      },
      {
        ref: refMissing,
        firstUseRound: null,
        roundEvidence: "missing",
        tiedInRound: false,
      },
      {
        ref: refMalformed,
        firstUseRound: null,
        roundEvidence: "missing",
        tiedInRound: false,
      },
    ],
  );

  const html = renderPage(
    saveUsedOmissionReviewView(question, events, { selected: [] }),
  );
  assert.match(html, /First-use round unavailable/);
});

test("distinguishes same-name items of different kinds in omission review and return targets", () => {
  const sharedName = "search";
  const skillRef = { kind: "skill", id: sharedName };
  const toolRef = { kind: "tool", id: sharedName };
  const beltRef = { kind: "belt", id: sharedName };
  const time = "2026-12-30T10:00:00.000Z";

  const events = [
    { type: "load", item: toolRef, cause: "user", time, round: 1 },
    { type: "use", item: toolRef, time, round: 1 },
    { type: "round-end", time, round: 1 },
    { type: "load", item: skillRef, cause: "user", time, round: 2 },
    { type: "use", item: skillRef, time, round: 2 },
    { type: "load", item: beltRef, cause: "automatic", time, round: 2 },
  ];

  const question = buildSaveQuestion({
    candidates: [
      { ref: skillRef, item: makeSkill(sharedName, sharedName, "a") },
      { ref: toolRef, item: makeTool("search", "search", "1") },
      { ref: beltRef, item: makeSkill(sharedName, "belt-search", "b") },
    ],
    events,
    job: "Same name kinds",
    takenNames: [],
  });

  // Uncheck both used items and manually check the unused belt item.
  const review = buildSaveUsedOmissionReview(question, events, {
    selected: [beltRef],
  });

  assert.deepEqual(
    review.omittedUsed.map((item) => ({
      ref: item.ref,
      focusTargetId: item.focusTargetId,
      firstUseRound: item.firstUseRound,
    })),
    [
      {
        ref: toolRef,
        focusTargetId: saveItemCheckboxId(1),
        firstUseRound: 1,
      },
      {
        ref: skillRef,
        focusTargetId: saveItemCheckboxId(0),
        firstUseRound: 2,
      },
    ],
  );
  assert.equal(review.unusedSuggestions.length, 1);
  assert.deepEqual(review.unusedSuggestions[0].ref, beltRef);
  assert.equal(review.unusedSuggestions[0].selected, true);

  const html = renderPage(
    saveUsedOmissionReviewView(question, events, { selected: [beltRef] }),
  );
  const buttons = parseReturnButtons(html);
  assert.equal(buttons.length, 2);
  assert.match(buttons[0].text, /tool:\s*search/);
  assert.match(buttons[1].text, /skill:\s*search/);
});

test("returning to an omitted item preserves draft name and manual choices without saving or re-checking", async () => {
  const refUsedA = { kind: "skill", id: "skill:used-a" };
  const refUsedB = { kind: "skill", id: "skill:used-b" };
  const refUnused = { kind: "skill", id: "skill:unused" };
  const time = "2026-12-30T10:00:00.000Z";

  const events = [
    { type: "load", item: refUsedA, cause: "user", time, round: 1 },
    { type: "use", item: refUsedA, time, round: 1 },
    { type: "load", item: refUsedB, cause: "user", time, round: 2 },
    { type: "use", item: refUsedB, time, round: 2 },
    { type: "load", item: refUnused, cause: "automatic", time, round: 2 },
  ];

  const question = buildSaveQuestion({
    candidates: [
      { ref: refUsedA, item: makeSkill("used-a", "used-a", "a") },
      { ref: refUsedB, item: makeSkill("used-b", "used-b", "b") },
      { ref: refUnused, item: makeSkill("unused", "unused", "c") },
    ],
    events,
    job: "Return test",
    takenNames: [],
  });

  const writer = createRecordingWriter("store");

  // User typed an invalid draft name, unchecked both used items, checked unused.
  const returned = await submitSaveUsedOmissionReview(
    question,
    events,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [returnToOmittedChoice(1)],
      name: ["Bad Draft Name!"],
      selected: ["2"],
    },
    writer.put,
  );

  assert.equal(returned.action, "returned");
  assert.equal(returned.saved, false);
  assert.equal(returned.result, null);
  assert.equal(returned.focusTargetId, saveItemCheckboxId(1));
  assert.equal(writer.calls.length, 0);

  const html = renderPage(returned.view);
  assert.match(html, /name="name" value="Bad Draft Name!"/);
  const boxes = parseCheckboxes(html);
  assert.equal(boxes[0].checked, false);
  assert.equal(boxes[1].checked, false);
  assert.equal(boxes[2].checked, true);
  assert.equal(returned.review.omittedUsed.length, 2);
});

test("rejects invalid actions, invalid return targets, and non-save choices with zero writes", async () => {
  const refUsed = { kind: "skill", id: "skill:used" };
  const refUnused = { kind: "skill", id: "skill:unused" };
  const time = "2026-12-30T10:00:00.000Z";

  const events = [
    { type: "load", item: refUsed, cause: "user", time, round: 1 },
    { type: "use", item: refUsed, time, round: 1 },
    { type: "load", item: refUnused, cause: "automatic", time, round: 1 },
  ];

  const question = buildSaveQuestion({
    candidates: [
      { ref: refUsed, item: makeSkill("used", "used", "a") },
      { ref: refUnused, item: makeSkill("unused", "unused", "b") },
    ],
    events,
    job: "Boundary checks",
    takenNames: [],
  });

  const writer = createRecordingWriter("store");

  // Wrong action cannot save or trigger return.
  const wrongAction = await submitSaveUsedOmissionReview(
    question,
    events,
    {
      action: ["other-action"],
      choice: ["save"],
      name: ["valid-name"],
      selected: ["0"],
    },
    writer.put,
  );
  assert.equal(wrongAction.result?.status, "not-saved");
  assert.equal(writer.calls.length, 0);

  // Returning to an out-of-range index or an unused item or a checked item is rejected.
  for (const target of ["99", "-1", "abc", "1", "0"]) {
    const res = await submitSaveUsedOmissionReview(
      question,
      events,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: [`return-to-omitted:${target}`],
        name: ["kept-draft"],
        selected: ["0"],
      },
      writer.put,
    );
    assert.equal(res.action, "invalid-return");
    assert.equal(res.saved, false);
    assert.equal(res.result, null);
    assert.equal(res.focusTargetId, null);
    assert.equal(writer.calls.length, 0);
    assert.match(renderPage(res.view), /name="name" value="kept-draft"/);
  }

  // Multiple choices rejected without writes.
  const multiChoice = await submitSaveUsedOmissionReview(
    question,
    events,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save", "not-now"],
      name: ["kept-draft"],
      selected: ["0"],
    },
    writer.put,
  );
  assert.equal(multiChoice.saved, false);
  assert.equal(writer.calls.length, 0);

  // Not now and opt-out never call put.
  const notNow = await submitSaveUsedOmissionReview(
    question,
    events,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["not-now"],
      name: ["kept-draft"],
      selected: ["0"],
    },
    writer.put,
  );
  assert.equal(notNow.result?.status, "not-saved");
  assert.equal(writer.calls.length, 0);

  const optOut = await submitSaveUsedOmissionReview(
    question,
    events,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["never-in-project"],
      name: ["kept-draft"],
      selected: ["0"],
    },
    writer.put,
  );
  assert.equal(optOut.result?.status, "opt-out");
  assert.equal(writer.calls.length, 0);

  // Write failure keeps draft name and manual choices.
  const failingWriter = createRecordingWriter("throw");
  const failed = await submitSaveUsedOmissionReview(
    question,
    events,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["valid-name"],
      selected: ["1"],
    },
    failingWriter.put,
  );
  assert.equal(failed.saved, false);
  assert.equal(failed.result?.status, "invalid");
  assert.equal(failingWriter.calls.length, 1);
  assert.match(renderPage(failed.view), /name="name" value="valid-name"/);
  const failedBoxes = parseCheckboxes(renderPage(failed.view));
  assert.equal(failedBoxes[0].checked, false);
  assert.equal(failedBoxes[1].checked, true);
});

test("preserves omission review across name error and reflects corrected selection on save", async (t) => {
  const root = await temporaryRoot(t);
  const library = openBeltLibrary({
    root: path.join(root, "library"),
    read: readBelt,
    now: makeClock(),
  });

  let putCalls = 0;
  const put = async (text, origin) => {
    putCalls += 1;
    return library.put(text, origin);
  };

  const refA = { kind: "skill", id: "skill:alpha" };
  const refB = { kind: "skill", id: "skill:beta" };
  const skillA = makeSkill("alpha", "alpha", "a");
  const skillB = makeSkill("beta", "beta", "b");
  const time = "2026-12-30T10:00:00.000Z";

  const events = [
    { type: "load", item: refA, cause: "user", time, round: 1 },
    { type: "use", item: refA, time, round: 1 },
    { type: "load", item: refB, cause: "user", time, round: 2 },
    { type: "use", item: refB, time, round: 2 },
  ];

  const question = buildSaveQuestion({
    candidates: [
      { ref: refA, item: skillA },
      { ref: refB, item: skillB },
    ],
    events,
    job: "Corrected selection",
    takenNames: ["taken-name"],
  });

  // 1. Submit with invalid name and alpha unchecked.
  const badName = await submitSaveUsedOmissionReview(
    question,
    events,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["bad name!"],
      selected: ["1"],
    },
    put,
  );
  assert.equal(badName.saved, false);
  assert.equal(badName.result?.status, "invalid");
  assert.equal(putCalls, 0);
  assert.deepEqual(
    badName.review.omittedUsed.map((item) => item.ref),
    [refA],
  );
  assert.match(renderPage(badName.view), /name="name" value="bad name!"/);

  // 2. Return to omitted alpha while name is still invalid — does not save or re-check.
  const returnStep = await submitSaveUsedOmissionReview(
    question,
    events,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [returnToOmittedChoice(0)],
      name: ["bad name!"],
      selected: ["1"],
    },
    put,
  );
  assert.equal(returnStep.action, "returned");
  assert.equal(returnStep.focusTargetId, saveItemCheckboxId(0));
  assert.equal(putCalls, 0);
  assert.deepEqual(
    returnStep.review.omittedUsed.map((item) => item.ref),
    [refA],
  );

  // 3. User corrects name to a taken name and tries again.
  const takenWriter = createRecordingWriter("exists");
  const taken = await submitSaveUsedOmissionReview(
    question,
    events,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["taken-name"],
      selected: ["1"],
    },
    takenWriter.put,
  );
  assert.equal(taken.saved, false);
  assert.equal(taken.result?.status, "name-taken");
  assert.deepEqual(
    taken.review.omittedUsed.map((item) => item.ref),
    [refA],
  );

  // 4. User corrects selection (re-checks alpha, unchecks beta) and saves with a valid name.
  const correctedReview = buildSaveUsedOmissionReview(question, events, {
    name: "fixed-belt",
    selected: [refA],
  });
  assert.deepEqual(
    correctedReview.omittedUsed.map((item) => item.ref),
    [refB],
  );

  const saved = await submitSaveUsedOmissionReview(
    question,
    events,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["fixed-belt"],
      selected: ["0"],
    },
    put,
  );
  assert.equal(saved.saved, true);
  assert.equal(saved.result?.status, "saved");
  assert.equal(putCalls, 1);

  const stored = await library.get(saved.result.id);
  assert.ok(stored);
  const parsed = readBelt(stored.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, "fixed-belt");
  assert.deepEqual(parsed.belt.items, [skillA]);
});
