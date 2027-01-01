import test from "node:test";
import assert from "node:assert/strict";
import {
  approvalChoiceFields,
  readApprovalChoice,
} from "../packages/picker/src/approval-choices.ts";
import { explainApprovalOperationGaps } from "../packages/core/src/approval-operation-gaps.ts";

const BROADER_SCOPES = ["belt", "provider", "source", "organization"];

function isElement(node) {
  return node !== null && typeof node === "object" && "tag" in node;
}

function collectOptions(fieldset) {
  assert.equal(fieldset.tag, "fieldset");
  const options = [];
  for (const child of fieldset.children) {
    if (!isElement(child) || child.tag !== "div") continue;
    const input = child.children.find(
      (n) => isElement(n) && n.tag === "input" && n.attrs.type === "radio",
    );
    const label = child.children.find((n) => isElement(n) && n.tag === "label");
    const note = child.children.find((n) => isElement(n) && n.tag === "p");
    assert.ok(input, "option div must contain a radio input");
    assert.ok(label, "option div must contain a label");
    assert.ok(note, "option div must contain a next-time sentence");
    assert.equal(input.attrs["aria-describedby"], note.attrs.id);
    assert.equal(label.attrs.for, input.attrs.id);
    options.push({
      id: input.attrs.id,
      name: input.attrs.name,
      value: input.attrs.value,
      required: input.attrs.required === true,
      checked: input.attrs.checked === true,
      label: label.children.join(""),
      sentence: note.children.join(""),
    });
  }
  return options;
}

function collectParagraphs(fieldset) {
  return fieldset.children
    .filter((n) => isElement(n) && n.tag === "p")
    .map((n) => n.children.join(""));
}

function deepFreeze(value) {
  if (value === null || typeof value !== "object") {
    return value;
  }
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return Object.freeze(value);
}

function makeStep({
  operation,
  scope,
  scopeId,
  setting,
  itemId,
  currentVersion = "v1",
  isNewItem = false,
  scan = "passed",
  evidence,
}) {
  return {
    operation,
    facts: {
      scope,
      scopeId,
      setting,
      operation,
      itemId,
      currentVersion,
      isNewItem,
      scan,
      evidence,
    },
  };
}

function summary(result) {
  return result.steps.map(
    ({ index, operation, outcome, requiresHumanApproval, status }) => [
      index,
      operation,
      outcome,
      requiresHumanApproval,
      status,
    ],
  );
}

