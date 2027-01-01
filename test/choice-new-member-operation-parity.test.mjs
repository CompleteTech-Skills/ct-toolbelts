import test from "node:test";
import assert from "node:assert/strict";
import {
  approvalChoiceFields,
  approvalChoices,
} from "../packages/picker/src/approval-choices.ts";
import {
  buildChoiceDownloadVersusUse,
  choiceDownloadVersusUseView,
} from "../packages/picker/src/choice-download-versus-use.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const broadScopes = ["belt", "provider", "source", "organization"];
const settings = ["one-time", "one-time-plus-updates", "never-ask"];

function collect(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collect(child, predicate, out);
  return out;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function choicesFor(scope, downloadSetting, loadSetting) {
  return {
    scope,
    scopeId: `${scope}:walkthrough`,
    subjectName: `Example ${scope}`,
    downloadSetting,
    loadSetting,
  };
}

test("broad-scope walkthrough matches actual choices for independent download and load settings", () => {
  for (const scope of broadScopes) {
    const offered = approvalChoices(scope);
    assert.deepEqual(
      offered.map(({ setting }) => setting),
      settings,
      `${scope} offers the settings used by the walkthrough`,
    );

    const controls = approvalChoiceFields(scope, null);
    const radioValues = collect(
      controls,
      (node) => node.tag === "input" && node.attrs.type === "radio",
    ).map((radio) => radio.attrs.value);
    assert.deepEqual(
      radioValues,
      offered.map(({ setting }) => setting),
    );

    for (const downloadSetting of settings) {
      for (const loadSetting of settings) {
        const input = choicesFor(scope, downloadSetting, loadSetting);
        const explanation = buildChoiceDownloadVersusUse(input);
        const update = explanation.choices.find(
          ({ scenario }) => scenario === "existing-member-update",
        );
        const added = explanation.choices.find(
          ({ scenario }) => scenario === "new-member",
        );
        assert.ok(update, `${scope}: update example exists`);
        assert.ok(added, `${scope}: new-member example exists`);
        assert.equal(update.download.setting, downloadSetting);
        assert.equal(update.load.setting, loadSetting);
        assert.equal(added.download.setting, downloadSetting);
        assert.equal(added.load.setting, loadSetting);

        const asksForDownload = downloadSetting !== "never-ask";
        const asksForLoad = loadSetting !== "never-ask";
        assert.equal(
          added.download.summary,
          asksForDownload
            ? "Asks before downloading."
            : "Downloads without asking again.",
          `${scope}/${downloadSetting}/${loadSetting}: new-member download explanation`,
        );
        assert.equal(
          added.load.summary,
          asksForLoad ? "Asks before loading." : "Loads without asking again.",
          `${scope}/${downloadSetting}/${loadSetting}: new-member load explanation`,
        );
        assert.equal(
          added.download.decision.outcome,
          asksForDownload ? "approval-required" : "allowed",
        );
        assert.equal(
          added.load.decision.outcome,
          asksForLoad ? "approval-required" : "allowed",
        );

        const viewText = textOf(choiceDownloadVersusUseView(input));
        assert.match(viewText, /An existing member is updated/);
        assert.ok(viewText.includes(update.download.summary));
        assert.ok(viewText.includes(update.load.summary));
        assert.match(
          viewText,
          new RegExp(`A new member appears in this ${scope}`),
        );
        assert.match(
          viewText,
          new RegExp(
            `Never ask also includes downloading new items from this ${scope}\\.`,
          ),
        );
        assert.match(viewText, new RegExp(added.download.summary));
        assert.match(viewText, new RegExp(added.load.summary));
      }
    }
  }
});

test("single-skill return never renders or selects the unavailable Never ask choice", () => {
  for (const current of [
    null,
    "one-time",
    "one-time-plus-updates",
    "never-ask",
  ]) {
    const fieldset = approvalChoiceFields("skill", current);
    const radios = collect(
      fieldset,
      (node) => node.tag === "input" && node.attrs.type === "radio",
    );
    assert.deepEqual(
      radios.map((radio) => radio.attrs.value),
      ["one-time", "one-time-plus-updates"],
    );
    assert.equal(
      radios.some(
        (radio) =>
          radio.attrs.value === "never-ask" && radio.attrs.checked === true,
      ),
      false,
    );
    const neverAskChoices = collect(
      fieldset,
      (node) => node.tag === "label" && textOf(node) === "Never ask",
    );
    assert.deepEqual(neverAskChoices, []);
  }

  for (const setting of ["one-time", "one-time-plus-updates"]) {
    const viewText = textOf(
      choiceDownloadVersusUseView(choicesFor("skill", setting, setting)),
    );
    assert.match(viewText, /A single skill has no new member/);
    assert.doesNotMatch(viewText, /Never ask/);
    assert.doesNotMatch(viewText, /new member appears/i);
  }
});
