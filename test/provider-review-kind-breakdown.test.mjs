import test from "node:test";
import assert from "node:assert/strict";
import {
  beltReviewKindBreakdown,
  beltReviewKindBreakdownView,
  providerReviewKindBreakdownNodes,
  reconcileBeltReviewKindBreakdown,
  reconcileProviderKindBreakdown,
  summarizeProviderReviewKindBreakdown,
} from "../packages/picker/src/provider-review-kind-breakdown.ts";
import {
  summarizeBeltReviewRequest,
  UNKNOWN_PROVIDER_LABEL,
} from "../packages/picker/src/belt-review-progress.ts";
import {
  beltReviewIdentityKey,
  beltReviewRequest,
} from "../packages/picker/src/belt-review-rows.ts";
import {
  beltApprovalView,
  providerDisplayLabels,
  providerGroupKey,
  readBeltApproval,
} from "../packages/picker/src/belt-approval.ts";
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

function hiddenItemValues(html) {
  return [...html.matchAll(/name="item" value="([^"]*)"/g)].map(
    ([, value]) => value,
  );
}

test("separates equally named tools and skills with different outcomes and reconciles every subtotal", () => {
  const belt = {
    format_version: 1,
    name: "mixed-same-name-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "search",
        repo: "github.com/acme/skills",
        path: "skills/search",
        commit: "c-search",
      },
      {
        kind: "skill",
        name: "deploy",
        repo: "github.com/acme/skills",
        path: "skills/deploy",
        commit: "c-deploy",
      },
      {
        kind: "tool",
        server: "acme-mcp",
        package: "npm:@acme/mcp@1.0.0",
        tools: [
          { name: "search", fingerprint: "fp-search" },
          { name: "deploy", fingerprint: "fp-deploy" },
          { name: "audit", fingerprint: "fp-audit" },
        ],
      },
    ],
  };

  const facts = [
    fact(skillId("github.com/acme/skills", "skills/search"), "c-search", {
      provider: "Acme",
      decision: decision("allowed"),
    }),
    fact(skillId("github.com/acme/skills", "skills/deploy"), "c-deploy", {
      provider: "Acme",
      decision: decision("paused", "Security hold on deploy skill."),
    }),
    fact(toolId("acme-mcp", "search"), "fp-search", {
      provider: "Acme",
      decision: decision("approval-required"),
    }),
    fact(toolId("acme-mcp", "deploy"), "fp-deploy", {
      provider: "Acme",
      decision: decision("soft-warning", "Minor update under existing grant."),
    }),
    fact(toolId("acme-mcp", "audit"), "fp-audit", {
      provider: "Acme",
      decision: decision("paused", "Security hold on audit tool."),
    }),
  ];

  const request = beltReviewRequest(belt, "req-same-name", facts);
  const progress = summarizeBeltReviewRequest(request);
  const breakdown = beltReviewKindBreakdown(belt, "req-same-name", facts);

  assert.deepEqual(breakdown, summarizeProviderReviewKindBreakdown(request));
  assert.equal(breakdown.readOnly, true);
  assert.equal(breakdown.reconciled, true);
  assert.equal(reconcileBeltReviewKindBreakdown(breakdown), true);
  assert.equal(Object.isFrozen(breakdown), true);
  assert.equal(Object.isFrozen(breakdown.providers), true);

  assert.equal(breakdown.total, progress.total);
  assert.equal(breakdown.needsDecision, progress.needsDecision);
  assert.equal(breakdown.covered, progress.covered);
  assert.equal(breakdown.paused, progress.paused);
  assert.equal(breakdown.unverified, progress.unverified);
  assert.equal(breakdown.blocked, progress.blocked);
  assert.equal(breakdown.hasApprovalQuestions, true);

  assert.deepEqual(breakdown.byKind, {
    total: { skill: 2, tool: 3 },
    needsDecision: { skill: 0, tool: 1 },
    covered: { skill: 1, tool: 1 },
    paused: { skill: 1, tool: 1 },
    unverified: { skill: 0, tool: 0 },
    blocked: { skill: 1, tool: 1 },
  });

  assert.equal(breakdown.providers.length, 1);
  const acme = breakdown.providers[0];
  assert.equal(acme.provider, "Acme");
  assert.equal(acme.label, "Acme");
  assert.equal(acme.summary, progress.providers[0].summary);
  assert.equal(acme.reconciled, true);
  assert.equal(reconcileProviderKindBreakdown(acme), true);
  assert.equal(acme.total, 5);
  assert.deepEqual(acme.byKind, {
    total: { skill: 2, tool: 3 },
    needsDecision: { skill: 0, tool: 1 },
    covered: { skill: 1, tool: 1 },
    paused: { skill: 1, tool: 1 },
    unverified: { skill: 0, tool: 0 },
    blocked: { skill: 1, tool: 1 },
  });
  assert.equal(
    acme.kindSummary,
    "Skills: 0 need a decision, 1 covered, 1 blocked (1 paused, 0 unverified), 2 total. Tools: 1 needs a decision, 1 covered, 1 blocked (1 paused, 0 unverified), 3 total.",
  );

  // Reconciliation helper catches drifted subtotals.
  const tampered = {
    ...acme,
    byKind: {
      ...acme.byKind,
      needsDecision: { skill: 1, tool: 1 },
    },
  };
  assert.equal(reconcileProviderKindBreakdown(tampered), false);
  assert.equal(
    reconcileBeltReviewKindBreakdown({
      ...breakdown,
      providers: [tampered],
    }),
    false,
  );
});

