import test from "node:test";
import assert from "node:assert/strict";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  CONFIRM_LOAD_WARNING_ACTION,
  RETURN_TO_SELECTION_ACTION,
} from "../packages/picker/src/warning-confirmation-review.ts";
import {
  INSPECT_WARNING_CAPACITY_ACTION,
  RETURN_FROM_WARNING_CAPACITY_ACTION,
  createWarningReviewPage,
} from "../packages/picker/src/warning-review-page.ts";

function observation(
  raw,
  { present = true, proposalId = "p1", estimate = false } = {},
) {
  const multiplier = (raw * 2 - 1) / 12.4;
  return {
    proposal: {
      proposalId,
      items: [{ id: "tool-a", kind: "tool", name: "Alpha", version: "1.0" }],
    },
    scoreInput: {
      items: [{ kind: "tool", tokens: 12_400, loaded: true }],
      totalContext: 100_000,
      multiplier,
    },
    options: { estimate, personPresent: present },
    usageEstimate: estimate,
    contextEstimate: estimate,
  };
}

function formValues(view, wanted) {
  function forms(node, found = []) {
    if (typeof node === "string") return found;
    if (node.tag === "form") found.push(node);
    for (const child of node.children) forms(child, found);
    return found;
  }
  const form = view.body
    .flatMap((node) => forms(node))
    .find((entry) => {
      const action = entry.children.find(
        (child) =>
          typeof child !== "string" &&
          child.tag === "input" &&
          child.attrs.name === "action",
      );
      return action?.attrs.value === wanted;
    });
  assert.ok(form, `missing action ${wanted}`);
  return Object.fromEntries(
    form.children.flatMap((child) =>
      typeof child !== "string" && child.tag === "input"
        ? [[child.attrs.name, [child.attrs.value]]]
        : [],
    ),
  );
}

test("reviews rounded threshold boundaries, labels, slow down copy, and confirmation availability", () => {
  const cases = [
    [24.94, "24.9", "Good", null, false],
    [24.96, "25", "Warning", null, false],
    [49.94, "49.9", "Warning", null, false],
    [
      49.96,
      "50",
      "Slow down",
      "Hey bro, slow down. This may not perform as well as you think.",
      false,
    ],
    [
      74.94,
      "74.9",
      "Slow down",
      "Hey bro, slow down. This may not perform as well as you think.",
      false,
    ],
    [
      74.96,
      "75",
      "Strong warning",
      "Hey bro, slow down. This may not perform as well as you think.",
      true,
    ],
  ];
  for (const [raw, score, label, message, confirmation] of cases) {
    const page = createWarningReviewPage(observation(raw));
    const view = page.open().view;
    const html = renderUpdate(view).main;
    assert.match(html, new RegExp(`<dd>${score}</dd>`));
    assert.ok(html.includes(label));
    if (message) assert.ok(html.includes(message));
    const hasConfirm = view.body.some(
      (node) =>
        typeof node !== "string" &&
        node.tag === "form" &&
        node.children.some(
          (child) =>
            typeof child !== "string" &&
            child.attrs.name === "action" &&
            child.attrs.value === CONFIRM_LOAD_WARNING_ACTION,
        ),
    );
    assert.equal(hasConfirm, confirmation);
  }

  const absent = createWarningReviewPage(
    observation(74.96, { present: false }),
  ).open().view;
  assert.doesNotMatch(renderUpdate(absent).main, /Confirm proposed load/);
  assert.match(
    renderUpdate(absent).main,
    /No confirmation is available while nobody is present/,
  );
});

test("inspection shows counted capacity and estimate labels, then returns with a refreshed proposal and warning", () => {
  const page = createWarningReviewPage(observation(74.96, { estimate: true }));
  const inspected = page.submit(
    formValues(page.open().view, INSPECT_WARNING_CAPACITY_ACTION),
  );
  assert.equal(inspected.page, "capacity");
  assert.match(renderUpdate(inspected.view).main, /Counted items: 1/);
  assert.match(
    renderUpdate(inspected.view).main,
    /Starting context window: 100,000 tokens/,
  );
  assert.match(
    renderUpdate(inspected.view).main,
    /item sizes are estimates; context capacity is an estimate/,
  );

  const changed = observation(24.94, { proposalId: "p2" });
  const returned = page.submit(
    formValues(inspected.view, RETURN_FROM_WARNING_CAPACITY_ACTION),
    changed,
  );
  assert.equal(returned.page, "warning");
  const html = renderUpdate(returned.view).main;
  assert.match(html, /<dd>24\.9<\/dd>/);
  assert.match(html, /Good/);
  assert.match(html, /Alpha/);
  assert.doesNotMatch(html, /Confirm proposed load/);
  assert.equal(
    formValues(returned.view, RETURN_TO_SELECTION_ACTION).proposalId[0],
    "p2",
  );
});

test("returns the existing review outcome to its caller and redisplays an unanswered form", () => {
  const page = createWarningReviewPage(observation(74.96));
  const unanswered = page.submit({});
  assert.equal(unanswered.outcome?.status, "redisplay");
  assert.equal(unanswered.outcome?.reason, "unanswered");

  const confirmValues = formValues(
    unanswered.view,
    CONFIRM_LOAD_WARNING_ACTION,
  );
  const confirmed = page.submit(confirmValues);
  assert.equal(confirmed.outcome?.status, "confirmed");
  assert.equal(confirmed.page, "outcome");
});
