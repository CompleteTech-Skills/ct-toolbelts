import assert from "node:assert/strict";
import test from "node:test";
import {
  APPROVAL_TRANSITION_SETTINGS,
  compareApprovalVersionTransitions,
} from "../packages/core/src/approval-version-transition-grid.ts";
import {
  approvalChoiceFields,
  approvalChoices,
  readApprovalChoice,
} from "../packages/picker/src/approval-choices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const BELT_SCOPE_ID = "belt:mixed-copy-grid";
const SHARED_REPO = "github.com/example-org/sample-skills";
const UPDATED_SKILL_PATH = "skills/site-check";
const UPDATED_SKILL_ID = `${SHARED_REPO}/${UPDATED_SKILL_PATH}`;

const EXISTING_SERVER = "server-alpha";
const NEW_SERVER = "server-beta";
const SHARED_TOOL_NAME = "inspect_links";
const EXISTING_TOOL_ID = `${EXISTING_SERVER}/${SHARED_TOOL_NAME}`;
const NEW_TOOL_ID = `${NEW_SERVER}/${SHARED_TOOL_NAME}`;

const COMMIT_OLD = "a1".repeat(20);
const COMMIT_NEW = "b2".repeat(20);
const FP_ALPHA_OLD = `sha256:${"1".repeat(64)}`;
const FP_ALPHA_NEW = `sha256:${"2".repeat(64)}`;
const FP_BETA_NEW = `sha256:${"3".repeat(64)}`;

const OPERATIONS = ["download", "load"];

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
  for (const key of Reflect.ownKeys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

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

function inspectChoiceFieldset(fieldset, scope, current, subjectName) {
  assert.equal(fieldset.tag, "fieldset");

  const legends = collectElements(fieldset, (n) => n.tag === "legend");
  assert.equal(legends.length, 1);
  assert.equal(
    textOf(legends[0]),
    `Approval for this ${scope}: ${subjectName}`,
  );

  const offered = approvalChoices(scope);
  const radios = collectElements(
    fieldset,
    (n) => n.tag === "input" && n.attrs.type === "radio",
  );
  assert.equal(radios.length, offered.length);

  const entries = [];
  for (let index = 0; index < offered.length; index += 1) {
    const radio = radios[index];
    const choice = offered[index];
    assert.equal(radio.attrs.name, "setting");
    assert.equal(radio.attrs.value, choice.setting);
    assert.equal(radio.attrs.required, true);

    const labels = collectElements(
      fieldset,
      (n) => n.tag === "label" && n.attrs.for === radio.attrs.id,
    );
    assert.equal(labels.length, 1);
    const label = textOf(labels[0]);
    assert.equal(label, choice.label);

    const noteId = radio.attrs["aria-describedby"];
    assert.equal(typeof noteId, "string");
    const notes = collectElements(fieldset, (n) => n.attrs.id === noteId);
    assert.equal(notes.length, 1);
    const sentence = textOf(notes[0]);
    assert.equal(sentence, choice.sentence);

    const recovered = readApprovalChoice(
      deepFreeze({ setting: [String(radio.attrs.value)] }),
      scope,
    );
    assert.deepEqual(recovered, { ok: true, setting: choice.setting });

    entries.push({
      setting: recovered.setting,
      label,
      sentence,
      checked: radio.attrs.checked === true,
    });
  }

  const checked = entries.filter((entry) => entry.checked);
  if (current === null) {
    assert.deepEqual(
      checked.map((entry) => entry.setting),
      ["one-time"],
    );
  } else if (current === "never-ask") {
    assert.equal(checked.length, 0);
  } else {
    assert.deepEqual(
      checked.map((entry) => entry.setting),
      [current],
    );
  }

  const html = renderNodes([fieldset]);
  assert.match(html, /A failed security scan still pauses the item\./);
  return { entries, html };
}

function makeEvidence({
  setting,
  scope = "belt",
  scopeId = BELT_SCOPE_ID,
  operations = OPERATIONS,
  itemId,
  approvedVersion,
  observedVersions,
}) {
  return deepFreeze({
    valid: true,
    scope,
    scopeId,
    setting,
    operations: [...operations],
    ...(itemId === undefined ? {} : { itemId }),
    ...(approvedVersion === undefined ? {} : { approvedVersion }),
    ...(observedVersions === undefined
      ? {}
      : { observedVersions: observedVersions.map((entry) => ({ ...entry })) }),
  });
}

function makeMixedBelt({ alphaFingerprint = FP_ALPHA_OLD } = {}) {
  return deepFreeze({
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: SHARED_REPO,
        path: UPDATED_SKILL_PATH,
        commit: COMMIT_NEW,
      },
      {
        kind: "tool",
        server: EXISTING_SERVER,
        package: "npm:@example-org/server-alpha@1.0.0",
        tools: [{ name: SHARED_TOOL_NAME, fingerprint: alphaFingerprint }],
      },
      {
        kind: "tool",
        server: NEW_SERVER,
        package: "npm:@example-org/server-beta@1.0.0",
        tools: [{ name: SHARED_TOOL_NAME, fingerprint: FP_BETA_NEW }],
      },
    ],
  });
}

