import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import { compareInvalidatedChoiceRecaps } from "../packages/picker/src/choice-recap-invalidated-selections.ts";
import {
  CHOICE_SCENARIO_BY_OUTCOME_ACTION,
  RETURN_TO_APPROVAL_CHOICE_FORM_ACTION,
} from "../packages/picker/src/choice-scenario-by-outcome.ts";
import {
  handleInvalidChoiceScenarioAction,
  invalidChoiceScenarioHelpView,
} from "../packages/picker/src/invalid-choice-scenario-help.ts";
import { checkDisabledFocusReturn } from "../packages/picker/src/picker-disabled-focus-return.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const belt = {
  reviewId: "review-1",
  scope: "belt",
  subjectId: "launch",
  subjectName: "Launch",
};
const skill = { ...belt, scope: "skill" };

function review(previous, current, operation = "load") {
  return { previous, current, operation };
}

function elements(nodes, tag) {
  return nodes.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...elements(node.children, tag)],
  );
}

// Follow the actual navigation forms, including the hidden identity fields.
function forms(page) {
  return elements(page.view.body, "form").map(({ children }) => {
    const values = {};
    for (const { attrs } of elements(children, "input")) {
      assert.equal(attrs.type, "hidden");
      (values[attrs.name] ??= []).push(attrs.value);
    }
    const [button] = elements(children, "button");
    return {
      values,
      id: button.attrs.id,
      button: button.attrs,
      label: renderNodes(button.children),
    };
  });
}

function navigate(page, data, values) {
  return handleInvalidChoiceScenarioAction(page.state, values, data);
}

function open(data, index = 0) {
  const page = invalidChoiceScenarioHelpView(data);
  const result = navigate(page, data, forms(page)[index].values);
  assert.equal(result.status, "examples");
  return result;
}

function scenario(page, name) {
  const selector = forms(page).find(
    (form) => form.values.action[0] === CHOICE_SCENARIO_BY_OUTCOME_ACTION,
  );
  return { ...selector.values, scenario: [name] };
}

function back(page) {
  return forms(page).find((form) => /Return to/.test(form.label));
}

function readOnlyHtml(page) {
  const html = renderNodes(page.view.body);
  assert.deepEqual(accessibilityProblems(page.view), []);
  assert.doesNotMatch(
    html,
    /name="setting"|type="radio"|checked|set-approval-choice/,
  );
  assert.ok(!html.includes(RETURN_TO_APPROVAL_CHOICE_FORM_ACTION));
  assert.ok(!("proposal" in page));
  for (const select of elements(page.view.body, "select")) {
    assert.equal(select.attrs.name, "scenario");
  }
  for (const { values } of forms(page)) {
    assert.deepEqual(Object.keys(values).sort(), [
      "action",
      "matchKey",
      "operation",
    ]);
  }
  return html;
}

test("a narrowed scope offers only the two skill choices and returns without restoring the belt setting", () => {
  const data = review(
    [{ ...belt, setting: "never-ask" }],
    [{ ...skill, setting: "never-ask" }],
  );
  const before = structuredClone(data);
  const recap = invalidChoiceScenarioHelpView(data);
  const [button] = forms(recap);
  assert.equal(forms(recap).length, 1);
  assert.match(button.label, /Skill.*Launch/);
  assert.match(readOnlyHtml(recap), /unavailable/i);

  const page = open(data);
  const html = readOnlyHtml(page);
  assert.match(html, /One time</);
  assert.match(html, /One time plus updates/);
  assert.doesNotMatch(html, /Never ask|never-ask|new-sibling|New item/);
  assert.equal(elements(page.view.body, "td").length, 2);
  assert.match(html, /failed security scan pauses the item/i);
  const denied = navigate(page, data, scenario(page, "new-sibling"));
  assert.equal(denied.status, "invalid");
  assert.deepEqual(denied.state, page.state);
  assert.doesNotMatch(readOnlyHtml(denied), /Never ask|new-sibling/);

  const update = navigate(page, data, scenario(page, "update"));
  assert.equal(update.status, "examples");
  assert.match(readOnlyHtml(update), /Update \(1\.1\.0\)/);
  assert.match(readOnlyHtml(update), /Loads with a warning/);
  assert.equal(back(update).id, button.id);
  const returned = navigate(update, data, back(update).values);
  assert.equal(returned.status, "returned");
  assert.equal(returned.focusId, button.id);
  assert.equal(returned.state.open, null);
  assert.match(readOnlyHtml(returned), /unavailable/i);
  assert.doesNotMatch(JSON.stringify(returned.state), /never-ask/);
  assert.deepEqual(data, before);
});

