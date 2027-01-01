import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { buildApprovalChoiceExamples } from "../packages/picker/src/approval-choice-examples.ts";
import {
  choiceScenarioByOutcomeView,
  readChoiceScenarioByOutcomeAction,
  RETURN_TO_APPROVAL_CHOICE_FORM_ACTION,
} from "../packages/picker/src/choice-scenario-by-outcome.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const targets = [
  { scope: "skill", subjectId: "skill:alpha", subjectName: "Alpha" },
  { scope: "belt", subjectId: "belt:alpha", subjectName: "Alpha" },
  { scope: "provider", subjectId: "provider:alpha", subjectName: "Alpha" },
  { scope: "source", subjectId: "source:alpha", subjectName: "Alpha" },
  { scope: "organization", subjectId: "org:alpha", subjectName: "Alpha" },
];

const actions = (scenario) => ({
  action: ["read-choice-outcome-scenario"],
  scenario: [scenario],
});

test("shows each available choice beside the existing outcome for every scope", async (t) => {
  for (const target of targets) {
    await t.test(target.scope, () => {
      const examples = buildApprovalChoiceExamples(target);
      assert.equal(examples.failedCheck.outcome, "paused");
      for (const scenario of examples.rows[0].scenarios) {
        const view = choiceScenarioByOutcomeView(target, scenario.scenario);
        const html = renderNodes(view.body);
        assert.deepEqual(accessibilityProblems(view), []);
        assert.equal(
          view.announcement,
          `Showing ${scenario.label} outcomes for ${target.subjectName}.`,
        );
        for (const row of examples.rows) {
          const outcome = row.scenarios.find(
            (entry) => entry.scenario === scenario.scenario,
          );
          assert.ok(outcome);
          assert.ok(html.includes(row.label));
          assert.ok(html.includes(row.sentence));
          assert.ok(html.includes(outcome.summary));
        }
        assert.equal(html.includes("Never ask"), target.scope !== "skill");
        assert.match(html, /failed security scan pauses the item/i);
        assert.match(html, /Return to approval choices/);
        assert.doesNotMatch(html, /name="setting"|type="radio"|checked/);
      }
    });
  }
});

test("updates are distinct from adding a member and state whether download is included", () => {
  const target = targets.find((entry) => entry.scope === "belt");
  const updateHtml = renderNodes(
    choiceScenarioByOutcomeView(target, "update").body,
  );
  const newMemberHtml = renderNodes(
    choiceScenarioByOutcomeView(target, "new-sibling").body,
  );
  assert.match(updateHtml, /Update \(1\.1\.0\)/);
  assert.match(updateHtml, /<th scope="col">Update \(1\.1\.0\)<\/th>/);
  assert.match(newMemberHtml, /New item from this belt/);
  assert.match(newMemberHtml, /includes downloading and loading new items/);
});

test("single-skill view has no unavailable new-member scenario", () => {
  const view = choiceScenarioByOutcomeView(targets[0], "new-sibling");
  const html = renderNodes(view.body);
  assert.doesNotMatch(html, /Never ask|New item from this skill/);
  assert.match(html, /Same version/);
  assert.deepEqual(
    readChoiceScenarioByOutcomeAction(actions("new-sibling"), targets[0]),
    {
      ok: false,
      message: "That scenario is not available for this choice scope.",
    },
  );
});

test("scenario selector is keyboard labelled, announces the result, and only returns to the form", () => {
  const target = targets[1];
  const view = choiceScenarioByOutcomeView(target, "new-sibling");
  const html = renderNodes(view.body);
  assert.match(
    html,
    /<label for="approval-outcome-scenario">Example scenario<\/label>/,
  );
  assert.match(
    html,
    /<select id="approval-outcome-scenario" name="scenario" required>/,
  );
  assert.match(html, /<button type="submit">Show outcomes<\/button>/);
  assert.match(
    html,
    new RegExp(
      `name="action" value="${RETURN_TO_APPROVAL_CHOICE_FORM_ACTION}"`,
    ),
  );
  assert.match(html, /name="scope" value="belt"/);
  assert.match(html, /name="subjectId" value="belt:alpha"/);
  assert.doesNotMatch(html, /name="setting"|type="radio"|checked/);
});

test("scenario action accepts only a scenario available for its scope", () => {
  assert.deepEqual(
    readChoiceScenarioByOutcomeAction(actions("update"), targets[0]),
    {
      ok: true,
      scenario: "update",
    },
  );
  assert.deepEqual(
    readChoiceScenarioByOutcomeAction(actions("new-sibling"), targets[0]),
    {
      ok: false,
      message: "That scenario is not available for this choice scope.",
    },
  );
  assert.equal(readChoiceScenarioByOutcomeAction({}, targets[1]).ok, false);
});
