import test from "node:test";
import assert from "node:assert/strict";
import {
  beltReviewIdentityKey,
  beltReviewRequest,
} from "../packages/picker/src/belt-review-rows.ts";
import {
  beltApprovalView,
  sortForApproval,
} from "../packages/picker/src/belt-approval.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const decision = (outcome = "approval-required") => ({
  outcome,
  reason: `${outcome} from synthetic facts`,
  requiresHumanApproval: outcome === "approval-required",
});

const fact = (identity, version, extra = {}) => ({
  identity,
  version,
  trust: "Synthetic trust",
  flags: [],
  provider: "Shared Provider",
  decision: decision("approval-required"),
  ...extra,
});

const hiddenItems = (html) =>
  [...html.matchAll(/<input type="hidden" name="item" value="([^"]+)">/g)].map(
    ([, encoded]) => JSON.parse(encoded.replaceAll("&quot;", '"')),
  );

const sharedCommit = "0123456789abcdef0123456789abcdef01234567";
const sharedFingerprint =
  "sha256:0000000000000000000000000000000000000000000000000000000000000000";

const mixedBelt = {
  format_version: 1,
  name: "same-provider-belt",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "helper",
      repo: "github.com/example-org/shared-skills",
      path: "skills/alpha",
      commit: sharedCommit,
    },
    {
      kind: "skill",
      name: "helper",
      repo: "github.com/example-org/shared-skills",
      path: "skills/beta",
      commit: sharedCommit,
    },
    {
      kind: "skill",
      name: "unique-skill",
      repo: "github.com/example-org/shared-skills",
      path: "skills/unique",
      commit: "fedcba9876543210fedcba9876543210fedcba98",
    },
    {
      kind: "tool",
      server: "server-one",
      package: "npm:@example-org/server-one@1.0.0",
      tools: [{ name: "lookup", fingerprint: sharedFingerprint }],
    },
    {
      kind: "tool",
      server: "server-two",
      url: "https://server-two.example/mcp",
      tools: [{ name: "lookup", fingerprint: sharedFingerprint }],
    },
  ],
};

const skillAlpha = {
  kind: "skill",
  repo: "github.com/example-org/shared-skills",
  path: "skills/alpha",
};
const skillBeta = {
  kind: "skill",
  repo: "github.com/example-org/shared-skills",
  path: "skills/beta",
};
const skillUnique = {
  kind: "skill",
  repo: "github.com/example-org/shared-skills",
  path: "skills/unique",
};
const toolOne = { kind: "tool", server: "server-one", name: "lookup" };
const toolTwo = { kind: "tool", server: "server-two", name: "lookup" };

const allFacts = [
  fact(skillAlpha, sharedCommit),
  fact(skillBeta, sharedCommit),
  fact(skillUnique, "fedcba9876543210fedcba9876543210fedcba98"),
  fact(toolOne, sharedFingerprint),
  fact(toolTwo, sharedFingerprint),
];

test("distinguishes sibling skills pinned to one commit and tools across servers", () => {
  const request = beltReviewRequest(mixedBelt, "request-1", allFacts);

  assert.deepEqual(
    request.items.map((item) => item.origin),
    [
      {
        kind: "skill",
        repo: "github.com/example-org/shared-skills",
        path: "skills/alpha",
      },
      {
        kind: "skill",
        repo: "github.com/example-org/shared-skills",
        path: "skills/beta",
      },
      {
        kind: "skill",
        repo: "github.com/example-org/shared-skills",
        path: "skills/unique",
      },
      { kind: "tool", server: "server-one" },
      { kind: "tool", server: "server-two" },
    ],
  );
  assert.deepEqual(
    request.items.map((item) => item.id),
    [
      beltReviewIdentityKey(skillAlpha),
      beltReviewIdentityKey(skillBeta),
      beltReviewIdentityKey(skillUnique),
      beltReviewIdentityKey(toolOne),
      beltReviewIdentityKey(toolTwo),
    ],
  );
  assert.ok(
    request.items.every(
      (item) => item.decision.outcome === "approval-required",
    ),
  );

  const html = renderNodes(beltApprovalView(request, []).body);
  assert.match(html, /Items needing approval: 5/);
  assert.equal((html.match(/<h3>Shared Provider<\/h3>/g) ?? []).length, 1);

  assert.equal(
    (
      html.match(
        /<p>Repository: github\.com\/example-org\/shared-skills<\/p>/g,
      ) ?? []
    ).length,
    2,
  );
  assert.match(html, /<p>Folder: skills\/alpha<\/p>/);
  assert.match(html, /<p>Folder: skills\/beta<\/p>/);
  assert.doesNotMatch(html, /<p>Folder: skills\/unique<\/p>/);

  assert.match(html, /<p>Server: server-one<\/p>/);
  assert.match(html, /<p>Server: server-two<\/p>/);
  assert.doesNotMatch(html, /<a\b/);

  const ask = sortForApproval(request.items).ask;
  assert.deepEqual(
    hiddenItems(html),
    ask.map(({ id, version }) => [id, version]),
  );
});

