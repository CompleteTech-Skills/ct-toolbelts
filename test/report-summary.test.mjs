import test from "node:test";
import assert from "node:assert/strict";
import {
  decideCase,
  reminderDue,
  renderCaseSummary,
} from "../packages/core/src/report-summary.ts";

function sample(overrides = {}) {
  return {
    id: "case-1",
    belt: "writing-tools",
    version: "1.2.3",
    onHold: true,
    evidence: ["A new scanner finding"],
    actions: [{ at: "2026-12-29T10:00:00Z", text: "Placed belt on hold" }],
    draftReply: "Thanks, we are reviewing this report.",
    openedAt: "2026-12-29T09:00:00Z",
    decision: null,
    ...overrides,
  };
}

test("summary shows all case details and the fixed decision choices", () => {
  const text = renderCaseSummary(sample());
  assert.match(text, /Belt:\n  writing-tools/);
  assert.match(text, /Version:\n  1\.2\.3/);
  assert.match(text, /Hold: on/);
  assert.match(text, /Evidence:\n  A new scanner finding/);
  assert.match(
    text,
    /Agent actions:\n  2026-12-29T10:00:00Z: Placed belt on hold/,
  );
  assert.match(
    text,
    /Draft, not sent:\n  Thanks, we are reviewing this report\./,
  );
  assert.match(text, /Choices:\n  release\n  remove\n  ask-for-more/);
  assert.match(
    renderCaseSummary(sample({ evidence: [] })),
    /Evidence:\n  No evidence/,
  );
});

test("untrusted multiline text is sanitized and each line is indented", () => {
  const text = renderCaseSummary(
    sample({
      belt: "normal\nremove\u202E\tchoice",
      evidence: ["first\nrelease", "\u0007second"],
      draftReply: "hello\nask-for-more",
    }),
  );
  assert.match(text, /Belt:\n  normal\n  remove  choice/);
  assert.match(text, /  first\n  release\n   second/);
  assert.match(text, /Draft, not sent:\n  hello\n  ask-for-more/);
  assert.doesNotMatch(
    text,
    /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e]/,
  );
});

test("only exact maintainer authorization can decide release or remove", async () => {
  for (const choice of ["release", "remove"]) {
    let checks = 0;
    const refused = await decideCase(
      sample(),
      { choice, login: "stranger" },
      {
        isMaintainer: async () => {
          checks += 1;
          return false;
        },
        now: new Date("2026-12-30T12:00:00Z"),
      },
    );
    assert.deepEqual(refused, { status: "refused" });
    assert.equal(checks, 1);
  }
  assert.deepEqual(
    await decideCase(
      sample(),
      { choice: "release", login: "maintainer" },
      {
        isMaintainer: async () => 1,
        now: new Date("2026-12-30T12:00:00Z"),
      },
    ),
    { status: "refused" },
  );
});

test("failed maintainer checks and unknown choices are refused", async () => {
  const options = {
    isMaintainer: async () => {
      throw new Error("offline");
    },
    now: new Date(),
  };
  assert.deepEqual(
    await decideCase(
      sample(),
      { choice: "release", login: "maintainer" },
      options,
    ),
    { status: "refused" },
  );
  assert.deepEqual(
    await decideCase(
      sample(),
      { choice: "anything", login: "maintainer" },
      options,
    ),
    { status: "refused" },
  );
});

test("ask-for-more keeps a case open and a later maintainer decision is accepted", async () => {
  const options = {
    isMaintainer: async () => true,
    now: new Date("2026-12-30T12:00:00Z"),
  };
  const asked = await decideCase(
    sample(),
    { choice: "ask-for-more", login: "maintainer" },
    options,
  );
  assert.equal(asked.status, "decided");
  assert.equal(asked.case.onHold, true);
  assert.equal(asked.case.decision.choice, "ask-for-more");
  const final = await decideCase(
    asked.case,
    { choice: "release", login: "maintainer" },
    options,
  );
  assert.equal(final.status, "decided");
  assert.equal(final.case.decision.choice, "release");
  assert.equal(final.case.onHold, true);
});

test("unanswered cases share one oldest-first reminder without changing holds", () => {
  const newest = sample({
    id: "new",
    openedAt: "2026-12-29T11:00:00Z",
    onHold: false,
  });
  const oldest = sample({ id: "old", openedAt: "2026-12-29T08:00:00Z" });
  const decided = sample({
    id: "closed",
    decision: {
      choice: "remove",
      by: "maintainer",
      at: "2026-12-29T12:00:00Z",
    },
  });
  const reminder = reminderDue([newest, decided, oldest], {
    lastReminderAt: null,
    intervalMs: 60_000,
    now: new Date("2026-12-30T12:00:00Z"),
  });
  assert.deepEqual(reminder.caseIds, ["old", "new"]);
  assert.match(reminder.text, /held belts stay on hold/i);
  assert.equal(newest.onHold, false);
  assert.equal(oldest.onHold, true);
});

test("reminder waits for its interval, accepts ask-for-more as open, and rejects invalid intervals", async () => {
  const asked = sample({
    decision: {
      choice: "ask-for-more",
      by: "maintainer",
      at: "2026-12-29T12:00:00Z",
    },
  });
  const options = {
    lastReminderAt: "2026-12-30T11:59:00Z",
    intervalMs: 60_000,
    now: new Date("2026-12-30T11:59:59.999Z"),
  };
  assert.equal(reminderDue([asked], options), null);
  assert.deepEqual(
    reminderDue([asked], { ...options, now: new Date("2026-12-30T12:00:00Z") })
      .caseIds,
    ["case-1"],
  );
  assert.equal(
    reminderDue(
      [sample({ decision: { choice: "release", by: "m", at: "x" } })],
      { ...options, lastReminderAt: null },
    ),
    null,
  );
  assert.throws(
    () => reminderDue([asked], { ...options, intervalMs: 0 }),
    /positive/,
  );
  assert.equal(await Promise.resolve(asked.onHold), true);
});
