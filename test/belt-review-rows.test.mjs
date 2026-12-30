import test from "node:test";
import assert from "node:assert/strict";
import {
  beltReviewIdentityKey,
  beltReviewRequest,
} from "../packages/picker/src/belt-review-rows.ts";
import { beltApprovalView } from "../packages/picker/src/belt-approval.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const decision = (outcome) => ({
  outcome,
  reason: `${outcome} from supplied facts`,
  requiresHumanApproval: outcome === "approval-required",
});
const skillIdentity = {
  kind: "skill",
  repo: "github.com/acme/belt",
  path: "one",
};
const toolIdentity = (server, name) => ({ kind: "tool", server, name });
const fact = (identity, version, extra = {}) => ({
  identity,
  version,
  trust: "Verified trust",
  flags: [],
  provider: "Provider",
  decision: decision("approval-required"),
  ...extra,
});

const belt = {
  format_version: 1,
  name: "review-belt",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "One",
      repo: skillIdentity.repo,
      path: skillIdentity.path,
      commit: "commit-a",
    },
    {
      kind: "tool",
      server: "server-a",
      package: "npm:a@1.0.0",
      tools: [
        { name: "shared", fingerprint: "fingerprint-a" },
        { name: "covered", fingerprint: "fingerprint-covered" },
      ],
    },
    {
      kind: "tool",
      server: "server-b",
      url: "https://b.example",
      tools: [{ name: "shared", fingerprint: "fingerprint-b" }],
    },
  ],
};

test("joins shuffled facts by identity, expands servers, and renders the exact ask set", () => {
  const facts = [
    fact(toolIdentity("server-b", "shared"), "fingerprint-b", {
      provider: "Beta",
    }),
    fact(toolIdentity("server-a", "covered"), "fingerprint-covered", {
      provider: "Alpha",
      decision: decision("allowed"),
    }),
    fact(skillIdentity, "commit-a", {
      provider: "Alpha",
      trust: "Trusted skill",
      flags: ["reviewed"],
    }),
    fact(toolIdentity("server-a", "shared"), "fingerprint-a", {
      provider: "Alpha",
      flags: ["network"],
    }),
  ];
  const request = beltReviewRequest(belt, "request-1", facts);
  assert.deepEqual(
    request.items.map(({ id }) => id),
    [
      beltReviewIdentityKey(skillIdentity),
      beltReviewIdentityKey(toolIdentity("server-a", "shared")),
      beltReviewIdentityKey(toolIdentity("server-a", "covered")),
      beltReviewIdentityKey(toolIdentity("server-b", "shared")),
    ],
  );
  assert.equal(request.items[1].provider, "Alpha");
  assert.equal(request.items[3].provider, "Beta");
  assert.equal(request.items[1].flags[0], "network");
  assert.equal(request.items[0].trust, "Trusted skill");

  const html = renderNodes(beltApprovalView(request, []).body);
  assert.match(html, /Covered items: 1/);
  assert.match(html, /Items needing approval: 3/);
  assert.match(html, /<h3>Alpha<\/h3>[\s\S]*<h3>Beta<\/h3>/);
  assert.match(html, /fingerprint-a/);
  assert.match(html, /fingerprint-b/);
  assert.match(html, /commit-a/);
  assert.equal((html.match(/name="item"/g) ?? []).length, 3);
  assert.match(html, /fingerprint-covered/);
  assert.doesNotMatch(html, /name="item" value="[^"]*fingerprint-covered/);
});

test("an unresolved row disables the entire actionable review", () => {
  const request = beltReviewRequest(belt, "request-2", [
    fact(skillIdentity, "commit-a"),
    fact(toolIdentity("server-a", "shared"), "fingerprint-a"),
    fact(toolIdentity("server-a", "covered"), "fingerprint-covered", {
      decision: decision("allowed"),
    }),
  ]);
  assert.ok(
    request.items.every(
      ({ decision: rowDecision }) => rowDecision.outcome === "unverified",
    ),
  );
  const html = renderNodes(beltApprovalView(request, []).body);
  assert.match(html, /Blocked items: 4/);
  assert.doesNotMatch(html, /approve-belt/);
  assert.doesNotMatch(html, /Items needing approval/);
});

test("duplicate facts for one identity are ambiguous and fail closed", () => {
  const facts = [
    fact(skillIdentity, "commit-a"),
    fact(toolIdentity("server-a", "shared"), "fingerprint-a"),
    fact(toolIdentity("server-a", "covered"), "fingerprint-covered"),
    fact(toolIdentity("server-b", "shared"), "fingerprint-b"),
    fact(toolIdentity("server-b", "shared"), "fingerprint-b"),
  ];
  const request = beltReviewRequest(belt, "request-3", facts);
  assert.ok(
    request.items.every(
      ({ decision: rowDecision }) => rowDecision.outcome === "unverified",
    ),
  );
});