test("cleared broad choices explain new downloads with no preselected approval", () => {
  for (const scope of ["belt", "provider", "source", "organization"]) {
    const target = { ...belt, scope };
    const data = review([{ ...target, setting: "never-ask" }], [target]);
    const page = open(data);
    const html = readOnlyHtml(page);
    assert.equal(elements(page.view.body, "td").length, 3);
    for (const { label, sentence } of approvalChoices(scope)) {
      assert.ok(html.includes(label));
      assert.ok(html.includes(sentence));
    }
    assert.match(
      html,
      /Only Never ask includes downloading and loading new items/,
    );
    const member = navigate(page, data, scenario(page, "new-sibling"));
    assert.equal(member.status, "examples");
    assert.match(
      readOnlyHtml(member),
      /downloads a new item .* without asking again/,
    );
    const returned = navigate(member, data, back(member).values);
    assert.match(readOnlyHtml(returned), /cleared/i);
    assert.doesNotMatch(JSON.stringify(returned.state), /never-ask/);
  }
});

test("namesakes keep distinct review, scope and subject identities across reorder and rename", () => {
  const entries = [
    belt,
    { ...belt, reviewId: "review-2" },
    { ...belt, subjectId: "other" },
    skill,
    { ...belt, reviewId: undefined },
  ];
  const data = review([], entries);
  const recap = invalidChoiceScenarioHelpView(data);
  const buttons = forms(recap);
  assert.equal(
    new Set(buttons.map((button) => button.id)).size,
    entries.length,
  );
  assert.equal(
    new Set(buttons.map((button) => button.label)).size,
    entries.length,
  );
  const rows = compareInvalidatedChoiceRecaps([], entries).newlyUnanswered;
  for (const [index, row] of rows.entries()) {
    const button = buttons[index];
    assert.deepEqual(button.values.matchKey, [row.matchKey]);
    const page = open(data, index);
    assert.equal(page.state.open.matchKey, row.matchKey);
    const html = readOnlyHtml(page);
    assert.ok(html.includes(row.scopeLabel));
    assert.ok(html.includes(row.subjectId));
    assert.ok(html.includes(row.reviewId ?? "no review ID"));

    const current = entries
      .map((entry, i) =>
        i === index ? { ...entry, subjectName: "Renamed" } : entry,
      )
      .reverse();
    const returned = navigate(page, review([], current), back(page).values);
    assert.equal(returned.status, "returned");
    assert.equal(returned.focusId, button.id);
    assert.ok(returned.focusId);
    const focused = forms(returned).filter(
      (form) => form.id === returned.focusId,
    );
    assert.equal(focused.length, 1);
    assert.deepEqual(focused[0].button, back(page).button);
    assert.deepEqual(
      Object.entries(focused[0].values),
      Object.entries(back(page).values),
    );
    assert.deepEqual(
      checkDisabledFocusReturn(page.view, returned.view, button.id).destination,
      {
        kind: "match",
        id: button.id,
      },
    );
    assert.match(focused[0].label, /Renamed/);
    assert.match(returned.view.announcement, /Renamed/);
    readOnlyHtml(returned);
  }
});

test("visually similar subject IDs stay distinct in the labels and return targets", () => {
  const entries = ["launch ", "launch\\u{20}", "café", "cafe\u0301"].map(
    (subjectId) => ({ ...belt, subjectId }),
  );
  const data = review([], entries);
  const buttons = forms(invalidChoiceScenarioHelpView(data));
  assert.equal(
    new Set(buttons.map(({ label }) => label.normalize("NFC"))).size,
    entries.length,
  );
  for (const [index, button] of buttons.entries()) {
    const page = open(data, index);
    assert.equal(back(page).id, button.id);
    assert.equal(navigate(page, data, back(page).values).focusId, button.id);
  }
});

test("removed and unchanged rows have no help action and cannot replace a missing subject", () => {
  const other = { ...belt, subjectId: "other", setting: "one-time" };
  const data = review([belt, other], [belt, other]);
  const page = open(data);
  const refreshed = review([belt, other], [other]);
  const recap = invalidChoiceScenarioHelpView(refreshed);
  assert.equal(forms(recap).length, 0);
  assert.match(readOnlyHtml(recap), /removed/i);
  for (const values of [scenario(page, "update"), back(page).values]) {
    const stale = navigate(page, refreshed, values);
    assert.equal(stale.status, "stale");
    assert.equal(stale.state.open, null);
    assert.equal(stale.focusId, null);
    assert.doesNotMatch(readOnlyHtml(stale), /<table|<form/);
  }
  for (const entry of [belt, other]) {
    const values = forms(invalidChoiceScenarioHelpView(review([], [entry])))[0]
      .values;
    assert.equal(navigate(recap, refreshed, values).status, "stale");
  }
});

