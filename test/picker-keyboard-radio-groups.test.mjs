import test from "node:test";
import assert from "node:assert/strict";
import { createPinManagementScreen } from "../packages/picker/src/pin-management-screen.ts";
import {
  APPROVAL_SCOPE_SUBMIT_ACTION,
  approvalScopeFormView,
  submitApprovalScopeForm,
} from "../packages/picker/src/approval-scope-form.ts";
import { renderPage, renderNodes } from "../packages/picker/src/picker-view.ts";

function decode(text) {
  return text
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'");
}

function parseForms(html) {
  const forms = [];
  const labels = new Map();
  const stack = [];
  let form = null;
  let sequence = 0;
  for (const token of html.matchAll(/<[^>]*>|[^<]+/g)) {
    const raw = token[0];
    if (!raw.startsWith("<")) {
      for (const item of stack) {
        if (item.label) item.label.text += decode(raw);
      }
      continue;
    }
    if (/^<\//.test(raw)) {
      const tag = raw
        .slice(2)
        .match(/^[^\s>]+/)?.[0]
        ?.toLowerCase();
      if (tag === "form") form = null;
      const index = stack.map((item) => item.tag).lastIndexOf(tag);
      if (index >= 0) stack.splice(index);
      continue;
    }
    const tag = raw
      .slice(1)
      .match(/^[^\s/>]+/)?.[0]
      ?.toLowerCase();
    if (!tag) continue;
    const attrs = {};
    const attrText = raw.slice(1 + tag.length, raw.length - 1);
    for (const match of attrText.matchAll(
      /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g,
    )) {
      attrs[match[1].toLowerCase()] = decode(
        match[2] ?? match[3] ?? match[4] ?? "",
      );
    }
    if (tag === "form") {
      form = { id: ++sequence, controls: [] };
      forms.push(form);
    }
    if (tag === "label") {
      const label = { for: attrs.for, text: "" };
      if (label.for) labels.set(label.for, label);
      stack.push({ tag, label });
    } else if (tag === "input" && attrs.type === "radio") {
      assert.ok(form, "radio is owned by a form");
      const control = {
        ...attrs,
        formId: form.id,
        checked: Object.hasOwn(attrs, "checked"),
        disabled: Object.hasOwn(attrs, "disabled"),
      };
      const wrappingLabel = [...stack]
        .reverse()
        .find((item) => item.label)?.label;
      if (wrappingLabel) control.wrappingLabel = wrappingLabel;
      form.controls.push(control);
    } else if (
      !new Set(["input", "meta", "link", "br", "hr", "img"]).has(tag) &&
      !raw.endsWith("/>")
    ) {
      stack.push({ tag });
    }
  }
  for (const owner of forms) {
    for (const control of owner.controls) {
      const explicit = labels.get(control.id);
      if (explicit) control.label = explicit.text.trim();
      else if (control.wrappingLabel)
        control.label = control.wrappingLabel.text.trim();
    }
  }
  return forms;
}

function groups(forms) {
  const result = new Map();
  for (const form of forms) {
    for (const control of form.controls) {
      const key = `${form.id}\0${control.name}`;
      if (!result.has(key)) result.set(key, []);
      result.get(key).push(control);
    }
  }
  return [...result.values()];
}

function keyboardChoice(group, arrowCount = 0) {
  const enabled = group.filter((radio) => !radio.disabled);
  assert.ok(enabled.length > 0, "group has an enabled alternative");
  const checked = enabled.findIndex((radio) => radio.checked);
  const entry = checked < 0 ? 0 : checked;
  const selected =
    enabled[(entry + arrowCount + enabled.length) % enabled.length];
  assert.ok(selected.label, "radio has a visible label");
  return selected;
}