test("skill scope offers only two choices, keeps never-ask unavailable, and matches update and pause journeys", () => {
  const scope = "skill";
  const itemId = "skill:formatter";
  const scopeId = itemId;

  const fieldset = approvalChoiceFields(scope, null);
  const options = collectOptions(fieldset);
  const paragraphs = collectParagraphs(fieldset);

  assert.deepEqual(
    options.map((o) => o.value),
    ["one-time", "one-time-plus-updates"],
  );
  assert.equal(options[0].checked, true);
  assert.equal(options[1].checked, false);
  assert.ok(
    paragraphs.includes("A failed security scan still pauses the item."),
  );

  const bySetting = new Map(options.map((o) => [o.value, o]));
  assert.equal(
    bySetting.get("one-time").sentence,
    "Tool Belts asks again when this skill changes.",
  );
  assert.equal(
    bySetting.get("one-time-plus-updates").sentence,
    "Updates to this skill load with a warning, without asking again.",
  );

  const refusedNeverAsk = readApprovalChoice(
    Object.freeze({ setting: Object.freeze(["never-ask"]) }),
    scope,
  );
  assert.deepEqual(refusedNeverAsk, {
    ok: false,
    message: "Never ask is not available for a skill.",
  });

  const oneTimeRead = readApprovalChoice({ setting: ["one-time"] }, scope);
  assert.deepEqual(oneTimeRead, { ok: true, setting: "one-time" });
  const oneTimeEvidence = deepFreeze({
    valid: true,
    scope,
    scopeId,
    setting: oneTimeRead.setting,
    operations: ["search", "load", "unload"],
    itemId,
    approvedVersion: "v1",
  });
  const oneTimeUpdate = explainApprovalOperationGaps(
    deepFreeze({
      itemId,
      steps: [
        makeStep({
          operation: "search",
          scope,
          scopeId,
          setting: oneTimeRead.setting,
          itemId,
          evidence: oneTimeEvidence,
        }),
        makeStep({
          operation: "load",
          scope,
          scopeId,
          setting: oneTimeRead.setting,
          itemId,
          currentVersion: "v2",
          evidence: oneTimeEvidence,
        }),
        makeStep({
          operation: "unload",
          scope,
          scopeId,
          setting: oneTimeRead.setting,
          itemId,
          currentVersion: "v2",
          evidence: oneTimeEvidence,
        }),
      ],
    }),
  );
  assert.equal(oneTimeUpdate.firstUnresolvedStep, 1);
  assert.deepEqual(summary(oneTimeUpdate), [
    [0, "search", "allowed", false, "completed"],
    [1, "load", "approval-required", true, "unresolved"],
    [2, "unload", "allowed", false, "hypothetical"],
  ]);
  assert.match(oneTimeUpdate.steps[1].reason, /differs/i);

  const updatesRead = readApprovalChoice(
    { setting: ["one-time-plus-updates"] },
    scope,
  );
  assert.deepEqual(updatesRead, {
    ok: true,
    setting: "one-time-plus-updates",
  });
  const updatesEvidence = deepFreeze({
    valid: true,
    scope,
    scopeId,
    setting: updatesRead.setting,
    operations: ["search", "load", "unload"],
    itemId,
    approvedVersion: "v1",
  });
  const updatesJourney = explainApprovalOperationGaps(
    deepFreeze({
      itemId,
      steps: [
        makeStep({
          operation: "search",
          scope,
          scopeId,
          setting: updatesRead.setting,
          itemId,
          evidence: updatesEvidence,
        }),
        makeStep({
          operation: "load",
          scope,
          scopeId,
          setting: updatesRead.setting,
          itemId,
          currentVersion: "v2",
          evidence: updatesEvidence,
        }),
        makeStep({
          operation: "load",
          scope,
          scopeId,
          setting: updatesRead.setting,
          itemId,
          currentVersion: "v2",
          scan: "failed",
          evidence: updatesEvidence,
        }),
        makeStep({
          operation: "unload",
          scope,
          scopeId,
          setting: updatesRead.setting,
          itemId,
          currentVersion: "v2",
          evidence: updatesEvidence,
        }),
      ],
    }),
  );
  assert.equal(updatesJourney.firstUnresolvedStep, 2);
  assert.deepEqual(summary(updatesJourney), [
    [0, "search", "allowed", false, "completed"],
    [1, "load", "soft-warning", false, "completed"],
    [2, "load", "paused", true, "unresolved"],
    [3, "unload", "allowed", false, "hypothetical"],
  ]);
  assert.match(updatesJourney.steps[1].reason, /soft warning/i);
  assert.match(updatesJourney.steps[2].reason, /scan failed/i);
});

test("broader scopes never preselect never-ask and state plainly that it downloads new items", () => {
  for (const scope of BROADER_SCOPES) {
    for (const current of [
      null,
      "one-time",
      "one-time-plus-updates",
      "never-ask",
    ]) {
      const fieldset = approvalChoiceFields(scope, current);
      const options = collectOptions(fieldset);
      const paragraphs = collectParagraphs(fieldset);

      assert.deepEqual(
        options.map((o) => o.value),
        ["one-time", "one-time-plus-updates", "never-ask"],
        `${scope} (${String(current)})`,
      );
      assert.equal(
        new Set(options.map((o) => o.sentence)).size,
        3,
        `${scope} sentences must be distinct`,
      );

      const neverAsk = options.find((o) => o.value === "never-ask");
      assert.equal(
        neverAsk.checked,
        false,
        `${scope} (${String(current)}) must never preselect never-ask`,
      );
      assert.equal(
        neverAsk.sentence,
        `Tool Belts does not ask again, and it also downloads and loads new items from this ${scope}.`,
      );
      assert.match(neverAsk.sentence, /downloads and loads new items/i);

      const oneTime = options.find((o) => o.value === "one-time");
      const updates = options.find((o) => o.value === "one-time-plus-updates");
      assert.equal(
        oneTime.sentence,
        `Tool Belts asks again when this ${scope} or anything in it changes.`,
      );
      assert.equal(
        updates.sentence,
        "Updates to what you approve now load with a warning, and Tool Belts asks before anything new.",
      );

      if (current === null || current === "one-time") {
        assert.equal(oneTime.checked, true);
        assert.equal(updates.checked, false);
        assert.equal(paragraphs.includes("Current choice: Never ask"), false);
      } else if (current === "one-time-plus-updates") {
        assert.equal(oneTime.checked, false);
        assert.equal(updates.checked, true);
        assert.equal(paragraphs.includes("Current choice: Never ask"), false);
      } else {
        assert.equal(oneTime.checked, false);
        assert.equal(updates.checked, false);
        assert.equal(paragraphs.includes("Current choice: Never ask"), true);
      }
      assert.ok(
        paragraphs.includes("A failed security scan still pauses the item."),
      );
    }
  }
});