test("places unknown providers last and keeps colliding named provider separate", () => {
  const belt = {
    format_version: 1,
    name: "unknown-collision-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "unknown-skill",
        repo: "github.com/mystery/skills",
        path: "skills/unknown",
        commit: "c-u",
      },
      {
        kind: "tool",
        server: "mystery-mcp",
        url: "https://mystery.example",
        tools: [{ name: "unknown_tool", fingerprint: "fp-u" }],
      },
      {
        kind: "skill",
        name: "named-skill",
        repo: "github.com/named/skills",
        path: "skills/named",
        commit: "c-n",
      },
      {
        kind: "tool",
        server: "alpha-mcp",
        url: "https://alpha.example",
        tools: [{ name: "alpha_tool", fingerprint: "fp-a" }],
      },
    ],
  };

  const facts = [
    fact(skillId("github.com/mystery/skills", "skills/unknown"), "c-u", {
      provider: null,
      decision: decision("approval-required"),
    }),
    fact(toolId("mystery-mcp", "unknown_tool"), "fp-u", {
      provider: null,
      decision: decision("paused", "Paused tool."),
    }),
    fact(skillId("github.com/named/skills", "skills/named"), "c-n", {
      provider: UNKNOWN_PROVIDER_LABEL,
      decision: decision("allowed"),
    }),
    fact(toolId("alpha-mcp", "alpha_tool"), "fp-a", {
      provider: "Alpha",
      decision: decision("approval-required"),
    }),
  ];

  const request = beltReviewRequest(belt, "req-unknown", facts);
  const labels = providerDisplayLabels(request.items);
  const breakdown = summarizeProviderReviewKindBreakdown(request);

  assert.equal(breakdown.reconciled, true);
  assert.deepEqual(
    breakdown.providers.map((group) => group.provider),
    ["Alpha", UNKNOWN_PROVIDER_LABEL, null],
  );

  const alpha = breakdown.providers[0];
  const named = breakdown.providers[1];
  const unknown = breakdown.providers[2];

  assert.equal(
    named.label,
    labels.get(providerGroupKey(UNKNOWN_PROVIDER_LABEL)),
  );
  assert.equal(unknown.label, labels.get(providerGroupKey(null)));
  assert.notEqual(named.label, unknown.label);

  assert.deepEqual(alpha.byKind.total, { skill: 0, tool: 1 });
  assert.deepEqual(named.byKind, {
    total: { skill: 1, tool: 0 },
    needsDecision: { skill: 0, tool: 0 },
    covered: { skill: 1, tool: 0 },
    paused: { skill: 0, tool: 0 },
    unverified: { skill: 0, tool: 0 },
    blocked: { skill: 0, tool: 0 },
  });
  assert.deepEqual(unknown.byKind, {
    total: { skill: 1, tool: 1 },
    needsDecision: { skill: 1, tool: 0 },
    covered: { skill: 0, tool: 0 },
    paused: { skill: 0, tool: 1 },
    unverified: { skill: 0, tool: 0 },
    blocked: { skill: 0, tool: 1 },
  });
});

