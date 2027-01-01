import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  CONFIRM_LOAD_WARNING_ACTION,
  createWarningConfirmationReview,
} from "../packages/picker/src/warning-confirmation-review.ts";
import {
  createWarningUnconfirmedReturn,
  readWarningUnconfirmedReturnResponse,
} from "../packages/picker/src/warning-unconfirmed-return.ts";

const items = (version = "1.0.0") => [
  { id: "tool-a", kind: "tool", name: "Alpha", version },
];
const scoreAt = (value) =>
  calculateLoadScore({
    items: [{ kind: "tool", tokens: 12_400, loaded: true }],
    totalContext: 100_000,
    multiplier: (value * 2 - 1) / 12.4,
  });
const exactHalfUpScore = () =>
  calculateLoadScore({
    items: [{ kind: "tool", tokens: 100_000, loaded: true }],
    totalContext: 100_000,
    multiplier: 1.489,
  });
const input = (score, version, personPresent = true) => ({
  proposal: { proposalId: "proposal-a", items: items(version) },
  score,
  options: { estimate: false, personPresent },
});

function forms(node, found = []) {
  if (Array.isArray(node)) {
    node.forEach((child) => forms(child, found));
    return found;
  }
  if (typeof node === "string") return found;
  if (node.tag === "form") found.push(node);
  node.children.forEach((child) => forms(child, found));
  return found;
}

function formValues(form) {
  return Object.fromEntries(
    form.children.flatMap((child) =>
      typeof child !== "string" &&
      child.tag === "input" &&
      child.attrs.type === "hidden"
        ? [[child.attrs.name, [child.attrs.value]]]
        : [],
    ),
  );
}

test("return view compares exact warning copy and changed items, while preserving fresh controls", () => {
  const prior = input(scoreAt(75), "1.0.0");
  const current = input(scoreAt(75), "2.0.0");
  const returned = createWarningUnconfirmedReturn({ prior, current });
  const html = renderUpdate(returned.view).main;

  assert.equal(returned.earlierWarning.score, "75");
  assert.equal(returned.currentWarning.score, "75");
  assert.equal(returned.changedItems.length, 1);
  assert.match(
    html,
    /Hey bro, slow down\. This may not perform as well as you think\./,
  );
  assert.match(html, /Version changed: 1\.0\.0 → 2\.0\.0/);
  const currentReview = createWarningConfirmationReview(current);
  const currentForm = forms(returned.view.body).find(
    (form) => formValues(form).action?.[0] === CONFIRM_LOAD_WARNING_ACTION,
  );
  assert.ok(currentForm);
  assert.equal(
    formValues(currentForm).proposalToken[0],
    currentReview.proposalToken,
  );
  assert.deepEqual(returned.currentWarning, currentReview.warning);
});

test("a drop below the strong boundary shows current level and omits confirmation", () => {
  const returned = createWarningUnconfirmedReturn({
    prior: input(scoreAt(75), "1.0.0"),
    current: input(scoreAt(74.94), "1.0.0"),
  });
  assert.equal(returned.currentWarning.score, "74.9");
  assert.equal(returned.currentWarning.level, "slow-down");
  assert.equal(
    forms(returned.view.body).some(
      (form) => formValues(form).action?.[0] === CONFIRM_LOAD_WARNING_ACTION,
    ),
    false,
  );
});

test("loss of a context reading is displayed as unknown and cannot reuse the old confirmation form", () => {
  const prior = input(scoreAt(75), "1.0.0");
  const oldReview = createWarningConfirmationReview(prior);
  const current = input(
    calculateLoadScore({
      items: [{ kind: "tool", tokens: 12_400, loaded: true }],
    }),
    "1.0.0",
  );
  const returned = createWarningUnconfirmedReturn({ prior, current });
  assert.equal(returned.currentWarning.score, "unknown");
  assert.equal(returned.currentWarning.level, null);
  assert.match(renderUpdate(returned.view).main, /context size is not known/i);

  const oldConfirm = forms(oldReview.view.body).find(
    (form) => formValues(form).action?.[0] === CONFIRM_LOAD_WARNING_ACTION,
  );
  const response = readWarningUnconfirmedReturnResponse(
    formValues(oldConfirm),
    { prior, current },
  );
  assert.equal(response.status, "redisplay");
  assert.equal(response.reason, "stale-proposal");
});

test("presence change changes the fresh proposal token and half-up boundary remains strong", () => {
  const prior = input(exactHalfUpScore(), "1.0.0", true);
  const current = input(exactHalfUpScore(), "1.0.0", false);
  const returned = createWarningUnconfirmedReturn({ prior, current });
  assert.equal(returned.earlierWarning.score, "75");
  assert.equal(returned.currentWarning.level, "strong-warning");
  assert.equal(returned.currentWarning.confirm, "waiting");
  assert.equal(returned.presenceChanged, true);

  const stale = createWarningConfirmationReview(prior);
  const oldConfirm = forms(stale.view.body).find(
    (form) => formValues(form).action?.[0] === CONFIRM_LOAD_WARNING_ACTION,
  );
  assert.ok(oldConfirm);
  const tokenBefore = createWarningConfirmationReview(
    input(exactHalfUpScore(), "1.0.0", true),
  ).proposalToken;
  const tokenAfter = createWarningConfirmationReview(current).proposalToken;
  assert.notEqual(tokenBefore, tokenAfter);
});
