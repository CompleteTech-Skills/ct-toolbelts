import test from "node:test";
import assert from "node:assert/strict";
import {
  beltReviewProgress,
  beltReviewProgressView,
  summarizeBeltReviewRequest,
  UNKNOWN_PROVIDER_LABEL,
} from "../packages/picker/src/belt-review-progress.ts";
import {
  beltReviewIdentityKey,
  beltReviewRequest,
} from "../packages/picker/src/belt-review-rows.ts";
import { readBeltApproval } from "../packages/picker/src/belt-approval.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const decision = (outcome, reason = `${outcome} from supplied facts`) => ({
  outcome,
  reason,
  requiresHumanApproval:
    outcome === "approval-required" ||
    outcome === "paused" ||
    outcome === "unverified",
});

const skillId = (repo, path) => ({ kind: "skill", repo, path });
const toolId = (server, name) => ({ kind: "tool", server, name });

const fact = (identity, version, extra = {}) => ({
  identity,
  version,
  trust: "Verified trust",
  flags: [],
  provider: "Provider",
  decision: decision("approval-required"),
  ...extra,
});

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

test("counts individual named tools in a multi-tool server separately and keeps totals consistent", () => {
  const belt = {
    format_version: 1,
    name: "multi-tool-belt",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "suite-server",
        package: "npm:@acme/suite@1.0.0",
        tools: [
          { name: "read_file", fingerprint: "fp-read" },
          { name: "write_file", fingerprint: "fp-write" },
          { name: "delete_file", fingerprint: "fp-delete" },
        ],
      },
    ],
  };
  const facts = [
    fact(toolId("suite-server", "read_file"), "fp-read", {
      provider: "Acme Tools",
      decision: decision("allowed"),
    }),
    fact(toolId("suite-server", "write_file"), "fp-write", {
      provider: "Acme Tools",
      decision: decision("approval-required"),
    }),
    fact(toolId("suite-server", "delete_file"), "fp-delete", {
      provider: "Acme Tools",
      decision: decision("paused", "The security scan failed."),
    }),
  ];

  const request = beltReviewRequest(belt, "req-multi", facts);
  const progress = beltReviewProgress(belt, "req-multi", facts);
  assert.deepEqual(progress, summarizeBeltReviewRequest(request));

  assert.equal(progress.total, 3);
  assert.equal(progress.needsDecision, 1);
  assert.equal(progress.covered, 1);
  assert.equal(progress.paused, 1);
  assert.equal(progress.unverified, 0);
  assert.equal(progress.blocked, 1);
  assert.equal(progress.hasApprovalQuestions, true);
  assert.equal(progress.providers.length, 1);

  const acme = progress.providers[0];
  assert.equal(acme.provider, "Acme Tools");
  assert.equal(acme.total, 3);
  assert.equal(acme.needsDecision, 1);
  assert.equal(acme.covered, 1);
  assert.equal(acme.paused, 1);
  assert.deepEqual(
    acme.pausedItems.map(({ id, name, reason }) => ({ id, name, reason })),
    [
      {
        id: beltReviewIdentityKey(toolId("suite-server", "delete_file")),
        name: "delete_file",
        reason: "The security scan failed.",
      },
    ],
  );
  assert.equal(
    acme.summary,
    "Acme Tools: 1 item needs a decision, 1 item already covered, 1 item paused (tool: delete_file).",
  );

  const html = renderNodes(beltReviewProgressView(request, []).body);
  assert.match(html, /Progress by provider \(1\)/);
  assert.match(html, /Total rows: 3/);
  assert.match(html, /Covered items: 1/);
  assert.match(html, /Blocked items: 1/);
  assert.match(html, /Items needing approval: 1/);
  assert.equal(countOccurrences(html, 'name="item"'), 1);
  assert.match(html, /fp-write/);
  assert.doesNotMatch(html, /name="item" value="[^"]*fp-read/);
  assert.doesNotMatch(html, /name="item" value="[^"]*fp-delete/);
});

