import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const SETTINGS = Object.freeze([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);

const SYNTHETIC_SCOPE = "belt";
const SYNTHETIC_SCOPE_ID = "belt:synthetic-search-transition";

const RESOLVED_ITEMS = Object.freeze([
  Object.freeze({ id: "skill:alpha", kind: "skill", version: "1.0.0" }),
  Object.freeze({ id: "skill:beta", kind: "skill", version: "2.1.0" }),
  Object.freeze({
    id: "tool:server-a/format",
    kind: "tool",
    version: "sha256:1111111111111111",
  }),
  Object.freeze({
    id: "tool:server-a/lint",
    kind: "tool",
    version: "sha256:2222222222222222",
  }),
]);

const NEW_ITEMS = Object.freeze([
  Object.freeze({ id: "skill:gamma", kind: "skill", version: "0.3.0" }),
  Object.freeze({
    id: "tool:server-a/verify",
    kind: "tool",
    version: "sha256:3333333333333333",
  }),
]);

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

function searchOnlyEvidence(setting, overrides = {}) {
  return deepFreeze({
    valid: true,
    scope: SYNTHETIC_SCOPE,
    scopeId: SYNTHETIC_SCOPE_ID,
    setting,
    operations: ["search"],
    ...overrides,
  });
}

function itemEvidence({
  setting,
  operations,
  itemId,
  approvedVersion,
  observedVersions,
}) {
  return deepFreeze({
    valid: true,
    scope: SYNTHETIC_SCOPE,
    scopeId: SYNTHETIC_SCOPE_ID,
    setting,
    operations: [...operations],
    ...(setting === "never-ask"
      ? observedVersions === undefined
        ? {}
        : { observedVersions: observedVersions.map((entry) => ({ ...entry })) }
      : {
          ...(itemId === undefined ? {} : { itemId }),
          ...(approvedVersion === undefined ? {} : { approvedVersion }),
        }),
  });
}

function assertDecision(facts, expectedOutcome, expectedHumanApproval, label) {
  const result = decideApproval(facts);
  assert.equal(Object.isFrozen(result), true, `${label}: frozen result`);
  assert.equal(result.outcome, expectedOutcome, `${label}: outcome`);
  assert.equal(
    result.requiresHumanApproval,
    expectedHumanApproval,
    `${label}: requiresHumanApproval`,
  );
  assert.ok(result.reason.length > 0, `${label}: non-empty reason`);
  return result;
}

function observedForResolved() {
  return RESOLVED_ITEMS.map((item) => ({
    itemId: item.id,
    version: item.version,
  }));
}

function changedVersionFor(item) {
  return item.kind === "skill" ? `${item.version}-next` : `${item.version}-v2`;
}

test("search-only evidence authorizes search with no resolved item and refuses invalid grants", () => {
  for (const setting of SETTINGS) {
    const grant = searchOnlyEvidence(setting);
    const noItem = deepFreeze({
      operation: "search",
      scope: SYNTHETIC_SCOPE,
      scopeId: SYNTHETIC_SCOPE_ID,
      setting,
      evidence: grant,
    });
    assertDecision(noItem, "allowed", false, `${setting}: search no item`);

    const blankItem = deepFreeze({
      ...noItem,
      itemId: "",
    });
    assertDecision(
      blankItem,
      "allowed",
      false,
      `${setting}: search blank itemId`,
    );

    const missingEvidence = deepFreeze({
      operation: "search",
      scope: SYNTHETIC_SCOPE,
      scopeId: SYNTHETIC_SCOPE_ID,
      setting,
    });
    assertDecision(
      missingEvidence,
      "approval-required",
      true,
      `${setting}: search without evidence`,
    );

    const wrongScope = deepFreeze({
      operation: "search",
      scope: SYNTHETIC_SCOPE,
      scopeId: SYNTHETIC_SCOPE_ID,
      setting,
      evidence: searchOnlyEvidence(setting, { scopeId: "belt:other" }),
    });
    assertDecision(
      wrongScope,
      "approval-required",
      true,
      `${setting}: search wrong scopeId`,
    );

    const invalidGrant = deepFreeze({
      operation: "search",
      scope: SYNTHETIC_SCOPE,
      scopeId: SYNTHETIC_SCOPE_ID,
      setting,
      evidence: searchOnlyEvidence(setting, { valid: false }),
    });
    assertDecision(
      invalidGrant,
      "approval-required",
      true,
      `${setting}: search invalid evidence`,
    );
  }
});

test("search result alone never authorizes download, load, or unload for resolved items", () => {
  for (const setting of SETTINGS) {
    const searchGrant = searchOnlyEvidence(setting);
    const searchResult = decideApproval(
      deepFreeze({
        operation: "search",
        scope: SYNTHETIC_SCOPE,
        scopeId: SYNTHETIC_SCOPE_ID,
        setting,
        evidence: searchGrant,
      }),
    );
    assert.equal(searchResult.outcome, "allowed");

    for (const item of [...RESOLVED_ITEMS, ...NEW_ITEMS]) {
      const isNewItem = NEW_ITEMS.includes(item);
      for (const operation of ["download", "load", "unload"]) {
        for (const scan of ["missing", "passed"]) {
          const facts = deepFreeze({
            operation,
            scope: SYNTHETIC_SCOPE,
            scopeId: SYNTHETIC_SCOPE_ID,
            setting,
            itemId: item.id,
            currentVersion: item.version,
            isNewItem,
            scan,
            evidence: searchGrant,
          });
          const expectedOutcome =
            operation === "load" && scan === "missing"
              ? "unverified"
              : "approval-required";
          assertDecision(
            facts,
            expectedOutcome,
            true,
            `${setting}/${item.id}/${operation}/scan=${scan} with search-only evidence`,
          );
        }
      }
    }
  }
});

test("staged download, load, and unload evidence stay independent for resolved skills and named tools", () => {
  const observed = observedForResolved();

  for (const setting of SETTINGS) {
    for (const item of RESOLVED_ITEMS) {
      const downloadGrant = itemEvidence({
        setting,
        operations: ["download"],
        itemId: item.id,
        approvedVersion: item.version,
        observedVersions: observed,
      });
      const loadGrant = itemEvidence({
        setting,
        operations: ["load"],
        itemId: item.id,
        approvedVersion: item.version,
        observedVersions: observed,
      });
      const unloadGrant = itemEvidence({
        setting,
        operations: ["unload"],
        itemId: item.id,
        approvedVersion: item.version,
        observedVersions: observed,
      });

      const baseItemFacts = {
        scope: SYNTHETIC_SCOPE,
        scopeId: SYNTHETIC_SCOPE_ID,
        setting,
        itemId: item.id,
        currentVersion: item.version,
        isNewItem: false,
      };

      // Stage 1: download-only evidence.
      assertDecision(
        deepFreeze({
          ...baseItemFacts,
          operation: "download",
          scan: "missing",
          evidence: downloadGrant,
        }),
        "allowed",
        false,
        `${setting}/${item.id}: download before scan`,
      );
      assertDecision(
        deepFreeze({
          ...baseItemFacts,
          operation: "load",
          scan: "passed",
          evidence: downloadGrant,
        }),
        "approval-required",
        true,
        `${setting}/${item.id}: download grant cannot authorize load`,
      );
      assertDecision(
        deepFreeze({
          ...baseItemFacts,
          operation: "unload",
          scan: "passed",
          evidence: downloadGrant,
        }),
        "approval-required",
        true,
        `${setting}/${item.id}: download grant cannot authorize unload`,
      );

      // Stage 2: load-only evidence (requires passed scan).
      assertDecision(
        deepFreeze({
          ...baseItemFacts,
          operation: "load",
          scan: "missing",
          evidence: loadGrant,
        }),
        "unverified",
        true,
        `${setting}/${item.id}: load without scan`,
      );
      assertDecision(
        deepFreeze({
          ...baseItemFacts,
          operation: "load",
          scan: "passed",
          evidence: loadGrant,
        }),
        "allowed",
        false,
        `${setting}/${item.id}: load with passed scan`,
      );
      assertDecision(
        deepFreeze({
          ...baseItemFacts,
          operation: "download",
          scan: "missing",
          evidence: loadGrant,
        }),
        setting === "never-ask" ? "allowed" : "approval-required",
        setting !== "never-ask",
        `${setting}/${item.id}: load grant on download`,
      );
      assertDecision(
        deepFreeze({
          ...baseItemFacts,
          operation: "unload",
          scan: "passed",
          evidence: loadGrant,
        }),
        "approval-required",
        true,
        `${setting}/${item.id}: load grant cannot authorize unload`,
      );

      // Stage 3: unload-only evidence.
      assertDecision(
        deepFreeze({
          ...baseItemFacts,
          operation: "unload",
          scan: "missing",
          evidence: unloadGrant,
        }),
        "allowed",
        false,
        `${setting}/${item.id}: unload without scan`,
      );
      assertDecision(
        deepFreeze({
          ...baseItemFacts,
          operation: "download",
          scan: "passed",
          evidence: unloadGrant,
        }),
        "approval-required",
        true,
        `${setting}/${item.id}: unload grant cannot authorize download`,
      );
      assertDecision(
        deepFreeze({
          ...baseItemFacts,
          operation: "load",
          scan: "passed",
          evidence: unloadGrant,
        }),
        "approval-required",
        true,
        `${setting}/${item.id}: unload grant cannot authorize load`,
      );
    }
  }
});

test("changed version asks again under one-time and softly warns under update-tolerant settings", () => {
  const observed = observedForResolved();

  for (const setting of SETTINGS) {
    const searchGrant = searchOnlyEvidence(setting);
    for (const item of RESOLVED_ITEMS) {
      const nextVersion = changedVersionFor(item);
      const expectedOutcome =
        setting === "one-time" ? "approval-required" : "soft-warning";
      const expectedHumanApproval = setting === "one-time";

      for (const operation of ["download", "load"]) {
        const grant = itemEvidence({
          setting,
          operations: [operation],
          itemId: item.id,
          approvedVersion: item.version,
          observedVersions: observed,
        });
        assertDecision(
          deepFreeze({
            operation,
            scope: SYNTHETIC_SCOPE,
            scopeId: SYNTHETIC_SCOPE_ID,
            setting,
            itemId: item.id,
            currentVersion: nextVersion,
            isNewItem: false,
            scan: operation === "download" ? "missing" : "passed",
            evidence: grant,
          }),
          expectedOutcome,
          expectedHumanApproval,
          `${setting}/${item.id}/${operation}: changed version`,
        );

        assertDecision(
          deepFreeze({
            operation,
            scope: SYNTHETIC_SCOPE,
            scopeId: SYNTHETIC_SCOPE_ID,
            setting,
            itemId: item.id,
            currentVersion: nextVersion,
            isNewItem: false,
            scan: "passed",
            evidence: searchGrant,
          }),
          "approval-required",
          true,
          `${setting}/${item.id}/${operation}: search-only on changed version`,
        );
      }

      // Unload is not tied to a version once unload evidence matches.
      const unloadGrant = itemEvidence({
        setting,
        operations: ["unload"],
        itemId: item.id,
        approvedVersion: item.version,
        observedVersions: observed,
      });
      assertDecision(
        deepFreeze({
          operation: "unload",
          scope: SYNTHETIC_SCOPE,
          scopeId: SYNTHETIC_SCOPE_ID,
          setting,
          itemId: item.id,
          currentVersion: nextVersion,
          isNewItem: false,
          scan: "missing",
          evidence: unloadGrant,
        }),
        "allowed",
        false,
        `${setting}/${item.id}/unload: changed version`,
      );
    }
  }
});

test("newly added result requires approval under one-time and updates, and is covered only by matching never-ask scope evidence", () => {
  const observed = observedForResolved();

  for (const setting of SETTINGS) {
    const searchGrant = searchOnlyEvidence(setting);
    for (const added of NEW_ITEMS) {
      const priorItem = RESOLVED_ITEMS[0];
      const priorDownloadGrant = itemEvidence({
        setting,
        operations: ["download"],
        itemId: priorItem.id,
        approvedVersion: priorItem.version,
        observedVersions: observed,
      });
      const priorLoadGrant = itemEvidence({
        setting,
        operations: ["load"],
        itemId: priorItem.id,
        approvedVersion: priorItem.version,
        observedVersions: observed,
      });
      const priorUnloadGrant = itemEvidence({
        setting,
        operations: ["unload"],
        itemId: priorItem.id,
        approvedVersion: priorItem.version,
        observedVersions: observed,
      });

      const baseNewFacts = {
        scope: SYNTHETIC_SCOPE,
        scopeId: SYNTHETIC_SCOPE_ID,
        setting,
        itemId: added.id,
        currentVersion: added.version,
        isNewItem: true,
      };

      // Search-only evidence never covers a newly added result.
      for (const operation of ["download", "load", "unload"]) {
        assertDecision(
          deepFreeze({
            ...baseNewFacts,
            operation,
            scan: "passed",
            evidence: searchGrant,
          }),
          "approval-required",
          true,
          `${setting}/${added.id}/${operation}: search-only on new item`,
        );
      }

      // Prior download/load grants cover new items only under never-ask.
      assertDecision(
        deepFreeze({
          ...baseNewFacts,
          operation: "download",
          scan: "missing",
          evidence: priorDownloadGrant,
        }),
        setting === "never-ask" ? "allowed" : "approval-required",
        setting !== "never-ask",
        `${setting}/${added.id}/download: prior grant`,
      );
      assertDecision(
        deepFreeze({
          ...baseNewFacts,
          operation: "load",
          scan: "passed",
          evidence: priorLoadGrant,
        }),
        setting === "never-ask" ? "allowed" : "approval-required",
        setting !== "never-ask",
        `${setting}/${added.id}/load: prior grant`,
      );
      assertDecision(
        deepFreeze({
          ...baseNewFacts,
          operation: "unload",
          scan: "missing",
          evidence: priorLoadGrant,
        }),
        "approval-required",
        true,
        `${setting}/${added.id}/unload: prior load grant`,
      );
      assertDecision(
        deepFreeze({
          ...baseNewFacts,
          operation: "unload",
          scan: "missing",
          evidence: priorUnloadGrant,
        }),
        setting === "never-ask" ? "allowed" : "approval-required",
        setting !== "never-ask",
        `${setting}/${added.id}/unload: prior unload grant`,
      );

      // Explicit approval for the new item and exact version allows that operation only.
      if (setting !== "never-ask") {
        const explicitDownload = itemEvidence({
          setting,
          operations: ["download"],
          itemId: added.id,
          approvedVersion: added.version,
        });
        assertDecision(
          deepFreeze({
            ...baseNewFacts,
            operation: "download",
            scan: "missing",
            evidence: explicitDownload,
          }),
          "allowed",
          false,
          `${setting}/${added.id}/download: explicit new item grant`,
        );
        assertDecision(
          deepFreeze({
            ...baseNewFacts,
            operation: "load",
            scan: "passed",
            evidence: explicitDownload,
          }),
          "approval-required",
          true,
          `${setting}/${added.id}/load: explicit download grant rejected`,
        );
      }
    }
  }
});

test("supplied failed scan pauses download and load under every setting and transition state", () => {
  const observed = observedForResolved();
  const cases = [
    ...RESOLVED_ITEMS.map((item) => ({
      item,
      version: item.version,
      isNewItem: false,
      label: "resolved",
    })),
    ...RESOLVED_ITEMS.map((item) => ({
      item,
      version: changedVersionFor(item),
      isNewItem: false,
      label: "changed-version",
    })),
    ...NEW_ITEMS.map((item) => ({
      item,
      version: item.version,
      isNewItem: true,
      label: "new-item",
    })),
  ];

  for (const setting of SETTINGS) {
    const searchGrant = searchOnlyEvidence(setting);
    for (const entry of cases) {
      for (const operation of ["download", "load"]) {
        const matchingGrant = itemEvidence({
          setting,
          operations: [operation],
          itemId: entry.item.id,
          approvedVersion: entry.item.version,
          observedVersions: observed,
        });
        for (const [grantLabel, evidence] of [
          ["matching", matchingGrant],
          ["search-only", searchGrant],
          ["none", undefined],
        ]) {
          assertDecision(
            deepFreeze({
              operation,
              scope: SYNTHETIC_SCOPE,
              scopeId: SYNTHETIC_SCOPE_ID,
              setting,
              itemId: entry.item.id,
              currentVersion: entry.version,
              isNewItem: entry.isNewItem,
              scan: "failed",
              ...(evidence === undefined ? {} : { evidence }),
            }),
            "paused",
            true,
            `${setting}/${entry.label}/${entry.item.id}/${operation}/${grantLabel}`,
          );
        }
      }

      // Non-versioned unload still follows unload evidence even when scan is failed.
      const unloadGrant = itemEvidence({
        setting,
        operations: ["unload"],
        itemId: entry.item.id,
        approvedVersion: entry.item.version,
        observedVersions: observed,
      });
      assertDecision(
        deepFreeze({
          operation: "unload",
          scope: SYNTHETIC_SCOPE,
          scopeId: SYNTHETIC_SCOPE_ID,
          setting,
          itemId: entry.item.id,
          currentVersion: entry.version,
          isNewItem: entry.isNewItem,
          scan: "failed",
          evidence: unloadGrant,
        }),
        "allowed",
        false,
        `${setting}/${entry.label}/${entry.item.id}/unload with failed scan`,
      );
    }
  }
});

test("re-evaluating earlier search and item snapshots produces identical results with no stored state", () => {
  const searchGrant = searchOnlyEvidence("one-time");
  const target = RESOLVED_ITEMS[0];
  const snapshots = deepFreeze([
    {
      label: "search-no-item",
      facts: {
        operation: "search",
        scope: SYNTHETIC_SCOPE,
        scopeId: SYNTHETIC_SCOPE_ID,
        setting: "one-time",
        evidence: searchGrant,
      },
      expectedOutcome: "allowed",
      expectedHumanApproval: false,
    },
    {
      label: "download-with-search-only",
      facts: {
        operation: "download",
        scope: SYNTHETIC_SCOPE,
        scopeId: SYNTHETIC_SCOPE_ID,
        setting: "one-time",
        itemId: target.id,
        currentVersion: target.version,
        isNewItem: false,
        scan: "missing",
        evidence: searchGrant,
      },
      expectedOutcome: "approval-required",
      expectedHumanApproval: true,
    },
    {
      label: "load-with-load-evidence",
      facts: {
        operation: "load",
        scope: SYNTHETIC_SCOPE,
        scopeId: SYNTHETIC_SCOPE_ID,
        setting: "one-time",
        itemId: target.id,
        currentVersion: target.version,
        isNewItem: false,
        scan: "passed",
        evidence: itemEvidence({
          setting: "one-time",
          operations: ["load"],
          itemId: target.id,
          approvedVersion: target.version,
        }),
      },
      expectedOutcome: "allowed",
      expectedHumanApproval: false,
    },
    {
      label: "failed-scan-after-load",
      facts: {
        operation: "load",
        scope: SYNTHETIC_SCOPE,
        scopeId: SYNTHETIC_SCOPE_ID,
        setting: "one-time",
        itemId: target.id,
        currentVersion: target.version,
        isNewItem: false,
        scan: "failed",
        evidence: itemEvidence({
          setting: "one-time",
          operations: ["load"],
          itemId: target.id,
          approvedVersion: target.version,
        }),
      },
      expectedOutcome: "paused",
      expectedHumanApproval: true,
    },
    {
      label: "load-without-evidence-after-prior-allows",
      facts: {
        operation: "load",
        scope: SYNTHETIC_SCOPE,
        scopeId: SYNTHETIC_SCOPE_ID,
        setting: "one-time",
        itemId: target.id,
        currentVersion: target.version,
        isNewItem: false,
        scan: "passed",
      },
      expectedOutcome: "approval-required",
      expectedHumanApproval: true,
    },
  ]);

  const initial = snapshots.map((entry) =>
    assertDecision(
      entry.facts,
      entry.expectedOutcome,
      entry.expectedHumanApproval,
      entry.label,
    ),
  );

  for (let i = snapshots.length - 1; i >= 0; i -= 1) {
    const replayed = decideApproval(snapshots[i].facts);
    assert.deepStrictEqual(
      replayed,
      initial[i],
      `replay: ${snapshots[i].label}`,
    );
  }
});