test("changing scope or operation while reading drops the stale example and requires reopening", () => {
  const data = review([], [belt]);
  const page = open(data);
  const member = navigate(page, data, scenario(page, "new-sibling"));
  for (const fresh of [
    review([belt], [skill]),
    review([], [belt], "download"),
    review([], [{ ...belt, reviewId: "review-2" }]),
  ]) {
    for (const values of [scenario(member, "update"), back(member).values]) {
      const stale = navigate(member, fresh, values);
      assert.equal(stale.status, "stale");
      assert.equal(stale.state.open, null);
      assert.equal(stale.focusId, null);
      assert.doesNotMatch(readOnlyHtml(stale), /<table|new-sibling/);
      assert.match(stale.view.announcement, /changed|no longer/);
      assert.equal(forms(stale).length, 1);
    }
  }
  const download = review([], [belt], "download");
  const latest = open(download);
  assert.match(readOnlyHtml(latest), /download/i);
  assert.deepEqual(back(latest).values.operation, ["download"]);
  assert.equal(navigate(latest, download, back(page).values).status, "invalid");
  assert.doesNotMatch(
    readOnlyHtml(open(review([belt], [skill]))),
    /Never ask|new-sibling/,
  );
});

test("download reviews compare downloads for the chosen scenario and reject old load controls", () => {
  const data = review([], [{ ...belt, setting: "retired" }], "download");
  const page = open(data);
  const load = open({ ...data, operation: "load" });
  assert.equal(
    navigate(page, data, scenario(load, "update")).status,
    "invalid",
  );
  for (const [name, questions] of [
    ["same-version", 0],
    ["update", 1],
    ["new-sibling", 2],
  ]) {
    const next = navigate(page, data, scenario(page, name));
    assert.equal(next.status, "examples");
    const html = readOnlyHtml(next);
    assert.match(html, /Never ask includes downloading and loading new items/);
    const outcomes = elements(next.view.body, "td").map((cell) =>
      renderNodes(cell.children),
    );
    assert.equal(outcomes.length, 3);
    assert.ok(outcomes.every((text) => /download/i.test(text)));
    assert.equal(
      outcomes.filter((text) => /requires a question/.test(text)).length,
      questions,
    );
    const returned = navigate(next, data, back(next).values);
    assert.equal(returned.status, "returned");
    assert.doesNotMatch(JSON.stringify(returned.state), /retired/);
  }
});

test("unrelated, malformed and decision-bearing actions leave the open example alone", () => {
  const data = review([], [belt, skill]);
  const before = structuredClone(data);
  const page = open(data);
  const other = open(data, 1);
  const values = scenario(page, "update");
  for (const invalid of [
    null,
    {},
    Object.create(values),
    { ...values, action: ["set-approval-choice"] },
    { ...values, action: [RETURN_TO_APPROVAL_CHOICE_FORM_ACTION] },
    { ...values, action: [...values.action, ...values.action] },
    { ...values, matchKey: [] },
    { ...values, matchKey: [...values.matchKey, ...values.matchKey] },
    { ...values, operation: ["load", "download"] },
    { ...values, scenario: ["update", "same-version"] },
    { ...values, scenario: ["missing"] },
    { ...values, setting: ["never-ask"] },
    { ...back(page).values, decision: ["approve"] },
    back(other).values,
    scenario(other, "update"),
  ]) {
    const denied = navigate(page, data, invalid);
    assert.equal(denied.status, "invalid");
    assert.deepEqual(denied.state, page.state);
    assert.match(readOnlyHtml(denied), /Same version/);
  }
  const recap = invalidChoiceScenarioHelpView(data);
  assert.equal(navigate(recap, data, values).status, "invalid");
  const first = forms(recap)[0].values;
  assert.equal(
    navigate(recap, data, { ...first, setting: ["never-ask"] }).status,
    "invalid",
  );
  assert.deepEqual(data, before);
  assert.throws(
    () => invalidChoiceScenarioHelpView(review([], [belt, belt])),
    TypeError,
  );
  assert.throws(
    () => invalidChoiceScenarioHelpView(review([], [belt], "other")),
    TypeError,
  );
});
