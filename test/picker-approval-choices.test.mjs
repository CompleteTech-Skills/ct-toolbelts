import test from "node:test";
import assert from "node:assert/strict";
import {
  approvalChoiceFields,
  approvalChoices,
  readApprovalChoice,
} from "../packages/picker/src/approval-choices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const allScopes = ["skill", "belt", "provider", "source", "organization"];
const scopeScopes = ["belt", "provider", "source", "organization"];

function collectElements(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collectElements(child, predicate, out);
  return out;
}

test("approvalChoices returns the exact choices, labels, and sentences per scope", () => {
  assert.deepEqual(approvalChoices("skill"), [
    {
      setting: "one-time",
      label: "One time",
      sentence: "Tool Belts asks again when this skill changes.",
    },
    {
      setting: "one-time-plus-updates",
      label: "One time plus updates",
      sentence:
        "Updates to this skill load with a warning, without asking again.",
    },
  ]);

  for (const scope of scopeScopes) {
    assert.deepEqual(approvalChoices(scope), [
      {
        setting: "one-time",
        label: "One time",
        sentence: `Tool Belts asks again when this ${scope} or anything in it changes.`,
      },
      {
        setting: "one-time-plus-updates",
        label: "One time plus updates",
        sentence:
          "Updates to what you approve now load with a warning, and Tool Belts asks before anything new.",
      },
      {
        setting: "never-ask",
        label: "Never ask",
        sentence: `Tool Belts does not ask again, and it also downloads and loads new items from this ${scope}.`,
      },
    ]);
  }
});

test("approvalChoices throws TypeError for unknown scopes", () => {
  for (const bad of ["", "workspace", "all", "__proto__", "SKILL", null]) {
    assert.throws(() => approvalChoices(bad), TypeError);
    assert.throws(() => approvalChoiceFields(bad, null), TypeError);
    assert.throws(
      () => readApprovalChoice({ setting: ["one-time"] }, bad),
      TypeError,
    );
  }
});

test("never-ask sentence plainly mentions downloading new items", () => {
  for (const scope of scopeScopes) {
    const neverAsk = approvalChoices(scope).at(-1);
    assert.equal(neverAsk.setting, "never-ask");
    assert.match(neverAsk.sentence, /downloads and loads new items/i);
  }
});

test("approvalChoiceFields renders accessible fieldset, labels, aria-describedby, and scan note", () => {
  for (const scope of allScopes) {
    const field = approvalChoiceFields(scope, null);
    assert.equal(field.tag, "fieldset");
    const legends = collectElements(field, (n) => n.tag === "legend");
    assert.equal(legends.length, 1);

    const radios = collectElements(
      field,
      (n) => n.tag === "input" && n.attrs.type === "radio",
    );
    const choices = approvalChoices(scope);
    assert.equal(radios.length, choices.length);

    for (let i = 0; i < choices.length; i += 1) {
      const radio = radios[i];
      const choice = choices[i];
      assert.equal(radio.attrs.name, "setting");
      assert.equal(radio.attrs.value, choice.setting);
      assert.equal(radio.attrs.required, true);
      assert.ok(radio.attrs.id);
      assert.ok(radio.attrs["aria-describedby"]);

      const labels = collectElements(
        field,
        (n) => n.tag === "label" && n.attrs.for === radio.attrs.id,
      );
      assert.equal(labels.length, 1);
      assert.equal(labels[0].children.join(""), choice.label);

      const described = collectElements(
        field,
        (n) => n.attrs.id === radio.attrs["aria-describedby"],
      );
      assert.equal(described.length, 1);
      assert.equal(described[0].children.join(""), choice.sentence);
    }

    const html = renderNodes([field]);
    assert.match(html, /A failed security scan still pauses the item\./);
    assert.ok(
      html.lastIndexOf("A failed security scan still pauses the item.") >
        html.lastIndexOf('type="radio"'),
    );
  }
});

test("never-ask is never preselected for any scope or current value", () => {
  for (const scope of allScopes) {
    for (const current of [
      null,
      "one-time",
      "one-time-plus-updates",
      "never-ask",
    ]) {
      const field = approvalChoiceFields(scope, current);
      const radios = collectElements(
        field,
        (n) => n.tag === "input" && n.attrs.type === "radio",
      );
      const checked = radios.filter((r) => r.attrs.checked === true);
      const html = renderNodes([field]);

      if (current === "never-ask") {
        assert.equal(checked.length, 0);
        assert.match(html, /Current choice: Never ask/);
      } else if (current === null) {
        assert.equal(checked.length, 1);
        assert.equal(checked[0].attrs.value, "one-time");
        assert.doesNotMatch(html, /Current choice: Never ask/);
      } else {
        assert.equal(checked.length, 1);
        assert.equal(checked[0].attrs.value, current);
        assert.doesNotMatch(html, /Current choice: Never ask/);
      }

      const neverRadio = radios.find((r) => r.attrs.value === "never-ask");
      if (neverRadio) {
        assert.equal(neverRadio.attrs.checked, undefined);
      }
    }
  }
});

test("readApprovalChoice accepts only a single offered choice for the scope", () => {
  assert.deepEqual(readApprovalChoice({ setting: ["one-time"] }, "skill"), {
    ok: true,
    setting: "one-time",
  });
  assert.deepEqual(
    readApprovalChoice({ setting: ["one-time-plus-updates"] }, "skill"),
    { ok: true, setting: "one-time-plus-updates" },
  );

  for (const scope of scopeScopes) {
    for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
      assert.deepEqual(readApprovalChoice({ setting: [setting] }, scope), {
        ok: true,
        setting,
      });
    }
  }
});

test("readApprovalChoice refuses never-ask for skill and missing, repeated, or unknown values", () => {
  const skillNever = readApprovalChoice({ setting: ["never-ask"] }, "skill");
  assert.equal(skillNever.ok, false);
  assert.match(skillNever.message, /never ask/i);

  for (const scope of allScopes) {
    const emptyCases = [
      {},
      { setting: [] },
      { setting: ["one-time", "one-time"] },
      { setting: ["one-time", "one-time-plus-updates"] },
      { setting: ["unknown"] },
      { setting: [""] },
      { setting: [" one-time "] },
      { other: ["one-time"] },
    ];
    for (const values of emptyCases) {
      const snapshot = structuredClone(values);
      const result = readApprovalChoice(values, scope);
      assert.equal(result.ok, false);
      assert.equal(typeof result.message, "string");
      assert.ok(result.message.length > 0);
      assert.deepEqual(values, snapshot);
    }
  }
});
