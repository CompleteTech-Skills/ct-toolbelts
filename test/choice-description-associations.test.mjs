import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  approvalChoiceFields,
  approvalChoices,
  readApprovalChoice,
} from "../packages/picker/src/approval-choices.ts";
import {
  APPROVAL_SCOPE_CANCEL_ACTION,
  APPROVAL_SCOPE_SUBMIT_ACTION,
  approvalScopeFormView,
  submitApprovalScopeForm,
} from "../packages/picker/src/approval-scope-form.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

const allScopes = ["skill", "belt", "provider", "source", "organization"];
const broadScopes = ["belt", "provider", "source", "organization"];

const positionOrColourPattern =
  /\b(first|second|third|fourth|top|bottom|above|below|left|right|last|red|green|blue|yellow|orange|amber|purple|grey|gray|colou?r)\b/i;

function collectElements(node, predicate = () => true, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collectElements(child, predicate, out);
  return out;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("").trim();
}

function rootOf(view) {
  return { tag: "root", attrs: {}, children: view.body };
}

function formsByAction(view) {
  const map = new Map();
  for (const form of collectElements(rootOf(view), (n) => n.tag === "form")) {
    const hidden = {};
    for (const input of collectElements(
      form,
      (n) => n.tag === "input" && n.attrs.type === "hidden",
    )) {
      const name = input.attrs.name;
      if (typeof name !== "string") continue;
      hidden[name] = [...(hidden[name] ?? []), String(input.attrs.value ?? "")];
    }
    const action = hidden.action?.[0];
    if (action) map.set(action, { form, hidden });
  }
  return map;
}

function targetFor(scope, overrides = {}) {
  return {
    reviewId: `review-${scope}-1`,
    scope,
    subjectId: `${scope}:fixture-item`,
    subjectName: `Fixture ${scope}`,
    current: null,
    ...overrides,
  };
}

