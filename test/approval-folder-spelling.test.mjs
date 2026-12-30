import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const REPO = "github.com/example-org/spelling-skills";
const SHARED_COMMIT = "c".repeat(40);
const PRIOR_A = "a".repeat(40);
const PRIOR_B = "b".repeat(40);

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
const ALL_SETTINGS = Object.freeze([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);
const VERSIONED_OPERATIONS = Object.freeze(["download", "load"]);

const FIXTURES = Object.freeze([
  Object.freeze({
    label: "ASCII case",
    beltName: "spelling-case",
    first: Object.freeze({
      name: "lint-lower",
      path: "skills/lint-doc",
      priorVersion: PRIOR_A,
      operation: "download",
    }),
    second: Object.freeze({
      name: "lint-upper",
      path: "skills/Lint-Doc",
      priorVersion: PRIOR_B,
      operation: "load",
    }),
  }),
  Object.freeze({
    label: "hyphen vs underscore",
    beltName: "spelling-separator",
    first: Object.freeze({
      name: "lint-hyphen",
      path: "skills/lint-doc",
      priorVersion: PRIOR_A,
      operation: "download",
    }),
    second: Object.freeze({
      name: "lint-underscore",
      path: "skills/lint_doc",
      priorVersion: PRIOR_B,
      operation: "load",
    }),
  }),
  Object.freeze({
    label: "dotted segment vs nested segments",
    beltName: "spelling-dot-slash",
    first: Object.freeze({
      name: "lint-dotted",
      path: "skills/lint.doc",
      priorVersion: PRIOR_A,
      operation: "download",
    }),
    second: Object.freeze({
      name: "lint-nested",
      path: "skills/lint/doc",
      priorVersion: PRIOR_B,
      operation: "load",
    }),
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

function jsonRoundTrip(value) {
  return JSON.parse(JSON.stringify(value));
}

function itemIdFor(path) {
  return `${REPO}/${path}`;
}

function scopeIdFor(scope, beltName, path) {
  return scope === "skill" ? itemIdFor(path) : `${scope}:${beltName}`;
}

function beltYaml(fixture) {
  return [
    "format_version: 1",
    `name: ${fixture.beltName}`,
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    `    name: ${fixture.first.name}`,
    `    repo: ${REPO}`,
    `    path: ${fixture.first.path}`,
    `    commit: ${SHARED_COMMIT}`,
    "  - kind: skill",
    `    name: ${fixture.second.name}`,
    `    repo: ${REPO}`,
    `    path: ${fixture.second.path}`,
    `    commit: ${SHARED_COMMIT}`,
    "",
  ].join("\n");
}

function parseFixtureBelt(fixture) {
  const parsed = readBelt(beltYaml(fixture), "portable");
  assert.equal(
    parsed.ok,
    true,
    `expected fixture "${fixture.label}" to parse: ${JSON.stringify(parsed.ok ? [] : parsed.problems)}`,
  );
  const roundTripped = jsonRoundTrip(parsed.belt);
  assert.deepEqual(roundTripped, parsed.belt);
  return deepFreeze(roundTripped);
}

function callPure(input) {
  const frozen = deepFreeze(jsonRoundTrip(input));
  const snapshot = JSON.stringify(frozen);
  const first = decideMixedBelt(frozen);
  const second = decideMixedBelt(frozen);
  assert.deepEqual(first, second);
  assert.equal(Object.isFrozen(first), true);
  for (const decision of first) {
    assert.equal(Object.isFrozen(decision), true);
  }
  assert.equal(JSON.stringify(frozen), snapshot);
  return first;
}

function assertMatchesDirect(actual, direct, expectedMeta) {
  assert.equal(Object.isFrozen(actual), true);
  assert.deepEqual(
    {
      kind: actual.kind,
      itemId: actual.itemId,
      name: actual.name,
      version: actual.version,
      repo: actual.repo,
      path: actual.path,
      server: actual.server,
    },
    expectedMeta,
  );
  assert.equal(actual.outcome, direct.outcome);
  assert.equal(actual.reason, direct.reason);
  assert.equal(actual.requiresHumanApproval, direct.requiresHumanApproval);
}

function makeEvidence({
  scope,
  scopeId,
  setting,
  operations,
  itemId,
  approvedVersion,
  observedVersions,
}) {
  return {
    valid: true,
    scope,
    scopeId,
    setting,
    operations,
    ...(itemId === undefined ? {} : { itemId }),
    ...(approvedVersion === undefined ? {} : { approvedVersion }),
    ...(observedVersions === undefined ? {} : { observedVersions }),
  };
}

test("separate belt fixtures with look-alike folder paths parse and survive JSON round-trip with exact identities", () => {
  for (const fixture of FIXTURES) {
    const belt = parseFixtureBelt(fixture);
    assert.equal(belt.items.length, 2);
    assert.equal(belt.items[0].repo, REPO);
    assert.equal(belt.items[1].repo, REPO);
    assert.equal(belt.items[0].commit, SHARED_COMMIT);
    assert.equal(belt.items[1].commit, SHARED_COMMIT);
    assert.notEqual(belt.items[0].path, belt.items[1].path);
    assert.equal(belt.items[0].path, fixture.first.path);
    assert.equal(belt.items[1].path, fixture.second.path);
  }
});

test("distinct prior versions and operations isolate look-alike folders under fact reordering and match decideApproval", async (t) => {
  for (const fixture of FIXTURES) {
    const belt = parseFixtureBelt(fixture);
    const entries = [fixture.first, fixture.second];

    for (const scope of SCOPE_GRANT_SCOPES) {
      const scopeId = scopeIdFor(scope, fixture.beltName);
      for (const setting of ALL_SETTINGS) {
        for (const operation of VERSIONED_OPERATIONS) {
          await t.test(
            `${fixture.label} / ${scope} / ${setting} / ${operation}`,
            () => {
              const observedVersions = entries.map((entry) => ({
                itemId: itemIdFor(entry.path),
                version: entry.priorVersion,
              }));

              const facts = entries.map((entry) => ({
                repo: REPO,
                path: entry.path,
                commit: SHARED_COMMIT,
                isNewItem: false,
                scan: "passed",
                evidence: makeEvidence({
                  scope,
                  scopeId,
                  setting,
                  operations: [entry.operation],
                  ...(setting === "never-ask"
                    ? { observedVersions }
                    : {
                        itemId: itemIdFor(entry.path),
                        approvedVersion: entry.priorVersion,
                      }),
                }),
              }));

              const forward = callPure({
                belt,
                operation,
                scope,
                scopeId,
                setting,
                skillFacts: facts,
                toolFacts: [],
              });
              const reversed = callPure({
                belt,
                operation,
                scope,
                scopeId,
                setting,
                skillFacts: [...facts].reverse(),
                toolFacts: [],
              });

              assert.deepEqual(reversed, forward);

              for (let i = 0; i < entries.length; i += 1) {
                const entry = entries[i];
                const itemId = itemIdFor(entry.path);
                const direct = decideApproval({
                  operation,
                  scope,
                  scopeId,
                  setting,
                  itemId,
                  currentVersion: SHARED_COMMIT,
                  isNewItem: false,
                  scan: "passed",
                  evidence: facts[i].evidence,
                });
                assertMatchesDirect(forward[i], direct, {
                  kind: "skill",
                  itemId,
                  name: entry.name,
                  version: SHARED_COMMIT,
                  repo: REPO,
                  path: entry.path,
                  server: null,
                });

                const expectedOutcome =
                  setting === "never-ask" &&
                  operation === "download" &&
                  entry.operation === "load"
                    ? "soft-warning"
                    : entry.operation !== operation
                      ? "approval-required"
                      : setting === "one-time"
                        ? "approval-required"
                        : "soft-warning";
                assert.equal(forward[i].outcome, expectedOutcome);
              }
            },
          );
        }
      }
    }
  }
});

test("new and updated members match decideApproval across all applicable settings including skill scope", async (t) => {
  for (const fixture of FIXTURES) {
    const belt = parseFixtureBelt(fixture);
    const [newEntry, updatedEntry] = [fixture.first, fixture.second];

    // Scope-grant scopes: one-time, one-time-plus-updates, never-ask
    for (const scope of SCOPE_GRANT_SCOPES) {
      const scopeId = scopeIdFor(scope, fixture.beltName);
      for (const setting of ALL_SETTINGS) {
        await t.test(`${fixture.label} / ${scope} / ${setting}`, () => {
          const observedVersions = [
            {
              itemId: itemIdFor(updatedEntry.path),
              version: updatedEntry.priorVersion,
            },
          ];
          const scopeEvidence =
            setting === "never-ask"
              ? makeEvidence({
                  scope,
                  scopeId,
                  setting,
                  operations: ["load"],
                  observedVersions,
                })
              : undefined;

          const facts = [
            {
              repo: REPO,
              path: newEntry.path,
              commit: SHARED_COMMIT,
              isNewItem: true,
              scan: "passed",
              ...(setting === "never-ask"
                ? {}
                : {
                    evidence: makeEvidence({
                      scope,
                      scopeId,
                      setting,
                      operations: ["load"],
                      itemId: itemIdFor(updatedEntry.path),
                      approvedVersion: updatedEntry.priorVersion,
                    }),
                  }),
            },
            {
              repo: REPO,
              path: updatedEntry.path,
              commit: SHARED_COMMIT,
              isNewItem: false,
              scan: "passed",
              ...(setting === "never-ask"
                ? {}
                : {
                    evidence: makeEvidence({
                      scope,
                      scopeId,
                      setting,
                      operations: ["load"],
                      itemId: itemIdFor(updatedEntry.path),
                      approvedVersion: updatedEntry.priorVersion,
                    }),
                  }),
            },
          ];

          const result = callPure({
            belt,
            operation: "load",
            scope,
            scopeId,
            setting,
            ...(scopeEvidence ? { evidence: scopeEvidence } : {}),
            skillFacts: facts,
            toolFacts: [],
          });
          const reordered = callPure({
            belt,
            operation: "load",
            scope,
            scopeId,
            setting,
            ...(scopeEvidence ? { evidence: scopeEvidence } : {}),
            skillFacts: [...facts].reverse(),
            toolFacts: [],
          });
          assert.deepEqual(reordered, result);

          const directNew = decideApproval({
            operation: "load",
            scope,
            scopeId,
            setting,
            itemId: itemIdFor(newEntry.path),
            currentVersion: SHARED_COMMIT,
            isNewItem: true,
            scan: "passed",
            evidence: scopeEvidence ?? facts[0].evidence,
          });
          const directUpdated = decideApproval({
            operation: "load",
            scope,
            scopeId,
            setting,
            itemId: itemIdFor(updatedEntry.path),
            currentVersion: SHARED_COMMIT,
            isNewItem: false,
            scan: "passed",
            evidence: scopeEvidence ?? facts[1].evidence,
          });

          assertMatchesDirect(result[0], directNew, {
            kind: "skill",
            itemId: itemIdFor(newEntry.path),
            name: newEntry.name,
            version: SHARED_COMMIT,
            repo: REPO,
            path: newEntry.path,
            server: null,
          });
          assertMatchesDirect(result[1], directUpdated, {
            kind: "skill",
            itemId: itemIdFor(updatedEntry.path),
            name: updatedEntry.name,
            version: SHARED_COMMIT,
            repo: REPO,
            path: updatedEntry.path,
            server: null,
          });

          assert.equal(
            result[0].outcome,
            setting === "never-ask" ? "allowed" : "approval-required",
          );
          assert.equal(
            result[1].outcome,
            setting === "one-time" ? "approval-required" : "soft-warning",
          );
        });
      }
    }

    // Skill scope: one-time and one-time-plus-updates allowed; never-ask rejected closed
    for (const setting of NON_NEVER_ASK_SETTINGS) {
      await t.test(`${fixture.label} / skill / ${setting}`, () => {
        const targetId = itemIdFor(updatedEntry.path);
        const evidence = makeEvidence({
          scope: "skill",
          scopeId: targetId,
          setting,
          operations: ["load"],
          itemId: targetId,
          approvedVersion: updatedEntry.priorVersion,
        });
        const result = callPure({
          belt,
          operation: "load",
          scope: "skill",
          scopeId: targetId,
          setting,
          skillFacts: [
            {
              repo: REPO,
              path: newEntry.path,
              commit: SHARED_COMMIT,
              isNewItem: true,
              scan: "passed",
              evidence,
            },
            {
              repo: REPO,
              path: updatedEntry.path,
              commit: SHARED_COMMIT,
              isNewItem: false,
              scan: "passed",
              evidence,
            },
          ],
          toolFacts: [],
        });

        assertMatchesDirect(
          result[0],
          decideApproval({
            operation: "load",
            scope: "skill",
            scopeId: targetId,
            setting,
            itemId: itemIdFor(newEntry.path),
            currentVersion: SHARED_COMMIT,
            isNewItem: true,
            scan: "passed",
            evidence,
          }),
          {
            kind: "skill",
            itemId: itemIdFor(newEntry.path),
            name: newEntry.name,
            version: SHARED_COMMIT,
            repo: REPO,
            path: newEntry.path,
            server: null,
          },
        );
        assertMatchesDirect(
          result[1],
          decideApproval({
            operation: "load",
            scope: "skill",
            scopeId: targetId,
            setting,
            itemId: targetId,
            currentVersion: SHARED_COMMIT,
            isNewItem: false,
            scan: "passed",
            evidence,
          }),
          {
            kind: "skill",
            itemId: targetId,
            name: updatedEntry.name,
            version: SHARED_COMMIT,
            repo: REPO,
            path: updatedEntry.path,
            server: null,
          },
        );

        assert.equal(result[0].outcome, "unverified");
        assert.equal(result[0].requiresHumanApproval, true);
        assert.equal(
          result[1].outcome,
          setting === "one-time" ? "approval-required" : "soft-warning",
        );
      });
    }

    await t.test(`${fixture.label} / skill / never-ask closed`, () => {
      const targetId = itemIdFor(fixture.first.path);
      const result = callPure({
        belt,
        operation: "load",
        scope: "skill",
        scopeId: targetId,
        setting: "never-ask",
        skillFacts: [
          {
            repo: REPO,
            path: fixture.first.path,
            commit: SHARED_COMMIT,
            isNewItem: false,
            scan: "passed",
          },
          {
            repo: REPO,
            path: fixture.second.path,
            commit: SHARED_COMMIT,
            isNewItem: false,
            scan: "passed",
          },
        ],
        toolFacts: [],
      });
      for (const decision of result) {
        assert.equal(decision.outcome, "unverified");
        assert.equal(decision.requiresHumanApproval, true);
      }
    });
  }
});

test("removing one fact leaves it unverified without borrowing its sibling's history", async (t) => {
  for (const fixture of FIXTURES) {
    const belt = parseFixtureBelt(fixture);
    const entries = [fixture.first, fixture.second];

    for (const setting of ALL_SETTINGS) {
      const scopeId = scopeIdFor("belt", fixture.beltName);
      const observedVersions = entries.map((entry) => ({
        itemId: itemIdFor(entry.path),
        version: entry.priorVersion,
      }));
      const fullFacts = entries.map((entry) => ({
        repo: REPO,
        path: entry.path,
        commit: SHARED_COMMIT,
        isNewItem: false,
        scan: "passed",
        evidence: makeEvidence({
          scope: "belt",
          scopeId,
          setting,
          operations: ["load"],
          ...(setting === "never-ask"
            ? { observedVersions }
            : {
                itemId: itemIdFor(entry.path),
                approvedVersion: entry.priorVersion,
              }),
        }),
      }));

      for (let missingIndex = 0; missingIndex < 2; missingIndex += 1) {
        const presentIndex = 1 - missingIndex;
        await t.test(
          `${fixture.label} / ${setting} / missing ${entries[missingIndex].path}`,
          () => {
            const result = callPure({
              belt,
              operation: "load",
              scope: "belt",
              scopeId,
              setting,
              skillFacts: [fullFacts[presentIndex]],
              toolFacts: [],
            });

            assert.equal(result[missingIndex].outcome, "unverified");
            assert.equal(result[missingIndex].requiresHumanApproval, true);
            assert.match(result[missingIndex].reason, /missing/i);

            const presentEntry = entries[presentIndex];
            const direct = decideApproval({
              operation: "load",
              scope: "belt",
              scopeId,
              setting,
              itemId: itemIdFor(presentEntry.path),
              currentVersion: SHARED_COMMIT,
              isNewItem: false,
              scan: "passed",
              evidence: fullFacts[presentIndex].evidence,
            });
            assertMatchesDirect(result[presentIndex], direct, {
              kind: "skill",
              itemId: itemIdFor(presentEntry.path),
              name: presentEntry.name,
              version: SHARED_COMMIT,
              repo: REPO,
              path: presentEntry.path,
              server: null,
            });
          },
        );
      }
    }
  }
});

test("failed scan evidence pauses only the affected folder under every setting and uncertain evidence stays closed", async (t) => {
  for (const fixture of FIXTURES) {
    const belt = parseFixtureBelt(fixture);
    const scopeId = scopeIdFor("belt", fixture.beltName);
    const [first, second] = [fixture.first, fixture.second];

    for (const setting of ALL_SETTINGS) {
      for (const operation of VERSIONED_OPERATIONS) {
        await t.test(
          `${fixture.label} / failed / ${setting} / ${operation}`,
          () => {
            const observedVersions = [
              { itemId: itemIdFor(first.path), version: SHARED_COMMIT },
              { itemId: itemIdFor(second.path), version: SHARED_COMMIT },
            ];
            const firstEvidence = makeEvidence({
              scope: "belt",
              scopeId,
              setting,
              operations: [operation],
              ...(setting === "never-ask"
                ? { observedVersions }
                : {
                    itemId: itemIdFor(first.path),
                    approvedVersion: SHARED_COMMIT,
                  }),
            });
            const secondEvidence = makeEvidence({
              scope: "belt",
              scopeId,
              setting,
              operations: [operation],
              ...(setting === "never-ask"
                ? { observedVersions }
                : {
                    itemId: itemIdFor(second.path),
                    approvedVersion: SHARED_COMMIT,
                  }),
            });

            const result = callPure({
              belt,
              operation,
              scope: "belt",
              scopeId,
              setting,
              skillFacts: [
                {
                  repo: REPO,
                  path: first.path,
                  commit: SHARED_COMMIT,
                  isNewItem: false,
                  scan: "failed",
                  evidence: firstEvidence,
                },
                {
                  repo: REPO,
                  path: second.path,
                  commit: SHARED_COMMIT,
                  isNewItem: false,
                  scan: "passed",
                  evidence: secondEvidence,
                },
              ],
              toolFacts: [],
            });

            assert.equal(result[0].outcome, "paused");
            assert.equal(result[0].requiresHumanApproval, true);
            assertMatchesDirect(
              result[1],
              decideApproval({
                operation,
                scope: "belt",
                scopeId,
                setting,
                itemId: itemIdFor(second.path),
                currentVersion: SHARED_COMMIT,
                isNewItem: false,
                scan: "passed",
                evidence: secondEvidence,
              }),
              {
                kind: "skill",
                itemId: itemIdFor(second.path),
                name: second.name,
                version: SHARED_COMMIT,
                repo: REPO,
                path: second.path,
                server: null,
              },
            );
            assert.equal(result[1].outcome, "allowed");
          },
        );
      }
    }

    await t.test(`${fixture.label} / uncertainty closes`, () => {
      // Missing observed history for exact spelling under never-ask
      const siblingOnlyEvidence = makeEvidence({
        scope: "belt",
        scopeId,
        setting: "never-ask",
        operations: ["load"],
        observedVersions: [
          { itemId: itemIdFor(second.path), version: SHARED_COMMIT },
        ],
      });
      const missingHistory = callPure({
        belt,
        operation: "load",
        scope: "belt",
        scopeId,
        setting: "never-ask",
        evidence: siblingOnlyEvidence,
        skillFacts: [
          {
            repo: REPO,
            path: first.path,
            commit: SHARED_COMMIT,
            isNewItem: false,
            scan: "passed",
          },
          {
            repo: REPO,
            path: second.path,
            commit: SHARED_COMMIT,
            isNewItem: false,
            scan: "passed",
          },
        ],
        toolFacts: [],
      });
      assert.equal(missingHistory[0].outcome, "unverified");
      assert.equal(missingHistory[0].requiresHumanApproval, true);
      assert.equal(missingHistory[1].outcome, "allowed");

      // Duplicate facts for one folder stay unverified; sibling unaffected
      const duplicateFact = callPure({
        belt,
        operation: "load",
        scope: "belt",
        scopeId,
        setting: "never-ask",
        evidence: siblingOnlyEvidence,
        skillFacts: [
          {
            repo: REPO,
            path: first.path,
            commit: SHARED_COMMIT,
            isNewItem: false,
            scan: "passed",
          },
          {
            repo: REPO,
            path: first.path,
            commit: SHARED_COMMIT,
            isNewItem: false,
            scan: "passed",
          },
          {
            repo: REPO,
            path: second.path,
            commit: SHARED_COMMIT,
            isNewItem: false,
            scan: "passed",
          },
        ],
        toolFacts: [],
      });
      assert.equal(duplicateFact[0].outcome, "unverified");
      assert.equal(duplicateFact[0].requiresHumanApproval, true);
      assert.equal(duplicateFact[1].outcome, "allowed");

      // Ambiguous scan evidence stays unverified
      const ambiguousScan = callPure({
        belt,
        operation: "load",
        scope: "belt",
        scopeId,
        setting: "never-ask",
        evidence: siblingOnlyEvidence,
        skillFacts: [
          {
            repo: REPO,
            path: first.path,
            commit: SHARED_COMMIT,
            isNewItem: false,
            scan: "ambiguous",
          },
          {
            repo: REPO,
            path: second.path,
            commit: SHARED_COMMIT,
            isNewItem: false,
            scan: "passed",
          },
        ],
        toolFacts: [],
      });
      assert.equal(ambiguousScan[0].outcome, "unverified");
      assert.equal(ambiguousScan[0].requiresHumanApproval, true);
      assert.equal(ambiguousScan[1].outcome, "allowed");
    });
  }
});
