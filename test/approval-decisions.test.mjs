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
  const operations = ["search", "download", "load", "unload"];
  for (const operation of operations) {
    const facts = { ...base, operation };
    assert.equal(decideApproval(facts).outcome, "approval-required", operation);
    for (const approved of operations) {
      const result = decideApproval({
        ...facts,
        evidence: evidence({ operations: [approved] }),
      });
      assert.equal(
        result.outcome,
        operation === approved ? "allowed" : "approval-required",
        `${operation} with ${approved} approval`,
      );
    }
  }
});

test("search and unload need matching evidence but no scan or version", () => {
  for (const operation of ["search", "unload"]) {
    const facts = { ...base, operation, scan: "missing", currentVersion: "" };
    const grant = { operations: [operation], approvedVersion: undefined };
    assert.equal(
      decideApproval({ ...facts, evidence: evidence(grant) }).outcome,
      "allowed",
    );
    for (const mismatch of [
      { valid: false },
      { scopeId: "belt:other" },
      ...(operation === "unload" ? [{ itemId: "skill:other" }] : []),
      { setting: "one-time-plus-updates" },
      { operations: [operation, "unknown"] },
    ]) {
      assert.equal(
        decideApproval({
          ...facts,
          evidence: evidence({ ...grant, ...mismatch }),
        }).outcome,
        "approval-required",
      );
    }
  }
});

test("search grants match the target before any item is discovered", () => {
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const facts = {
      operation: "search",
      scope: "provider",
      scopeId: "provider:alpha",
      setting,
      tableRowDisclosed: true,
    };
    const grant = {
      valid: true,
      scope: "provider",
      scopeId: "provider:alpha",
      setting,
      operations: ["search"],
    };
    assert.equal(
      decideApproval({ ...facts, evidence: grant }).outcome,
      "allowed",
    );
    assert.equal(
      decideApproval({ ...facts, itemId: "", evidence: grant }).outcome,
      "allowed",
    );
    for (const change of [
      { scopeId: "provider:other" },
      { operations: ["load"] },
      { valid: false },
    ]) {
      assert.equal(
        decideApproval({ ...facts, evidence: { ...grant, ...change } })
          .requiresHumanApproval,
        true,
      );
    }
    assert.equal(
      decideApproval({ ...facts, scopeId: "", evidence: grant })
        .requiresHumanApproval,
      true,
    );
    assert.equal(decideApproval(facts).requiresHumanApproval, true);
  }
});