test("radio keyboard groups follow form ownership and match picker readers", async () => {
  const firstTarget = {
    reviewId: "review-a",
    scope: "belt",
    subjectId: "belt-a",
    subjectName: "Belt A",
    current: "one-time",
  };
  const secondTarget = {
    reviewId: "review-b",
    scope: "skill",
    subjectId: "skill-b",
    subjectName: "Skill B",
    current: "one-time-plus-updates",
  };
  const first = renderNodes(approvalScopeFormView(firstTarget).body);
  const second = renderNodes(approvalScopeFormView(secondTarget).body);
  const unselected = first.replace(/ checked(?=[ >])/g, "");
  const pins = createPinManagementScreen(
    {
      async list() {
        return [];
      },
      async pin() {},
      async unpin() {
        return false;
      },
      async forSession() {
        return [];
      },
    },
    { belt: "belt-c", madeIn: "codex", project: null },
  );
  const html = `${renderPage({ title: "Approval forms", body: [], announcement: null }).replace("</main>", `${first}${second}${unselected}</main>`)}${await pins.page()}`;
  const allGroups = groups(parseForms(html));
  const approvalGroups = allGroups.filter(
    (group) => group[0].name === "setting",
  );
  const scopeGroups = allGroups.filter((group) => group[0].name === "scope");
  assert.equal(
    approvalGroups.length,
    3,
    "same radio name in separate forms remains three groups",
  );
  assert.equal(scopeGroups.length, 1);

  const beltChoice = keyboardChoice(approvalGroups[0], 1);
  assert.equal(beltChoice.value, "one-time-plus-updates");
  assert.equal(beltChoice.label, "One time plus updates");
  const beltSubmission = submitApprovalScopeForm(
    {
      action: [APPROVAL_SCOPE_SUBMIT_ACTION],
      reviewId: [firstTarget.reviewId],
      scope: [firstTarget.scope],
      subjectId: [firstTarget.subjectId],
      setting: [beltChoice.value],
    },
    firstTarget,
  );
  assert.equal(beltSubmission.status, "proposed");
  assert.equal(beltSubmission.proposal.setting, beltChoice.value);

  const skillGroup = approvalGroups[1];
  assert.equal(
    skillGroup.some((radio) => radio.value === "never-ask"),
    false,
    "unavailable skill option is absent",
  );
  const skillChoice = keyboardChoice(skillGroup, 1);
  assert.equal(skillChoice.value, "one-time");
  const skillSubmission = submitApprovalScopeForm(
    {
      action: [APPROVAL_SCOPE_SUBMIT_ACTION],
      reviewId: [secondTarget.reviewId],
      scope: [secondTarget.scope],
      subjectId: [secondTarget.subjectId],
      setting: [skillChoice.value],
    },
    secondTarget,
  );
  assert.equal(skillSubmission.status, "proposed");
  assert.equal(skillSubmission.proposal.setting, skillChoice.value);

  const emptyGroup = approvalGroups[2];
  assert.equal(
    emptyGroup.some((radio) => radio.checked),
    false,
    "one group starts without a selection",
  );
  assert.equal(
    keyboardChoice(emptyGroup).value,
    "one-time",
    "Tab enters at the first enabled alternative",
  );

  const pinGroup = scopeGroups[0];
  assert.equal(
    pinGroup.find((radio) => radio.value === "project").disabled,
    true,
  );
  const pinChoice = keyboardChoice(pinGroup, 1);
  assert.equal(pinChoice.value, "every-session");
  assert.equal(pinChoice.label, "Every session");
  const saved = [];
  const pinScreen = createPinManagementScreen(
    {
      async list() {
        return saved.slice();
      },
      async pin(value) {
        saved.push({
          belt: value.belt,
          agent: value.madeIn,
          project: value.project,
        });
      },
      async unpin() {
        return false;
      },
      async forSession() {
        return [];
      },
    },
    { belt: "belt-c", madeIn: "codex", project: null },
  );
  const update = await pinScreen.actions["pin-save"]({
    scope: [pinChoice.value],
  });
  assert.equal(update.main.includes("Pin saved."), true);
  assert.deepEqual(saved, [{ belt: "belt-c", agent: "codex", project: null }]);
});
