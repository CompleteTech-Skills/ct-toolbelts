import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const FP = `sha256:${"a".repeat(64)}`;
const OTHER_FP = `sha256:${"b".repeat(64)}`;
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const OPERATIONS = ["search", "download", "load", "unload"];
const scopeId = "belt:regrouped-tools";

function belt(server) {
  const text = JSON.stringify({
    format_version: 1,
    name: "regrouped-tools",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server,
        package: `npm:@example/${server}@1.0.0`,
        tools: [{ name: "inspect", fingerprint: FP }],
      },
      {
        kind: "tool",
        server: "gamma",
        package: "npm:@example/gamma@1.0.0",
        tools: [{ name: "inspect", fingerprint: OTHER_FP }],
      },
    ],
  });
  const parsed = readBelt(text, "portable");
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  return parsed.belt;
}

function evidence(setting, itemId, version, operation) {
  return {
    valid: true,
    scope: "belt",
    scopeId,
    setting,
    operations: [operation],
    ...(setting === "never-ask"
      ? { observedVersions: [{ itemId, version }] }
      : { itemId, approvedVersion: version }),
  };
}

function facts(server, setting, operation, { failed = false } = {}) {
  const make = (toolServer, fingerprint, isNewItem = false) => ({
    server: toolServer,
    name: "inspect",
    fingerprint,
    isNewItem,
    ...(operation === "download" || operation === "load"
      ? { scan: failed && toolServer === server ? "failed" : "passed" }
      : {}),
    evidence: evidence(
      setting,
      `${toolServer}/inspect`,
      fingerprint,
      operation,
    ),
  });
  return [make(server, FP, server === "beta"), make("gamma", OTHER_FP)];
}

function decide(server, setting, operation, toolFacts, oldEvidence) {
  return decideMixedBelt({
    belt: belt(server),
    operation,
    scope: "belt",
    scopeId,
    setting,
    ...(oldEvidence === undefined ? {} : { evidence: oldEvidence }),
    skillFacts: [],
    toolFacts,
  });
}

test("regrouping a tool changes its approval identity and returning restores the original identity", () => {
  for (const setting of SETTINGS) {
    for (const operation of OPERATIONS) {
      const alphaEvidence = evidence(setting, "alpha/inspect", FP, operation);
      const gammaEvidence = evidence(
        setting,
        "gamma/inspect",
        OTHER_FP,
        operation,
      );
      const beforeFacts = [
        {
          server: "alpha",
          name: "inspect",
          fingerprint: FP,
          isNewItem: false,
          ...(operation === "download" || operation === "load"
            ? { scan: "passed" }
            : {}),
          evidence: alphaEvidence,
        },
        {
          server: "gamma",
          name: "inspect",
          fingerprint: OTHER_FP,
          isNewItem: false,
          ...(operation === "download" || operation === "load"
            ? { scan: "passed" }
            : {}),
          evidence: gammaEvidence,
        },
      ];

      const before = decide("alpha", setting, operation, beforeFacts);
      assert.deepEqual(
        before.map((row) => [row.itemId, row.outcome]),
        [
          ["alpha/inspect", "allowed"],
          ["gamma/inspect", "allowed"],
        ],
        `${setting}/${operation}: original grouping`,
      );

      const movedFacts = [
        {
          server: "beta",
          name: "inspect",
          fingerprint: FP,
          isNewItem: true,
          ...(operation === "download" || operation === "load"
            ? { scan: "passed" }
            : {}),
          evidence:
            setting === "never-ask"
              ? {
                  valid: true,
                  scope: "belt",
                  scopeId,
                  setting,
                  operations: [operation],
                  observedVersions: [{ itemId: "alpha/inspect", version: FP }],
                }
              : alphaEvidence,
        },
        beforeFacts[1],
      ];
      const moved = decide("beta", setting, operation, movedFacts);
      const movedOutcome =
        operation === "search"
          ? "allowed"
          : setting === "never-ask"
            ? "allowed"
            : "approval-required";
      assert.deepEqual(
        moved.map((row) => [row.itemId, row.outcome]),
        [
          ["beta/inspect", movedOutcome],
          ["gamma/inspect", "allowed"],
        ],
        `${setting}/${operation}: moved identity and same-named third-server tool`,
      );

      const returned = decide("alpha", setting, operation, beforeFacts);
      assert.deepEqual(
        returned.map((row) => [row.itemId, row.outcome]),
        [
          ["alpha/inspect", "allowed"],
          ["gamma/inspect", "allowed"],
        ],
        `${setting}/${operation}: restored grouping`,
      );
    }
  }
});

test("missing facts stay unverified and failed load scans pause only their tool", () => {
  const missing = decide("beta", "never-ask", "load", []);
  assert.deepEqual(
    missing.map((row) => row.outcome),
    ["unverified", "unverified"],
  );

  const failed = decide(
    "beta",
    "never-ask",
    "load",
    facts("beta", "never-ask", "load", { failed: true }),
  );
  assert.deepEqual(
    failed.map((row) => row.outcome),
    ["paused", "allowed"],
  );
});