test("places unknown provider last and preserves mixed outcomes under the same provider", () => {
  const belt = {
    format_version: 1,
    name: "mixed-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "alpha-covered",
        repo: "github.com/acme/skills",
        path: "alpha-covered",
        commit: "commit-1",
      },
      {
        kind: "skill",
        name: "alpha-soft",
        repo: "github.com/acme/skills",
        path: "alpha-soft",
        commit: "commit-2",
      },
      {
        kind: "skill",
        name: "alpha-ask",
        repo: "github.com/acme/skills",
        path: "alpha-ask",
        commit: "commit-3",
      },
      {
        kind: "skill",
        name: "alpha-paused",
        repo: "github.com/acme/skills",
        path: "alpha-paused",
        commit: "commit-4",
      },
      {
        kind: "tool",
        server: "beta-server",
        url: "https://beta.example",
        tools: [
          { name: "beta_ask", fingerprint: "fp-beta-ask" },
          { name: "beta_paused", fingerprint: "fp-beta-paused" },
        ],
      },
      {
        kind: "skill",
        name: "unknown-ask",
        repo: "github.com/other/skills",
        path: "unknown-ask",
        commit: "commit-5",
      },
    ],
  };
  const facts = [
    fact(skillId("github.com/acme/skills", "alpha-covered"), "commit-1", {
      provider: "Alpha",
      decision: decision("allowed"),
    }),
    fact(skillId("github.com/acme/skills", "alpha-soft"), "commit-2", {
      provider: "Alpha",
      decision: decision("soft-warning", "Updated under existing grant."),
    }),
    fact(skillId("github.com/acme/skills", "alpha-ask"), "commit-3", {
      provider: "Alpha",
      decision: decision("approval-required"),
    }),
    fact(skillId("github.com/acme/skills", "alpha-paused"), "commit-4", {
      provider: "Alpha",
      decision: decision("paused", "Scan failed for alpha-paused."),
    }),
    fact(toolId("beta-server", "beta_ask"), "fp-beta-ask", {
      provider: "Beta",
      decision: decision("approval-required"),
    }),
    fact(toolId("beta-server", "beta_paused"), "fp-beta-paused", {
      provider: "Beta",
      decision: decision("paused", "Scan failed for beta_paused."),
    }),
    fact(skillId("github.com/other/skills", "unknown-ask"), "commit-5", {
      provider: null,
      decision: decision("approval-required"),
    }),
  ];

  const request = beltReviewRequest(belt, "req-mixed", facts);
  const progress = summarizeBeltReviewRequest(request);

  assert.deepEqual(
    progress.providers.map((group) => group.label),
    ["Alpha", "Beta", UNKNOWN_PROVIDER_LABEL],
  );
  assert.equal(
    progress.providers.reduce((sum, group) => sum + group.total, 0),
    request.items.length,
  );
  assert.equal(progress.total, 7);
  assert.equal(progress.needsDecision, 3);
  assert.equal(progress.covered, 2);
  assert.equal(progress.paused, 2);

  const [alpha, beta, unknown] = progress.providers;
  assert.deepEqual(
    {
      total: alpha.total,
      needsDecision: alpha.needsDecision,
      covered: alpha.covered,
      paused: alpha.paused,
      summary: alpha.summary,
    },
    {
      total: 4,
      needsDecision: 1,
      covered: 2,
      paused: 1,
      summary:
        "Alpha: 1 item needs a decision, 2 items already covered, 1 item paused (skill: alpha-paused).",
    },
  );
  assert.deepEqual(
    {
      total: beta.total,
      needsDecision: beta.needsDecision,
      covered: beta.covered,
      paused: beta.paused,
      summary: beta.summary,
    },
    {
      total: 2,
      needsDecision: 1,
      covered: 0,
      paused: 1,
      summary:
        "Beta: 1 item needs a decision, 0 items already covered, 1 item paused (tool: beta_paused).",
    },
  );
  assert.deepEqual(
    {
      provider: unknown.provider,
      label: unknown.label,
      total: unknown.total,
      needsDecision: unknown.needsDecision,
      covered: unknown.covered,
      paused: unknown.paused,
      summary: unknown.summary,
    },
    {
      provider: null,
      label: UNKNOWN_PROVIDER_LABEL,
      total: 1,
      needsDecision: 1,
      covered: 0,
      paused: 0,
      summary:
        "Provider not known: 1 item needs a decision, 0 items already covered, 0 items paused.",
    },
  );

  // Submission rules remain unchanged: covered items are excluded and only ask items are accepted.
  const html = renderNodes(beltReviewProgressView(request, []).body);
  assert.equal(countOccurrences(html, 'name="item"'), 3);
  assert.doesNotMatch(html, /name="item" value="[^"]*commit-1/);
  assert.doesNotMatch(html, /name="item" value="[^"]*commit-2/);
  assert.doesNotMatch(html, /name="item" value="[^"]*commit-4/);
  assert.doesNotMatch(html, /name="item" value="[^"]*fp-beta-paused/);

  const accepted = readBeltApproval(
    {
      request: ["req-mixed"],
      item: [
        JSON.stringify([
          beltReviewIdentityKey(skillId("github.com/acme/skills", "alpha-ask")),
          "commit-3",
        ]),
        JSON.stringify([
          beltReviewIdentityKey(toolId("beta-server", "beta_ask")),
          "fp-beta-ask",
        ]),
        JSON.stringify([
          beltReviewIdentityKey(
            skillId("github.com/other/skills", "unknown-ask"),
          ),
          "commit-5",
        ]),
      ],
    },
    request,
  );
  assert.equal(accepted.ok, true);

  const rejectedCovered = readBeltApproval(
    {
      request: ["req-mixed"],
      item: [
        JSON.stringify([
          beltReviewIdentityKey(
            skillId("github.com/acme/skills", "alpha-covered"),
          ),
          "commit-1",
        ]),
      ],
    },
    request,
  );
  assert.equal(rejectedCovered.ok, false);
});

