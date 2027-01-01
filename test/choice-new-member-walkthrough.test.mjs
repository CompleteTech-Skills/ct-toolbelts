import assert from "node:assert/strict";
import test from "node:test";
import {
  buildChoiceNewMemberWalkthrough,
  choiceNewMemberWalkthroughView,
} from "../packages/picker/src/choice-new-member-walkthrough.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

test("belt choices recompute the earlier update and later member download and load", () => {
  const defaultWalkthrough = buildChoiceNewMemberWalkthrough({ scope: "belt" });
  assert.equal(defaultWalkthrough.proposedSetting, null);
  assert.equal(
    defaultWalkthrough.rows.some((row) => row.proposed),
    false,
  );

  const oneTime = buildChoiceNewMemberWalkthrough({
    scope: "belt",
    proposedSetting: "one-time",
  });
  const plusUpdates = buildChoiceNewMemberWalkthrough({
    scope: "belt",
    proposedSetting: "one-time-plus-updates",
  });
  const neverAsk = buildChoiceNewMemberWalkthrough({
    scope: "belt",
    proposedSetting: "never-ask",
  });
  const row = (walkthrough, setting) =>
    walkthrough.rows.find((candidate) => candidate.setting === setting);

  assert.equal(row(oneTime, "one-time").proposed, true);
  assert.equal(row(plusUpdates, "one-time-plus-updates").proposed, true);
  assert.equal(row(neverAsk, "never-ask").proposed, true);
  assert.equal(
    row(oneTime, "one-time").updatedMember.decision.outcome,
    "approval-required",
  );
  assert.equal(
    row(plusUpdates, "one-time-plus-updates").updatedMember.decision.outcome,
    "soft-warning",
  );
  assert.equal(
    row(neverAsk, "never-ask").updatedMember.decision.outcome,
    "soft-warning",
  );

  assert.deepEqual(
    row(oneTime, "one-time").newMember.map((stage) => [
      stage.operation,
      stage.decision.outcome,
    ]),
    [
      ["download", "approval-required"],
      ["load", "approval-required"],
    ],
  );
  assert.deepEqual(
    row(plusUpdates, "one-time-plus-updates").newMember.map((stage) => [
      stage.operation,
      stage.decision.outcome,
    ]),
    [
      ["download", "approval-required"],
      ["load", "approval-required"],
    ],
  );
  assert.deepEqual(
    row(neverAsk, "never-ask").newMember.map((stage) => [
      stage.operation,
      stage.decision.outcome,
    ]),
    [
      ["download", "allowed"],
      ["load", "allowed"],
    ],
  );
  assert.equal(oneTime.failedCheck.outcome, "paused");
  assert.equal(neverAsk.failedCheck.outcome, "paused");
});

test("single skill offers two choices and has no member-addition stage", () => {
  const walkthrough = buildChoiceNewMemberWalkthrough({
    scope: "skill",
    proposedSetting: "one-time-plus-updates",
  });
  assert.deepEqual(
    walkthrough.rows.map((row) => row.setting),
    ["one-time", "one-time-plus-updates"],
  );
  assert.equal(walkthrough.rows[1].proposed, true);
  assert.deepEqual(
    walkthrough.rows.map((row) => row.newMember),
    [[], []],
  );
  assert.equal(
    walkthrough.rows.find((row) => row.setting === "one-time").updatedMember
      .decision.outcome,
    "approval-required",
  );
  assert.equal(
    walkthrough.rows.find((row) => row.setting === "one-time-plus-updates")
      .updatedMember.decision.outcome,
    "soft-warning",
  );
  assert.equal(walkthrough.failedCheck.outcome, "paused");
  assert.throws(
    () =>
      buildChoiceNewMemberWalkthrough({
        scope: "skill",
        proposedSetting: "never-ask",
      }),
    TypeError,
  );
});

test("view is explanatory text without controls or a default proposal", () => {
  const html = renderNodes([
    choiceNewMemberWalkthroughView({ scope: "belt" }),
    choiceNewMemberWalkthroughView({ scope: "skill" }),
  ]);
  assert.match(html, /changelog-check/);
  assert.match(html, /commit-summary version 2\.0\.0/);
  assert.match(html, /Download: asks before downloading/i);
  assert.match(html, /Load: asks before loading/i);
  assert.match(html, /Failed security check: paused/);
  assert.match(html, /A single skill has no added-member stage/);
  assert.doesNotMatch(html, /Proposed choice/);
  assert.doesNotMatch(html, /<input|<button|<form/);
});
