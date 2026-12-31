import assert from "node:assert/strict";
import test from "node:test";
import {
  accessibilityProblems,
  meetsContrast,
} from "../packages/picker/src/accessibility.ts";
import {
  PICKER_ANNOUNCEMENT_ID,
  PICKER_COLOURS,
  PICKER_MAIN_ID,
  PICKER_SCRIPT,
  PICKER_STYLE,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recheckRecipientChoice } from "../packages/picker/src/recipient-recheck.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";

const COMMIT_ALPHA = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_BETA = "fedcba9876543210fedcba9876543210fedcba98";
const FP_SEARCH =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_SUMMARIZE =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";

function freezeBelt(belt) {
  return Object.freeze({
    ...belt,
    items: Object.freeze(
      belt.items.map((item) =>
        item.kind === "tool"
          ? Object.freeze({
              ...item,
              tools: Object.freeze(
                item.tools.map((tool) => Object.freeze({ ...tool })),
              ),
            })
          : Object.freeze({
              ...item,
              ...(item.found_on
                ? { found_on: Object.freeze([...item.found_on]) }
                : {}),
            }),
      ),
    ),
  });
}

function makeSyntheticBelt() {
  return freezeBelt({
    name: "synthetic-review-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "alpha-skill",
        repo: "github.com/example-org/alpha-skills",
        path: "skills/alpha",
        commit: COMMIT_ALPHA,
      },
      {
        kind: "skill",
        name: "beta-skill",
        repo: "github.com/example-org/beta-skills",
        path: "skills/beta",
        commit: COMMIT_BETA,
      },
      {
        kind: "tool",
        server: "local-helper",
        tools: [
          { name: "search_notes", fingerprint: FP_SEARCH },
          { name: "summarize_notes", fingerprint: FP_SUMMARIZE },
        ],
      },
    ],
  });
}

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("").trim();
}

function accessibleName(node) {
  const ariaLabel =
    typeof node.attrs["aria-label"] === "string"
      ? node.attrs["aria-label"].trim()
      : "";
  return ariaLabel !== "" ? ariaLabel : textOf(node);
}

function formValues(form) {
  const values = {};
  const controls = findElements(form.children, (node) =>
    ["input", "select"].includes(node.tag.toLowerCase()),
  );
  for (const control of controls) {
    const name = control.attrs.name;
    if (typeof name !== "string" || name === "") continue;
    const value =
      typeof control.attrs.value === "string" ? control.attrs.value : "";
    values[name] = [...(values[name] ?? []), value];
  }
  return values;
}

function choiceValues(view) {
  return findElements(
    view.body,
    (node) => node.tag.toLowerCase() === "form",
  ).flatMap((form) => formValues(form).choice ?? []);
}

function findFormByChoice(view, choice) {
  return findElements(
    view.body,
    (node) => node.tag.toLowerCase() === "form",
  ).find((form) => (formValues(form).choice ?? [])[0] === choice);
}