function makeBeltColumns({
  alphaFingerprint = FP_ALPHA_OLD,
  betaIsNew = true,
  betaScan = "passed",
  betaEvidenceOverride,
} = {}) {
  const columns = {};
  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    const isNeverAsk = setting === "never-ask";
    const observedVersions = [
      { itemId: UPDATED_SKILL_ID, version: COMMIT_OLD },
      { itemId: EXISTING_TOOL_ID, version: FP_ALPHA_OLD },
    ];
    const scopeEvidence = makeEvidence({
      setting,
      ...(isNeverAsk ? { observedVersions } : {}),
    });
    const skillEvidence = isNeverAsk
      ? scopeEvidence
      : makeEvidence({
          setting,
          itemId: UPDATED_SKILL_ID,
          approvedVersion: COMMIT_OLD,
        });
    const alphaEvidence = isNeverAsk
      ? scopeEvidence
      : makeEvidence({
          setting,
          itemId: EXISTING_TOOL_ID,
          approvedVersion: FP_ALPHA_OLD,
        });
    const betaEvidence = betaEvidenceOverride
      ? betaEvidenceOverride(setting, scopeEvidence)
      : isNeverAsk
        ? scopeEvidence
        : undefined;

    columns[setting] = {
      evidence: scopeEvidence,
      skillFacts: [
        {
          repo: SHARED_REPO,
          path: UPDATED_SKILL_PATH,
          commit: COMMIT_NEW,
          isNewItem: false,
          scan: "passed",
          evidence: skillEvidence,
        },
      ],
      toolFacts: [
        {
          server: EXISTING_SERVER,
          name: SHARED_TOOL_NAME,
          fingerprint: alphaFingerprint,
          isNewItem: false,
          scan: "passed",
          evidence: alphaEvidence,
        },
        {
          server: NEW_SERVER,
          name: SHARED_TOOL_NAME,
          fingerprint: FP_BETA_NEW,
          isNewItem: betaIsNew,
          scan: betaScan,
          ...(betaEvidence === undefined ? {} : { evidence: betaEvidence }),
        },
      ],
    };
  }
  return deepFreeze(columns);
}

function rowByItemId(grid, itemId) {
  const row = grid.rows.find((entry) => entry.itemId === itemId);
  assert.ok(row, `Missing row for ${itemId}`);
  return row;
}

