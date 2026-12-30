import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { decideNamedTools } from "../packages/core/src/named-tool-decisions.ts";

const OPERATIONS = Object.freeze(["search", "download", "load", "unload"]);
const ALL_SCOPES = Object.freeze([
  "skill",
  "belt",
  "provider",
  "source",
  "organization",
]);
const SCOPE_GRANT_SCOPES = Object.freeze([
  "belt",
  "provider",
  "source",
  "organization",
]);
const NON_NEVER_ASK_SETTINGS = Object.freeze([
  "one-time",
  "one-time-plus-updates",
]);

function scopeIdFor(scope) {
  return `${scope}:synthetic`;
}

function itemIdFor(scope, suffix = "alpha") {
  return scope === "skill" ? scopeIdFor(scope) : `skill:${suffix}`;
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

function jsonRoundTrip(value) {
  return JSON.parse(JSON.stringify(value));
}

function assertDecisionParity(label, fresh, explicitUndefined, expected) {
  const freshFrozen = deepFreeze(fresh);
  const explicitFrozen = deepFreeze(explicitUndefined);
  const freshJson = deepFreeze(jsonRoundTrip(freshFrozen));
  const explicitJson = deepFreeze(jsonRoundTrip(explicitFrozen));

  const variants = [
    ["fresh", freshFrozen],
    ["explicit-undefined", explicitFrozen],
    ["fresh-json-round-trip", freshJson],
    ["explicit-undefined-json-round-trip", explicitJson],
  ];

  const snapshots = variants.map(([, input]) => JSON.stringify(input));

  for (const [variantName, input] of variants) {
    const first = decideApproval(input);
    const second = decideApproval(input);
    assert.deepEqual(first, expected, `${label} (${variantName}, first call)`);
    assert.deepEqual(
      second,
      expected,
      `${label} (${variantName}, second call)`,
    );
    assert.equal(
      Object.isFrozen(first),
      true,
      `${label} (${variantName}, decision frozen)`,
    );
  }

  for (let i = 0; i < variants.length; i += 1) {
    const [variantName, input] = variants[i];
    assert.equal(
      Object.isFrozen(input),
      true,
      `${label} (${variantName}, input remains frozen)`,
    );
    assert.equal(
      JSON.stringify(input),
      snapshots[i],
      `${label} (${variantName}, input unchanged)`,
    );
  }
}

function assertNamedToolsParity(label, fresh, explicitUndefined, expected) {
  const freshFrozen = deepFreeze(fresh);
  const explicitFrozen = deepFreeze(explicitUndefined);
  const freshJson = deepFreeze(jsonRoundTrip(freshFrozen));
  const explicitJson = deepFreeze(jsonRoundTrip(explicitFrozen));

  const variants = [
    ["fresh", freshFrozen],
    ["explicit-undefined", explicitFrozen],
    ["fresh-json-round-trip", freshJson],
    ["explicit-undefined-json-round-trip", explicitJson],
  ];

  const snapshots = variants.map(([, input]) => JSON.stringify(input));

  for (const [variantName, input] of variants) {
    const first = decideNamedTools(input);
    const second = decideNamedTools(input);
    assert.deepEqual(first, expected, `${label} (${variantName}, first call)`);
    assert.deepEqual(
      second,
      expected,
      `${label} (${variantName}, second call)`,
    );
    assert.equal(
      Object.isFrozen(first),
      true,
      `${label} (${variantName}, result list frozen)`,
    );
    for (const entry of first) {
      assert.equal(
        Object.isFrozen(entry),
        true,
        `${label} (${variantName}, tool decision frozen)`,
      );
    }
  }

  for (let i = 0; i < variants.length; i += 1) {
    const [variantName, input] = variants[i];
    assert.equal(
      Object.isFrozen(input),
      true,
      `${label} (${variantName}, input remains frozen)`,
    );
    assert.equal(
      JSON.stringify(input),
      snapshots[i],
      `${label} (${variantName}, input unchanged)`,
    );
  }
}

function makeEvidence(base, optionalFields = {}) {
  return { ...base, ...optionalFields };
}

test("one-time and one-time-plus-updates decisions survive optional undefined and JSON round-trip across all scopes and operations", async (t) => {
  for (const scope of ALL_SCOPES) {
    for (const setting of NON_NEVER_ASK_SETTINGS) {
      for (const operation of OPERATIONS) {
        await t.test(`${scope}/${setting}/${operation}`, () => {
          const scopeId = scopeIdFor(scope);
          const itemId = itemIdFor(scope);
          const baseEvidence = {
            valid: true,
            scope,
            scopeId,
            setting,
            operations: [operation],
          };

          if (operation === "search") {
            const fresh = {
              operation,
              scope,
              scopeId,
              setting,
              evidence: makeEvidence(baseEvidence),
            };
            const explicitUndefined = {
              operation,
              scope,
              scopeId,
              setting,
              itemId: undefined,
              currentVersion: undefined,
              isNewItem: undefined,
              scan: undefined,
              evidence: makeEvidence(baseEvidence, {
                itemId: undefined,
                approvedVersion: undefined,
                observedVersions: undefined,
              }),
            };
            assertDecisionParity(
              `${scope}/${setting}/search allowed`,
              fresh,
              explicitUndefined,
              {
                outcome: "allowed",
                requiresHumanApproval: false,
                reason: "The approval covers this search operation.",
              },
            );

            assertDecisionParity(
              `${scope}/${setting}/search missing evidence`,
              { operation, scope, scopeId, setting },
              {
                operation,
                scope,
                scopeId,
                setting,
                itemId: undefined,
                currentVersion: undefined,
                isNewItem: undefined,
                scan: undefined,
                evidence: undefined,
              },
              {
                outcome: "approval-required",
                requiresHumanApproval: true,
                reason:
                  "No valid approval evidence matches this operation and scope.",
              },
            );
            return;
          }

          if (operation === "unload") {
            const fresh = {
              operation,
              scope,
              scopeId,
              setting,
              itemId,
              currentVersion: "",
              isNewItem: false,
              scan: "missing",
              evidence: makeEvidence(baseEvidence, { itemId }),
            };
            const explicitUndefined = {
              ...fresh,
              evidence: makeEvidence(baseEvidence, {
                itemId,
                approvedVersion: undefined,
                observedVersions: undefined,
              }),
            };
            assertDecisionParity(
              `${scope}/${setting}/unload allowed`,
              fresh,
              explicitUndefined,
              {
                outcome: "allowed",
                requiresHumanApproval: false,
                reason: "The approval covers this unload operation.",
              },
            );
            return;
          }

          // download and load (versioned operations)
          const scan = operation === "download" ? "missing" : "passed";
          const freshMatch = {
            operation,
            scope,
            scopeId,
            setting,
            itemId,
            currentVersion: "v1",
            isNewItem: false,
            scan,
            evidence: makeEvidence(baseEvidence, {
              itemId,
              approvedVersion: "v1",
            }),
          };
          const explicitMatch = {
            ...freshMatch,
            evidence: makeEvidence(baseEvidence, {
              itemId,
              approvedVersion: "v1",
              observedVersions: undefined,
            }),
          };
          assertDecisionParity(
            `${scope}/${setting}/${operation} exact match`,
            freshMatch,
            explicitMatch,
            {
              outcome: "allowed",
              requiresHumanApproval: false,
              reason: "The exact approved version matches.",
            },
          );

          const freshChanged = { ...freshMatch, currentVersion: "v2" };
          const explicitChanged = { ...explicitMatch, currentVersion: "v2" };
          assertDecisionParity(
            `${scope}/${setting}/${operation} changed version`,
            freshChanged,
            explicitChanged,
            setting === "one-time"
              ? {
                  outcome: "approval-required",
                  requiresHumanApproval: true,
                  reason:
                    "This version differs from the exact approved version.",
                }
              : {
                  outcome: "soft-warning",
                  requiresHumanApproval: false,
                  reason:
                    "The approved item changed; updates remain covered with a soft warning.",
                },
          );

          // Incomplete evidence (missing approvedVersion) must remain unverified
          const freshIncomplete = {
            ...freshMatch,
            evidence: makeEvidence(baseEvidence, { itemId }),
          };
          const explicitIncomplete = {
            ...freshMatch,
            evidence: makeEvidence(baseEvidence, {
              itemId,
              approvedVersion: undefined,
              observedVersions: undefined,
            }),
          };
          assertDecisionParity(
            `${scope}/${setting}/${operation} missing approvedVersion`,
            freshIncomplete,
            explicitIncomplete,
            {
              outcome: "unverified",
              requiresHumanApproval: true,
              reason: "The current or approved version is missing or blank.",
            },
          );
        });
      }
    }
  }
});

test("never-ask decisions across applicable scopes and operations match for omitted, undefined, empty, and JSON round-tripped observed histories", async (t) => {
  for (const scope of SCOPE_GRANT_SCOPES) {
    const scopeId = scopeIdFor(scope);
    const existingItem = itemIdFor(scope, "existing");
    const siblingItem = itemIdFor(scope, "sibling");

    for (const operation of OPERATIONS) {
      await t.test(`${scope}/never-ask/${operation}`, () => {
        const baseEvidence = {
          valid: true,
          scope,
          scopeId,
          setting: "never-ask",
          operations: [operation],
        };

        if (operation === "search") {
          assertDecisionParity(
            `${scope}/never-ask/search`,
            {
              operation,
              scope,
              scopeId,
              setting: "never-ask",
              evidence: makeEvidence(baseEvidence),
            },
            {
              operation,
              scope,
              scopeId,
              setting: "never-ask",
              itemId: undefined,
              currentVersion: undefined,
              isNewItem: undefined,
              scan: undefined,
              evidence: makeEvidence(baseEvidence, {
                itemId: undefined,
                approvedVersion: undefined,
                observedVersions: undefined,
              }),
            },
            {
              outcome: "allowed",
              requiresHumanApproval: false,
              reason: "The approval covers this search operation.",
            },
          );
          return;
        }

        if (operation === "unload") {
          assertDecisionParity(
            `${scope}/never-ask/unload`,
            {
              operation,
              scope,
              scopeId,
              setting: "never-ask",
              itemId: existingItem,
              currentVersion: "v1",
              isNewItem: false,
              scan: "missing",
              evidence: makeEvidence(baseEvidence),
            },
            {
              operation,
              scope,
              scopeId,
              setting: "never-ask",
              itemId: existingItem,
              currentVersion: "v1",
              isNewItem: false,
              scan: "missing",
              evidence: makeEvidence(baseEvidence, {
                itemId: undefined,
                approvedVersion: undefined,
                observedVersions: undefined,
              }),
            },
            {
              outcome: "allowed",
              requiresHumanApproval: false,
              reason: "The approval covers this unload operation.",
            },
          );
          return;
        }

        // New sibling: allowed whether observedVersions is omitted, undefined, or empty []
        for (const [historyLabel, extra] of [
          ["omitted-history", {}],
          ["empty-history", { observedVersions: [] }],
        ]) {
          assertDecisionParity(
            `${scope}/never-ask/${operation} new sibling (${historyLabel})`,
            {
              operation,
              scope,
              scopeId,
              setting: "never-ask",
              itemId: siblingItem,
              currentVersion: "v1",
              isNewItem: true,
              scan: "passed",
              evidence: makeEvidence(baseEvidence, extra),
            },
            {
              operation,
              scope,
              scopeId,
              setting: "never-ask",
              itemId: siblingItem,
              currentVersion: "v1",
              isNewItem: true,
              scan: "passed",
              evidence: makeEvidence(baseEvidence, {
                itemId: undefined,
                approvedVersion: undefined,
                observedVersions: extra.observedVersions,
              }),
            },
            {
              outcome: "allowed",
              requiresHumanApproval: false,
              reason: "The matching scope approval covers this new item.",
            },
          );
        }

        // Existing item without fallback itemId/approvedVersion:
        // omitted, undefined, and empty [] observedVersions must all stay unverified
        for (const [historyLabel, extra] of [
          ["omitted-history", {}],
          ["empty-history", { observedVersions: [] }],
        ]) {
          assertDecisionParity(
            `${scope}/never-ask/${operation} existing without history (${historyLabel})`,
            {
              operation,
              scope,
              scopeId,
              setting: "never-ask",
              itemId: existingItem,
              currentVersion: "v1",
              isNewItem: false,
              scan: "passed",
              evidence: makeEvidence(baseEvidence, extra),
            },
            {
              operation,
              scope,
              scopeId,
              setting: "never-ask",
              itemId: existingItem,
              currentVersion: "v1",
              isNewItem: false,
              scan: "passed",
              evidence: makeEvidence(baseEvidence, {
                itemId: undefined,
                approvedVersion: undefined,
                observedVersions: extra.observedVersions,
              }),
            },
            {
              outcome: "unverified",
              requiresHumanApproval: true,
              reason: "The current or approved version is missing or blank.",
            },
          );
        }

        // Existing item with matching fallback itemId/approvedVersion:
        // omitted, undefined, and empty [] observedVersions all fall back identically
        for (const [historyLabel, extra] of [
          ["omitted-history", {}],
          ["empty-history", { observedVersions: [] }],
        ]) {
          assertDecisionParity(
            `${scope}/never-ask/${operation} existing fallback match (${historyLabel})`,
            {
              operation,
              scope,
              scopeId,
              setting: "never-ask",
              itemId: existingItem,
              currentVersion: "v1",
              isNewItem: false,
              scan: "passed",
              evidence: makeEvidence(baseEvidence, {
                itemId: existingItem,
                approvedVersion: "v1",
                ...extra,
              }),
            },
            {
              operation,
              scope,
              scopeId,
              setting: "never-ask",
              itemId: existingItem,
              currentVersion: "v1",
              isNewItem: false,
              scan: "passed",
              evidence: makeEvidence(baseEvidence, {
                itemId: existingItem,
                approvedVersion: "v1",
                observedVersions: extra.observedVersions,
              }),
            },
            {
              outcome: "allowed",
              requiresHumanApproval: false,
              reason: "The exact approved version matches.",
            },
          );
        }

        // Existing item with matching vs changed observed version
        const observed = [{ itemId: existingItem, version: "v1" }];
        assertDecisionParity(
          `${scope}/never-ask/${operation} observed match`,
          {
            operation,
            scope,
            scopeId,
            setting: "never-ask",
            itemId: existingItem,
            currentVersion: "v1",
            isNewItem: false,
            scan: "passed",
            evidence: makeEvidence(baseEvidence, {
              observedVersions: observed,
            }),
          },
          {
            operation,
            scope,
            scopeId,
            setting: "never-ask",
            itemId: existingItem,
            currentVersion: "v1",
            isNewItem: false,
            scan: "passed",
            evidence: makeEvidence(baseEvidence, {
              itemId: undefined,
              approvedVersion: undefined,
              observedVersions: observed,
            }),
          },
          {
            outcome: "allowed",
            requiresHumanApproval: false,
            reason: "The exact approved version matches.",
          },
        );

        assertDecisionParity(
          `${scope}/never-ask/${operation} observed changed`,
          {
            operation,
            scope,
            scopeId,
            setting: "never-ask",
            itemId: existingItem,
            currentVersion: "v2",
            isNewItem: false,
            scan: "passed",
            evidence: makeEvidence(baseEvidence, {
              observedVersions: observed,
            }),
          },
          {
            operation,
            scope,
            scopeId,
            setting: "never-ask",
            itemId: existingItem,
            currentVersion: "v2",
            isNewItem: false,
            scan: "passed",
            evidence: makeEvidence(baseEvidence, {
              itemId: undefined,
              approvedVersion: undefined,
              observedVersions: observed,
            }),
          },
          {
            outcome: "soft-warning",
            requiresHumanApproval: false,
            reason:
              "The approved item changed; updates remain covered with a soft warning.",
          },
        );
      });
    }
  }
});

test("download under never-ask load grant and skill never-ask rejection preserve JSON parity", () => {
  const scopeId = scopeIdFor("belt");
  const loadOnlyEvidence = {
    valid: true,
    scope: "belt",
    scopeId,
    setting: "never-ask",
    operations: ["load"],
    observedVersions: [{ itemId: "skill:existing", version: "v1" }],
  };

  assertDecisionParity(
    "never-ask load grant covers download of changed version with soft warning",
    {
      operation: "download",
      scope: "belt",
      scopeId,
      setting: "never-ask",
      itemId: "skill:existing",
      currentVersion: "v2",
      isNewItem: false,
      scan: "missing",
      evidence: loadOnlyEvidence,
    },
    {
      operation: "download",
      scope: "belt",
      scopeId,
      setting: "never-ask",
      itemId: "skill:existing",
      currentVersion: "v2",
      isNewItem: false,
      scan: "missing",
      evidence: {
        ...loadOnlyEvidence,
        itemId: undefined,
        approvedVersion: undefined,
      },
    },
    {
      outcome: "soft-warning",
      requiresHumanApproval: false,
      reason:
        "The approved item changed; updates remain covered with a soft warning.",
    },
  );

  for (const operation of OPERATIONS) {
    const skillScopeId = scopeIdFor("skill");
    const base =
      operation === "search"
        ? {
            operation,
            scope: "skill",
            scopeId: skillScopeId,
            setting: "never-ask",
          }
        : {
            operation,
            scope: "skill",
            scopeId: skillScopeId,
            setting: "never-ask",
            itemId: skillScopeId,
            currentVersion: "v1",
            isNewItem: false,
            scan: "passed",
          };
    assertDecisionParity(
      `skill/never-ask/${operation} rejected`,
      base,
      { ...base, evidence: undefined },
      {
        outcome: "unverified",
        requiresHumanApproval: true,
        reason:
          "Never ask is not an available setting for an individual skill.",
      },
    );
  }
});

test("scan status stays supplied data and incomplete evidence requires human review across JSON round-trips", () => {
  const scopeId = scopeIdFor("organization");
  const neverAskLoad = {
    valid: true,
    scope: "organization",
    scopeId,
    setting: "never-ask",
    operations: ["download", "load"],
    observedVersions: [{ itemId: "skill:existing", version: "v1" }],
  };

  for (const operation of ["download", "load"]) {
    assertDecisionParity(
      `${operation} failed scan pauses even under never-ask`,
      {
        operation,
        scope: "organization",
        scopeId,
        setting: "never-ask",
        itemId: "skill:existing",
        currentVersion: "v1",
        isNewItem: false,
        scan: "failed",
        evidence: neverAskLoad,
      },
      {
        operation,
        scope: "organization",
        scopeId,
        setting: "never-ask",
        itemId: "skill:existing",
        currentVersion: "v1",
        isNewItem: false,
        scan: "failed",
        evidence: {
          ...neverAskLoad,
          itemId: undefined,
          approvedVersion: undefined,
        },
      },
      {
        outcome: "paused",
        requiresHumanApproval: true,
        reason: "The security scan failed; the item is paused.",
      },
    );

    assertDecisionParity(
      `${operation} disabled scan requires explicit item and version`,
      {
        operation,
        scope: "organization",
        scopeId,
        setting: "never-ask",
        itemId: "skill:existing",
        currentVersion: "v1",
        isNewItem: false,
        scan: "disabled",
        evidence: neverAskLoad,
      },
      {
        operation,
        scope: "organization",
        scopeId,
        setting: "never-ask",
        itemId: "skill:existing",
        currentVersion: "v1",
        isNewItem: false,
        scan: "disabled",
        evidence: {
          ...neverAskLoad,
          itemId: undefined,
          approvedVersion: undefined,
        },
      },
      {
        outcome: "approval-required",
        requiresHumanApproval: true,
        reason: "This unscanned version needs explicit approval.",
      },
    );
  }

  for (const scan of ["missing", "ambiguous", "invalid"]) {
    assertDecisionParity(
      `load scan=${scan} stays unverified`,
      {
        operation: "load",
        scope: "organization",
        scopeId,
        setting: "never-ask",
        itemId: "skill:existing",
        currentVersion: "v1",
        isNewItem: false,
        scan,
        evidence: neverAskLoad,
      },
      {
        operation: "load",
        scope: "organization",
        scopeId,
        setting: "never-ask",
        itemId: "skill:existing",
        currentVersion: "v1",
        isNewItem: false,
        scan,
        evidence: {
          ...neverAskLoad,
          itemId: undefined,
          approvedVersion: undefined,
        },
      },
      {
        outcome: "unverified",
        requiresHumanApproval: true,
        reason: "Scan evidence is missing, ambiguous, or invalid.",
      },
    );
  }

  // New sibling under one-time and one-time-plus-updates requires approval without explicit match
  for (const setting of NON_NEVER_ASK_SETTINGS) {
    const beltEvidence = {
      valid: true,
      scope: "belt",
      scopeId: scopeIdFor("belt"),
      setting,
      operations: ["load"],
      itemId: "skill:new-sibling",
    };
    assertDecisionParity(
      `belt/${setting} new sibling missing approvedVersion`,
      {
        operation: "load",
        scope: "belt",
        scopeId: scopeIdFor("belt"),
        setting,
        itemId: "skill:new-sibling",
        currentVersion: "v1",
        isNewItem: true,
        scan: "passed",
        evidence: beltEvidence,
      },
      {
        operation: "load",
        scope: "belt",
        scopeId: scopeIdFor("belt"),
        setting,
        itemId: "skill:new-sibling",
        currentVersion: "v1",
        isNewItem: true,
        scan: "passed",
        evidence: {
          ...beltEvidence,
          approvedVersion: undefined,
          observedVersions: undefined,
        },
      },
      {
        outcome: "approval-required",
        requiresHumanApproval: true,
        reason: "A new item needs approval under this setting.",
      },
    );

    assertDecisionParity(
      `belt/${setting} new sibling explicitly approved`,
      {
        operation: "load",
        scope: "belt",
        scopeId: scopeIdFor("belt"),
        setting,
        itemId: "skill:new-sibling",
        currentVersion: "v1",
        isNewItem: true,
        scan: "passed",
        evidence: { ...beltEvidence, approvedVersion: "v1" },
      },
      {
        operation: "load",
        scope: "belt",
        scopeId: scopeIdFor("belt"),
        setting,
        itemId: "skill:new-sibling",
        currentVersion: "v1",
        isNewItem: true,
        scan: "passed",
        evidence: {
          ...beltEvidence,
          approvedVersion: "v1",
          observedVersions: undefined,
        },
      },
      {
        outcome: "allowed",
        requiresHumanApproval: false,
        reason: "The new item and exact version were explicitly approved.",
      },
    );
  }
});

test("separate named tools keep independent JSON parity under never-ask, empty history, failed scan, and one-time evidence", () => {
  const belt = {
    items: [
      {
        kind: "skill",
        name: "ignored-skill",
        repo: "github.com/example-org/synthetic-skills",
        path: "skills/ignored",
        commit: "0123456789abcdef0123456789abcdef01234567",
      },
      {
        kind: "tool",
        server: "synth-tools",
        tools: [
          { name: "read_item", fingerprint: "sha256:read-v1" },
          { name: "write_item", fingerprint: "sha256:write-v2" },
          { name: "new_helper", fingerprint: "sha256:helper-v1" },
        ],
      },
    ],
  };

  const neverAskBaseEvidence = {
    valid: true,
    scope: "belt",
    scopeId: scopeIdFor("belt"),
    setting: "never-ask",
    operations: ["load"],
    observedVersions: [
      { itemId: "synth-tools/read_item", version: "sha256:read-v1" },
      { itemId: "synth-tools/write_item", version: "sha256:write-v1" },
    ],
  };

  assertNamedToolsParity(
    "named tools never-ask load mixed outcomes",
    {
      belt,
      operation: "load",
      scope: "belt",
      scopeId: scopeIdFor("belt"),
      setting: "never-ask",
      evidence: neverAskBaseEvidence,
      toolFacts: [
        {
          server: "synth-tools",
          name: "read_item",
          isNewItem: false,
          scan: "passed",
        },
        {
          server: "synth-tools",
          name: "write_item",
          isNewItem: false,
          scan: "passed",
        },
        {
          server: "synth-tools",
          name: "new_helper",
          isNewItem: true,
          scan: "passed",
        },
      ],
    },
    {
      belt,
      operation: "load",
      scope: "belt",
      scopeId: scopeIdFor("belt"),
      setting: "never-ask",
      evidence: {
        ...neverAskBaseEvidence,
        itemId: undefined,
        approvedVersion: undefined,
      },
      toolFacts: [
        {
          server: "synth-tools",
          name: "read_item",
          isNewItem: false,
          scan: "passed",
        },
        {
          server: "synth-tools",
          name: "write_item",
          isNewItem: false,
          scan: "passed",
        },
        {
          server: "synth-tools",
          name: "new_helper",
          isNewItem: true,
          scan: "passed",
        },
      ],
    },
    [
      {
        server: "synth-tools",
        name: "read_item",
        itemId: "synth-tools/read_item",
        fingerprint: "sha256:read-v1",
        outcome: "allowed",
        reason: "The exact approved version matches.",
        requiresHumanApproval: false,
      },
      {
        server: "synth-tools",
        name: "write_item",
        itemId: "synth-tools/write_item",
        fingerprint: "sha256:write-v2",
        outcome: "soft-warning",
        reason:
          "The approved item changed; updates remain covered with a soft warning.",
        requiresHumanApproval: false,
      },
      {
        server: "synth-tools",
        name: "new_helper",
        itemId: "synth-tools/new_helper",
        fingerprint: "sha256:helper-v1",
        outcome: "allowed",
        reason: "The matching scope approval covers this new item.",
        requiresHumanApproval: false,
      },
    ],
  );

  // Empty vs omitted observedVersions for named tools under never-ask
  const noHistoryEvidence = {
    valid: true,
    scope: "belt",
    scopeId: scopeIdFor("belt"),
    setting: "never-ask",
    operations: ["load"],
  };
  assertNamedToolsParity(
    "named tools never-ask empty vs omitted history",
    {
      belt,
      operation: "load",
      scope: "belt",
      scopeId: scopeIdFor("belt"),
      setting: "never-ask",
      evidence: noHistoryEvidence,
      toolFacts: [
        {
          server: "synth-tools",
          name: "read_item",
          isNewItem: false,
          scan: "passed",
        },
        {
          server: "synth-tools",
          name: "write_item",
          isNewItem: false,
          scan: "failed",
        },
        {
          server: "synth-tools",
          name: "new_helper",
          isNewItem: true,
          scan: "passed",
        },
      ],
    },
    {
      belt,
      operation: "load",
      scope: "belt",
      scopeId: scopeIdFor("belt"),
      setting: "never-ask",
      evidence: {
        ...noHistoryEvidence,
        itemId: undefined,
        approvedVersion: undefined,
        observedVersions: [],
      },
      toolFacts: [
        {
          server: "synth-tools",
          name: "read_item",
          isNewItem: false,
          scan: "passed",
        },
        {
          server: "synth-tools",
          name: "write_item",
          isNewItem: false,
          scan: "failed",
        },
        {
          server: "synth-tools",
          name: "new_helper",
          isNewItem: true,
          scan: "passed",
        },
      ],
    },
    [
      {
        server: "synth-tools",
        name: "read_item",
        itemId: "synth-tools/read_item",
        fingerprint: "sha256:read-v1",
        outcome: "unverified",
        reason: "The current or approved version is missing or blank.",
        requiresHumanApproval: true,
      },
      {
        server: "synth-tools",
        name: "write_item",
        itemId: "synth-tools/write_item",
        fingerprint: "sha256:write-v2",
        outcome: "paused",
        reason: "The security scan failed; the item is paused.",
        requiresHumanApproval: true,
      },
      {
        server: "synth-tools",
        name: "new_helper",
        itemId: "synth-tools/new_helper",
        fingerprint: "sha256:helper-v1",
        outcome: "allowed",
        reason: "The matching scope approval covers this new item.",
        requiresHumanApproval: false,
      },
    ],
  );

  // Per-tool one-time evidence stays isolated across separate named tools
  const readOneTime = {
    valid: true,
    scope: "belt",
    scopeId: scopeIdFor("belt"),
    setting: "one-time",
    operations: ["load"],
    itemId: "synth-tools/read_item",
    approvedVersion: "sha256:read-v1",
  };
  assertNamedToolsParity(
    "named tools one-time per-tool evidence isolation",
    {
      belt,
      operation: "load",
      scope: "belt",
      scopeId: scopeIdFor("belt"),
      setting: "one-time",
      toolFacts: [
        {
          server: "synth-tools",
          name: "read_item",
          isNewItem: false,
          scan: "passed",
          evidence: readOneTime,
        },
        {
          server: "synth-tools",
          name: "write_item",
          isNewItem: false,
          scan: "passed",
        },
        {
          server: "synth-tools",
          name: "new_helper",
          isNewItem: true,
          scan: "passed",
          evidence: readOneTime,
        },
      ],
    },
    {
      belt,
      operation: "load",
      scope: "belt",
      scopeId: scopeIdFor("belt"),
      setting: "one-time",
      evidence: undefined,
      toolFacts: [
        {
          server: "synth-tools",
          name: "read_item",
          isNewItem: false,
          scan: "passed",
          evidence: {
            ...readOneTime,
            observedVersions: undefined,
          },
        },
        {
          server: "synth-tools",
          name: "write_item",
          isNewItem: false,
          scan: "passed",
        },
        {
          server: "synth-tools",
          name: "new_helper",
          isNewItem: true,
          scan: "passed",
          evidence: {
            ...readOneTime,
            observedVersions: undefined,
          },
        },
      ],
    },
    [
      {
        server: "synth-tools",
        name: "read_item",
        itemId: "synth-tools/read_item",
        fingerprint: "sha256:read-v1",
        outcome: "allowed",
        reason: "The exact approved version matches.",
        requiresHumanApproval: false,
      },
      {
        server: "synth-tools",
        name: "write_item",
        itemId: "synth-tools/write_item",
        fingerprint: "sha256:write-v2",
        outcome: "approval-required",
        reason: "No valid approval evidence matches this operation and scope.",
        requiresHumanApproval: true,
      },
      {
        server: "synth-tools",
        name: "new_helper",
        itemId: "synth-tools/new_helper",
        fingerprint: "sha256:helper-v1",
        outcome: "approval-required",
        reason: "No valid approval evidence matches this operation and scope.",
        requiresHumanApproval: true,
      },
    ],
  );
});
