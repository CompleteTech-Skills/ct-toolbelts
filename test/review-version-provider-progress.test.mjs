import test from "node:test";
import assert from "node:assert/strict";
import {
  createReviewVersionProviderProgress,
  setReviewVersionProviderOrder,
} from "../packages/picker/src/review-version-provider-progress.ts";

const item = (id, name, version, provider, outcome, extras = {}) => ({
  id,
  kind: "skill",
  name,
  version,
  provider,
  trust: `Trust for ${id}`,
  flags: [],
  decision: {
    outcome,
    reason: `${outcome} reason for ${id}`,
    requiresHumanApproval: outcome === "approval-required",
  },
  origin: { kind: "skill", repo: "github.com/example/repo", path: id },
  ...extras,
});

test("version browsing keeps provider totals, original identities, and provider order switch", () => {
  const sharedVersion = "a".repeat(40);
  const request = {
    requestId: "review-1",
    belt: "synthetic belt",
    items: [
      item(
        "pending-one",
        "Duplicate",
        sharedVersion,
        "Acme",
        "approval-required",
        {
          flags: ["network access"],
        },
      ),
      item("covered", "Already covered", sharedVersion, "Acme", "allowed"),
      item(
        "pending-two",
        "Duplicate",
        "b".repeat(40),
        "Acme",
        "approval-required",
      ),
      item(
        "other-provider",
        "Other",
        sharedVersion,
        "Bee",
        "approval-required",
      ),
    ],
  };

  const view = createReviewVersionProviderProgress(request);
  assert.equal(view.order, "version");
  assert.deepEqual(
    view.providers.map(({ provider, total, outstanding }) => ({
      provider,
      total,
      outstanding,
    })),
    [
      { provider: "Acme", total: 3, outstanding: 2 },
      { provider: "Bee", total: 1, outstanding: 1 },
    ],
  );
  assert.equal(view.versions.length, 3);
  assert.equal(view.versions[0].version, sharedVersion);
  assert.equal(view.versions[0].providerTotal, 3);
  assert.equal(view.versions[0].outstandingQuestions.length, 1);
  assert.deepEqual(
    view.versions[0].entries.map(({ targetId }) => targetId),
    ["covered", "pending-one"],
  );
  const flagged = view.versions[0].entries.find(
    ({ targetId }) => targetId === "pending-one",
  );
  assert.deepEqual(
    { id: flagged.targetId, trust: flagged.trust, flags: flagged.flags },
    {
      id: "pending-one",
      trust: "Trust for pending-one",
      flags: ["network access"],
    },
  );
  assert.equal(view.versions[1].version, sharedVersion);
  assert.equal(view.versions[1].providerTotal, 1);
  assert.deepEqual(
    view.versions[1].entries.map(({ targetId }) => targetId),
    ["other-provider"],
  );
  assert.equal(view.questionIds.includes("covered"), false);
  assert.deepEqual(view.questionIds, [
    "pending-one",
    "pending-two",
    "other-provider",
  ]);

  const providerOrder = setReviewVersionProviderOrder(view);
  assert.equal(providerOrder.order, "provider");
  assert.deepEqual(
    providerOrder.entries.map(({ targetId }) => targetId),
    ["covered", "pending-one", "pending-two", "other-provider"],
  );
  assert.deepEqual(providerOrder.questionIds, view.questionIds);
});