test("a first download needs approval and the subsequent load needs a passed scan", () => {
  const facts = { ...base, operation: "download", scan: "missing" };
  assert.equal(decideApproval(facts).outcome, "approval-required");
  assert.equal(
    decideApproval({ ...facts, evidence: evidence({ operations: ["load"] }) })
      .outcome,
    "approval-required",
  );
  const approved = { ...facts, evidence: evidence() };
  assert.equal(decideApproval(approved).outcome, "allowed");
  assert.equal(
    decideApproval({ ...approved, currentVersion: "v2" }).outcome,
    "approval-required",
  );
  const load = { ...approved, operation: "load" };
  assert.equal(decideApproval(load).outcome, "unverified");
  assert.equal(decideApproval({ ...load, scan: "passed" }).outcome, "allowed");
  for (const scan of ["invalid", "ambiguous", undefined]) {
    assert.equal(decideApproval({ ...approved, scan }).outcome, "unverified");
    assert.equal(decideApproval({ ...load, scan }).outcome, "unverified");
  }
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

test("one time plus updates warns on changed covered items", () => {
  const facts = { ...base, setting: "one-time-plus-updates" };
  const approval = evidence({ setting: "one-time-plus-updates" });
  assert.equal(
    decideApproval({ ...facts, currentVersion: "v2", evidence: approval })
      .outcome,
    "soft-warning",
  );
});

test("never ask covers additions and downloads in approved non-skill scopes", () => {
  for (const scope of ["belt", "provider", "source", "organization"]) {
    const approval = evidence({
      scope,
      scopeId: `id:${scope}`,
      setting: "never-ask",
      operations: ["download", "load"],
      itemId: undefined,
      approvedVersion: undefined,
    });
    const facts = {
      ...base,
      operation: "download",
      scope,
      scopeId: `id:${scope}`,
      setting: "never-ask",
      isNewItem: true,
      scan: "missing",
      evidence: approval,
    };
    assert.equal(decideApproval(facts).outcome, "allowed", scope);
    assert.equal(
      decideApproval({
        ...facts,
        evidence: { ...approval, operations: ["load"] },
      }).outcome,
      "allowed",
      scope,
    );
    assert.equal(
      decideApproval({ ...facts, operation: "load" }).outcome,
      "unverified",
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
          changedVersion.requiresHumanApproval,
          setting === "one-time",
        );
        assert.equal(newItem.outcome, "allowed", `${scope}/${setting} new`);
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
      for (const tableRowDisclosed of [true, false]) {
        const result = decideApproval({
          ...base,
          setting,
          scope,
          scopeId: approval.scopeId,
          operation,
          scan: "failed",
          tableRowDisclosed,
          evidence: approval,
        });
        assert.equal(result.outcome, "paused", `${operation}/${setting}`);
        assert.equal(
          result.tableCoverage,
          tableRowDisclosed ? "verified" : "unverified",
        );
        assert.equal(result.requiresHumanApproval, true);
      }
    }
  }
});

test("a failed scan takes precedence over invalid facts and missing approval", () => {
  for (const operation of ["download", "load"]) {
    const facts = { ...base, operation, scan: "failed", setting: "unknown" };
    assert.equal(decideApproval(facts).outcome, "paused");
  }
});

test("all disclosed approval table cases return explanatory data", () => {
  const rows = [
    [{ ...base, evidence: evidence() }, "allowed"],
    [{ ...base, isNewItem: true, evidence: evidence() }, "allowed"],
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
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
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
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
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

test("never-ask scope retains each admitted item's observed version", () => {
  const grant = evidence({
    setting: "never-ask",
    operations: ["load"],
    itemId: undefined,
    approvedVersion: undefined,
  });
  const facts = {
    ...base,
    setting: "never-ask",
    evidence: grant,
    isNewItem: true,
  };
  assert.equal(decideApproval(facts).outcome, "allowed");
  const observedVersions = [
    { itemId: "skill:writer", version: "v1" },
    { itemId: "skill:other", version: "v7" },
  ];
  const known = {
    ...facts,
    isNewItem: false,
    evidence: { ...grant, observedVersions },
  };
  assert.equal(decideApproval(known).outcome, "allowed");
  assert.equal(
    decideApproval({ ...known, currentVersion: "v2" }).outcome,
    "soft-warning",
  );
  assert.equal(
    decideApproval({ ...known, itemId: "skill:other", currentVersion: "v7" })
      .outcome,
    "allowed",
  );
  assert.equal(
    decideApproval({ ...known, itemId: "skill:other", currentVersion: "v1" })
      .outcome,
    "soft-warning",
  );
  for (const versions of [
    undefined,
    [],
    [{ itemId: "skill:writer", version: "" }],
    [observedVersions[0], observedVersions[0]],
  ]) {
    assert.equal(
      decideApproval({
        ...known,
        evidence: { ...grant, observedVersions: versions },
      }).requiresHumanApproval,
      true,
    );
  }
  assert.equal(
    decideApproval({ ...facts, currentVersion: "" }).requiresHumanApproval,
    true,
  );
  assert.equal(
    decideApproval({ ...facts, evidence: { ...grant, operations: ["search"] } })
      .requiresHumanApproval,
    true,
  );
});

test("disabled scanners require explicit approval for each unscanned version", () => {
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const grant = evidence({ setting });
    const facts = { ...base, setting, scan: "disabled", evidence: grant };
    assert.equal(decideApproval(facts).outcome, "allowed");
    assert.match(decideApproval(facts).reason, /unscanned/);
    assert.equal(
      decideApproval({ ...facts, isNewItem: true }).outcome,
      "allowed",
    );
    assert.equal(
      decideApproval({ ...facts, currentVersion: "v2" }).outcome,
      "approval-required",
    );
    assert.equal(
      decideApproval({
        ...facts,
        evidence: { ...grant, itemId: "skill:other" },
      }).requiresHumanApproval,
      true,
    );
    assert.equal(
      decideApproval({ ...facts, scan: "missing" }).outcome,
      "unverified",
    );
    assert.equal(
      decideApproval({ ...facts, scan: "failed" }).outcome,
      "paused",
    );
  }
  const grant = evidence({
    setting: "never-ask",
    itemId: undefined,
    approvedVersion: undefined,
    operations: ["load"],
  });
  assert.equal(
    decideApproval({
      ...base,
      setting: "never-ask",
      scan: "disabled",
      isNewItem: true,
      evidence: grant,
    }).outcome,
    "approval-required",
  );
});

test("new items require exact item, operation and version approval", () => {
  for (const setting of ["one-time", "one-time-plus-updates"]) {
    for (const operation of ["load", "download"]) {
      const facts = {
        ...base,
        setting,
        operation,
        itemId: "skill:new",
        isNewItem: true,
      };
      assert.equal(decideApproval(facts).outcome, "approval-required");
      const grant = evidence({
        setting,
        itemId: "skill:new",
        operations: [operation],
      });
      assert.equal(
        decideApproval({ ...facts, evidence: grant }).outcome,
        "allowed",
      );
      for (const mismatch of [
        { itemId: "skill:other" },
        { operations: [operation === "load" ? "download" : "load"] },
        { approvedVersion: "v2" },
        { approvedVersion: undefined },
        { scopeId: "belt:other" },
      ]) {
        const result = decideApproval({
          ...facts,
          evidence: { ...grant, ...mismatch },
        });
        assert.equal(
          result.requiresHumanApproval,
          true,
          `${setting}/${operation}`,
        );
      }
    }
  }
});