function decodeHtmlEntities(value) {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function parseStartTags(html) {
  const tags = [];
  const tagPattern = /<([a-z][a-z0-9]*)((?:\s+[^<>]*)?)>/gi;
  let match;
  while ((match = tagPattern.exec(html)) !== null) {
    const tag = match[1].toLowerCase();
    const rawAttrs = match[2] ?? "";
    const attrs = {};
    const attrPattern =
      /([a-z][a-z0-9:_-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gi;
    let attrMatch;
    while ((attrMatch = attrPattern.exec(rawAttrs)) !== null) {
      const name = attrMatch[1].toLowerCase();
      const rawValue = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4];
      attrs[name] =
        rawValue === undefined ? true : decodeHtmlEntities(rawValue);
    }
    tags.push({
      tag,
      attrs,
      start: match.index,
      end: tagPattern.lastIndex,
    });
  }
  return tags;
}

function resolveHtmlRadioAssociations(html) {
  const tags = parseStartTags(html);
  const byId = new Map();
  for (const tag of tags) {
    if (typeof tag.attrs.id === "string") {
      assert.equal(
        byId.has(tag.attrs.id),
        false,
        `duplicate HTML id "${tag.attrs.id}"`,
      );
      byId.set(tag.attrs.id, tag);
    }
  }

  function innerTextOf(openTag) {
    const closePattern = new RegExp(`</${openTag.tag}>`, "gi");
    closePattern.lastIndex = openTag.end;
    const closeMatch = closePattern.exec(html);
    assert.ok(closeMatch, `missing closing </${openTag.tag}>`);
    return decodeHtmlEntities(
      html.slice(openTag.end, closeMatch.index).replace(/<[^>]*>/g, ""),
    ).trim();
  }

  const labelByFor = new Map();
  for (const tag of tags) {
    if (tag.tag === "label" && typeof tag.attrs.for === "string") {
      assert.equal(
        labelByFor.has(tag.attrs.for),
        false,
        `duplicate label[for="${tag.attrs.for}"]`,
      );
      labelByFor.set(tag.attrs.for, innerTextOf(tag));
    }
  }

  const records = [];
  for (const tag of tags) {
    if (tag.tag !== "input" || tag.attrs.type !== "radio") continue;
    const id = tag.attrs.id;
    assert.equal(typeof id, "string", "radio must have string id");
    assert.ok(id.length > 0, "radio id must not be empty");
    assert.equal(labelByFor.has(id), true, `missing label for radio "${id}"`);

    const describedBy = tag.attrs["aria-describedby"];
    assert.equal(
      typeof describedBy,
      "string",
      `radio "${id}" must have aria-describedby`,
    );
    const refIds = describedBy.trim().split(/\s+/).filter(Boolean);
    assert.ok(refIds.length > 0, `radio "${id}" has empty aria-describedby`);

    const descriptions = refIds.map((refId) => {
      const target = byId.get(refId);
      assert.ok(target, `missing description target "${refId}" for "${id}"`);
      return innerTextOf(target);
    });

    records.push({
      id,
      value: tag.attrs.value,
      name: tag.attrs.name,
      checked: tag.attrs.checked === true,
      required: tag.attrs.required === true,
      label: labelByFor.get(id),
      refIds,
      description: descriptions.join(" "),
      hasStyle: Object.hasOwn(tag.attrs, "style"),
      hasClass: Object.hasOwn(tag.attrs, "class"),
    });
  }

  return { tags, byId, records };
}

function assertViewAssociations(view, scope) {
  assert.deepEqual(accessibilityProblems(view), []);

  const root = rootOf(view);
  const allElements = collectElements(root);
  const elementsById = new Map();
  for (const node of allElements) {
    const id = node.attrs.id;
    if (typeof id === "string") {
      assert.equal(elementsById.has(id), false, `duplicate AST id "${id}"`);
      elementsById.set(id, node);
    }
  }

  // Every reference attribute anywhere in the view resolves to an existing id.
  for (const node of allElements) {
    for (const attr of ["for", "aria-describedby", "aria-labelledby"]) {
      const raw = node.attrs[attr];
      if (typeof raw !== "string") continue;
      const targets =
        attr === "for" ? [raw] : raw.trim().split(/\s+/).filter(Boolean);
      assert.ok(targets.length > 0, `${attr} must not be blank`);
      for (const ref of targets) {
        assert.equal(
          elementsById.has(ref),
          true,
          `unresolved ${attr}="${ref}" on <${node.tag}>`,
        );
      }
    }
  }

  const expectedChoices = approvalChoices(scope);
  const radios = collectElements(
    root,
    (n) => n.tag === "input" && n.attrs.type === "radio",
  );
  assert.equal(radios.length, expectedChoices.length);

  const astRecords = [];
  for (const radio of radios) {
    const id = radio.attrs.id;
    assert.equal(typeof id, "string");
    const matchingLabels = collectElements(
      root,
      (n) => n.tag === "label" && n.attrs.for === id,
    );
    assert.equal(matchingLabels.length, 1);
    const labelText = textOf(matchingLabels[0]);
    assert.ok(labelText.length > 0);

    const refIds = String(radio.attrs["aria-describedby"])
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    assert.ok(refIds.length > 0);
    const descriptionText = refIds
      .map((refId) => textOf(elementsById.get(refId)))
      .join(" ");
    assert.ok(descriptionText.length > 0);

    astRecords.push({
      id,
      value: radio.attrs.value,
      label: labelText,
      refIds,
      description: descriptionText,
      checked: radio.attrs.checked === true,
    });
  }

  // Serialized HTML (both full page and update fragment) keeps identical associations.
  const pageHtml = renderPage(view);
  const update = renderUpdate(view);
  const pageParsed = resolveHtmlRadioAssociations(pageHtml);
  const updateParsed = resolveHtmlRadioAssociations(update.main);

  assert.equal(pageParsed.records.length, expectedChoices.length);
  assert.equal(updateParsed.records.length, expectedChoices.length);

  const byValue = new Map(expectedChoices.map((c) => [c.setting, c]));
  for (const record of astRecords) {
    const expected = byValue.get(record.value);
    assert.ok(expected, `unexpected radio value "${record.value}"`);
    assert.equal(record.label, expected.label);
    assert.equal(record.description, expected.sentence);

    const pageMatch = pageParsed.records.find((r) => r.id === record.id);
    const updateMatch = updateParsed.records.find((r) => r.id === record.id);
    assert.ok(pageMatch);
    assert.ok(updateMatch);
    assert.equal(pageMatch.label, record.label);
    assert.equal(pageMatch.description, record.description);
    assert.deepEqual(pageMatch.refIds, record.refIds);
    assert.equal(pageMatch.checked, record.checked);
    assert.equal(pageMatch.hasStyle, false);
    assert.equal(pageMatch.hasClass, false);
    assert.equal(updateMatch.label, record.label);
    assert.equal(updateMatch.description, record.description);
    assert.deepEqual(updateMatch.refIds, record.refIds);
  }

  // Each option is uniquely identifiable without position or colour.
  const labelSet = new Set(astRecords.map((r) => r.label));
  const descSet = new Set(astRecords.map((r) => r.description));
  assert.equal(labelSet.size, astRecords.length);
  assert.equal(descSet.size, astRecords.length);
  for (const record of astRecords) {
    assert.doesNotMatch(record.label, positionOrColourPattern);
    assert.doesNotMatch(record.description, positionOrColourPattern);
  }

  return {
    records: astRecords,
    ids: new Set(elementsById.keys()),
  };
}

function assertSpokenTextSemantics(records, scope) {
  const byValue = new Map(records.map((r) => [r.value, r]));
  const oneTime = byValue.get("one-time");
  const plusUpdates = byValue.get("one-time-plus-updates");
  const neverAsk = byValue.get("never-ask");

  assert.ok(oneTime);
  assert.ok(plusUpdates);

  assert.match(`${oneTime.label}. ${oneTime.description}`, /asks again/i);
  assert.doesNotMatch(oneTime.description, /downloads/i);

  if (scope === "skill") {
    assert.equal(neverAsk, undefined);
    assert.match(plusUpdates.description, /updates to this skill/i);
    assert.match(plusUpdates.description, /without asking again/i);
    assert.doesNotMatch(plusUpdates.description, /downloads/i);
  } else {
    assert.ok(neverAsk);
    assert.match(plusUpdates.description, /updates to what you approve now/i);
    assert.match(plusUpdates.description, /asks before anything new/i);
    assert.doesNotMatch(plusUpdates.description, /downloads/i);

    assert.match(neverAsk.description, /does not ask again/i);
    assert.match(neverAsk.description, /downloads and loads new items/i);
    assert.match(neverAsk.description, new RegExp(`\\b${scope}\\b`, "i"));
  }
}

test("resolves every radio label and description by identifier across all supported scopes", () => {
  for (const scope of allScopes) {
    const view = approvalScopeFormView(targetFor(scope));
    const { records } = assertViewAssociations(view, scope);
    assertSpokenTextSemantics(records, scope);

    // Direct helper matches the composed form output.
    const fieldset = approvalChoiceFields(scope, null);
    const direct = resolveHtmlRadioAssociations(renderNodes([fieldset]));
    assert.equal(direct.records.length, records.length);
    for (const record of records) {
      const match = direct.records.find((r) => r.id === record.id);
      assert.ok(match);
      assert.equal(match.label, record.label);
      assert.equal(match.description, record.description);
      assert.deepEqual(match.refIds, record.refIds);
    }
  }
});

test("never preselects a prior never-ask value on initial render or after rebuild", () => {
  for (const scope of broadScopes) {
    const target = targetFor(scope, { current: "never-ask" });
    const initialView = approvalScopeFormView(target);
    const initial = assertViewAssociations(initialView, scope);
    assert.equal(
      initial.records.filter((r) => r.checked).length,
      0,
      `prior never-ask must not be preselected for ${scope}`,
    );
    assert.match(renderNodes(initialView.body), /Current choice: Never ask/);

    const { hidden } = formsByAction(initialView).get(
      APPROVAL_SCOPE_SUBMIT_ACTION,
    );
    const invalidResult = submitApprovalScopeForm(hidden, target);
    assert.equal(invalidResult.status, "invalid");
    assert.equal("proposal" in invalidResult, false);
    const rebuilt = assertViewAssociations(invalidResult.view, scope);
    assert.equal(rebuilt.records.filter((r) => r.checked).length, 0);
    assert.equal(
      rebuilt.records.find((r) => r.value === "never-ask").checked,
      false,
    );

    const cancelHidden = formsByAction(initialView).get(
      APPROVAL_SCOPE_CANCEL_ACTION,
    ).hidden;
    const cancelled = submitApprovalScopeForm(cancelHidden, target);
    assert.equal(cancelled.status, "cancelled");
    assert.equal("proposal" in cancelled, false);
    const afterCancel = assertViewAssociations(cancelled.view, scope);
    assert.equal(afterCancel.records.filter((r) => r.checked).length, 0);
  }

  // Non-never-ask current values still never select never-ask.
  for (const scope of allScopes) {
    for (const current of [null, "one-time", "one-time-plus-updates"]) {
      const view = approvalScopeFormView(targetFor(scope, { current }));
      const { records } = assertViewAssociations(view, scope);
      const neverAsk = records.find((r) => r.value === "never-ask");
      if (neverAsk) {
        assert.equal(neverAsk.checked, false);
      }
      const expectedChecked = current === null ? "one-time" : current;
      const checked = records.filter((r) => r.checked);
      assert.equal(checked.length, 1);
      assert.equal(checked[0].value, expectedChecked);
    }
  }
});

test("rebuilds cleanly after validation errors and switching to individual skill scope leaves no removed references", () => {
  for (const broadScope of broadScopes) {
    const broadTarget = targetFor(broadScope, {
      reviewId: `review-${broadScope}-switch`,
      current: "never-ask",
    });
    const broadView = approvalScopeFormView(broadTarget);
    const broadCheck = assertViewAssociations(broadView, broadScope);
    const broadNeverAsk = broadCheck.records.find(
      (r) => r.value === "never-ask",
    );
    assert.ok(broadNeverAsk);
    const broadHidden = formsByAction(broadView).get(
      APPROVAL_SCOPE_SUBMIT_ACTION,
    ).hidden;

    // 1) Validation errors on the broad scope rebuild intact associations.
    for (const badPayload of [
      broadHidden,
      { ...broadHidden, setting: ["one-time", "never-ask"] },
      { ...broadHidden, setting: ["always-allow"] },
      { ...broadHidden, action: ["other-action"], setting: ["one-time"] },
    ]) {
      const snapshot = structuredClone(badPayload);
      const invalid = submitApprovalScopeForm(badPayload, broadTarget);
      assert.equal(invalid.status, "invalid");
      assert.equal("proposal" in invalid, false);
      assert.equal(invalid.view.announcement, invalid.message);
      const rebuilt = assertViewAssociations(invalid.view, broadScope);
      assertSpokenTextSemantics(rebuilt.records, broadScope);
      assert.equal(rebuilt.records.filter((r) => r.checked).length, 0);
      assert.deepEqual(badPayload, snapshot);
    }

    // 2) Switch review to an individual skill scope.
    const skillTarget = targetFor("skill", {
      reviewId: `review-skill-from-${broadScope}`,
      subjectId: `skill:from-${broadScope}`,
      subjectName: `Skill from ${broadScope}`,
      current: "never-ask",
    });
    const skillView = approvalScopeFormView(skillTarget);
    const skillCheck = assertViewAssociations(skillView, "skill");
    assertSpokenTextSemantics(skillCheck.records, "skill");
    assert.equal(skillCheck.records.filter((r) => r.checked).length, 0);

    // No id, label target, or description target from the removed broad choice survives.
    for (const removedId of [broadNeverAsk.id, ...broadNeverAsk.refIds]) {
      assert.equal(skillCheck.ids.has(removedId), false);
    }
    for (const broadRecord of broadCheck.records) {
      assert.equal(skillCheck.ids.has(broadRecord.id), false);
      for (const refId of broadRecord.refIds) {
        assert.equal(skillCheck.ids.has(refId), false);
      }
    }

    // 3) Stale submission carrying the broad scope's never-ask is rejected cleanly.
    const stalePayload = { ...broadHidden, setting: ["never-ask"] };
    const staleResult = submitApprovalScopeForm(stalePayload, skillTarget);
    assert.equal(staleResult.status, "stale");
    assert.equal("proposal" in staleResult, false);
    const staleCheck = assertViewAssociations(staleResult.view, "skill");
    assert.equal(staleCheck.ids.has(broadNeverAsk.id), false);
    for (const refId of broadNeverAsk.refIds) {
      assert.equal(staleCheck.ids.has(refId), false);
    }

    // 4) Directly submitting never-ask on the skill target is refused with intact associations.
    const skillHidden = formsByAction(skillView).get(
      APPROVAL_SCOPE_SUBMIT_ACTION,
    ).hidden;
    const refusedNeverAsk = submitApprovalScopeForm(
      { ...skillHidden, setting: ["never-ask"] },
      skillTarget,
    );
    assert.equal(refusedNeverAsk.status, "invalid");
    assert.equal("proposal" in refusedNeverAsk, false);
    assert.match(refusedNeverAsk.message, /never ask is not available/i);
    const afterRefusal = assertViewAssociations(refusedNeverAsk.view, "skill");
    assertSpokenTextSemantics(afterRefusal.records, "skill");
    assert.equal(
      afterRefusal.records.find((r) => r.value === "never-ask"),
      undefined,
    );
    for (const removedId of [broadNeverAsk.id, ...broadNeverAsk.refIds]) {
      assert.equal(afterRefusal.ids.has(removedId), false);
    }
  }
});

test("stops at form parsing and returns frozen proposals without mutating inputs", () => {
  for (const scope of allScopes) {
    const target = Object.freeze(targetFor(scope));
    const view = approvalScopeFormView(target);
    const { hidden } = formsByAction(view).get(APPROVAL_SCOPE_SUBMIT_ACTION);

    for (const choice of approvalChoices(scope)) {
      const payload = Object.freeze({ ...hidden, setting: [choice.setting] });
      const parsed = readApprovalChoice(payload, scope);
      assert.deepEqual(parsed, { ok: true, setting: choice.setting });

      const result = submitApprovalScopeForm(payload, target);
      assert.equal(result.status, "proposed");
      assert.ok(Object.isFrozen(result.proposal));
      assert.deepEqual(result.proposal, {
        reviewId: target.reviewId,
        scope: target.scope,
        subjectId: target.subjectId,
        subjectName: target.subjectName,
        previous: target.current,
        setting: choice.setting,
      });
      assert.match(result.message, /no permissions were changed/i);
      assertViewAssociations(result.view, scope);
    }
  }
});