test("belt choice copy matches mixed transition grid when a skill updates and a new tool is added simultaneously", () => {
  const fieldset = approvalChoiceFields("belt", null, {
    idPrefix: "mixed-belt",
    subjectName: "Mixed sample belt",
  });
  const inspected = inspectChoiceFieldset(
    fieldset,
    "belt",
    null,
    "Mixed sample belt",
  );
  assert.deepEqual(
    inspected.entries.map((entry) => entry.setting),
    ["one-time", "one-time-plus-updates", "never-ask"],
  );

  // Even when never-ask is the saved state, it is never preselected.
  const savedNeverAsk = approvalChoiceFields("belt", "never-ask", {
    idPrefix: "mixed-belt-saved",
    subjectName: "Mixed sample belt",
  });
  const savedInspected = inspectChoiceFieldset(
    savedNeverAsk,
    "belt",
    "never-ask",
    "Mixed sample belt",
  );
  assert.match(savedInspected.html, /Current choice: Never ask/);

  const belt = makeMixedBelt();
  const columns = makeBeltColumns();
  const copyBySetting = new Map(
    inspected.entries.map((entry) => [entry.setting, entry]),
  );

  for (const operation of OPERATIONS) {
    const grid = compareApprovalVersionTransitions(
      deepFreeze({
        belt,
        operation,
        scope: "belt",
        scopeId: BELT_SCOPE_ID,
        columns,
      }),
    );

    assert.equal(grid.summary.totalRows, 3);
    assert.equal(grid.summary.differingRows, 2);
    assert.equal(grid.summary.anyHumanApprovalRequired, true);
    assert.deepEqual(grid.missingSettings, []);

    const skillRow = rowByItemId(grid, UPDATED_SKILL_ID);
    const existingToolRow = rowByItemId(grid, EXISTING_TOOL_ID);
    const newToolRow = rowByItemId(grid, NEW_TOOL_ID);

    // One time: asks again when the belt or anything in it changes.
    const oneTime = copyBySetting.get("one-time");
    assert.match(
      oneTime.sentence,
      /asks again when this belt or anything in it changes\./i,
    );
    assert.equal(skillRow.outcomes["one-time"], "approval-required");
    assert.equal(skillRow.requiresHumanApproval["one-time"], true);
    assert.equal(newToolRow.outcomes["one-time"], "approval-required");
    assert.equal(newToolRow.requiresHumanApproval["one-time"], true);
    assert.equal(existingToolRow.outcomes["one-time"], "allowed");

    // One time plus updates: updates warn, anything new asks again.
    const plusUpdates = copyBySetting.get("one-time-plus-updates");
    assert.match(
      plusUpdates.sentence,
      /updates to what you approve now load with a warning, and tool belts asks before anything new\./i,
    );
    assert.equal(skillRow.outcomes["one-time-plus-updates"], "soft-warning");
    assert.equal(
      skillRow.requiresHumanApproval["one-time-plus-updates"],
      false,
    );
    assert.equal(
      newToolRow.outcomes["one-time-plus-updates"],
      "approval-required",
    );
    assert.equal(
      newToolRow.requiresHumanApproval["one-time-plus-updates"],
      true,
    );
    assert.equal(existingToolRow.outcomes["one-time-plus-updates"], "allowed");

    // Never ask: does not ask again and plainly includes downloading and loading new items.
    const neverAsk = copyBySetting.get("never-ask");
    assert.match(
      neverAsk.sentence,
      /does not ask again, and it also downloads and loads new items from this belt\./i,
    );
    assert.equal(neverAsk.checked, false);
    assert.equal(skillRow.outcomes["never-ask"], "soft-warning");
    assert.equal(skillRow.requiresHumanApproval["never-ask"], false);
    assert.equal(newToolRow.outcomes["never-ask"], "allowed");
    assert.equal(newToolRow.requiresHumanApproval["never-ask"], false);
    assert.equal(existingToolRow.outcomes["never-ask"], "allowed");
  }
});

test("later updates stay distinct from new downloads even when the tool name already exists on a different server", () => {
  const belt = makeMixedBelt({ alphaFingerprint: FP_ALPHA_NEW });
  const columns = makeBeltColumns({ alphaFingerprint: FP_ALPHA_NEW });

  for (const operation of OPERATIONS) {
    const grid = compareApprovalVersionTransitions(
      deepFreeze({
        belt,
        operation,
        scope: "belt",
        scopeId: BELT_SCOPE_ID,
        columns,
      }),
    );

    const skillRow = rowByItemId(grid, UPDATED_SKILL_ID);
    const updatedAlphaRow = rowByItemId(grid, EXISTING_TOOL_ID);
    const newBetaRow = rowByItemId(grid, NEW_TOOL_ID);

    assert.equal(updatedAlphaRow.name, newBetaRow.name);
    assert.notEqual(updatedAlphaRow.server, newBetaRow.server);

    // Later updates on already-approved items warn under one-time-plus-updates.
    assert.equal(skillRow.outcomes["one-time-plus-updates"], "soft-warning");
    assert.equal(
      updatedAlphaRow.outcomes["one-time-plus-updates"],
      "soft-warning",
    );
    assert.equal(
      updatedAlphaRow.requiresHumanApproval["one-time-plus-updates"],
      false,
    );

    // New tool sharing the same name on a different server still asks before download and load.
    assert.equal(
      newBetaRow.outcomes["one-time-plus-updates"],
      "approval-required",
    );
    assert.equal(
      newBetaRow.requiresHumanApproval["one-time-plus-updates"],
      true,
    );

    // Never ask covers both later updates and the new tool on the other server.
    assert.equal(updatedAlphaRow.outcomes["never-ask"], "soft-warning");
    assert.equal(newBetaRow.outcomes["never-ask"], "allowed");
  }

  // Evidence for server-alpha cannot authorize server-beta even if beta is marked non-new.
  const wrongServerColumns = makeBeltColumns({
    alphaFingerprint: FP_ALPHA_NEW,
    betaIsNew: false,
    betaEvidenceOverride: (setting, scopeEvidence) =>
      setting === "never-ask"
        ? scopeEvidence
        : makeEvidence({
            setting,
            itemId: EXISTING_TOOL_ID,
            approvedVersion: FP_ALPHA_OLD,
          }),
  });
  for (const operation of OPERATIONS) {
    const grid = compareApprovalVersionTransitions(
      deepFreeze({
        belt,
        operation,
        scope: "belt",
        scopeId: BELT_SCOPE_ID,
        columns: wrongServerColumns,
      }),
    );
    const newBetaRow = rowByItemId(grid, NEW_TOOL_ID);
    assert.equal(newBetaRow.outcomes["one-time"], "approval-required");
    assert.equal(
      newBetaRow.outcomes["one-time-plus-updates"],
      "approval-required",
    );
    assert.equal(
      newBetaRow.requiresHumanApproval["one-time-plus-updates"],
      true,
    );
  }

  // A failed security scan pauses every choice, matching the rendered warning note.
  const failedScanColumns = makeBeltColumns({
    alphaFingerprint: FP_ALPHA_NEW,
    betaScan: "failed",
  });
  for (const operation of OPERATIONS) {
    const grid = compareApprovalVersionTransitions(
      deepFreeze({
        belt,
        operation,
        scope: "belt",
        scopeId: BELT_SCOPE_ID,
        columns: failedScanColumns,
      }),
    );
    const newBetaRow = rowByItemId(grid, NEW_TOOL_ID);
    for (const setting of APPROVAL_TRANSITION_SETTINGS) {
      assert.equal(newBetaRow.outcomes[setting], "paused");
      assert.equal(newBetaRow.requiresHumanApproval[setting], true);
    }
  }
});