test("counts several named tools on one server individually across all outcomes", () => {
  const request = {
    requestId: "req-suite",
    belt: "multi-tool-server-belt",
    items: [
      {
        id: beltReviewIdentityKey(toolId("suite-server", "read_doc")),
        kind: "tool",
        name: "read_doc",
        version: "fp-read",
        provider: "Suite",
        trust: "Verified trust",
        flags: [],
        decision: decision("allowed"),
        origin: { kind: "tool", server: "suite-server" },
      },
      {
        id: beltReviewIdentityKey(toolId("suite-server", "write_doc")),
        kind: "tool",
        name: "write_doc",
        version: "fp-write",
        provider: "Suite",
        trust: "Verified trust",
        flags: [],
        decision: decision("approval-required"),
        origin: { kind: "tool", server: "suite-server" },
      },
      {
        id: beltReviewIdentityKey(toolId("suite-server", "export_doc")),
        kind: "tool",
        name: "export_doc",
        version: "fp-export",
        provider: "Suite",
        trust: "Verified trust",
        flags: [],
        decision: decision("approval-required"),
        origin: { kind: "tool", server: "suite-server" },
      },
      {
        id: beltReviewIdentityKey(toolId("suite-server", "delete_doc")),
        kind: "tool",
        name: "delete_doc",
        version: "fp-delete",
        provider: "Suite",
        trust: "Verified trust",
        flags: [],
        decision: decision("paused", "Scan failed."),
        origin: { kind: "tool", server: "suite-server" },
      },
      {
        id: beltReviewIdentityKey(toolId("suite-server", "verify_doc")),
        kind: "tool",
        name: "verify_doc",
        version: "fp-verify",
        provider: "Suite",
        trust: "Not verified",
        flags: [],
        decision: decision("unverified", "Missing fingerprint."),
        origin: { kind: "tool", server: "suite-server" },
      },
    ],
  };

  const breakdown = summarizeProviderReviewKindBreakdown(request);
  assert.equal(breakdown.reconciled, true);
  assert.equal(breakdown.total, 5);
  assert.deepEqual(breakdown.byKind, {
    total: { skill: 0, tool: 5 },
    needsDecision: { skill: 0, tool: 2 },
    covered: { skill: 0, tool: 1 },
    paused: { skill: 0, tool: 1 },
    unverified: { skill: 0, tool: 1 },
    blocked: { skill: 0, tool: 2 },
  });
  assert.equal(breakdown.providers[0].total, 5);
  assert.equal(
    breakdown.providers[0].kindSummary,
    "Skills: 0 need a decision, 0 covered, 0 blocked (0 paused, 0 unverified), 0 total. Tools: 2 need a decision, 1 covered, 2 blocked (1 paused, 1 unverified), 5 total.",
  );
});