test("broader scopes align one-time and one-time-plus-updates copy with update, new-member, and outside-evidence journeys", () => {
  for (const scope of BROADER_SCOPES) {
    const scopeId = `${scope}:alpha`;
    const existingItem = "skill:existing";
    const newItem = "skill:new-member";

    const oneTimeRead = readApprovalChoice({ setting: ["one-time"] }, scope);
    assert.deepEqual(oneTimeRead, { ok: true, setting: "one-time" });
    const oneTimeEvidence = deepFreeze({
      valid: true,
      scope,
      scopeId,
      setting: oneTimeRead.setting,
      operations: ["search", "download", "load"],
      itemId: existingItem,
      approvedVersion: "v1",
    });

    const oneTimeUpdate = explainApprovalOperationGaps(
      deepFreeze({
        itemId: existingItem,
        steps: [
          makeStep({
            operation: "download",
            scope,
            scopeId,
            setting: oneTimeRead.setting,
            itemId: existingItem,
            evidence: oneTimeEvidence,
          }),
          makeStep({
            operation: "load",
            scope,
            scopeId,
            setting: oneTimeRead.setting,
            itemId: existingItem,
            currentVersion: "v2",
            evidence: oneTimeEvidence,
          }),
          makeStep({
            operation: "unload",
            scope,
            scopeId,
            setting: oneTimeRead.setting,
            itemId: existingItem,
            currentVersion: "v2",
            evidence: oneTimeEvidence,
          }),
        ],
      }),
    );
    assert.equal(oneTimeUpdate.firstUnresolvedStep, 1, scope);
    assert.deepEqual(
      summary(oneTimeUpdate),
      [
        [0, "download", "allowed", false, "completed"],
        [1, "load", "approval-required", true, "unresolved"],
        [2, "unload", "approval-required", true, "hypothetical"],
      ],
      scope,
    );

    const oneTimeNewMember = explainApprovalOperationGaps(
      deepFreeze({
        itemId: newItem,
        steps: [
          makeStep({
            operation: "search",
            scope,
            scopeId,
            setting: oneTimeRead.setting,
            itemId: newItem,
            isNewItem: true,
            evidence: oneTimeEvidence,
          }),
          makeStep({
            operation: "download",
            scope,
            scopeId,
            setting: oneTimeRead.setting,
            itemId: newItem,
            isNewItem: true,
            scan: "missing",
            evidence: oneTimeEvidence,
          }),
          makeStep({
            operation: "load",
            scope,
            scopeId,
            setting: oneTimeRead.setting,
            itemId: newItem,
            isNewItem: true,
            evidence: oneTimeEvidence,
          }),
        ],
      }),
    );
    assert.equal(oneTimeNewMember.firstUnresolvedStep, 1, scope);
    assert.deepEqual(
      summary(oneTimeNewMember),
      [
        [0, "search", "allowed", false, "completed"],
        [1, "download", "approval-required", true, "unresolved"],
        [2, "load", "approval-required", true, "hypothetical"],
      ],
      scope,
    );

    const updatesRead = readApprovalChoice(
      { setting: ["one-time-plus-updates"] },
      scope,
    );
    assert.deepEqual(updatesRead, {
      ok: true,
      setting: "one-time-plus-updates",
    });
    const updatesEvidence = deepFreeze({
      valid: true,
      scope,
      scopeId,
      setting: updatesRead.setting,
      operations: ["search", "download", "load"],
      itemId: existingItem,
      approvedVersion: "v1",
    });

    const updatesJourney = explainApprovalOperationGaps(
      deepFreeze({
        itemId: existingItem,
        steps: [
          makeStep({
            operation: "search",
            scope,
            scopeId,
            setting: updatesRead.setting,
            itemId: existingItem,
            evidence: updatesEvidence,
          }),
          makeStep({
            operation: "load",
            scope,
            scopeId,
            setting: updatesRead.setting,
            itemId: existingItem,
            currentVersion: "v2",
            evidence: updatesEvidence,
          }),
          makeStep({
            operation: "unload",
            scope,
            scopeId,
            setting: updatesRead.setting,
            itemId: existingItem,
            currentVersion: "v2",
            evidence: updatesEvidence,
          }),
          makeStep({
            operation: "download",
            scope,
            scopeId,
            setting: updatesRead.setting,
            itemId: existingItem,
            currentVersion: "v1",
            evidence: updatesEvidence,
          }),
        ],
      }),
    );
    assert.equal(updatesJourney.firstUnresolvedStep, 2, scope);
    assert.deepEqual(
      summary(updatesJourney),
      [
        [0, "search", "allowed", false, "completed"],
        [1, "load", "soft-warning", false, "completed"],
        [2, "unload", "approval-required", true, "unresolved"],
        [3, "download", "allowed", false, "hypothetical"],
      ],
      scope,
    );

    const updatesNewMember = explainApprovalOperationGaps(
      deepFreeze({
        itemId: newItem,
        steps: [
          makeStep({
            operation: "search",
            scope,
            scopeId,
            setting: updatesRead.setting,
            itemId: newItem,
            isNewItem: true,
            evidence: updatesEvidence,
          }),
          makeStep({
            operation: "download",
            scope,
            scopeId,
            setting: updatesRead.setting,
            itemId: newItem,
            isNewItem: true,
            scan: "missing",
            evidence: updatesEvidence,
          }),
          makeStep({
            operation: "load",
            scope,
            scopeId,
            setting: updatesRead.setting,
            itemId: newItem,
            isNewItem: true,
            evidence: updatesEvidence,
          }),
        ],
      }),
    );
    assert.equal(updatesNewMember.firstUnresolvedStep, 1, scope);
    assert.deepEqual(
      summary(updatesNewMember),
      [
        [0, "search", "allowed", false, "completed"],
        [1, "download", "approval-required", true, "unresolved"],
        [2, "load", "approval-required", true, "hypothetical"],
      ],
      scope,
    );
  }
});

