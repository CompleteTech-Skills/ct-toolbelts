import test from "node:test";
import assert from "node:assert/strict";
import {
  buildChoiceDownloadVersusUse,
  choiceDownloadVersusUseView,
} from "../packages/picker/src/choice-download-versus-use.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function explanation(scope, downloadSetting, loadSetting) {
  return buildChoiceDownloadVersusUse({
    scope,
    scopeId: `${scope}:subject`,
    subjectName: `Example ${scope}`,
    downloadSetting,
    loadSetting,
  });
}

test("opposite settings predict questions independently for an existing member update", () => {
  const loadUpdates = explanation("belt", "one-time", "one-time-plus-updates")
    .choices[0];
  assert.match(loadUpdates.download.summary, /Asks before downloading/);
  assert.match(loadUpdates.load.summary, /Loads with a warning/);
  assert.equal(loadUpdates.download.operation, "download");
  assert.equal(loadUpdates.load.operation, "load");

  const downloadUpdates = explanation(
    "belt",
    "one-time-plus-updates",
    "one-time",
  ).choices[0];
  assert.match(downloadUpdates.download.summary, /Downloads with a warning/);
  assert.match(downloadUpdates.load.summary, /Asks before loading/);
});

test("one unanswered operation uses the unset one-time default and names its operation", () => {
  const result = explanation("provider", null, "one-time-plus-updates");
  const html = renderNodes([
    choiceDownloadVersusUseView({
      scope: "provider",
      scopeId: "provider:example",
      subjectName: "Example provider",
      downloadSetting: null,
      loadSetting: "one-time-plus-updates",
    }),
  ]);
  assert.equal(result.choices[0].download.wasUnset, true);
  assert.equal(result.choices[0].download.setting, "one-time");
  assert.match(result.choices[0].download.summary, /Asks before downloading/);
  assert.match(result.choices[0].load.summary, /Loads with a warning/);
  assert.match(html, /Unset, so One time is used by default/);
  assert.match(html, /Download and load choices/);
  assert.match(html, /does not approve or start either operation/);
});

test("single skill exposes its two available choices and has no new-member row", () => {
  const result = explanation("skill", "one-time", "one-time-plus-updates");
  assert.deepEqual(
    result.choices.map((entry) => entry.scenario),
    ["existing-member-update"],
  );
  assert.equal(result.includesNewMember, false);
  const html = renderNodes([
    choiceDownloadVersusUseView({
      scope: "skill",
      scopeId: "skill:example",
      subjectName: "Example skill",
      downloadSetting: "one-time",
      loadSetting: "one-time-plus-updates",
    }),
  ]);
  assert.match(html, /One time and One time plus updates/);
  assert.doesNotMatch(html, /Never ask/);
});

test("belt and provider never-ask choices include downloading and loading a new member", () => {
  for (const scope of ["belt", "provider"]) {
    const added = explanation(scope, "never-ask", "never-ask").choices[1];
    assert.equal(added.scenario, "new-member");
    assert.match(added.download.summary, /Downloads without asking again/);
    assert.match(added.load.summary, /Loads without asking again/);
    assert.equal(added.download.decision.outcome, "allowed");
    assert.equal(added.load.decision.outcome, "allowed");
  }
});

test("new member prompts are attributed to each selected operation", () => {
  const added = explanation("belt", "one-time-plus-updates", "one-time")
    .choices[1];
  assert.match(added.download.summary, /Asks before downloading/);
  assert.match(added.load.summary, /Asks before loading/);
  assert.equal(added.download.decision.outcome, "approval-required");
  assert.equal(added.load.decision.outcome, "approval-required");
});