test("refresh exchanging a covered skill for a pending tool updates kind counts without mutating prior snapshot", () => {
  const beforeBelt = {
    format_version: 1,
    name: "refresh-exchange-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "shared-helper",
        repo: "github.com/acme/refresh",
        path: "skills/shared-helper",
        commit: "c-before",
      },
      {
        kind: "tool",
        server: "acme-srv",
        package: "npm:@acme/srv@1.0.0",
        tools: [{ name: "paused_op", fingerprint: "fp-paused" }],
      },
    ],
  };
  const beforeFacts = [
    fact(
      skillId("github.com/acme/refresh", "skills/shared-helper"),
      "c-before",
      {
        provider: "Acme",
        decision: decision("allowed"),
      },
    ),
    fact(toolId("acme-srv", "paused_op"), "fp-paused", {
      provider: "Acme",
      decision: decision("paused", "Still paused."),
    }),
  ];

  const afterBelt = {
    format_version: 1,
    name: "refresh-exchange-belt",
    version: "1.1.0",
    items: [
      {
        kind: "tool",
        server: "acme-srv",
        package: "npm:@acme/srv@1.1.0",
        tools: [
          { name: "shared-helper", fingerprint: "fp-new-tool" },
          { name: "paused_op", fingerprint: "fp-paused" },
        ],
      },
    ],
  };
  const afterFacts = [
    fact(toolId("acme-srv", "shared-helper"), "fp-new-tool", {
      provider: "Acme",
      decision: decision("approval-required"),
    }),
    fact(toolId("acme-srv", "paused_op"), "fp-paused", {
      provider: "Acme",
      decision: decision("paused", "Still paused."),
    }),
  ];

  const beforeReq = beltReviewRequest(beforeBelt, "req-before", beforeFacts);
  const before = summarizeProviderReviewKindBreakdown(beforeReq);
  const beforeView = beltReviewKindBreakdownView(beforeReq, []);
  const beforeHtml = renderNodes(beforeView.body);

  assert.equal(before.reconciled, true);
  assert.equal(before.total, 2);
  assert.equal(before.hasApprovalQuestions, false);
  assert.equal(beforeView.announcement, null);
  assert.deepEqual(before.providers[0].byKind, {
    total: { skill: 1, tool: 1 },
    needsDecision: { skill: 0, tool: 0 },
    covered: { skill: 1, tool: 0 },
    paused: { skill: 0, tool: 1 },
    unverified: { skill: 0, tool: 0 },
    blocked: { skill: 0, tool: 1 },
  });
  assert.doesNotMatch(beforeHtml, /approve-belt/);

  const afterReq = beltReviewRequest(afterBelt, "req-after", afterFacts);
  const after = summarizeProviderReviewKindBreakdown(afterReq);
  const afterView = beltReviewKindBreakdownView(afterReq, []);
  const afterHtml = renderNodes(afterView.body);

  assert.equal(after.reconciled, true);
  assert.equal(after.total, 2);
  assert.equal(after.hasApprovalQuestions, true);
  assert.equal(afterView.announcement, "1 items need approval.");
  assert.deepEqual(after.providers[0].byKind, {
    total: { skill: 0, tool: 2 },
    needsDecision: { skill: 0, tool: 1 },
    covered: { skill: 0, tool: 0 },
    paused: { skill: 0, tool: 1 },
    unverified: { skill: 0, tool: 0 },
    blocked: { skill: 0, tool: 1 },
  });
  assert.match(afterHtml, /approve-belt/);
  assert.equal(countOccurrences(afterHtml, 'name="item"'), 1);

  // Earlier snapshot stayed immutable.
  assert.equal(before.hasApprovalQuestions, false);
  assert.deepEqual(before.providers[0].byKind.covered, { skill: 1, tool: 0 });
  assert.deepEqual(before.providers[0].byKind.needsDecision, {
    skill: 0,
    tool: 0,
  });
});

