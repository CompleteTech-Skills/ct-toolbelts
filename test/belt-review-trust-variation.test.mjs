import test from "node:test";
import assert from "node:assert/strict";
import { beltReviewTrustVariation } from "../packages/picker/src/belt-review-trust-variation.ts";

const item = (id, name, provider, trust, outcome, extra = {}) => ({
  id,
  kind: extra.kind ?? "skill",
  name,
  version: extra.version ?? "v1",
  provider,
  trust,
  flags: extra.flags ?? [],
  decision: {
    outcome,
    reason: `${outcome} supplied`,
    requiresHumanApproval:
      outcome === "approval-required" || outcome === "paused",
  },
});

const request = (items, requestId = "request-1") => ({
  requestId,
  belt: "Example belt",
  items,
});

test("shows distinct trust labels and keeps flags on rows across current partitions", () => {
  const result = beltReviewTrustVariation(
    request([
      item("trusted-skill", "setup", "Acme", "Trusted", "allowed", {
        kind: "skill",
        version: "commit-a",
      }),
      item("new-tool", "search", "Acme", "New", "approval-required", {
        kind: "tool",
        version: "sha256:tool-a",
        flags: ["Review needed"],
      }),
      item("paused-skill", "audit", "Acme", "Unverified", "paused", {
        flags: ["High severity"],
      }),
    ]),
  );

  assert.deepEqual(result.providers[0], {
    provider: "Acme",
    label: "Acme",
    trustLabels: [
      {
        trust: "New",
        items: [
          {
            id: "new-tool",
            kind: "tool",
            name: "search",
            version: "sha256:tool-a",
            partition: "ask",
            flags: ["Review needed"],
          },
        ],
      },
      {
        trust: "Trusted",
        items: [
          {
            id: "trusted-skill",
            kind: "skill",
            name: "setup",
            version: "commit-a",
            partition: "covered",
            flags: [],
          },
        ],
      },
      {
        trust: "Unverified",
        items: [
          {
            id: "paused-skill",
            kind: "skill",
            name: "audit",
            version: "v1",
            partition: "blocked",
            flags: ["High severity"],
          },
        ],
      },
    ],
  });
});

test("keeps equal item names under distinct providers and marks missing providers", () => {
  const result = beltReviewTrustVariation(
    request([
      item("alpha", "same-name", "Alpha", "Trusted", "allowed"),
      item("beta", "same-name", "Beta", "Community", "approval-required"),
      item("unknown", "same-name", null, "Not verified", "unverified"),
      item("literal", "other", "Provider not known", "Known label", "allowed"),
    ]),
  );

  assert.deepEqual(
    result.providers.map(({ provider, label }) => [provider, label]),
    [
      ["Alpha", "Alpha"],
      ["Beta", "Beta"],
      ["Provider not known", "Provider not known"],
      [null, "Provider not known"],
    ],
  );
  assert.equal(result.providers[0].trustLabels[0].items[0].name, "same-name");
  assert.equal(result.providers[1].trustLabels[0].items[0].name, "same-name");
  assert.equal(
    result.providers[3].trustLabels[0].items[0].partition,
    "blocked",
  );
});

test("refresh reflects a changed trust label while preserving the decision partition", () => {
  const before = item(
    "skill",
    "setup",
    "Acme",
    "Community",
    "approval-required",
  );
  const after = { ...before, trust: "Trusted source" };
  const first = beltReviewTrustVariation(request([before], "refresh-1"));
  const refreshed = beltReviewTrustVariation(request([after], "refresh-2"));

  assert.equal(first.providers[0].trustLabels[0].trust, "Community");
  assert.equal(refreshed.providers[0].trustLabels[0].trust, "Trusted source");
  assert.equal(refreshed.providers[0].trustLabels[0].items[0].partition, "ask");
  assert.deepEqual(after.decision, before.decision);
  assert.equal(before.trust, "Community");
});