function assertAccessibleChoiceView(view, step, expectedChoices) {
  assert.deepEqual(
    accessibilityProblems(view),
    [],
    `${step}: expected no accessibility problems`,
  );

  // Check every actionable control has a non-empty, distinct accessible name.
  const actionControls = findElements(view.body, (node) =>
    ["button", "a"].includes(node.tag.toLowerCase()),
  );
  const names = actionControls.map((control) => accessibleName(control));
  for (const name of names) {
    assert.ok(name !== "", `${step}: actionable control needs a name`);
  }
  assert.equal(
    new Set(names).size,
    names.length,
    `${step}: actionable choices must have distinct accessible names`,
  );

  const forms = findElements(
    view.body,
    (node) => node.tag.toLowerCase() === "form",
  );
  assert.deepEqual(
    choiceValues(view),
    expectedChoices,
    `${step}: offered choice values must match expected choices`,
  );
  const expectedKeyboardChoices = [];
  for (const form of forms) {
    const submits = findElements(
      form.children,
      (node) =>
        node.tag.toLowerCase() === "button" &&
        (node.attrs.type === undefined || node.attrs.type === "submit"),
    );
    assert.equal(
      submits.length,
      1,
      `${step}: each choice form needs one native keyboard-submittable button`,
    );
    assert.equal(
      Object.hasOwn(submits[0].attrs, "disabled"),
      false,
      `${step}: submit button must be enabled`,
    );
    assert.equal(
      submits[0].attrs.tabindex,
      undefined,
      `${step}: submit button must stay in natural tab order`,
    );
    expectedKeyboardChoices.push(accessibleName(submits[0]));
  }
  assert.deepEqual(
    checkKeyboardReadingOrder(view)
      .keyboardOrder.filter((control) => control.tag === "button")
      .map((control) => control.label),
    expectedKeyboardChoices,
    `${step}: enabled choice buttons must appear in keyboard focus order`,
  );

  // Check focusable heading and landmark structure in rendered HTML.
  const update = renderUpdate(view);
  assert.equal(update.title, view.title);
  assert.equal(update.announcement, view.announcement);
  assert.ok(
    typeof update.announcement === "string" &&
      update.announcement.trim() !== "",
    `${step}: expected a non-empty live-region announcement`,
  );
  assert.doesNotMatch(
    update.main,
    /\sstyle=/i,
    `${step}: rendered markup must not rely on inline styles`,
  );

  const page = renderPage(view);
  assert.match(
    page,
    /<h1 tabindex="-1">Check item availability<\/h1>/,
    `${step}: page heading must accept programmatic focus`,
  );
  assert.match(
    page,
    new RegExp(`<main id="${PICKER_MAIN_ID}">`),
    `${step}: page must include the main landmark`,
  );
  assert.match(
    page,
    new RegExp(
      `<div id="${PICKER_ANNOUNCEMENT_ID}" aria-live="polite" aria-atomic="true">`,
    ),
    `${step}: page must expose a polite atomic live region`,
  );
  assert.match(
    page,
    /<link rel="stylesheet" href="\/picker\.css">/,
    `${step}: page must link the shared stylesheet`,
  );
  assert.match(
    page,
    /<script src="\/picker\.js" defer><\/script>/,
    `${step}: page must load the picker script`,
  );

  return { update, page, names };
}

