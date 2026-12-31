import test from "node:test";
import assert from "node:assert/strict";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";
import { mixedDecisionReviewRequest } from "../packages/picker/src/mixed-decision-review-adapter.ts";
import { beltApprovalView } from "../packages/picker/src/belt-approval.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const oldVersion = "old-commit";
const changedVersion = "new-commit";
const toolVersionA = `sha256:${"a".repeat(64)}`;
const toolVersionB = `sha256:${"b".repeat(64)}`;
const belt = {
  format_version: 1,
  name: "synthetic mixed belt",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "covered skill",
      repo: "github.com/example/review",
      path: "covered",
      commit: oldVersion,
    },
    {
      kind: "skill",
      name: "changed skill",
      repo: "github.com/example/review",
      path: "changed",
      commit: changedVersion,
    },
    {
      kind: "tool",
      server: "server-a",
      package: "npm:example-a@1.0.0",
      tools: [{ name: "shared", fingerprint: toolVersionA }],
    },
    {
      kind: "tool",
      server: "server-b",
      url: "https://example.invalid/server-b",
      tools: [{ name: "shared", fingerprint: toolVersionB }],
    },
  ],
};

const skill = (path) => ({
  kind: "skill",
  repo: "github.com/example/review",
  path,
});
const tool = (server) => ({ kind: "tool", server, name: "shared" });

function prepared() {
  const decisions = decideMixedBelt({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:synthetic",
    setting: "one-time",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:synthetic",
      setting: "one-time",
      operations: ["load"],
      itemId: "github.com/example/review/covered",
      approvedVersion: oldVersion,
    },
    skillFacts: [
      {
        repo: "github.com/example/review",
        path: "covered",
        commit: oldVersion,
        isNewItem: false,
        scan: "passed",
      },
      {
        repo: "github.com/example/review",
        path: "changed",
        commit: changedVersion,
        isNewItem: true,
        scan: "passed",
      },
    ],
    toolFacts: [
      {
        server: "server-a",
        name: "shared",
        fingerprint: toolVersionA,
        isNewItem: true,
        scan: "passed",
      },
      {
        server: "server-b",
        name: "shared",
        fingerprint: toolVersionB,
        isNewItem: true,
        scan: "passed",
      },
    ],
  });
  const attributions = [
    { identity: tool("server-b"), version: toolVersionB, provider: "Beta" },
    { identity: skill("changed"), version: changedVersion, provider: "Alpha" },
    { identity: tool("server-a"), version: toolVersionA, provider: "Alpha" },
    { identity: skill("covered"), version: oldVersion, provider: "Alpha" },
  ];
  const trustLabels = attributions.map(({ identity, version }) => ({
    identity,
    version,
    trust:
      identity.kind === "skill" ? "Verified skill" : "Verified tool server",
  }));
  const flags = attributions.map(({ identity, version }) => ({
    identity,
    version,
    flags:
      identity.kind === "tool" && identity.server === "server-b"
        ? ["network"]
        : [],
  }));
  return { decisions, attributions, trustLabels, flags };
}

test("joins reordered mixed decisions and metadata by full identity and exact version, then renders review", () => {
  const { decisions, attributions, trustLabels, flags } = prepared();
  const request = mixedDecisionReviewRequest(
    belt,
    "synthetic-request",
    decisions,
    attributions,
    trustLabels,
    flags,
  );
  const html = renderNodes(beltApprovalView(request, []).body);

  assert.deepEqual(
    decisions.map(({ outcome }) => outcome),
    ["allowed", "approval-required", "approval-required", "approval-required"],
  );
  assert.match(html, /Covered items: 1/);
  assert.match(html, /Items needing approval: 3/);
  assert.match(html, /<h3>Alpha<\/h3>[\s\S]*<h3>Beta<\/h3>/);
  assert.match(html, /Verified skill/);
  assert.match(html, /Verified tool server/);
  assert.match(html, /network/);
  assert.match(html, /sha256:aaaaaaaa/);
  assert.match(html, /sha256:bbbbbbbb/);
  assert.equal((html.match(/name="item"/g) ?? []).length, 3);
  assert.doesNotMatch(html, /name="item" value="[^\"]*old-commit/);
});

test("missing exact-version metadata and duplicate attribution preserve fail-closed review behavior", () => {
  const { decisions, attributions, trustLabels, flags } = prepared();
  const missingVersion = attributions.map((entry) =>
    entry.identity.kind === "tool" && entry.identity.server === "server-a"
      ? { ...entry, version: "sha256:wrong" }
      : entry,
  );
  for (const brokenAttributions of [
    missingVersion,
    [...attributions, attributions[0]],
  ]) {
    const request = mixedDecisionReviewRequest(
      belt,
      "synthetic-incomplete-request",
      decisions,
      brokenAttributions,
      trustLabels,
      flags,
    );
    assert.ok(
      request.items.every(({ decision }) => decision.outcome === "unverified"),
    );
    const html = renderNodes(beltApprovalView(request, []).body);
    assert.match(html, /Blocked items: 4/);
    assert.doesNotMatch(html, /approve-belt/);
  }
});
