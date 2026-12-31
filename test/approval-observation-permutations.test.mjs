import assert from "node:assert/strict";
import test from "node:test";
import { decideNamedTools } from "../packages/core/src/named-tool-decisions.ts";

const SCOPE_ID = "belt:observation-permutations";
const FP = Object.fromEntries(
  ["a", "b", "c", "d", "e", "f"].map((letter) => [
    letter,
    `sha256:${letter.repeat(64)}`,
  ]),
);

const MEMBERS = [
  { server: "alpha", name: "shared", fingerprint: FP.b, isNewItem: false },
  { server: "alpha", name: "revision", fingerprint: FP.d, isNewItem: false },
  { server: "beta", name: "shared", fingerprint: FP.c, isNewItem: false },
  { server: "beta", name: "new_member", fingerprint: FP.e, isNewItem: true },
];
const id = (member) => `${member.server}/${member.name}`;

function permutations(values) {
  if (values.length < 2) return [values];
  return values.flatMap((value, index) =>
    permutations([...values.slice(0, index), ...values.slice(index + 1)]).map(
      (tail) => [value, ...tail],
    ),
  );
}

function evidence(setting, operation, observedVersions) {
  return {
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operations: [operation],
    ...(setting === "never-ask" ? { observedVersions } : {}),
  };
}

function exactEvidence(setting, operation, itemId, approvedVersion) {
  return {
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operations: [operation],
    itemId,
    approvedVersion,
  };
}

function snapshot(input) {
  return Object.fromEntries(
    decideNamedTools(input).map(({ server, name, outcome }) => [
      `${server}/${name}`,
      outcome,
    ]),
  );
}

test("named tool decisions are stable across independent history, fact, and belt permutations", async (t) => {
  const observations = [
    { itemId: "alpha/shared", version: FP.a },
    { itemId: "alpha/shared", version: FP.b },
    { itemId: "alpha/revision", version: FP.c },
    { itemId: "beta/shared", version: FP.c },
  ];
  const expectedBySetting = {
    "one-time": {
      "alpha/shared": "approval-required",
      "alpha/revision": "approval-required",
      "beta/shared": "allowed",
      "beta/new_member": "approval-required",
    },
    "one-time-plus-updates": {
      "alpha/shared": "approval-required",
      "alpha/revision": "soft-warning",
      "beta/shared": "allowed",
      "beta/new_member": "approval-required",
    },
    "never-ask": {
      "alpha/shared": "unverified",
      "alpha/revision": "soft-warning",
      "beta/shared": "allowed",
      "beta/new_member": "allowed",
    },
  };

  for (const operation of ["download", "load"]) {
    for (const setting of Object.keys(expectedBySetting)) {
      await t.test(`${operation}/${setting}`, async (subtest) => {
        const baseline = evidence(setting, operation, observations);
        const expected = expectedBySetting[setting];
        let count = 0;
        for (const beltOrder of permutations(MEMBERS)) {
          for (const factOrder of permutations(MEMBERS)) {
            for (const observationOrder of permutations(observations)) {
              const input = {
                belt: {
                  items: beltOrder.map((member) => ({
                    kind: "tool",
                    server: member.server,
                    package: `npm:example/${member.server}@1.0.0`,
                    tools: [
                      { name: member.name, fingerprint: member.fingerprint },
                    ],
                  })),
                },
                operation,
                scope: "belt",
                scopeId: SCOPE_ID,
                setting,
                evidence: {
                  ...baseline,
                  ...(setting === "never-ask"
                    ? { observedVersions: observationOrder }
                    : {}),
                },
                toolFacts: factOrder.map((member) => ({
                  server: member.server,
                  name: member.name,
                  isNewItem: member.isNewItem,
                  scan: "passed",
                  ...(id(member) === "beta/shared"
                    ? {
                        evidence: exactEvidence(
                          setting,
                          operation,
                          "beta/shared",
                          FP.c,
                        ),
                      }
                    : id(member) === "alpha/revision"
                      ? {
                          evidence: exactEvidence(
                            setting,
                            operation,
                            "alpha/revision",
                            FP.c,
                          ),
                        }
                      : {}),
                })),
              };
              assert.deepEqual(snapshot(input), expected);
              count += 1;
            }
          }
        }
        assert.equal(count, 13824);

        const noEvidence = {
          belt: inputBelt(),
          operation,
          scope: "belt",
          scopeId: SCOPE_ID,
          setting,
          toolFacts: MEMBERS.filter(
            (member) => id(member) !== "alpha/revision",
          ).map((member) => ({
            server: member.server,
            name: member.name,
            isNewItem: member.isNewItem,
            scan: "passed",
          })),
        };
        assert.equal(snapshot(noEvidence)["alpha/revision"], "unverified");
      });
    }
  }
});

test("a failed scan pauses the affected named tool under every setting", async (t) => {
  for (const operation of ["download", "load"]) {
    for (const setting of Object.keys({
      "one-time": true,
      "one-time-plus-updates": true,
      "never-ask": true,
    })) {
      await t.test(`${operation}/${setting}`, () => {
        const member = MEMBERS[2];
        const input = {
          belt: {
            items: inputBelt().items.filter(
              (entry) =>
                entry.server === member.server &&
                entry.tools[0].name === member.name,
            ),
          },
          operation,
          scope: "belt",
          scopeId: SCOPE_ID,
          setting,
          evidence: evidence(setting, operation, [
            { itemId: id(member), version: member.fingerprint },
          ]),
          toolFacts: [
            {
              server: member.server,
              name: member.name,
              isNewItem: false,
              scan: "failed",
              evidence: exactEvidence(
                setting,
                operation,
                id(member),
                member.fingerprint,
              ),
            },
          ],
        };
        assert.equal(snapshot(input)[id(member)], "paused");
      });
    }
  }
});

function inputBelt() {
  return {
    items: MEMBERS.map((member) => ({
      kind: "tool",
      server: member.server,
      package: `npm:example/${member.server}@1.0.0`,
      tools: [{ name: member.name, fingerprint: member.fingerprint }],
    })),
  };
}
