import assert from "node:assert/strict";
import test from "node:test";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";
import { decideNamedTools } from "../packages/core/src/named-tool-decisions.ts";

const FP_OLD = `sha256:${"1".repeat(64)}`;
const FP_CURRENT = `sha256:${"2".repeat(64)}`;
const FP_STABLE = `sha256:${"3".repeat(64)}`;
const FP_ADDED = `sha256:${"4".repeat(64)}`;
const FP_FAILED = `sha256:${"5".repeat(64)}`;
const SCOPE_ID = "belt:parity-fixture";
const SETTING_CASES = [
  {
    setting: "one-time",
    changed: ["approval-required", true],
    stable: ["allowed", false],
    added: ["approval-required", true],
  },
  {
    setting: "one-time-plus-updates",
    changed: ["soft-warning", false],
    stable: ["allowed", false],
    added: ["approval-required", true],
  },
  {
    setting: "never-ask",
    changed: ["soft-warning", false],
    stable: ["allowed", false],
    added: ["allowed", false],
  },
];

function evidence(setting, itemId, approvedVersion) {
  return {
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operations: ["load"],
    ...(setting === "never-ask"
      ? {
          observedVersions: [{ itemId, version: approvedVersion ?? FP_OLD }],
        }
      : { itemId, approvedVersion }),
  };
}

function fixture(setting) {
  const toolSpecs = [
    {
      server: "alpha",
      name: "changed",
      fingerprint: FP_CURRENT,
      isNewItem: false,
      scan: "passed",
      evidence: evidence(setting, "alpha/changed", FP_OLD),
      expected: SETTING_CASES.find((item) => item.setting === setting).changed,
    },
    {
      server: "alpha",
      name: "stable",
      fingerprint: FP_STABLE,
      isNewItem: false,
      scan: "passed",
      evidence: evidence(setting, "alpha/stable", FP_STABLE),
      expected: SETTING_CASES.find((item) => item.setting === setting).stable,
    },
    {
      server: "alpha",
      name: "added",
      fingerprint: FP_ADDED,
      isNewItem: true,
      scan: "passed",
      evidence: evidence(setting, "alpha/previously-approved", FP_OLD),
      expected: SETTING_CASES.find((item) => item.setting === setting).added,
    },
    {
      server: "alpha",
      name: "no-evidence",
      fingerprint: FP_OLD,
      isNewItem: false,
      scan: "passed",
      expected: ["approval-required", true],
    },
    {
      server: "alpha",
      name: "scan-failed",
      fingerprint: FP_FAILED,
      isNewItem: false,
      scan: "failed",
      evidence: evidence(setting, "alpha/scan-failed", FP_FAILED),
      expected: ["paused", true],
    },
  ];
  const belt = {
    items: [
      {
        kind: "skill",
        name: "changed",
        repo: "github.com/example/skills",
        path: "changed",
        commit: "0123456789abcdef0123456789abcdef01234567",
      },
      {
        kind: "tool",
        server: "alpha",
        tools: toolSpecs.map(({ name, fingerprint }) => ({
          name,
          fingerprint,
        })),
      },
    ],
  };
  const sharedInput = {
    belt,
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
  };
  const named = decideNamedTools({
    ...sharedInput,
    toolFacts: toolSpecs.map(
      ({ server, name, isNewItem, scan, evidence: itemEvidence }) => ({
        server,
        name,
        isNewItem,
        scan,
        ...(itemEvidence === undefined ? {} : { evidence: itemEvidence }),
      }),
    ),
  });
  const mixed = decideMixedBelt({
    ...sharedInput,
    skillFacts: [
      {
        repo: "github.com/example/skills",
        path: "changed",
        commit: "0123456789abcdef0123456789abcdef01234567",
        isNewItem: false,
        scan: "passed",
        evidence: evidence(
          setting,
          "github.com/example/skills/changed",
          "0123456789abcdef0123456789abcdef01234567",
        ),
      },
    ],
    toolFacts: toolSpecs.map(
      ({
        server,
        name,
        fingerprint,
        isNewItem,
        scan,
        evidence: itemEvidence,
      }) => ({
        server,
        name,
        fingerprint,
        isNewItem,
        scan,
        ...(itemEvidence === undefined ? {} : { evidence: itemEvidence }),
      }),
    ),
  });
  return { toolSpecs, named, mixed };
}

test("named and mixed review agree on pure tool decisions for equivalent facts", async (t) => {
  for (const { setting } of SETTING_CASES) {
    await t.test(setting, () => {
      const { toolSpecs, named, mixed } = fixture(setting);
      const namedByIdentity = new Map(
        named.map((decision) => [
          `${decision.server}/${decision.name}`,
          decision,
        ]),
      );
      const mixedTools = mixed.filter((decision) => decision.kind === "tool");
      const mixedByIdentity = new Map(
        mixedTools.map((decision) => [decision.itemId, decision]),
      );

      assert.equal(namedByIdentity.size, toolSpecs.length);
      assert.equal(mixedByIdentity.size, toolSpecs.length);
      for (const spec of toolSpecs) {
        const identity = `${spec.server}/${spec.name}`;
        const namedDecision = namedByIdentity.get(identity);
        const mixedDecision = mixedByIdentity.get(identity);
        assert.ok(namedDecision, `named result missing ${identity}`);
        assert.ok(mixedDecision, `mixed result missing ${identity}`);

        assert.deepEqual(
          [namedDecision.outcome, namedDecision.requiresHumanApproval],
          spec.expected,
          `independent expected named decision for ${identity}`,
        );
        assert.deepEqual(
          [mixedDecision.outcome, mixedDecision.requiresHumanApproval],
          spec.expected,
          `independent expected mixed decision for ${identity}`,
        );
        assert.deepEqual(
          [namedDecision.outcome, namedDecision.requiresHumanApproval],
          [mixedDecision.outcome, mixedDecision.requiresHumanApproval],
          `parity for ${identity}`,
        );
      }

      assert.equal(mixed[0].kind, "skill");
      assert.equal(mixed[0].name, "changed");
      assert.equal(mixed[0].outcome, "allowed");
    });
  }
});
