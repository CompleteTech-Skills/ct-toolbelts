import assert from "node:assert/strict";
import test from "node:test";
import {
  checkBeltNotice,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  accessibilityProblems,
  meetsContrast,
} from "../packages/picker/src/accessibility.ts";
import { readLoadRequest } from "../packages/picker/src/belt-view.ts";
import {
  PICKER_COLOURS,
  PICKER_STYLE,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import {
  readWithdrawalReviewAction,
  withdrawalReviewScreen,
} from "../packages/picker/src/withdrawal-review-screen.ts";

const NOW = new Date("2026-12-30T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function makeNoticeList(notices, generatedAt = "2026-12-29T09:00:00.000Z") {
  return readBeltNotices({
    format_version: 1,
    generated_at: generatedAt,
    notices,
  });
}

function makeNotice(overrides = {}) {
  return {
    belt: "starter",
    version: "1.2.0",
    state: "withdrawn",
    reason: "Synthetic withdrawal reason for accessibility checks.",
    at: "2026-12-28T08:00:00.000Z",
    ...overrides,
  };
}

function makeCheck(
  notices,
  checkedAt = "2026-12-29T10:00:00.000Z",
  version = "1.2.0",
) {
  return checkBeltNotice({
    belt: "starter",
    version,
    saved: notices === null ? null : { list: notices, checkedAt },
    now: NOW,
    maxAgeMs: 3 * DAY,
  });
}

function makeInput(noticeCheck, warning, overrides = {}) {
  return {
    belt: {
      requestId: "req-withdrawal-1",
      name: "Starter belt",
      description: "Synthetic belt details for review.",
      warning,
      items: [
        {
          id: "skill-1",
          kind: "skill",
          name: "Writer",
          provider: "Example",
          trust: "community",
          tokens: 600,
        },
      ],
    },
    beltName: "starter",
    version: "1.2.0",
    noticeCheck,
    ...overrides,
  };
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

function formValues(form, { includeCheckboxValues = [] } = {}) {
  const values = {};
  const controls = findElements(form.children, (node) =>
    ["input", "select"].includes(node.tag.toLowerCase()),
  );
  for (const control of controls) {
    const name = control.attrs.name;
    if (typeof name !== "string" || name === "") continue;
    const type =
      typeof control.attrs.type === "string"
        ? control.attrs.type.toLowerCase()
        : "text";
    const value =
      typeof control.attrs.value === "string" ? control.attrs.value : "";
    if (type === "checkbox" || type === "radio") {
      if (
        control.attrs.checked === true ||
        includeCheckboxValues.includes(value)
      ) {
        values[name] = [...(values[name] ?? []), value];
      }
      continue;
    }
    values[name] = [...(values[name] ?? []), value];
  }
  return values;
}

function findFormByButtonText(view, label) {
  const forms = findElements(
    view.body,
    (node) => node.tag.toLowerCase() === "form",
  );
  return forms.find(
    (form) =>
      findElements(
        form.children,
        (node) => node.tag.toLowerCase() === "button" && textOf(node) === label,
      ).length > 0,
  );
}

function assertAccessibleRender(view, step, { expectSubmit = true } = {}) {
  assert.deepEqual(
    accessibilityProblems(view),
    [],
    `${step}: expected no accessibility problems`,
  );

  // Check every actionable control has an accessible name and keyboard submit path.
  const actionControls = findElements(view.body, (node) =>
    ["button", "a"].includes(node.tag.toLowerCase()),
  );
  for (const control of actionControls) {
    const visible = textOf(control);
    const ariaLabel =
      typeof control.attrs["aria-label"] === "string"
        ? control.attrs["aria-label"].trim()
        : "";
    assert.ok(
      visible !== "" || ariaLabel !== "",
      `${step}: ${control.tag} must have an accessible name`,
    );
  }

  const forms = findElements(
    view.body,
    (node) => node.tag.toLowerCase() === "form",
  );
  if (expectSubmit) {
    assert.ok(forms.length > 0, `${step}: expected at least one form`);
    for (const form of forms) {
      const submits = findElements(
        form.children,
        (node) =>
          node.tag.toLowerCase() === "button" &&
          (node.attrs.type === undefined || node.attrs.type === "submit"),
      );
      assert.ok(
        submits.length > 0,
        `${step}: every form needs a native keyboard-submittable button`,
      );
    }
  }

  const update = renderUpdate(view);
  assert.equal(update.title, view.title);
  assert.equal(typeof update.main, "string");
  assert.equal(update.announcement, view.announcement);
  assert.doesNotMatch(
    update.main,
    /\sstyle=/i,
    `${step}: view must not use inline styles`,
  );

  const page = renderPage(view);
  assert.match(page, /<h1 tabindex="-1">/);
  assert.match(page, /<main id="main">/);
  assert.match(
    page,
    /<div id="announcement" aria-live="polite" aria-atomic="true">/,
  );
  assert.match(page, /<link rel="stylesheet" href="\/picker\.css">/);
  assert.match(page, /<script src="\/picker\.js" defer><\/script>/);

  return { update, page };
}

test("withdrawn notice navigates by keyboard to ordinary belt review and back through cancellation", () => {
  const goodScore = calculateLoadScore({
    items: [{ kind: "skill", tokens: 600, loaded: true }],
    totalContext: 10000,
  });
  const goodWarning = describeScore(goodScore, {
    estimate: false,
    personPresent: true,
  });
  const noticeCheck = makeCheck(makeNoticeList([makeNotice()]));
  const input = makeInput(noticeCheck, goodWarning);

  // Step 1: Withdrawn notice review gate.
  const gate = withdrawalReviewScreen(input);
  assert.equal(gate.stage, "notice-review");
  const { update: gateUpdate, page: gatePage } = assertAccessibleRender(
    gate.view,
    "notice-review",
  );
  assert.match(gateUpdate.main, /starter \(1\.2\.0\) is withdrawn/);
  assert.match(
    gateUpdate.main,
    /Reason: Synthetic withdrawal reason for accessibility checks\./,
  );
  assert.match(gateUpdate.main, /Notice issued: 2026-12-28T08:00:00\.000Z/);
  assert.match(gateUpdate.main, /Last checked: 2026-12-29T10:00:00\.000Z/);
  assert.match(
    gateUpdate.main,
    /A person must review this warning before the belt form is available\./,
  );
  assert.doesNotMatch(gateUpdate.main, /name="action" value="load-items"/);
  assert.match(
    gateUpdate.announcement ?? "",
    /starter is withdrawn\. Synthetic withdrawal reason for accessibility checks\. A person must review this warning\./,
  );
  assert.ok(gatePage.includes("Review notice and continue"));
  assert.ok(gatePage.includes("Cancel"));

  // Step 2: Keyboard submission of "Review notice and continue".
  const reviewForm = findFormByButtonText(
    gate.view,
    "Review notice and continue",
  );
  assert.ok(reviewForm, "review form should be present");
  const beltScreen = readWithdrawalReviewAction(formValues(reviewForm), input);
  assert.equal(beltScreen.stage, "belt");
  const { update: beltUpdate, page: beltPage } = assertAccessibleRender(
    beltScreen.view,
    "belt review",
  );
  assert.match(
    beltUpdate.main,
    /Synthetic withdrawal reason for accessibility checks\./,
  );
  assert.match(beltUpdate.main, /Last checked: 2026-12-29T10:00:00\.000Z/);
  assert.match(
    beltUpdate.main,
    /Reviewing this notice does not approve loading\. The belt&#39;s ordinary load checks still apply\./,
  );
  assert.match(
    beltUpdate.announcement ?? "",
    /Synthetic withdrawal reason for accessibility checks\./,
  );
  assert.match(beltUpdate.announcement ?? "", /\bGood\b/);
  assert.doesNotMatch(beltUpdate.main, /name="confirmed"/);
  assert.ok(beltPage.includes('name="action" value="load-items"'));

  // Step 3: Back through cancellation from the notice gate.
  const cancelForm = findFormByButtonText(gate.view, "Cancel");
  assert.ok(cancelForm, "cancel form should be present");
  const cancelled = readWithdrawalReviewAction(formValues(cancelForm), input);
  assert.equal(cancelled.stage, "cancelled");
  const { update: cancelUpdate, page: cancelPage } = assertAccessibleRender(
    cancelled.view,
    "cancelled",
    { expectSubmit: false },
  );
  assert.match(cancelUpdate.main, /Cancelled\. The belt was not loaded\./);
  assert.equal(
    cancelUpdate.announcement,
    "Belt review cancelled. The belt was not loaded.",
  );
  assert.doesNotMatch(cancelUpdate.main, /name="action" value="load-items"/);
  assert.ok(cancelPage.includes("Belt review cancelled"));
});

test("strong score warning remains available alongside the withdrawn notice on the following screen", () => {
  const strongScore = calculateLoadScore({
    items: [{ kind: "skill", tokens: 3600, loaded: true }],
    totalContext: 10000,
  });
  assert.equal(strongScore.level, "strong-warning");

  const noticeCheck = makeCheck(makeNoticeList([makeNotice()]));

  // Case A: person present -> click confirmation required.
  const clickWarning = describeScore(strongScore, {
    estimate: false,
    personPresent: true,
  });
  const clickInput = makeInput(noticeCheck, clickWarning);
  const clickGate = withdrawalReviewScreen(clickInput);
  const reviewForm = findFormByButtonText(
    clickGate.view,
    "Review notice and continue",
  );
  assert.ok(reviewForm, "review form should be present");
  const clickBelt = readWithdrawalReviewAction(
    formValues(reviewForm),
    clickInput,
  );
  assert.equal(clickBelt.stage, "belt");
  const { update: clickUpdate } = assertAccessibleRender(
    clickBelt.view,
    "belt review strong warning (click)",
  );

  // Notice and strong score warning are both present in text and announcement.
  assert.match(
    clickUpdate.main,
    /Synthetic withdrawal reason for accessibility checks\./,
  );
  assert.match(clickUpdate.main, /Last checked: 2026-12-29T10:00:00\.000Z/);
  assert.match(
    clickUpdate.main,
    /Reviewing this notice does not approve loading/,
  );
  assert.ok(clickUpdate.main.includes(clickWarning.symbol));
  assert.ok(clickUpdate.main.includes(clickWarning.label));
  assert.ok(clickUpdate.main.includes(clickWarning.score));
  assert.ok(
    clickWarning.message !== null &&
      clickUpdate.main.includes(clickWarning.message),
  );
  assert.doesNotMatch(
    clickUpdate.main,
    /#[0-9a-f]{6}\b|\b(?:red|green|yellow|amber)\b/i,
  );

  const clickAnnouncement = clickUpdate.announcement ?? "";
  assert.ok(
    clickAnnouncement.includes(
      "Synthetic withdrawal reason for accessibility checks.",
    ),
  );
  assert.ok(clickAnnouncement.includes(clickWarning.label));
  assert.ok(clickAnnouncement.includes(clickWarning.score));
  assert.ok(
    clickWarning.message !== null &&
      clickAnnouncement.includes(clickWarning.message),
  );

  // Unconfirmed load is refused; confirmed load is allowed.
  const beltForm = findFormByButtonText(clickBelt.view, "Load");
  assert.ok(beltForm, "belt load form should be present");
  assert.equal(
    readLoadRequest(formValues(beltForm), clickInput.belt).ok,
    false,
  );
  assert.equal(
    readLoadRequest(
      formValues(beltForm, { includeCheckboxValues: ["yes"] }),
      clickInput.belt,
    ).ok,
    true,
  );

  // Case B: no person present -> waiting for a person, no load button.
  const waitingWarning = describeScore(strongScore, {
    estimate: false,
    personPresent: false,
  });
  const waitingInput = makeInput(noticeCheck, waitingWarning);
  const waitingGate = withdrawalReviewScreen(waitingInput);
  const waitingReviewForm = findFormByButtonText(
    waitingGate.view,
    "Review notice and continue",
  );
  assert.ok(waitingReviewForm, "waiting review form should be present");
  const waitingBelt = readWithdrawalReviewAction(
    formValues(waitingReviewForm),
    waitingInput,
  );
  assert.equal(waitingBelt.stage, "belt");
  const { update: waitingUpdate } = assertAccessibleRender(
    waitingBelt.view,
    "belt review strong warning (waiting)",
  );
  assert.match(waitingUpdate.main, /Waiting for a person/);
  assert.doesNotMatch(waitingUpdate.main, /name="action" value="load-items"/);
  assert.ok(
    waitingWarning.message !== null &&
      waitingUpdate.main.includes(waitingWarning.message),
  );
  assert.ok(
    waitingWarning.message !== null &&
      (waitingUpdate.announcement ?? "").includes(waitingWarning.message),
  );
  assert.equal(
    readLoadRequest(
      {
        request: [waitingInput.belt.requestId],
        item: ["skill-1"],
        confirmed: ["yes"],
      },
      waitingInput.belt,
    ).ok,
    false,
  );
});

test("stale and missing offline checks preserve dates, status text and accessibility", () => {
  const warning = describeScore(
    calculateLoadScore({
      items: [{ kind: "skill", tokens: 600, loaded: true }],
      totalContext: 10000,
    }),
    { estimate: false, personPresent: true },
  );

  const staleCheck = makeCheck(
    makeNoticeList([makeNotice()]),
    "2026-12-20T10:00:00.000Z",
  );
  assert.equal(staleCheck.stale, true);
  const staleInput = makeInput(staleCheck, warning);
  const staleGate = withdrawalReviewScreen(staleInput);
  const { update: staleGateUpdate } = assertAccessibleRender(
    staleGate.view,
    "stale notice gate",
  );
  assert.match(
    staleGateUpdate.main,
    /Notice issued: 2026-12-28T08:00:00\.000Z/,
  );
  assert.match(
    staleGateUpdate.main,
    /Last checked: 2026-12-20T10:00:00\.000Z \(saved result is stale\)/,
  );

  const staleReviewForm = findFormByButtonText(
    staleGate.view,
    "Review notice and continue",
  );
  assert.ok(staleReviewForm);
  const staleBelt = readWithdrawalReviewAction(
    formValues(staleReviewForm),
    staleInput,
  );
  const { update: staleBeltUpdate } = assertAccessibleRender(
    staleBelt.view,
    "stale notice belt",
  );
  assert.match(staleBeltUpdate.main, /The saved list is out of date\./);
  assert.match(staleBeltUpdate.main, /Last checked: 2026-12-20T10:00:00\.000Z/);
  assert.match(
    staleBeltUpdate.announcement ?? "",
    /The saved list is out of date\./,
  );

  const missingCheck = makeCheck(null);
  assert.equal(missingCheck.status, "unknown");
  const missingResult = withdrawalReviewScreen(
    makeInput(missingCheck, warning),
  );
  assert.equal(missingResult.stage, "belt");
  const { update: missingUpdate } = assertAccessibleRender(
    missingResult.view,
    "missing notice check",
  );
  assert.match(missingUpdate.main, /No saved check is available\./);
  assert.match(
    missingUpdate.main,
    /The public belt notice list was never checked\./,
  );
});

test("refused or invalid review actions keep the notice gate closed and accessible", () => {
  const warning = describeScore(
    calculateLoadScore({
      items: [{ kind: "skill", tokens: 600, loaded: true }],
      totalContext: 10000,
    }),
    { estimate: false, personPresent: true },
  );
  const input = makeInput(makeCheck(makeNoticeList([makeNotice()])), warning);

  const invalidActions = [
    {},
    { action: ["load-items"], request: ["req-withdrawal-1"] },
    { action: ["review-notice"], request: ["wrong-request"] },
    {
      action: ["review-notice", "cancel-notice"],
      request: ["req-withdrawal-1"],
    },
    { action: ["cancel-notice"], request: ["req-withdrawal-1", "other"] },
  ];

  for (const values of invalidActions) {
    const result = readWithdrawalReviewAction(values, input);
    assert.equal(result.stage, "notice-review");
    const { update } = assertAccessibleRender(
      result.view,
      "refused review action",
    );
    assert.doesNotMatch(update.main, /name="action" value="load-items"/);
    assert.match(
      update.announcement ?? "",
      /A person must review this warning\./,
    );
  }
});

test("picker contrast tokens and focus style remain accessible", () => {
  for (const colour of PICKER_COLOURS) {
    assert.equal(
      meetsContrast(colour.foreground, colour.background, colour.use),
      true,
      `colour token ${colour.name} must meet WCAG 2.2 AA contrast`,
    );
  }
  assert.match(PICKER_STYLE, /:focus-visible\s*\{[^}]*outline\s*:/s);
  assert.doesNotMatch(PICKER_STYLE, /outline\s*:\s*none\b/i);
});
