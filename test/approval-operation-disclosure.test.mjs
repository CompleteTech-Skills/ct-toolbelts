import assert from "node:assert/strict";
import test from "node:test";
import { discloseApprovalOperations } from "../packages/core/src/approval-operation-disclosure.ts";

const settings = ["one-time", "one-time-plus-updates", "never-ask"];
const operations = ["search", "download", "load", "unload"];
const scopeId = "belt:alpha";
const itemId = "skill:alpha";
const version = "v1";

function evidence(setting, grantedOperations, overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId,
    setting,
    operations: grantedOperations,
    ...(setting === "never-ask"
      ? { observedVersions: [{ itemId, version }] }
      : { itemId, approvedVersion: version }),
    ...overrides,
  };
}

function facts(setting, operation, overrides = {}) {
  return {
    operation,
    scope: "belt",
    scopeId,
    setting,
    ...(operation === "search"
      ? {}
      : {
          itemId,
          currentVersion: version,
          isNewItem: false,
          scan: operation === "download" ? "missing" : "passed",
        }),
    ...overrides,
  };
}

function statuses(input) {
  return discloseApprovalOperations(input).map(({ operation, status }) => [
    operation,
    status,
  ]);
}

test("always returns four descriptive rows and distinguishes absent assessment", () => {
  assert.deepEqual(statuses({}), [
    ["search", "not-assessed"],
    ["download", "not-assessed"],
    ["load", "not-assessed"],
    ["unload", "not-assessed"],
  ]);
});

test("download-only evidence describes only download across all settings", () => {
  for (const setting of settings) {
    const input = Object.fromEntries(
      operations.map((operation) => [
        operation,
        facts(setting, operation, {
          evidence: evidence(setting, ["download"]),
        }),
      ]),
    );
    assert.deepEqual(
      statuses(input),
      [
        ["search", "approval-required"],
        ["download", "allowed"],
        ["load", "approval-required"],
        ["unload", "approval-required"],
      ],
      setting,
    );
  }
});

test("unchanged and updated members preserve separate operation decisions", () => {
  for (const setting of settings) {
    for (const currentVersion of ["v1", "v2"]) {
      const input = Object.fromEntries(
        ["download", "load"].map((operation) => [
          operation,
          facts(setting, operation, {
            currentVersion,
            evidence: evidence(setting, ["download", "load"]),
          }),
        ]),
      );
      const updatedStatus =
        setting === "one-time" ? "approval-required" : "update-warning";
      assert.deepEqual(
        statuses(input),
        [
          ["search", "not-assessed"],
          ["download", currentVersion === "v1" ? "allowed" : updatedStatus],
          ["load", currentVersion === "v1" ? "allowed" : updatedStatus],
          ["unload", "not-assessed"],
        ],
        `${setting}/${currentVersion}`,
      );
    }
  }
});

test("new siblings follow each setting without borrowing search-only evidence", () => {
  for (const setting of settings) {
    const input = {
      search: facts(setting, "search", {
        evidence: evidence(setting, ["search"]),
      }),
      download: facts(setting, "download", {
        itemId: "skill:sibling",
        currentVersion: "v9",
        isNewItem: true,
        evidence: evidence(setting, ["download"]),
      }),
      load: facts(setting, "load", {
        itemId: "skill:sibling",
        currentVersion: "v9",
        isNewItem: true,
        evidence: evidence(setting, ["load"]),
      }),
    };
    const newItemStatus =
      setting === "never-ask" ? "allowed" : "approval-required";
    assert.deepEqual(statuses(input), [
      ["search", "allowed"],
      ["download", newItemStatus],
      ["load", newItemStatus],
      ["unload", "not-assessed"],
    ]);
  }
});

test("incomplete and mismatched facts are uncertain instead of combined", () => {
  const missing = facts("one-time", "load", { scan: undefined });
  assert.equal(statuses({ load: missing })[2][1], "uncertain");

  const mismatched = {
    download: facts("one-time", "download"),
    load: facts("one-time", "load", { itemId: "skill:other" }),
  };
  assert.deepEqual(statuses(mismatched), [
    ["search", "not-assessed"],
    ["download", "uncertain"],
    ["load", "uncertain"],
    ["unload", "not-assessed"],
  ]);

  const differentVersions = {
    download: facts("one-time", "download"),
    load: facts("one-time", "load", { currentVersion: "v2" }),
  };
  assert.equal(statuses(differentVersions)[1][1], "uncertain");
  assert.equal(statuses(differentVersions)[2][1], "uncertain");
});

test("item and version disagreements do not change the search decision", () => {
  const search = facts("one-time", "search", {
    evidence: evidence("one-time", ["search"]),
  });
  for (const mismatch of [
    { load: facts("one-time", "load", { itemId: "skill:other" }) },
    { load: facts("one-time", "load", { currentVersion: "v2" }) },
  ]) {
    assert.deepEqual(
      statuses({
        search,
        download: facts("one-time", "download"),
        ...mismatch,
      }),
      [
        ["search", "allowed"],
        ["download", "uncertain"],
        ["load", "uncertain"],
        ["unload", "not-assessed"],
      ],
    );
  }
});

test("failed checks pause download and load under every setting", () => {
  for (const setting of settings) {
    for (const operation of ["download", "load"]) {
      const input = {
        [operation]: facts(setting, operation, {
          scan: "failed",
          evidence: evidence(setting, [operation]),
        }),
      };
      assert.equal(
        statuses(input).find(([name]) => name === operation)[1],
        "paused",
        `${setting}/${operation}`,
      );
    }
  }
});

test("failed scans stay paused when a sibling assessment disagrees", () => {
  for (const operation of ["download", "load"]) {
    const sibling = operation === "download" ? "load" : "download";
    for (const mismatch of [
      { itemId: "skill:other" },
      { currentVersion: "v2" },
    ]) {
      const input = {
        [operation]: facts("one-time", operation, { scan: "failed" }),
        [sibling]: facts("one-time", sibling, mismatch),
      };
      assert.equal(
        statuses(input).find(([name]) => name === operation)[1],
        "paused",
        `${operation}/${JSON.stringify(mismatch)}`,
      );
    }
  }
});

test("an operation key that disagrees with its facts is uncertain", () => {
  assert.equal(
    statuses({ load: facts("one-time", "download") })[2][1],
    "uncertain",
  );
});