test("switching to the individual skill reduces choices, defaults to one time, and refuses never ask", () => {
  const defaultFieldset = approvalChoiceFields("skill", null, {
    idPrefix: "skill-switch",
    subjectName: "site-check",
  });
  const defaultInspected = inspectChoiceFieldset(
    defaultFieldset,
    "skill",
    null,
    "site-check",
  );
  assert.deepEqual(
    defaultInspected.entries.map((entry) => entry.setting),
    ["one-time", "one-time-plus-updates"],
  );
  assert.doesNotMatch(defaultInspected.html, /Never ask|never-ask/i);

  for (const current of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const fieldset = approvalChoiceFields("skill", current, {
      idPrefix: `skill-switch-${current}`,
      subjectName: "site-check",
    });
    const inspected = inspectChoiceFieldset(
      fieldset,
      "skill",
      current,
      "site-check",
    );
    assert.deepEqual(
      inspected.entries.map((entry) => entry.setting),
      ["one-time", "one-time-plus-updates"],
    );
    if (current === "never-ask") {
      assert.match(inspected.html, /Current choice: Never ask/);
      assert.equal(
        inspected.entries.some((entry) => entry.checked),
        false,
      );
    }
  }

  const refused = readApprovalChoice(
    deepFreeze({ setting: ["never-ask"] }),
    "skill",
  );
  assert.deepEqual(refused, {
    ok: false,
    message: "Never ask is not available for a skill.",
  });

  // Transition grid on the individual skill refuses never-ask even if supplied directly.
  const skillBelt = deepFreeze({
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: SHARED_REPO,
        path: UPDATED_SKILL_PATH,
        commit: COMMIT_NEW,
      },
    ],
  });
  const skillColumns = deepFreeze(
    Object.fromEntries(
      APPROVAL_TRANSITION_SETTINGS.map((setting) => {
        const evidence =
          setting === "never-ask"
            ? makeEvidence({
                setting,
                scope: "skill",
                scopeId: UPDATED_SKILL_ID,
                observedVersions: [
                  { itemId: UPDATED_SKILL_ID, version: COMMIT_OLD },
                ],
              })
            : makeEvidence({
                setting,
                scope: "skill",
                scopeId: UPDATED_SKILL_ID,
                itemId: UPDATED_SKILL_ID,
                approvedVersion: COMMIT_OLD,
              });
        return [
          setting,
          {
            evidence,
            skillFacts: [
              {
                repo: SHARED_REPO,
                path: UPDATED_SKILL_PATH,
                commit: COMMIT_NEW,
                isNewItem: false,
                scan: "passed",
                evidence,
              },
            ],
            toolFacts: [],
          },
        ];
      }),
    ),
  );

  for (const operation of OPERATIONS) {
    const grid = compareApprovalVersionTransitions(
      deepFreeze({
        belt: skillBelt,
        operation,
        scope: "skill",
        scopeId: UPDATED_SKILL_ID,
        columns: skillColumns,
      }),
    );
    const skillRow = rowByItemId(grid, UPDATED_SKILL_ID);
    assert.equal(skillRow.outcomes["one-time"], "approval-required");
    assert.equal(skillRow.outcomes["one-time-plus-updates"], "soft-warning");
    assert.equal(skillRow.outcomes["never-ask"], "unverified");
    assert.equal(skillRow.requiresHumanApproval["never-ask"], true);
  }
});
