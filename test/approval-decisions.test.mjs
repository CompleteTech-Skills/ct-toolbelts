import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const base = Object.freeze({
  operation: "load",
  scope: "belt",
  scopeId: "belt:alpha",
  setting: "one-time",
  itemId: "skill:writer",
  currentVersion: "v1",
  isNewItem: false,
  scan: "passed",
  tableRowDisclosed: true,
});

function evidence(overrides = {}) {
  return Object.freeze({
    valid: true,
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "one-time",
    operations: Object.freeze(["download", "load"]),
    itemId: "skill:writer",
    approvedVersion: "v1",
    ...overrides,
  });
}

test("search, download, load, and unload are independent operations", () => {
  assert.equal(
    decideApproval({ ...base, operation: "search" }).outcome,
    "allowed",
  );
  assert.equal(
    decideApproval({ ...base, operation: "unload" }).outcome,
    "allowed",
  );
  assert.equal(
    decideApproval({ ...base, operation: "download" }).outcome,
    "approval-required",
  );
  assert.equal(
    decideApproval({ ...base, operation: "load" }).outcome,
    "approval-required",
  );
});

test("an exact version is allowed; a changed version asks again for one time", () => {
  assert.equal(
    decideApproval({ ...base, evidence: evidence() }).outcome,
    "allowed",
  );
  assert.equal(
    decideApproval({ ...base, currentVersion: "v2", evidence: evidence() })
      .outcome,
    "approval-required",
  );
});

test("one time plus updates warns on changed covered items and asks for additions", () => {
  const facts = { ...base, setting: "one-time-plus-updates" };
  const approval = evidence({ setting: "one-time-plus-updates" });
  assert.equal(
    decideApproval({ ...facts, currentVersion: "v2", evidence: approval })
      .outcome,
    "soft-warning",
  );
  assert.equal(
    decideApproval({ ...facts, isNewItem: true, evidence: approval }).outcome,
    "approval-required",
  );
});

test("never ask covers additions and downloads in approved non-skill scopes", () => {
  for (const scope of ["belt", "provider", "source", "organization"]) {
    const approval = evidence({
      scope,
      scopeId: `id:${scope}`,
      setting: "never-ask",
      operations: ["download", "load"],
    });
    const facts = {
      ...base,
      operation: "download",
      scope,
      scopeId: `id:${scope}`,
      setting: "never-ask",
      isNewItem: true,
    };
    assert.equal(
      decideApproval({ ...facts, evidence: approval }).outcome,
      "allowed",
      scope,
    );
  }
});

test("never ask is invalid for an individual skill", () => {
  const approval = evidence({
    scope: "skill",
    scopeId: "skill:writer",
    setting: "never-ask",
  });
  assert.equal(
    decideApproval({
      ...base,
      scope: "skill",
      scopeId: "skill:writer",
      setting: "never-ask",
      evidence: approval,
    }).outcome,
    "unverified",
  );
});

test("versions and new items follow each setting across every documented scope", () => {
  for (const scope of ["skill", "belt", "provider", "source", "organization"]) {
    for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
      const scopeId = scope === "skill" ? "skill:writer" : `${scope}:target`;
      const allowedSetting = setting !== "never-ask" || scope !== "skill";
      const approval = evidence({
        scope,
        scopeId,
        setting,
        operations: ["download", "load"],
      });
      const facts = { ...base, scope, scopeId, setting };
      const sameVersion = decideApproval({ ...facts, evidence: approval });
      const changedVersion = decideApproval({
        ...facts,
        currentVersion: "v2",
        evidence: approval,
      });
      const newItem = decideApproval({
        ...facts,
        isNewItem: true,
        evidence: approval,
      });

      if (!allowedSetting) {
        assert.equal(
          sameVersion.outcome,
          "unverified",
          `${scope}/${setting} exact`,
        );
        assert.equal(
          changedVersion.outcome,
          "unverified",
          `${scope}/${setting} changed`,
        );
        assert.equal(newItem.outcome, "unverified", `${scope}/${setting} new`);
      } else if (setting === "never-ask") {
        assert.equal(
          sameVersion.outcome,
          "allowed",
          `${scope}/${setting} exact`,
        );
        assert.equal(
          changedVersion.outcome,
          "allowed",
          `${scope}/${setting} changed`,
        );
        assert.equal(newItem.outcome, "allowed", `${scope}/${setting} new`);
      } else {
        assert.equal(
          sameVersion.outcome,
          "allowed",
          `${scope}/${setting} exact`,
        );
        assert.equal(
          changedVersion.outcome,
          setting === "one-time" ? "approval-required" : "soft-warning",
          `${scope}/${setting} changed`,
        );
        assert.equal(
          newItem.outcome,
          "approval-required",
          `${scope}/${setting} new`,
        );
      }
    }
  }
});

test("every failed scan pauses download and load under every setting", () => {
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    for (const operation of ["download", "load"]) {
      const scope = setting === "never-ask" ? "belt" : "skill";
      const approval = evidence({
        scope,
        scopeId: scope === "belt" ? "belt:alpha" : "skill:writer",
        setting,
        operations: [operation],
      });
      assert.equal(
        decideApproval({
          ...base,
          setting,
          scope,
          operation,
          scan: "failed",
          evidence: approval,
        }).outcome,
        "paused",
      );
    }
  }
});