test("broader scopes align never-ask copy with downloading and loading new items, updates, and outside-evidence steps", () => {
  for (const scope of BROADER_SCOPES) {
    const scopeId = `${scope}:beta`;
    const existingItem = "skill:existing";
    const newItem = "skill:fresh";

    const choice = readApprovalChoice({ setting: ["never-ask"] }, scope);
    assert.deepEqual(choice, { ok: true, setting: "never-ask" });

    // Load scope evidence covers download implicitly for never-ask, matching
    // the plain sentence about downloading and loading new items.
    const evidence = deepFreeze({
      valid: true,
      scope,
      scopeId,
      setting: choice.setting,
      operations: ["search", "load"],
      observedVersions: [{ itemId: existingItem, version: "v1" }],
    });

    const updateJourney = explainApprovalOperationGaps(
      deepFreeze({
        itemId: existingItem,
        steps: [
          makeStep({
            operation: "search",
            scope,
            scopeId,
            setting: choice.setting,
            itemId: existingItem,
            evidence,
          }),
          makeStep({
            operation: "load",
            scope,
            scopeId,
            setting: choice.setting,
            itemId: existingItem,
            currentVersion: "v2",
            evidence,
          }),
          makeStep({
            operation: "unload",
            scope,
            scopeId,
            setting: choice.setting,
            itemId: existingItem,
            currentVersion: "v2",
            evidence,
          }),
          makeStep({
            operation: "load",
            scope,
            scopeId,
            setting: choice.setting,
            itemId: existingItem,
            currentVersion: "v1",
            evidence,
          }),
        ],
      }),
    );
    assert.equal(updateJourney.firstUnresolvedStep, 2, scope);
    assert.deepEqual(
      summary(updateJourney),
      [
        [0, "search", "allowed", false, "completed"],
        [1, "load", "soft-warning", false, "completed"],
        [2, "unload", "approval-required", true, "unresolved"],
        [3, "load", "allowed", false, "hypothetical"],
      ],
      scope,
    );

    const newMemberJourney = explainApprovalOperationGaps(
      deepFreeze({
        itemId: newItem,
        steps: [
          makeStep({
            operation: "search",
            scope,
            scopeId,
            setting: choice.setting,
            itemId: newItem,
            isNewItem: true,
            evidence,
          }),
          makeStep({
            operation: "download",
            scope,
            scopeId,
            setting: choice.setting,
            itemId: newItem,
            isNewItem: true,
            scan: "missing",
            evidence,
          }),
          makeStep({
            operation: "load",
            scope,
            scopeId,
            setting: choice.setting,
            itemId: newItem,
            isNewItem: true,
            scan: "passed",
            evidence,
          }),
          makeStep({
            operation: "unload",
            scope,
            scopeId,
            setting: choice.setting,
            itemId: newItem,
            isNewItem: true,
            scan: "passed",
            evidence,
          }),
        ],
      }),
    );
    assert.equal(newMemberJourney.firstUnresolvedStep, 3, scope);
    assert.deepEqual(
      summary(newMemberJourney),
      [
        [0, "search", "allowed", false, "completed"],
        [1, "download", "allowed", false, "completed"],
        [2, "load", "allowed", false, "completed"],
        [3, "unload", "approval-required", true, "unresolved"],
      ],
      scope,
    );
    assert.match(newMemberJourney.steps[1].reason, /new item/i);
    assert.match(newMemberJourney.steps[2].reason, /new item/i);

    const failedScanJourney = explainApprovalOperationGaps(
      deepFreeze({
        itemId: newItem,
        steps: [
          makeStep({
            operation: "download",
            scope,
            scopeId,
            setting: choice.setting,
            itemId: newItem,
            isNewItem: true,
            scan: "missing",
            evidence,
          }),
          makeStep({
            operation: "load",
            scope,
            scopeId,
            setting: choice.setting,
            itemId: newItem,
            isNewItem: true,
            scan: "failed",
            evidence,
          }),
          makeStep({
            operation: "unload",
            scope,
            scopeId,
            setting: choice.setting,
            itemId: newItem,
            isNewItem: true,
            scan: "passed",
            evidence,
          }),
        ],
      }),
    );
    assert.equal(failedScanJourney.firstUnresolvedStep, 1, scope);
    assert.deepEqual(
      summary(failedScanJourney),
      [
        [0, "download", "allowed", false, "completed"],
        [1, "load", "paused", true, "unresolved"],
        [2, "unload", "approval-required", true, "hypothetical"],
      ],
      scope,
    );
  }
});