test("preserves one screen and existing questions without creating or recording approvals", () => {
  const belt = {
    format_version: 1,
    name: "preserve-screen-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "lint",
        repo: "github.com/acme/tools",
        path: "skills/lint",
        commit: "c-lint",
      },
      {
        kind: "skill",
        name: "format",
        repo: "github.com/acme/tools",
        path: "skills/format",
        commit: "c-format",
      },
      {
        kind: "tool",
        server: "acme-mcp",
        package: "npm:@acme/mcp@1.0.0",
        tools: [
          { name: "lint", fingerprint: "fp-lint" },
          { name: "scan", fingerprint: "fp-scan" },
        ],
      },
    ],
  };
  const facts = [
    fact(skillId("github.com/acme/tools", "skills/lint"), "c-lint", {
      provider: "Acme",
      decision: decision("approval-required"),
    }),
    fact(skillId("github.com/acme/tools", "skills/format"), "c-format", {
      provider: "Acme",
      decision: decision("allowed"),
    }),
    fact(toolId("acme-mcp", "lint"), "fp-lint", {
      provider: "Acme",
      decision: decision("approval-required"),
    }),
    fact(toolId("acme-mcp", "scan"), "fp-scan", {
      provider: "Acme",
      decision: decision("paused", "Hold."),
    }),
  ];

  const request = beltReviewRequest(belt, "req-screen", facts);
  const breakdown = summarizeProviderReviewKindBreakdown(request);

  // Standalone breakdown section is strictly read-only with no forms or inputs.
  const sectionHtml = renderNodes(providerReviewKindBreakdownNodes(breakdown));
  assert.doesNotMatch(sectionHtml, /<form\b/i);
  assert.doesNotMatch(sectionHtml, /<input\b/i);
  assert.doesNotMatch(sectionHtml, /<button\b/i);
  assert.match(sectionHtml, /Progress by provider and kind \(1\)/);
  assert.match(sectionHtml, /Total rows: 4 \(2 skills, 2 tools\)/);
  assert.match(sectionHtml, /Skills: 1 needs a decision, 1 covered, 0 blocked/);
  assert.match(sectionHtml, /Tools: 1 needs a decision, 0 covered, 1 blocked/);

  // Combined screen preserves base view metadata, forms, and hidden item inputs.
  const baseView = beltApprovalView(request, []);
  const combinedView = beltReviewKindBreakdownView(request, []);
  const baseHtml = renderNodes(baseView.body);
  const combinedHtml = renderNodes(combinedView.body);

  assert.equal(combinedView.title, baseView.title);
  assert.equal(combinedView.announcement, baseView.announcement);
  assert.deepEqual(hiddenItemValues(combinedHtml), hiddenItemValues(baseHtml));
  assert.equal(countOccurrences(combinedHtml, 'value="approve-belt"'), 1);
  assert.equal(countOccurrences(combinedHtml, 'value="refuse-belt"'), 1);
  assert.match(combinedHtml, /Progress by provider and kind \(1\)/);
  assert.match(combinedHtml, /Items needing approval: 2/);
  assert.match(combinedHtml, /Covered items: 1/);
  assert.match(combinedHtml, /Blocked items: 1/);

  // Approval submission rules remain unchanged.
  const accepted = readBeltApproval(
    {
      request: ["req-screen"],
      item: [
        JSON.stringify([
          beltReviewIdentityKey(
            skillId("github.com/acme/tools", "skills/lint"),
          ),
          "c-lint",
        ]),
        JSON.stringify([
          beltReviewIdentityKey(toolId("acme-mcp", "lint")),
          "fp-lint",
        ]),
      ],
    },
    request,
  );
  assert.equal(accepted.ok, true);

  const rejectedCovered = readBeltApproval(
    {
      request: ["req-screen"],
      item: [
        JSON.stringify([
          beltReviewIdentityKey(
            skillId("github.com/acme/tools", "skills/format"),
          ),
          "c-format",
        ]),
      ],
    },
    request,
  );
  assert.equal(rejectedCovered.ok, false);
});

test("handles empty requests and fail-closed unverified rows cleanly", () => {
  const empty = summarizeProviderReviewKindBreakdown({
    requestId: "req-empty",
    belt: "empty-belt",
    items: [],
  });
  assert.equal(empty.readOnly, true);
  assert.equal(empty.reconciled, true);
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.providers, []);
  assert.deepEqual(empty.byKind.total, { skill: 0, tool: 0 });
  const emptyHtml = renderNodes(providerReviewKindBreakdownNodes(empty));
  assert.match(emptyHtml, /No items to review/i);
  assert.doesNotMatch(emptyHtml, /<form\b/i);

  const incompleteBelt = {
    format_version: 1,
    name: "incomplete-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "known-skill",
        repo: "github.com/acme/incomplete",
        path: "skills/known",
        commit: "c1",
      },
      {
        kind: "tool",
        server: "acme-mcp",
        package: "npm:@acme/mcp@1.0.0",
        tools: [{ name: "missing_tool", fingerprint: "fp-missing" }],
      },
    ],
  };
  const incomplete = beltReviewKindBreakdown(incompleteBelt, "req-incomplete", [
    fact(skillId("github.com/acme/incomplete", "skills/known"), "c1", {
      provider: "Acme",
      decision: decision("allowed"),
    }),
  ]);
  assert.equal(incomplete.reconciled, true);
  assert.equal(incomplete.total, 2);
  assert.equal(incomplete.needsDecision, 0);
  assert.equal(incomplete.covered, 0);
  assert.equal(incomplete.unverified, 2);
  assert.equal(incomplete.blocked, 2);
  assert.equal(incomplete.hasApprovalQuestions, false);
  assert.deepEqual(incomplete.byKind, {
    total: { skill: 1, tool: 1 },
    needsDecision: { skill: 0, tool: 0 },
    covered: { skill: 0, tool: 0 },
    paused: { skill: 0, tool: 0 },
    unverified: { skill: 1, tool: 1 },
    blocked: { skill: 1, tool: 1 },
  });
});