test("initial review, refreshed explanation, empty remainder, and cancellation stay accessible offline", () => {
  const belt = makeSyntheticBelt();
  const snapshot = JSON.stringify(belt);

  // Step 1: Initial review with one unavailable skill and two remaining items.
  const initialReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("/alpha-skills") ? "readable" : "no-access",
    serverPresent: () => true,
  });
  const initialView = recipientChoiceView(initialReview);
  const initial = assertAccessibleChoiceView(initialView, "initial review", [
    "load-rest",
    "cancel",
  ]);
  assert.deepEqual(initial.names, ["Load remaining items", "Cancel import"]);
  assert.match(initial.update.main, /synthetic-review-belt \(1\.0\.0\)/);
  assert.match(initial.update.main, /Unavailable items \([^)]*\)/);
  assert.match(initial.update.main, /Items that remain \([^)]*\)/);
  assert.match(initial.update.main, /alpha-skill/);
  assert.match(initial.update.main, /beta-skill/);
  assert.match(initial.update.main, /search_notes/);
  assert.equal(initialReview.availability.unavailable.length, 1);
  assert.equal(initialReview.availability.available.length, 2);
  assert.match(initial.update.main, /Repository not accessible/);
  assert.match(initial.update.announcement, /synthetic-review-belt/);

  // Step 2: Availability changes during review (alpha becomes unknown, local server disappears, beta becomes readable).
  const continueForm = findFormByChoice(initialView, "load-rest");
  assert.ok(continueForm, "initial review must include load-rest form");
  const refreshed = recheckRecipientChoice(
    formValues(continueForm),
    initialReview,
    belt,
    {
      repoAccess: (repo) =>
        repo.endsWith("/beta-skills") ? "readable" : "unknown",
      serverPresent: () => false,
    },
  );
  assert.equal(refreshed.status, "refreshed");
  assert.equal(refreshed.reason, "availability-changed");
  assert.deepEqual(refreshed.items, []);
  assert.equal(refreshed.review.availability.unavailable.length, 2);
  assert.equal(refreshed.review.availability.available.length, 1);
  assert.notEqual(refreshed.review.reviewId, initialReview.reviewId);
  assert.equal(JSON.stringify(belt), snapshot);

  const refreshedRendered = assertAccessibleChoiceView(
    refreshed.view,
    "refreshed explanation",
    ["load-rest", "cancel"],
  );
  assert.deepEqual(refreshedRendered.names, [
    "Load remaining items",
    "Cancel import",
  ]);
  assert.match(
    refreshedRendered.update.main,
    /Item availability changed since these choices were shown\. Review the updated items, affected tools, and reasons, then choose again\./,
  );
  assert.match(
    refreshedRendered.update.main,
    /Repository access could not be checked/,
  );
  assert.match(
    refreshedRendered.update.main,
    /Local server not present and has no address/,
  );
  assert.match(refreshedRendered.update.main, /search_notes/);
  assert.match(refreshedRendered.update.main, /summarize_notes/);
  assert.match(refreshedRendered.update.announcement, /synthetic-review-belt/);

  // Submitting the stale initial form is refused with an accessible text explanation.
  const stale = recheckRecipientChoice(
    formValues(continueForm),
    refreshed.review,
    belt,
    {
      repoAccess: () => {
        throw new Error("stale review must not recheck inventory");
      },
      serverPresent: () => {
        throw new Error("stale review must not recheck inventory");
      },
    },
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);
  const staleRendered = assertAccessibleChoiceView(
    stale.view,
    "stale review refusal",
    ["load-rest", "cancel"],
  );
  assert.match(
    staleRendered.update.main,
    /This choice does not match the current availability review\./,
  );

  // Step 3: Remaining item disappears, leaving an empty remainder with no continue action.
  const refreshedContinueForm = findFormByChoice(refreshed.view, "load-rest");
  assert.ok(
    refreshedContinueForm,
    "refreshed review must include load-rest form",
  );
  const empty = recheckRecipientChoice(
    formValues(refreshedContinueForm),
    refreshed.review,
    belt,
    {
      repoAccess: () => "no-access",
      serverPresent: () => false,
    },
  );
  assert.equal(empty.status, "refreshed");
  assert.equal(empty.reason, "availability-changed");
  assert.deepEqual(empty.items, []);
  assert.deepEqual(empty.review.availability.available, []);
  assert.equal(empty.review.availability.unavailable.length, 3);
  assert.deepEqual(empty.review.availability.choices, ["cancel"]);

  const emptyRendered = assertAccessibleChoiceView(
    empty.view,
    "empty remainder",
    ["cancel"],
  );
  assert.deepEqual(emptyRendered.names, ["Cancel import"]);
  assert.doesNotMatch(emptyRendered.update.main, /Load all items/);
  assert.doesNotMatch(emptyRendered.update.main, /Load remaining items/);
  assert.doesNotMatch(emptyRendered.update.main, /value="load-all"/);
  assert.doesNotMatch(emptyRendered.update.main, /value="load-rest"/);
  assert.match(emptyRendered.update.main, /Items that remain \(0\)/);
  assert.match(
    emptyRendered.update.main,
    /No items can be loaded from this belt\./,
  );
  assert.match(
    emptyRendered.update.main,
    /No items can currently be loaded; review the updated list and cancel\./,
  );
  assert.match(
    emptyRendered.update.announcement,
    /No items are available for synthetic-review-belt/,
  );

  // Forcing an obsolete continue choice against the empty remainder is refused.
  const refusedContinue = recheckRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [empty.review.reviewId],
      choice: ["load-rest"],
    },
    empty.review,
    belt,
    {
      repoAccess: () => {
        throw new Error("invalid choice must not recheck inventory");
      },
      serverPresent: () => {
        throw new Error("invalid choice must not recheck inventory");
      },
    },
  );
  assert.equal(refusedContinue.status, "needs-choice");
  assert.equal(refusedContinue.reason, "invalid-choice");
  assert.deepEqual(refusedContinue.items, []);
  const refusedRendered = assertAccessibleChoiceView(
    refusedContinue.view,
    "refused obsolete continue",
    ["cancel"],
  );
  assert.doesNotMatch(refusedRendered.update.main, /value="load-rest"/);
  assert.match(
    refusedRendered.update.main,
    /That choice is not available for the current review\./,
  );

  // Step 4: Cancel from the empty-remainder view without rechecking inventory.
  const cancelForm = findFormByChoice(empty.view, "cancel");
  assert.ok(cancelForm, "empty remainder must keep a cancel form");
  const cancelled = recheckRecipientChoice(
    formValues(cancelForm),
    empty.review,
    belt,
    {
      repoAccess: () => {
        throw new Error("cancel must not recheck inventory");
      },
      serverPresent: () => {
        throw new Error("cancel must not recheck inventory");
      },
    },
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  assert.equal(cancelled.message, "Import cancelled. No items were loaded.");

  const cancelledRendered = assertAccessibleChoiceView(
    cancelled.view,
    "cancellation",
    ["cancel"],
  );
  assert.match(
    cancelledRendered.update.main,
    /Import cancelled\. No items were loaded\./,
  );
  assert.equal(JSON.stringify(belt), snapshot);
});

