import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  choiceScenarioReadingView,
  readChoiceScenarioReadingAction,
} from "../packages/picker/src/choice-scenario-reading-view.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const targets = [
  { scope: "organization", subjectId: "org:acme", subjectName: "Acme" },
  { scope: "skill", subjectId: "skill:review", subjectName: "Review" },
  { scope: "belt", subjectId: "belt:build", subjectName: "Build belt" },
];

function values(subjectId, scenario) {
  return {
    action: ["show-approval-scenario"],
    subject: [subjectId],
    scenario: [scenario],
  };
}

test("renders one scenario with every available approval choice and the failed-check caveat", () => {
  const view = choiceScenarioReadingView(targets, "org:acme", "new-sibling");
  const html = renderNodes(view.body);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.match(html, /New item from this organization/);
  assert.match(html, /One time/);
  assert.match(html, /One time plus updates/);
  assert.match(html, /Never ask/);
  assert.match(html, /asks before downloading/);
  assert.match(
    html,
    /downloads a new item from this organization without asking again/,
  );
  assert.match(
    html,
    /failed security scan pauses the item regardless of your approval choice/i,
  );
  assert.doesNotMatch(html, /<th scope="col">Same version \(/);
  assert.doesNotMatch(html, /<th scope="col">Update \(/);
});

test("switching organization to skill while new-item is open falls back, then belt can be selected", () => {
  const skillAction = readChoiceScenarioReadingAction(
    values("skill:review", "new-sibling"),
    targets,
  );
  assert.deepEqual(skillAction, {
    ok: true,
    subjectId: "skill:review",
    scope: "skill",
    scenario: "same-version",
  });
  const skillView = choiceScenarioReadingView(
    targets,
    skillAction.subjectId,
    skillAction.scenario,
  );
  const skillHtml = renderNodes(skillView.body);
  assert.match(skillHtml, /Same version/);
  assert.doesNotMatch(skillHtml, /Never ask|New item from this skill/);

  const beltAction = readChoiceScenarioReadingAction(
    values("belt:build", "update"),
    targets,
  );
  assert.deepEqual(beltAction, {
    ok: true,
    subjectId: "belt:build",
    scope: "belt",
    scenario: "update",
  });
  const beltHtml = renderNodes(
    choiceScenarioReadingView(
      targets,
      beltAction.subjectId,
      beltAction.scenario,
    ).body,
  );
  assert.match(beltHtml, /These examples use Build belt/);
  assert.match(beltHtml, /Update/);
  assert.match(beltHtml, /Never ask/);
});

test("scenario controls do not submit or preselect an approval choice", () => {
  const html = renderNodes(
    choiceScenarioReadingView(targets, "belt:build", "update").body,
  );
  assert.match(
    html,
    /<label for="approval-example-subject">Example to read<\/label>/,
  );
  assert.match(
    html,
    /<label for="approval-example-scenario">Scenario<\/label>/,
  );
  assert.match(
    html,
    /<input type="hidden" name="action" value="show-approval-scenario">/,
  );
  assert.doesNotMatch(html, /type="radio"|name="setting"|checked/);
});

test("rejects malformed or unknown scenario actions", () => {
  for (const input of [
    {},
    { action: ["other"], subject: ["org:acme"], scenario: ["update"] },
    values("missing", "update"),
    values("skill:review", "unrecognized"),
    {
      action: ["show-approval-scenario"],
      subject: ["skill:review", "belt:build"],
      scenario: ["update"],
    },
  ]) {
    assert.deepEqual(readChoiceScenarioReadingAction(input, targets).ok, false);
  }
});
