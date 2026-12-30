import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const ITEM_ID = "skill:shared-helper";
const NEW_ITEM_ID = "skill:belt-addition";

const PROVIDER_SCOPE = Object.freeze({
  scope: "provider",
  scopeId: "provider:alpha",
  operation: "download",
});

const BELT_SCOPE = Object.freeze({
  scope: "belt",
  scopeId: "belt:core",
  operation: "load",
});

const SKILL_SCOPE = Object.freeze({
  scope: "skill",
  scopeId: ITEM_ID,
  operation: "unload",
});

const SETTING_COMBINATIONS = Object.freeze([
  Object.freeze({
    label: "one-time",
    provider: "one-time",
    belt: "one-time",
    skill: "one-time",
  }),
  Object.freeze({
    label: "one-time-plus-updates",
    provider: "one-time-plus-updates",
    belt: "one-time-plus-updates",
    skill: "one-time-plus-updates",
  }),
  Object.freeze({
    label: "never-ask-with-skill-updates",
    provider: "never-ask",
    belt: "never-ask",
    skill: "one-time-plus-updates",
  }),
]);

function deepFreeze(value) {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (!Object.isFrozen(value)) {
    Object.freeze(value);
  }
  for (const key of Reflect.ownKeys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

function makeEvidence(target, setting, overrides = {}) {
  const isScopeGrant = setting === "never-ask";
  const base = {
    valid: true,
    scope: target.scope,
    scopeId: target.scopeId,
    setting,
    operations: [target.operation],
    ...(isScopeGrant
      ? { observedVersions: [{ itemId: ITEM_ID, version: "v1" }] }
      : { itemId: ITEM_ID, approvedVersion: "v1" }),
    ...overrides,
  };
  return deepFreeze(base);
}

function makeFacts(target, setting, evidence, overrides = {}) {
  const base = {
    operation: target.operation,
    scope: target.scope,
    scopeId: target.scopeId,
    setting,
    itemId: ITEM_ID,
    currentVersion: "v1",
    isNewItem: false,
    scan: "passed",
    ...(evidence === undefined ? {} : { evidence }),
    ...overrides,
  };
  return deepFreeze(base);
}

function expectedVersioned(setting, version, isNewItem, scan = "passed") {
  if (scan === "failed") {
    return { outcome: "paused", requiresHumanApproval: true };
  }
  if (isNewItem) {
    return setting === "never-ask"
      ? { outcome: "allowed", requiresHumanApproval: false }
      : { outcome: "approval-required", requiresHumanApproval: true };
  }
  if (version === "v1") {
    return { outcome: "allowed", requiresHumanApproval: false };
  }
  if (setting === "one-time") {
    return { outcome: "approval-required", requiresHumanApproval: true };
  }
  return { outcome: "soft-warning", requiresHumanApproval: false };
}

function buildSwitchbackSequence(combo) {
  const providerEvidence = makeEvidence(PROVIDER_SCOPE, combo.provider);
  const beltEvidence = makeEvidence(BELT_SCOPE, combo.belt);
  const skillEvidence = makeEvidence(SKILL_SCOPE, combo.skill);

  const steps = [];
  const push = (label, facts, expected) => {
    steps.push(deepFreeze({ label, facts, expected }));
  };

  // Stage 1: Initial v1 evaluation across overlapping scopes.
  push(
    `${combo.label}: initial provider download v1`,
    makeFacts(PROVIDER_SCOPE, combo.provider, providerEvidence),
    expectedVersioned(combo.provider, "v1", false),
  );
  push(
    `${combo.label}: initial belt load v1`,
    makeFacts(BELT_SCOPE, combo.belt, beltEvidence),
    expectedVersioned(combo.belt, "v1", false),
  );
  push(
    `${combo.label}: initial skill unload v1`,
    makeFacts(SKILL_SCOPE, combo.skill, skillEvidence),
    { outcome: "allowed", requiresHumanApproval: false },
  );

  // Stage 2: Version change to v2, switch away through each scope, and switch back.
  push(
    `${combo.label}: version change provider download v2`,
    makeFacts(PROVIDER_SCOPE, combo.provider, providerEvidence, {
      currentVersion: "v2",
    }),
    expectedVersioned(combo.provider, "v2", false),
  );
  push(
    `${combo.label}: switch away to belt load v2`,
    makeFacts(BELT_SCOPE, combo.belt, beltEvidence, {
      currentVersion: "v2",
    }),
    expectedVersioned(combo.belt, "v2", false),
  );
  push(
    `${combo.label}: switch away to skill unload v2`,
    makeFacts(SKILL_SCOPE, combo.skill, skillEvidence, {
      currentVersion: "v2",
    }),
    { outcome: "allowed", requiresHumanApproval: false },
  );
  push(
    `${combo.label}: switch back to provider download v2`,
    makeFacts(PROVIDER_SCOPE, combo.provider, providerEvidence, {
      currentVersion: "v2",
    }),
    expectedVersioned(combo.provider, "v2", false),
  );
  push(
    `${combo.label}: switch back to belt load v2`,
    makeFacts(BELT_SCOPE, combo.belt, beltEvidence, {
      currentVersion: "v2",
    }),
    expectedVersioned(combo.belt, "v2", false),
  );
  push(
    `${combo.label}: switch back to skill unload v1`,
    makeFacts(SKILL_SCOPE, combo.skill, skillEvidence),
    { outcome: "allowed", requiresHumanApproval: false },
  );

  // Stage 3: New belt addition, switch across scopes, then switch back to the original item.
  push(
    `${combo.label}: new belt addition load`,
    makeFacts(BELT_SCOPE, combo.belt, beltEvidence, {
      itemId: NEW_ITEM_ID,
      currentVersion: "v1",
      isNewItem: true,
    }),
    expectedVersioned(combo.belt, "v1", true),
  );
  push(
    `${combo.label}: new belt addition provider download`,
    makeFacts(PROVIDER_SCOPE, combo.provider, providerEvidence, {
      itemId: NEW_ITEM_ID,
      currentVersion: "v1",
      isNewItem: true,
    }),
    expectedVersioned(combo.provider, "v1", true),
  );
  push(
    `${combo.label}: new belt addition skill unload with original skill evidence`,
    makeFacts(SKILL_SCOPE, combo.skill, skillEvidence, {
      itemId: NEW_ITEM_ID,
      currentVersion: "v1",
      isNewItem: true,
    }),
    { outcome: "unverified", requiresHumanApproval: true },
  );
  push(
    `${combo.label}: switch back after belt addition provider download v1`,
    makeFacts(PROVIDER_SCOPE, combo.provider, providerEvidence),
    expectedVersioned(combo.provider, "v1", false),
  );
  push(
    `${combo.label}: switch back after belt addition belt load v2`,
    makeFacts(BELT_SCOPE, combo.belt, beltEvidence, {
      currentVersion: "v2",
    }),
    expectedVersioned(combo.belt, "v2", false),
  );
  push(
    `${combo.label}: switch back after belt addition skill unload v2`,
    makeFacts(SKILL_SCOPE, combo.skill, skillEvidence, {
      currentVersion: "v2",
    }),
    { outcome: "allowed", requiresHumanApproval: false },
  );

  // Stage 4: Failed scan labels pause versioned operations without affecting unload.
  push(
    `${combo.label}: failed scan provider download v2`,
    makeFacts(PROVIDER_SCOPE, combo.provider, providerEvidence, {
      currentVersion: "v2",
      scan: "failed",
    }),
    { outcome: "paused", requiresHumanApproval: true },
  );
  push(
    `${combo.label}: failed scan belt load new addition`,
    makeFacts(BELT_SCOPE, combo.belt, beltEvidence, {
      itemId: NEW_ITEM_ID,
      currentVersion: "v1",
      isNewItem: true,
      scan: "failed",
    }),
    { outcome: "paused", requiresHumanApproval: true },
  );
  push(
    `${combo.label}: failed scan label on skill unload remains allowed`,
    makeFacts(SKILL_SCOPE, combo.skill, skillEvidence, {
      currentVersion: "v2",
      scan: "failed",
    }),
    { outcome: "allowed", requiresHumanApproval: false },
  );
  push(
    `${combo.label}: switch back after failed scan provider download v1`,
    makeFacts(PROVIDER_SCOPE, combo.provider, providerEvidence),
    expectedVersioned(combo.provider, "v1", false),
  );

  return deepFreeze(steps);
}

test("scope switchback across provider download, belt load, and skill unload matches isolated reverse calls", async (t) => {
  for (const combo of SETTING_COMBINATIONS) {
    await t.test(combo.label, () => {
      const sequence = buildSwitchbackSequence(combo);
      const snapshot = JSON.stringify(sequence);

      const forwardResults = sequence.map((step) => {
        const result = decideApproval(step.facts);
        assert.equal(Object.isFrozen(result), true, `${step.label}: frozen`);
        assert.equal(
          result.outcome,
          step.expected.outcome,
          `${step.label}: forward outcome`,
        );
        assert.equal(
          result.requiresHumanApproval,
          step.expected.requiresHumanApproval,
          `${step.label}: forward requiresHumanApproval`,
        );
        return result;
      });

      const reverseOrder = [...sequence].reverse();
      const reverseResults = reverseOrder.map((step) => {
        const result = decideApproval(step.facts);
        assert.equal(Object.isFrozen(result), true, `${step.label}: frozen`);
        return result;
      });

      for (let index = 0; index < sequence.length; index += 1) {
        const reversedIndex = sequence.length - 1 - index;
        assert.deepEqual(
          reverseResults[reversedIndex],
          forwardResults[index],
          `${sequence[index].label}: reverse isolated decision matches forward`,
        );
      }

      assert.equal(
        JSON.stringify(sequence),
        snapshot,
        "frozen fact sequence remains unchanged",
      );
    });
  }
});

test("mismatched evidence is never combined across overlapping scopes or operations", () => {
  const providerNeverAsk = makeEvidence(PROVIDER_SCOPE, "never-ask");
  const beltNeverAsk = makeEvidence(BELT_SCOPE, "never-ask");
  const skillUpdates = makeEvidence(SKILL_SCOPE, "one-time-plus-updates");

  const cases = deepFreeze([
    {
      label: "belt load evidence passed to provider download",
      facts: makeFacts(PROVIDER_SCOPE, "never-ask", beltNeverAsk),
      expected: { outcome: "approval-required", requiresHumanApproval: true },
    },
    {
      label: "provider download evidence passed to belt load",
      facts: makeFacts(BELT_SCOPE, "never-ask", providerNeverAsk),
      expected: { outcome: "approval-required", requiresHumanApproval: true },
    },
    {
      label: "belt load evidence passed to skill unload",
      facts: makeFacts(SKILL_SCOPE, "one-time-plus-updates", beltNeverAsk),
      expected: { outcome: "approval-required", requiresHumanApproval: true },
    },
    {
      label: "provider download evidence passed to skill unload",
      facts: makeFacts(SKILL_SCOPE, "one-time-plus-updates", providerNeverAsk),
      expected: { outcome: "approval-required", requiresHumanApproval: true },
    },
    {
      label: "skill unload evidence passed to provider download",
      facts: makeFacts(PROVIDER_SCOPE, "one-time-plus-updates", skillUpdates),
      expected: { outcome: "approval-required", requiresHumanApproval: true },
    },
    {
      label: "skill unload evidence passed to belt load",
      facts: makeFacts(BELT_SCOPE, "one-time-plus-updates", skillUpdates),
      expected: { outcome: "approval-required", requiresHumanApproval: true },
    },
    {
      label: "wrong provider scopeId",
      facts: makeFacts(
        PROVIDER_SCOPE,
        "never-ask",
        makeEvidence(PROVIDER_SCOPE, "never-ask", {
          scopeId: "provider:other",
        }),
      ),
      expected: { outcome: "approval-required", requiresHumanApproval: true },
    },
    {
      label: "wrong setting on belt evidence",
      facts: makeFacts(
        BELT_SCOPE,
        "one-time-plus-updates",
        makeEvidence(BELT_SCOPE, "one-time"),
      ),
      expected: { outcome: "approval-required", requiresHumanApproval: true },
    },
    {
      label: "invalid evidence flag",
      facts: makeFacts(
        BELT_SCOPE,
        "never-ask",
        makeEvidence(BELT_SCOPE, "never-ask", { valid: false }),
      ),
      expected: { outcome: "approval-required", requiresHumanApproval: true },
    },
    {
      label: "wrong itemId on non-never-ask provider evidence",
      facts: makeFacts(
        PROVIDER_SCOPE,
        "one-time",
        makeEvidence(PROVIDER_SCOPE, "one-time", { itemId: NEW_ITEM_ID }),
      ),
      expected: { outcome: "approval-required", requiresHumanApproval: true },
    },
    {
      label: "never-ask belt load covers download on same belt scope only",
      facts: deepFreeze({
        operation: "download",
        scope: BELT_SCOPE.scope,
        scopeId: BELT_SCOPE.scopeId,
        setting: "never-ask",
        itemId: ITEM_ID,
        currentVersion: "v1",
        isNewItem: false,
        scan: "missing",
        evidence: beltNeverAsk,
      }),
      expected: { outcome: "allowed", requiresHumanApproval: false },
    },
  ]);

  const forward = cases.map((entry) => decideApproval(entry.facts));
  const reversed = [...cases]
    .reverse()
    .map((entry) => decideApproval(entry.facts));

  for (let index = 0; index < cases.length; index += 1) {
    const entry = cases[index];
    assert.equal(
      forward[index].outcome,
      entry.expected.outcome,
      `${entry.label}: outcome`,
    );
    assert.equal(
      forward[index].requiresHumanApproval,
      entry.expected.requiresHumanApproval,
      `${entry.label}: requiresHumanApproval`,
    );
    assert.deepEqual(
      reversed[cases.length - 1 - index],
      forward[index],
      `${entry.label}: reverse matches forward`,
    );
  }
});

test("missing facts and non-passing scan labels fail closed per operation", () => {
  const providerEvidence = makeEvidence(
    PROVIDER_SCOPE,
    "one-time-plus-updates",
  );
  const beltNeverAsk = makeEvidence(BELT_SCOPE, "never-ask");
  const beltNoHistory = makeEvidence(BELT_SCOPE, "never-ask", {
    observedVersions: [],
  });
  const skillEvidence = makeEvidence(SKILL_SCOPE, "one-time");

  const cases = deepFreeze([
    {
      label: "missing provider evidence",
      facts: makeFacts(PROVIDER_SCOPE, "one-time-plus-updates", undefined),
      expected: { outcome: "approval-required", requiresHumanApproval: true },
    },
    {
      label: "missing belt evidence",
      facts: makeFacts(BELT_SCOPE, "never-ask", undefined),
      expected: { outcome: "approval-required", requiresHumanApproval: true },
    },
    {
      label: "missing skill evidence",
      facts: makeFacts(SKILL_SCOPE, "one-time", undefined),
      expected: { outcome: "approval-required", requiresHumanApproval: true },
    },
    {
      label: "missing scan on provider download is allowed before retrieval",
      facts: makeFacts(
        PROVIDER_SCOPE,
        "one-time-plus-updates",
        providerEvidence,
        { scan: "missing" },
      ),
      expected: { outcome: "allowed", requiresHumanApproval: false },
    },
    {
      label: "missing scan on belt load is unverified",
      facts: makeFacts(BELT_SCOPE, "never-ask", beltNeverAsk, {
        scan: "missing",
      }),
      expected: { outcome: "unverified", requiresHumanApproval: true },
    },
    {
      label: "ambiguous scan on provider download is unverified",
      facts: makeFacts(
        PROVIDER_SCOPE,
        "one-time-plus-updates",
        providerEvidence,
        { scan: "ambiguous" },
      ),
      expected: { outcome: "unverified", requiresHumanApproval: true },
    },
    {
      label: "invalid scan on belt load is unverified",
      facts: makeFacts(BELT_SCOPE, "never-ask", beltNeverAsk, {
        scan: "invalid",
      }),
      expected: { outcome: "unverified", requiresHumanApproval: true },
    },
    {
      label: "disabled scan on never-ask belt load requires explicit approval",
      facts: makeFacts(BELT_SCOPE, "never-ask", beltNeverAsk, {
        scan: "disabled",
      }),
      expected: { outcome: "approval-required", requiresHumanApproval: true },
    },
    {
      label: "failed scan on provider download pauses even without evidence",
      facts: makeFacts(PROVIDER_SCOPE, "one-time-plus-updates", undefined, {
        scan: "failed",
      }),
      expected: { outcome: "paused", requiresHumanApproval: true },
    },
    {
      label: "failed scan on belt load pauses even for never-ask",
      facts: makeFacts(BELT_SCOPE, "never-ask", beltNeverAsk, {
        scan: "failed",
      }),
      expected: { outcome: "paused", requiresHumanApproval: true },
    },
    {
      label:
        "missing observed version history on existing belt item is unverified",
      facts: makeFacts(BELT_SCOPE, "never-ask", beltNoHistory),
      expected: { outcome: "unverified", requiresHumanApproval: true },
    },
    {
      label: "blank scopeId is unverified",
      facts: makeFacts(
        PROVIDER_SCOPE,
        "one-time-plus-updates",
        providerEvidence,
        {
          scopeId: "  ",
        },
      ),
      expected: { outcome: "unverified", requiresHumanApproval: true },
    },
    {
      label: "blank itemId on skill unload is unverified",
      facts: makeFacts(SKILL_SCOPE, "one-time", skillEvidence, {
        itemId: "",
      }),
      expected: { outcome: "unverified", requiresHumanApproval: true },
    },
    {
      label: "blank currentVersion on provider download is unverified",
      facts: makeFacts(
        PROVIDER_SCOPE,
        "one-time-plus-updates",
        providerEvidence,
        { currentVersion: " " },
      ),
      expected: { outcome: "unverified", requiresHumanApproval: true },
    },
    {
      label: "missing isNewItem flag on belt load is unverified",
      facts: makeFacts(BELT_SCOPE, "never-ask", beltNeverAsk, {
        isNewItem: undefined,
      }),
      expected: { outcome: "unverified", requiresHumanApproval: true },
    },
    {
      label: "never-ask setting on skill scope is unverified",
      facts: makeFacts(
        SKILL_SCOPE,
        "never-ask",
        makeEvidence(SKILL_SCOPE, "never-ask"),
      ),
      expected: { outcome: "unverified", requiresHumanApproval: true },
    },
  ]);

  const forward = cases.map((entry) => decideApproval(entry.facts));
  const reversed = [...cases]
    .reverse()
    .map((entry) => decideApproval(entry.facts));

  for (let index = 0; index < cases.length; index += 1) {
    const entry = cases[index];
    assert.equal(
      forward[index].outcome,
      entry.expected.outcome,
      `${entry.label}: outcome`,
    );
    assert.equal(
      forward[index].requiresHumanApproval,
      entry.expected.requiresHumanApproval,
      `${entry.label}: requiresHumanApproval`,
    );
    assert.deepEqual(
      reversed[cases.length - 1 - index],
      forward[index],
      `${entry.label}: reverse matches forward`,
    );
  }
});
