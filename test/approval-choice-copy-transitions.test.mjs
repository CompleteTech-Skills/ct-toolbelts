import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import {
  APPROVAL_SCOPE_CANCEL_ACTION,
  APPROVAL_SCOPE_SUBMIT_ACTION,
  approvalScopeFormView,
  submitApprovalScopeForm,
} from "../packages/picker/src/approval-scope-form.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const SHARED_VISIBLE_NAME = "Shared toolkit";
const BROAD_SCOPES = ["belt", "provider", "organization", "source"];
const ALL_SCOPES = [...BROAD_SCOPES, "skill"];

function collectElements(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collectElements(child, predicate, out);
  return out;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function rootOf(view) {
  return { tag: "root", attrs: {}, children: view.body };
}

function radioInputs(view) {
  return collectElements(
    rootOf(view),
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
}

function describedTextByValue(view) {
  const root = rootOf(view);
  const byId = new Map();
  for (const node of collectElements(
    root,
    (el) => typeof el.attrs.id === "string",
  )) {
    byId.set(node.attrs.id, textOf(node));
  }
  const map = new Map();
  for (const radio of radioInputs(view)) {
    const value = String(radio.attrs.value ?? "");
    const describedBy = String(radio.attrs["aria-describedby"] ?? "");
    map.set(value, byId.get(describedBy) ?? "");
  }
  return map;
}

function hiddenFieldsByAction(view) {
  const result = new Map();
  for (const form of collectElements(
    rootOf(view),
    (node) => node.tag === "form",
  )) {
    const values = {};
    for (const input of collectElements(
      form,
      (node) => node.tag === "input" && node.attrs.type === "hidden",
    )) {
      const name = input.attrs.name;
      if (typeof name !== "string") continue;
      values[name] = [...(values[name] ?? []), String(input.attrs.value ?? "")];
    }
    const action = values.action?.[0];
    if (action) result.set(action, values);
  }
  return result;
}

function targetFor(scope, current = null, overrides = {}) {
  return {
    reviewId: `review-${scope}-1`,
    scope,
    subjectId: `${scope}:shared-toolkit`,
    subjectName: SHARED_VISIBLE_NAME,
    current,
    ...overrides,
  };
}

test("narrowing from never-ask on broad scopes keeps never-ask unselected and explains future downloads", () => {
  for (const scope of BROAD_SCOPES) {
    const target = targetFor(scope, "never-ask");
    const targetSnapshot = structuredClone(target);
    const initialView = approvalScopeFormView(target);

    assert.deepEqual(accessibilityProblems(initialView), []);
    const initialHtml = renderPage(initialView);
    assert.match(initialHtml, /Saved preference: Never ask\./);
    assert.match(initialHtml, /Current choice: Never ask/);
    assert.match(initialHtml, /A failed security scan still pauses the item\./);

    const initialRadios = radioInputs(initialView);
    assert.deepEqual(
      initialRadios.map((radio) => radio.attrs.value),
      ["one-time", "one-time-plus-updates", "never-ask"],
    );
    assert.equal(
      initialRadios.some((radio) => radio.attrs.checked === true),
      false,
      `${scope} must not preselect any option when saved preference is never-ask`,
    );

    const descriptions = describedTextByValue(initialView);
    assert.equal(
      descriptions.get("never-ask"),
      `Tool Belts does not ask again, and it also downloads and loads new items from this ${scope}.`,
    );
    assert.equal(
      descriptions.get("one-time-plus-updates"),
      "Updates to what you approve now load with a warning, and Tool Belts asks before anything new.",
    );
    assert.equal(
      descriptions.get("one-time"),
      `Tool Belts asks again when this ${scope} or anything in it changes.`,
    );

    const hidden = hiddenFieldsByAction(initialView).get(
      APPROVAL_SCOPE_SUBMIT_ACTION,
    );

    // Submitting without choosing must not default to never-ask.
    const missing = submitApprovalScopeForm(hidden, target);
    assert.equal(missing.status, "invalid");
    assert.equal("proposal" in missing, false);
    assert.equal(missing.message, "Choose an approval setting.");
    assert.equal(missing.view.announcement, missing.message);
    assert.deepEqual(accessibilityProblems(missing.view), []);
    assert.equal(
      radioInputs(missing.view).some((radio) => radio.attrs.checked === true),
      false,
    );

    // Narrow to each non-never-ask choice and inspect the rendered proposal state.
    for (const nextSetting of ["one-time-plus-updates", "one-time"]) {
      const payload = { ...hidden, setting: [nextSetting] };
      const payloadSnapshot = structuredClone(payload);
      const result = submitApprovalScopeForm(payload, target);

      assert.equal(result.status, "proposed");
      assert.ok(Object.isFrozen(result.proposal));
      assert.deepEqual(result.proposal, {
        reviewId: target.reviewId,
        scope,
        subjectId: target.subjectId,
        subjectName: SHARED_VISIBLE_NAME,
        previous: "never-ask",
        setting: nextSetting,
      });

      const nextChoice = approvalChoices(scope).find(
        (choice) => choice.setting === nextSetting,
      );
      assert.equal(
        result.message,
        `Proposed ${nextChoice.label} for ${SHARED_VISIBLE_NAME}. No permissions were changed.`,
      );
      assert.equal(result.view.announcement, result.message);
      assert.deepEqual(accessibilityProblems(result.view), []);

      const proposalPage = renderPage(result.view);
      assert.ok(proposalPage.includes(result.message));
      assert.ok(proposalPage.includes(nextChoice.sentence));
      assert.match(proposalPage, /Saved preference: Never ask\./);
      assert.match(proposalPage, /proposed preference only/i);
      assert.match(
        proposalPage,
        /A failed security scan still pauses the item\./,
      );
      assert.equal(
        radioInputs(result.view).some((radio) => radio.attrs.checked === true),
        false,
        `proposal view for ${scope} -> ${nextSetting} must keep never-ask unselected`,
      );

      assert.deepEqual(payload, payloadSnapshot);
      assert.deepEqual(target, targetSnapshot);
    }
  }
});

test("narrowing from one-time-plus-updates to one-time renders clear change copy", () => {
  for (const scope of BROAD_SCOPES) {
    const target = targetFor(scope, "one-time-plus-updates");
    const view = approvalScopeFormView(target);
    assert.deepEqual(accessibilityProblems(view), []);

    const checkedValues = radioInputs(view)
      .filter((radio) => radio.attrs.checked === true)
      .map((radio) => radio.attrs.value);
    assert.deepEqual(checkedValues, ["one-time-plus-updates"]);

    const hidden = hiddenFieldsByAction(view).get(APPROVAL_SCOPE_SUBMIT_ACTION);
    const result = submitApprovalScopeForm(
      { ...hidden, setting: ["one-time"] },
      target,
    );

    assert.equal(result.status, "proposed");
    assert.equal(result.proposal.previous, "one-time-plus-updates");
    assert.equal(result.proposal.setting, "one-time");
    assert.deepEqual(accessibilityProblems(result.view), []);

    const html = renderNodes(result.view.body);
    assert.match(
      html,
      /Proposed One time for Shared toolkit\. No permissions were changed\./,
    );
    assert.ok(
      html.includes(
        `Tool Belts asks again when this ${scope} or anything in it changes.`,
      ),
    );
    assert.match(html, /Saved preference: One time plus updates\./);
  }
});

test("cancellation after never-ask returns no proposal and preserves target copy", () => {
  for (const scope of ALL_SCOPES) {
    const target = targetFor(scope, "never-ask");
    const targetSnapshot = structuredClone(target);
    const view = approvalScopeFormView(target);
    const cancelHidden = hiddenFieldsByAction(view).get(
      APPROVAL_SCOPE_CANCEL_ACTION,
    );

    const cancelled = submitApprovalScopeForm(cancelHidden, target);
    assert.equal(cancelled.status, "cancelled");
    assert.equal("proposal" in cancelled, false);
    assert.equal(
      cancelled.message,
      "Cancelled. No approval preference was changed.",
    );
    assert.equal(cancelled.view.announcement, cancelled.message);
    assert.deepEqual(accessibilityProblems(cancelled.view), []);

    const page = renderPage(cancelled.view);
    assert.ok(page.includes(cancelled.message));
    assert.match(page, /Saved preference: Never ask\./);
    assert.match(page, /Current choice: Never ask/);
    if (scope === "skill") {
      assert.match(page, /unavailable for a single skill/i);
    } else {
      assert.ok(
        page.includes(
          `Tool Belts does not ask again, and it also downloads and loads new items from this ${scope}.`,
        ),
      );
    }
    assert.equal(
      radioInputs(cancelled.view).some((radio) => radio.attrs.checked === true),
      false,
    );
    assert.deepEqual(target, targetSnapshot);
  }
});

test("single skill target offers only two choices and explains unavailable never-ask", () => {
  const freshSkill = targetFor("skill", null);
  const freshView = approvalScopeFormView(freshSkill);
  assert.deepEqual(accessibilityProblems(freshView), []);
  assert.deepEqual(
    radioInputs(freshView).map((radio) => radio.attrs.value),
    ["one-time", "one-time-plus-updates"],
  );
  assert.doesNotMatch(
    renderNodes(freshView.body),
    /downloads and loads new items/i,
  );

  const skillWithNeverAsk = targetFor("skill", "never-ask");
  const view = approvalScopeFormView(skillWithNeverAsk);
  assert.deepEqual(accessibilityProblems(view), []);

  const radios = radioInputs(view);
  assert.deepEqual(
    radios.map((radio) => radio.attrs.value),
    ["one-time", "one-time-plus-updates"],
  );
  assert.equal(
    radios.some((radio) => radio.attrs.checked === true),
    false,
  );

  const html = renderNodes(view.body);
  assert.match(
    html,
    /Saved preference: Never ask\. This choice is unavailable for a single skill; choose an available setting to propose a change\./,
  );
  assert.match(html, /Current choice: Never ask/);
  assert.doesNotMatch(html, /downloads and loads new items/i);

  const descriptions = describedTextByValue(view);
  assert.equal(
    descriptions.get("one-time"),
    "Tool Belts asks again when this skill changes.",
  );
  assert.equal(
    descriptions.get("one-time-plus-updates"),
    "Updates to this skill load with a warning, without asking again.",
  );
  assert.equal(descriptions.has("never-ask"), false);

  const hidden = hiddenFieldsByAction(view).get(APPROVAL_SCOPE_SUBMIT_ACTION);

  // Attempting to submit never-ask for a skill is refused.
  const refused = submitApprovalScopeForm(
    { ...hidden, setting: ["never-ask"] },
    skillWithNeverAsk,
  );
  assert.equal(refused.status, "invalid");
  assert.equal("proposal" in refused, false);
  assert.equal(refused.message, "Never ask is not available for a skill.");
  assert.equal(refused.view.announcement, refused.message);
  assert.deepEqual(accessibilityProblems(refused.view), []);
  assert.deepEqual(
    radioInputs(refused.view).map((radio) => radio.attrs.value),
    ["one-time", "one-time-plus-updates"],
  );

  // Valid skill choices succeed and record previous: "never-ask".
  for (const setting of ["one-time", "one-time-plus-updates"]) {
    const proposed = submitApprovalScopeForm(
      { ...hidden, setting: [setting] },
      skillWithNeverAsk,
    );
    assert.equal(proposed.status, "proposed");
    assert.deepEqual(proposed.proposal, {
      reviewId: skillWithNeverAsk.reviewId,
      scope: "skill",
      subjectId: skillWithNeverAsk.subjectId,
      subjectName: SHARED_VISIBLE_NAME,
      previous: "never-ask",
      setting,
    });
    assert.deepEqual(accessibilityProblems(proposed.view), []);
    assert.doesNotMatch(
      renderNodes(proposed.view.body),
      /downloads and loads new items/i,
    );
  }
});

test("moving across all five scopes with identical visible names prevents proposals from carrying over", () => {
  const sequence = ALL_SCOPES.map((scope, index) =>
    targetFor(scope, "never-ask", {
      reviewId: `shared-review-${index + 1}`,
      subjectId: `${scope}:shared-${index + 1}`,
      subjectName: SHARED_VISIBLE_NAME,
    }),
  );

  const priorSubmissions = [];
  const priorCancels = [];

  for (const target of sequence) {
    const view = approvalScopeFormView(target);
    assert.deepEqual(accessibilityProblems(view), []);

    const forms = hiddenFieldsByAction(view);
    const submitHidden = forms.get(APPROVAL_SCOPE_SUBMIT_ACTION);
    const cancelHidden = forms.get(APPROVAL_SCOPE_CANCEL_ACTION);

    const viewHtml = renderNodes(view.body);
    assert.ok(
      viewHtml.includes(
        `Choose approval for ${target.scope}: ${SHARED_VISIBLE_NAME}`,
      ),
    );
    assert.ok(viewHtml.includes(`Target ID: ${target.subjectId}`));

    // Every prior target's submit and cancel payloads are rejected as stale.
    for (const stalePayload of [...priorSubmissions, ...priorCancels]) {
      const stale = submitApprovalScopeForm(stalePayload, target);
      assert.equal(stale.status, "stale");
      assert.equal("proposal" in stale, false);
      assert.match(stale.message, /out of date/i);
      assert.equal(stale.view.announcement, stale.message);
      assert.deepEqual(accessibilityProblems(stale.view), []);

      const staleHtml = renderNodes(stale.view.body);
      assert.ok(
        staleHtml.includes(
          `Choose approval for ${target.scope}: ${SHARED_VISIBLE_NAME}`,
        ),
      );
      assert.ok(staleHtml.includes(`Target ID: ${target.subjectId}`));
      assert.equal(
        staleHtml.includes(`Target ID: ${stalePayload.subjectId[0]}`),
        false,
        `stale view for ${target.scope} must not leak ${stalePayload.subjectId[0]}`,
      );
    }

    // Active target accepts a valid proposal scoped strictly to itself.
    const nextSetting =
      target.scope === "skill" ? "one-time" : "one-time-plus-updates";
    const activePayload = { ...submitHidden, setting: [nextSetting] };
    const result = submitApprovalScopeForm(activePayload, target);
    assert.equal(result.status, "proposed");
    assert.deepEqual(result.proposal, {
      reviewId: target.reviewId,
      scope: target.scope,
      subjectId: target.subjectId,
      subjectName: SHARED_VISIBLE_NAME,
      previous: target.current,
      setting: nextSetting,
    });
    assert.deepEqual(accessibilityProblems(result.view), []);

    priorSubmissions.push(activePayload);
    priorCancels.push(cancelHidden);
  }
});

test("multiple conflicting settings submitted on a broad scope are refused without changing state", () => {
  const target = targetFor("organization", "never-ask");
  const snapshot = structuredClone(target);
  const hidden = hiddenFieldsByAction(approvalScopeFormView(target)).get(
    APPROVAL_SCOPE_SUBMIT_ACTION,
  );

  const result = submitApprovalScopeForm(
    { ...hidden, setting: ["one-time", "never-ask"] },
    target,
  );
  assert.equal(result.status, "invalid");
  assert.equal("proposal" in result, false);
  assert.equal(result.message, "Choose only one approval setting.");
  assert.equal(result.view.announcement, result.message);
  assert.deepEqual(accessibilityProblems(result.view), []);
  assert.deepEqual(target, snapshot);
});
