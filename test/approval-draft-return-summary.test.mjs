import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import {
  APPROVAL_CHOICE_SUMMARY_RETURN_ACTION,
  approvalChoiceSummarySection,
} from "../packages/picker/src/approval-choice-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const scopes = ["skill", "belt", "provider", "source", "organization"];

function target(scope, overrides = {}) {
  return {
    reviewId: "review-1",
    scope,
    subjectId: `${scope}:id-1`,
    subjectName: "Example target",
    ...overrides,
  };
}

function draftFor(subject, setting, operation = "load") {
  return {
    reviewId: subject.reviewId,
    scope: subject.scope,
    subjectId: subject.subjectId,
    setting,
    operation,
  };
}

test("returns every offered choice consequence bound to the exact target and operation", () => {
  for (const scope of scopes) {
    const subject = target(scope);
    for (const choice of approvalChoices(scope)) {
      const view = approvalChoiceSummarySection(
        subject,
        draftFor(subject, choice.setting, "download"),
      );
      const html = renderNodes([view]);
      assert.match(html, new RegExp(`${scope}:id-1`));
      assert.match(html, /Example target/);
      assert.match(html, /download/i);
      assert.ok(html.includes(choice.label));
      assert.ok(html.includes(choice.sentence));
      assert.deepEqual(
        accessibilityProblems({
          title: "Summary",
          body: [view],
          announcement: null,
        }),
        [],
      );
      assert.match(html, /Back to approval choice/);
      assert.match(html, new RegExp(APPROVAL_CHOICE_SUMMARY_RETURN_ACTION));
    }
  }
});

test("Never ask makes new downloads explicit and an unavailable skill draft needs a fresh choice", () => {
  const broad = target("belt");
  const summary = renderNodes([
    approvalChoiceSummarySection(broad, draftFor(broad, "never-ask")),
  ]);
  assert.match(summary, /downloads and loads new items/i);

  const skill = target("skill");
  assert.match(
    renderNodes([
      approvalChoiceSummarySection(skill, draftFor(skill, "never-ask")),
    ]),
    /fresh approval choice is needed/i,
  );
});

test("requires a fresh choice when the target changes, including belt to skill", () => {
  const oldTarget = target("belt", {
    subjectId: "belt:shared",
    subjectName: "Shared",
  });
  const newTarget = target("skill", {
    subjectId: "skill:shared",
    subjectName: "Shared",
  });
  const view = approvalChoiceSummarySection(
    newTarget,
    draftFor(oldTarget, "never-ask"),
  );
  const html = renderNodes([view]);
  assert.match(html, /fresh approval choice is needed/i);
  assert.match(html, /skill:shared/);
  assert.doesNotMatch(html, /Never ask/);
});

test("distinguishes identically named targets by ID", () => {
  const first = target("belt", {
    subjectId: "belt:first",
    subjectName: "Same name",
  });
  const second = target("belt", {
    subjectId: "belt:second",
    subjectName: "Same name",
  });
  const html = renderNodes([
    approvalChoiceSummarySection(second, draftFor(first, "one-time")),
  ]);
  assert.match(html, /belt:second/);
  assert.match(html, /fresh approval choice is needed/i);
});

test("missing selection asks for a fresh choice and offers a keyboard accessible return link", () => {
  const subject = target("organization");
  const view = approvalChoiceSummarySection(subject, null);
  const html = renderNodes([view]);
  assert.match(html, /fresh approval choice is needed/i);
  assert.match(html, /Back to approval choice to review or correct it/);
  assert.deepEqual(
    accessibilityProblems({
      title: "Summary",
      body: [view],
      announcement: null,
    }),
    [],
  );
});

test("rejects invalid targets, operations, and malformed drafts", () => {
  const subject = target("skill");
  for (const badTarget of [
    null,
    {},
    target("nope"),
    target("skill", { subjectId: " " }),
  ]) {
    assert.throws(
      () => approvalChoiceSummarySection(badTarget, null),
      TypeError,
    );
  }
  for (const badDraft of [
    { ...draftFor(subject, "one-time"), operation: "search" },
  ]) {
    assert.throws(
      () => approvalChoiceSummarySection(subject, badDraft),
      TypeError,
    );
  }
  assert.match(
    renderNodes([
      approvalChoiceSummarySection(subject, draftFor(subject, "never-ask")),
    ]),
    /fresh approval choice is needed/i,
  );
});