test("all-available review downgrading to partial review keeps accessible choices and text reasons", () => {
  const belt = makeSyntheticBelt();
  const allAvailable = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });
  const initialView = recipientChoiceView(allAvailable);
  const initialRendered = assertAccessibleChoiceView(
    initialView,
    "all-available initial review",
    ["load-all", "cancel"],
  );
  assert.deepEqual(initialRendered.names, ["Load all items", "Cancel import"]);
  assert.equal(allAvailable.availability.available.length, 3);
  assert.match(
    initialRendered.update.announcement,
    /All .* available .*synthetic-review-belt/,
  );

  const loadAllForm = findFormByChoice(initialView, "load-all");
  assert.ok(loadAllForm, "all-available view must offer load-all");
  const downgraded = recheckRecipientChoice(
    formValues(loadAllForm),
    allAvailable,
    belt,
    {
      repoAccess: () => "readable",
      serverPresent: () => false,
    },
  );
  assert.equal(downgraded.status, "refreshed");
  assert.equal(downgraded.reason, "availability-changed");
  assert.deepEqual(downgraded.items, []);

  const downgradedRendered = assertAccessibleChoiceView(
    downgraded.view,
    "downgraded partial review",
    ["load-rest", "cancel"],
  );
  assert.deepEqual(downgradedRendered.names, [
    "Load remaining items",
    "Cancel import",
  ]);
  assert.doesNotMatch(downgradedRendered.update.main, /value="load-all"/);
  assert.match(
    downgradedRendered.update.main,
    /Local server not present and has no address/,
  );
  assert.match(downgradedRendered.update.main, /search_notes/);
  assert.match(downgradedRendered.update.main, /summarize_notes/);
});

test("shared picker colours, focus return script, and focus outline support accessible review", () => {
  for (const colour of PICKER_COLOURS) {
    assert.equal(
      meetsContrast(colour.foreground, colour.background, colour.use),
      true,
      `${colour.name} should meet WCAG 2.2 AA contrast`,
    );
  }
  assert.match(PICKER_STYLE, /:focus-visible\s*\{[^}]*outline:/);
  assert.match(
    PICKER_SCRIPT,
    /const nextFocus = focusedId \? document\.getElementById\(focusedId\) : null;/,
  );
  assert.match(PICKER_SCRIPT, /\(nextFocus \|\| heading\)\?\.focus\(\);/);
});