test("a failed load scan still pauses when the approval table row is undisclosed", () => {
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const result = decideApproval({
      ...base,
      setting,
      scan: "failed",
      tableRowDisclosed: false,
      evidence: evidence({ setting }),
    });
    assert.equal(result.outcome, "paused", setting);
    assert.equal(result.tableCoverage, "unverified", setting);
    assert.equal(result.requiresHumanApproval, true, setting);
  }
});

test("all disclosed approval table cases return explanatory data", () => {
  const rows = [
    [{ ...base, evidence: evidence() }, "allowed"],
    [{ ...base, isNewItem: true, evidence: evidence() }, "approval-required"],
    [
      {
        ...base,
        currentVersion: "v2",
        setting: "one-time-plus-updates",
        evidence: evidence({ setting: "one-time-plus-updates" }),
      },
      "soft-warning",
    ],
    [{ ...base, scan: "failed" }, "paused"],
    [{ ...base, scan: "missing" }, "unverified"],
  ];
  for (const [facts, outcome] of rows) {
    const result = decideApproval(facts);
    assert.equal(result.outcome, outcome);
    assert.ok(result.reason.length > 0);
    assert.equal(typeof result.requiresHumanApproval, "boolean");
  }
});

test("scope, operation, setting, evidence, and table uncertainty never imply consent", () => {
  assert.equal(
    decideApproval({ ...base, scopeId: "belt:other", evidence: evidence() })
      .outcome,
    "approval-required",
  );
  assert.equal(
    decideApproval({ ...base, evidence: evidence({ valid: false }) }).outcome,
    "approval-required",
  );
  assert.equal(
    decideApproval({
      ...base,
      evidence: evidence({ operations: ["download"] }),
    }).outcome,
    "approval-required",
  );
  assert.equal(
    decideApproval({ ...base, tableRowDisclosed: false, evidence: evidence() })
      .outcome,
    "unverified",
  );
});

test("versioned approval requires both nonblank versions", () => {
  for (const setting of ["one-time", "one-time-plus-updates"]) {
    for (const version of [undefined, "", "   "]) {
      for (const facts of [
        {
          ...base,
          setting,
          currentVersion: version,
          evidence: evidence({ setting }),
        },
        {
          ...base,
          setting,
          evidence: evidence({ setting, approvedVersion: version }),
        },
        {
          ...base,
          setting,
          currentVersion: version,
          evidence: evidence({ setting, approvedVersion: version }),
        },
      ]) {
        const result = decideApproval(facts);
        assert.ok(["unverified", "approval-required"].includes(result.outcome));
        assert.equal(result.requiresHumanApproval, true);
      }
    }
  }
});

test("approval identities bind scope and item without blank identifiers", () => {
  for (const setting of ["one-time", "one-time-plus-updates"]) {
    for (const facts of [
      {
        ...base,
        setting,
        scopeId: " ",
        evidence: evidence({ setting, scopeId: " " }),
      },
      {
        ...base,
        setting,
        itemId: "",
        evidence: evidence({ setting, itemId: "" }),
      },
      {
        ...base,
        setting,
        itemId: "skill:other",
        evidence: evidence({ setting }),
      },
      { ...base, setting, evidence: evidence({ setting, itemId: undefined }) },
      {
        ...base,
        setting,
        scope: "skill",
        scopeId: "skill:writer",
        itemId: "skill:other",
        evidence: evidence({
          setting,
          scope: "skill",
          scopeId: "skill:writer",
          itemId: "skill:other",
        }),
      },
    ]) {
      const result = decideApproval(facts);
      assert.ok(["unverified", "approval-required"].includes(result.outcome));
      assert.equal(result.requiresHumanApproval, true);
    }
  }
  assert.equal(
    decideApproval({
      ...base,
      setting: "never-ask",
      itemId: " ",
      evidence: evidence({ setting: "never-ask" }),
    }).outcome,
    "unverified",
  );
});

test("unavailable skill setting is rejected without evidence after scan checks", () => {
  const facts = {
    ...base,
    scope: "skill",
    scopeId: "skill:writer",
    setting: "never-ask",
  };
  for (const operation of ["load", "download"]) {
    assert.equal(decideApproval({ ...facts, operation }).outcome, "unverified");
    assert.equal(
      decideApproval({ ...facts, operation, scan: "failed" }).outcome,
      "paused",
    );
    assert.equal(
      decideApproval({ ...facts, operation, scan: "missing" }).outcome,
      "unverified",
    );
  }
});

test("malformed operation evidence and uncertain facts never grant consent", () => {
  for (const facts of [
    { ...base, evidence: evidence({ operations: undefined }) },
    { ...base, evidence: evidence({ operations: "download,load" }) },
    { ...base, evidence: evidence({ operations: ["load", "invalid"] }) },
    { ...base, isNewItem: undefined, evidence: evidence() },
    { ...base, tableRowDisclosed: "yes", evidence: evidence() },
  ]) {
    const result = decideApproval(facts);
    assert.equal(result.requiresHumanApproval, true);
  }
});