test("keeps ordering, origins, and rendered labels identical when facts are reversed", () => {
  const forward = beltReviewRequest(mixedBelt, "request-order", allFacts);
  const reversed = beltReviewRequest(
    mixedBelt,
    "request-order",
    [...allFacts].reverse(),
  );

  assert.deepEqual(reversed, forward);
  assert.equal(
    renderNodes(beltApprovalView(reversed, []).body),
    renderNodes(beltApprovalView(forward, []).body),
  );
});

test("preserves structured origin and fails closed when a fact is missing", () => {
  const missingOne = allFacts.slice(0, -1);
  const request = beltReviewRequest(mixedBelt, "request-missing", missingOne);

  assert.equal(request.items.length, 5);
  assert.deepEqual(
    request.items.map((item) => item.origin),
    [
      {
        kind: "skill",
        repo: "github.com/example-org/shared-skills",
        path: "skills/alpha",
      },
      {
        kind: "skill",
        repo: "github.com/example-org/shared-skills",
        path: "skills/beta",
      },
      {
        kind: "skill",
        repo: "github.com/example-org/shared-skills",
        path: "skills/unique",
      },
      { kind: "tool", server: "server-one" },
      { kind: "tool", server: "server-two" },
    ],
  );
  assert.ok(
    request.items.every((item) => item.decision.outcome === "unverified"),
  );

  const html = renderNodes(beltApprovalView(request, []).body);
  assert.match(html, /Blocked items: 5/);
  assert.doesNotMatch(html, /Items needing approval/);
  assert.doesNotMatch(html, /approve-belt/);
  assert.deepEqual(hiddenItems(html), []);
});

test("renders plain escaped text for hostile ambiguous origins", () => {
  const hostileRepo = "github.com/example-org/<repo>";
  const hostilePath = "skills/<one>&two";
  const hostileServer = "server-<img src=x onerror=alert(1)>";
  const belt = {
    format_version: 1,
    name: "hostile-origin-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "shared",
        repo: hostileRepo,
        path: hostilePath,
        commit: sharedCommit,
      },
      {
        kind: "skill",
        name: "shared",
        repo: hostileRepo,
        path: "skills/other",
        commit: sharedCommit,
      },
      {
        kind: "tool",
        server: hostileServer,
        url: "https://one.example/mcp",
        tools: [{ name: "run", fingerprint: sharedFingerprint }],
      },
      {
        kind: "tool",
        server: "server-safe",
        url: "https://two.example/mcp",
        tools: [{ name: "run", fingerprint: sharedFingerprint }],
      },
    ],
  };
  const request = beltReviewRequest(belt, "request-hostile", [
    fact({ kind: "skill", repo: hostileRepo, path: hostilePath }, sharedCommit),
    fact(
      { kind: "skill", repo: hostileRepo, path: "skills/other" },
      sharedCommit,
    ),
    fact(
      { kind: "tool", server: hostileServer, name: "run" },
      sharedFingerprint,
    ),
    fact(
      { kind: "tool", server: "server-safe", name: "run" },
      sharedFingerprint,
    ),
  ]);
  const html = renderNodes(beltApprovalView(request, []).body);
  assert.match(
    html,
    /<p>Repository: github\.com\/example-org\/&lt;repo&gt;<\/p>/,
  );
  assert.match(html, /<p>Folder: skills\/&lt;one&gt;&amp;two<\/p>/);
  assert.match(
    html,
    /<p>Server: server-&lt;img src=x onerror=alert\(1\)&gt;<\/p>/,
  );
  assert.doesNotMatch(html, /<repo>|<img|<one>/);
});