test("refresh where the last outstanding question disappears clears approval form and updates counts", () => {
  const belt = {
    format_version: 1,
    name: "refresh-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "one",
        repo: "github.com/acme/refresh",
        path: "one",
        commit: "c1",
      },
      {
        kind: "tool",
        server: "srv",
        package: "npm:@acme/srv@1.0.0",
        tools: [{ name: "paused_tool", fingerprint: "fp-paused" }],
      },
    ],
  };

  const beforeFacts = [
    fact(skillId("github.com/acme/refresh", "one"), "c1", {
      provider: "Acme",
      decision: decision("approval-required"),
    }),
    fact(toolId("srv", "paused_tool"), "fp-paused", {
      provider: "Acme",
      decision: decision("paused", "Still paused."),
    }),
  ];
  const beforeRequest = beltReviewRequest(belt, "req-before", beforeFacts);
  const beforeProgress = summarizeBeltReviewRequest(beforeRequest);
  const beforeView = beltReviewProgressView(beforeRequest, []);

  assert.equal(beforeProgress.needsDecision, 1);
  assert.equal(beforeProgress.covered, 0);
  assert.equal(beforeProgress.paused, 1);
  assert.equal(beforeProgress.hasApprovalQuestions, true);
  assert.equal(beforeView.announcement, "1 items need approval.");
  assert.match(renderNodes(beforeView.body), /approve-belt/);

  const afterFacts = [
    fact(skillId("github.com/acme/refresh", "one"), "c1", {
      provider: "Acme",
      decision: decision("allowed"),
    }),
    fact(toolId("srv", "paused_tool"), "fp-paused", {
      provider: "Acme",
      decision: decision("paused", "Still paused."),
    }),
  ];
  const afterRequest = beltReviewRequest(belt, "req-after", afterFacts);
  const afterProgress = summarizeBeltReviewRequest(afterRequest);
  const afterView = beltReviewProgressView(afterRequest, []);
  const afterHtml = renderNodes(afterView.body);

  assert.equal(afterProgress.needsDecision, 0);
  assert.equal(afterProgress.covered, 1);
  assert.equal(afterProgress.paused, 1);
  assert.equal(afterProgress.total, 2);
  assert.equal(afterProgress.hasApprovalQuestions, false);
  assert.equal(afterView.announcement, null);
  assert.equal(
    afterProgress.providers[0].summary,
    "Acme: 0 items need a decision, 1 item already covered, 1 item paused (tool: paused_tool).",
  );
  assert.doesNotMatch(afterHtml, /approve-belt/);
  assert.doesNotMatch(afterHtml, /Items needing approval/);
  assert.match(afterHtml, /Covered items: 1/);
  assert.match(afterHtml, /Blocked items: 1/);
});

test("fail-closed unresolved review reports unverified rows without turning them into questions", () => {
  const belt = {
    format_version: 1,
    name: "incomplete-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "known",
        repo: "github.com/acme/incomplete",
        path: "known",
        commit: "c1",
      },
      {
        kind: "skill",
        name: "missing",
        repo: "github.com/acme/incomplete",
        path: "missing",
        commit: "c2",
      },
    ],
  };
  const request = beltReviewRequest(belt, "req-incomplete", [
    fact(skillId("github.com/acme/incomplete", "known"), "c1", {
      provider: "Acme",
      decision: decision("allowed"),
    }),
  ]);
  const progress = summarizeBeltReviewRequest(request);

  assert.equal(progress.total, 2);
  assert.equal(progress.needsDecision, 0);
  assert.equal(progress.covered, 0);
  assert.equal(progress.paused, 0);
  assert.equal(progress.unverified, 2);
  assert.equal(progress.blocked, 2);
  assert.equal(progress.hasApprovalQuestions, false);
  assert.deepEqual(
    progress.providers.map(({ label, total, unverified }) => ({
      label,
      total,
      unverified,
    })),
    [
      { label: "Acme", total: 1, unverified: 1 },
      { label: UNKNOWN_PROVIDER_LABEL, total: 1, unverified: 1 },
    ],
  );
  const html = renderNodes(beltReviewProgressView(request, []).body);
  assert.doesNotMatch(html, /approve-belt/);
  assert.match(html, /Blocked items: 2/);
  assert.match(html, /1 item unverified/);
});