test("first unresolved step outside evidence keeps later steps hypothetical without hiding their decisions", () => {
  const scope = "belt";
  const scopeId = "belt:outside-first";
  const itemId = "skill:item";
  const choice = readApprovalChoice(
    { setting: ["one-time-plus-updates"] },
    scope,
  );
  assert.deepEqual(choice, { ok: true, setting: "one-time-plus-updates" });

  const evidence = deepFreeze({
    valid: true,
    scope,
    scopeId,
    setting: choice.setting,
    operations: ["search", "load"],
    itemId,
    approvedVersion: "v1",
  });

  const result = explainApprovalOperationGaps(
    deepFreeze({
      itemId,
      steps: [
        makeStep({
          operation: "unload",
          scope,
          scopeId,
          setting: choice.setting,
          itemId,
          evidence,
        }),
        makeStep({
          operation: "search",
          scope,
          scopeId,
          setting: choice.setting,
          itemId,
          evidence,
        }),
        makeStep({
          operation: "load",
          scope,
          scopeId,
          setting: choice.setting,
          itemId,
          currentVersion: "v2",
          evidence,
        }),
        makeStep({
          operation: "load",
          scope,
          scopeId,
          setting: choice.setting,
          itemId,
          currentVersion: "v2",
          scan: "failed",
          evidence,
        }),
      ],
    }),
  );

  assert.equal(result.firstUnresolvedStep, 0);
  assert.deepEqual(summary(result), [
    [0, "unload", "approval-required", true, "unresolved"],
    [1, "search", "allowed", false, "hypothetical"],
    [2, "load", "soft-warning", false, "hypothetical"],
    [3, "load", "paused", true, "hypothetical"],
  ]);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.steps), true);
  for (const step of result.steps) {
    assert.equal(Object.isFrozen(step), true);
  }
});

test("readApprovalChoice refuses missing, duplicate, and unknown values without throwing", () => {
  assert.deepEqual(readApprovalChoice(Object.freeze({}), "belt"), {
    ok: false,
    message: "Choose an approval setting.",
  });
  assert.deepEqual(
    readApprovalChoice(
      Object.freeze({ setting: Object.freeze(["one-time", "never-ask"]) }),
      "belt",
    ),
    {
      ok: false,
      message: "Choose only one approval setting.",
    },
  );
  assert.deepEqual(
    readApprovalChoice(
      Object.freeze({ setting: Object.freeze(["unknown"]) }),
      "organization",
    ),
    {
      ok: false,
      message: "Choose an approval setting offered for this scope.",
    },
  );
});
