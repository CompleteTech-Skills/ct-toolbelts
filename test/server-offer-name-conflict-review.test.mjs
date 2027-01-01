import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import {
  readServerOfferChoicesWithNameConflictReview,
  serverOfferNameConflictReviewView,
  summarizeNameConflicts,
} from "../packages/picker/src/server-offer-name-conflict-review.ts";

const fp = (hex) => `sha256:${hex.repeat(64)}`;

function makeSkill(name = "site-check") {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit: "0123456789abcdef0123456789abcdef01234567",
  };
}

function makeBelt(items, version = "1.0.0") {
  return {
    format_version: 1,
    name: "name-conflict-review",
    version,
    description: "Synthetic belt for testing name-in-use conflict review.",
    license: "CC-BY-4.0",
    tasks: ["review name-in-use server conflicts"],
    category: "testing-and-quality",
    items,
  };
}

function sectionHtml(html, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(
    new RegExp(`<section><h2>${escaped}</h2>[\\s\\S]*?</section>`),
  );
  assert.ok(match, `expected section "${heading}" in rendered HTML`);
  return match[0];
}

function formValuesFor(plan, decisions) {
  const values = { action: [SERVER_OFFER_REVIEW_ACTION] };
  plan.offers.forEach((offer, index) => {
    if (decisions[offer.server] !== undefined) {
      values[serverOfferFieldName(index)] = [decisions[offer.server]];
    }
  });
  return values;
}

test("distinguishes a matching name with a different package version and keeps it read-only", () => {
  const belt = makeBelt([
    makeSkill("check-links"),
    {
      kind: "tool",
      server: "docs-server",
      package: "npm:@example-org/docs-server@2.1.0",
      tools: [
        { name: "fetch_doc", fingerprint: fp("1") },
        { name: "search_docs", fingerprint: fp("2") },
      ],
    },
  ]);
  const known = [
    {
      server: "docs-server",
      package: "npm:@example-org/docs-server@1.4.0",
    },
  ];
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );
  const originalBelt = structuredClone(belt);
  const originalKnown = structuredClone(known);
  const originalPlan = structuredClone(plan);

  assert.deepEqual(plan.blocked, [
    { server: "docs-server", reason: "name-in-use" },
  ]);

  const result = serverOfferNameConflictReviewView(plan, belt, known);
  assert.equal(result.hasConflicts, true);
  assert.equal(result.hasAmbiguousKnownEntries, false);
  assert.equal(result.blockedToolCount, 2);
  assert.equal(result.conflicts.length, 1);

  const conflict = result.conflicts[0];
  assert.equal(conflict.server, "docs-server");
  assert.equal(conflict.conflictKind, "package-version-change");
  assert.equal(conflict.toolStatus, "matched");
  assert.deepEqual(conflict.tools, ["fetch_doc", "search_docs"]);
  assert.equal(conflict.hasSetupChoice, false);
  assert.equal(conflict.readOnly, true);
  assert.equal(conflict.offersReplacement, false);
  assert.deepEqual(conflict.proposedOrigin, {
    kind: "package",
    ecosystem: "npm",
    packageName: "@example-org/docs-server",
    version: "2.1.0",
    raw: "npm:@example-org/docs-server@2.1.0",
  });
  assert.deepEqual(conflict.knownOrigins, [
    {
      kind: "package",
      ecosystem: "npm",
      packageName: "@example-org/docs-server",
      version: "1.4.0",
      raw: "npm:@example-org/docs-server@1.4.0",
    },
  ]);

  const html = renderPage(result.view);
  const conflictSection = sectionHtml(html, "Name-in-use conflicts");
  assert.match(conflictSection, /Package version change/);
  assert.match(conflictSection, /npm:@example-org\/docs-server/);
  assert.match(conflictSection, /2\.1\.0/);
  assert.match(conflictSection, /1\.4\.0/);
  assert.match(conflictSection, /fetch_doc/);
  assert.match(conflictSection, /search_docs/);
  assert.match(conflictSection, /no replacement is offered/i);
  assert.doesNotMatch(
    conflictSection,
    /<(input|button|select|textarea|form)\b/i,
  );

  const missingSection = sectionHtml(html, "Missing servers");
  assert.match(missingSection, /No missing servers to offer/);
  assert.doesNotMatch(missingSection, /fetch_doc/);

  assert.deepEqual(belt, originalBelt);
  assert.deepEqual(known, originalKnown);
  assert.deepEqual(plan, originalPlan);
});

test("distinguishes address changes across URLs, package-to-URL switches, and package names", () => {
  const belt = makeBelt([
    {
      kind: "tool",
      server: "url-changed",
      url: "https://new.example.org/mcp",
      tools: [{ name: "query_new", fingerprint: fp("a") }],
    },
    {
      kind: "tool",
      server: "kind-changed",
      url: "https://api.example.org/tools",
      tools: [{ name: "run_remote", fingerprint: fp("b") }],
    },
    {
      kind: "tool",
      server: "pkg-changed",
      package: "oci:ghcr.io/example-org/other-tool@1.0.0",
      tools: [{ name: "run_oci", fingerprint: fp("c") }],
    },
  ]);
  const known = [
    { server: "url-changed", url: "https://old.example.org/mcp" },
    { server: "kind-changed", package: "npm:@example-org/local-tool@1.0.0" },
    { server: "pkg-changed", package: "npm:@example-org/other-tool@1.0.0" },
  ];
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );

  const summary = summarizeNameConflicts(plan, belt, known);
  assert.equal(summary.conflicts.length, 3);
  for (const conflict of summary.conflicts) {
    assert.equal(conflict.conflictKind, "address-change");
    assert.equal(conflict.readOnly, true);
    assert.equal(conflict.offersReplacement, false);
  }
  assert.equal(summary.conflicts[0].proposedOrigin.kind, "url");
  assert.equal(summary.conflicts[0].knownOrigins[0].kind, "url");
  assert.equal(summary.conflicts[1].proposedOrigin.kind, "url");
  assert.equal(summary.conflicts[1].knownOrigins[0].kind, "package");
  assert.equal(summary.conflicts[2].proposedOrigin.ecosystem, "oci");
  assert.equal(summary.conflicts[2].knownOrigins[0].ecosystem, "npm");
});

test("handles two known entries that cannot be uniquely matched without guessing", () => {
  const belt = makeBelt([
    makeSkill("review-audit"),
    {
      kind: "tool",
      server: "shared-name",
      package: "npm:@example-org/shared@3.0.0",
      tools: [{ name: "inspect_state", fingerprint: fp("3") }],
    },
  ]);
  const known = [
    { server: "shared-name", package: "npm:@example-org/shared@1.0.0" },
    { server: "shared-name", url: "https://mirror.example.org/shared" },
  ];
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );

  const result = serverOfferNameConflictReviewView(plan, belt, known);
  assert.equal(result.hasConflicts, true);
  assert.equal(result.hasAmbiguousKnownEntries, true);
  assert.equal(result.conflicts.length, 1);

  const conflict = result.conflicts[0];
  assert.equal(conflict.conflictKind, "ambiguous-known-entries");
  assert.equal(conflict.knownOrigins.length, 2);
  assert.deepEqual(conflict.tools, ["inspect_state"]);
  assert.equal(conflict.readOnly, true);
  assert.equal(conflict.offersReplacement, false);

  const html = renderPage(result.view);
  const conflictSection = sectionHtml(html, "Name-in-use conflicts");
  assert.match(conflictSection, /Multiple known entries/);
  assert.match(conflictSection, /Known 1/);
  assert.match(conflictSection, /Known 2/);
  assert.match(conflictSection, /1\.0\.0/);
  assert.match(conflictSection, /https:\/\/mirror\.example\.org\/shared/);
  assert.match(conflictSection, /inspect_state/);
  assert.doesNotMatch(
    conflictSection,
    /<(input|button|select|textarea|form)\b/i,
  );
  assert.match(result.view.announcement ?? "", /cannot be uniquely matched/i);
});

test("reports unavailable origin details and does not guess tools when belt entries are missing or ambiguous", () => {
  const belt = makeBelt([
    {
      kind: "tool",
      server: "no-known-origin",
      package: "npm:@example-org/no-origin@1.0.0",
      tools: [{ name: "tool_a", fingerprint: fp("4") }],
    },
    {
      kind: "tool",
      server: "bad-known-origin",
      url: "https://example.org/mcp",
      tools: [{ name: "tool_b", fingerprint: fp("5") }],
    },
    {
      kind: "tool",
      server: "dup-in-belt",
      package: "npm:@example-org/dup@2.0.0",
      tools: [{ name: "dup_tool_1", fingerprint: fp("6") }],
    },
    {
      kind: "tool",
      server: "dup-in-belt",
      package: "npm:@example-org/dup@3.0.0",
      tools: [{ name: "dup_tool_2", fingerprint: fp("7") }],
    },
  ]);
  const known = [
    { server: "no-known-origin" },
    {
      server: "bad-known-origin",
      package: "npm:@example-org/both@1.0.0",
      url: "https://other.example.org/both",
    },
    { server: "dup-in-belt", package: "npm:@example-org/dup@1.0.0" },
    { server: "missing-from-belt", url: "https://old.example.org/gone" },
  ];
  const plan = {
    present: [],
    offers: [],
    blocked: [
      { server: "no-known-origin", reason: "name-in-use" },
      { server: "bad-known-origin", reason: "name-in-use" },
      { server: "dup-in-belt", reason: "name-in-use" },
      { server: "missing-from-belt", reason: "name-in-use" },
    ],
  };

  const summary = summarizeNameConflicts(plan, belt, known);
  assert.equal(summary.conflicts.length, 4);

  const byServer = new Map(
    summary.conflicts.map((entry) => [entry.server, entry]),
  );

  assert.equal(
    byServer.get("no-known-origin").conflictKind,
    "origin-unavailable",
  );
  assert.equal(
    byServer.get("no-known-origin").knownOrigins[0].kind,
    "unavailable",
  );
  assert.equal(
    byServer.get("no-known-origin").knownOrigins[0].reason,
    "missing",
  );

  assert.equal(
    byServer.get("bad-known-origin").conflictKind,
    "origin-unavailable",
  );
  assert.equal(
    byServer.get("bad-known-origin").knownOrigins[0].kind,
    "unavailable",
  );
  assert.equal(
    byServer.get("bad-known-origin").knownOrigins[0].reason,
    "ambiguous",
  );

  assert.equal(byServer.get("dup-in-belt").conflictKind, "origin-unavailable");
  assert.equal(byServer.get("dup-in-belt").toolStatus, "ambiguous");
  assert.deepEqual(byServer.get("dup-in-belt").tools, []);

  assert.equal(
    byServer.get("missing-from-belt").conflictKind,
    "origin-unavailable",
  );
  assert.equal(byServer.get("missing-from-belt").toolStatus, "unmatched");
  assert.deepEqual(byServer.get("missing-from-belt").tools, []);
  assert.equal(summary.blockedToolCount, 2);
});

test("keeps unrelated offers independently reviewable and preserves surviving skills after refusal", () => {
  const belt = makeBelt([
    makeSkill("alpha-skill"),
    makeSkill("beta-skill"),
    {
      kind: "tool",
      server: "conflict-server",
      package: "npm:@example-org/conflict@2.0.0",
      tools: [{ name: "blocked_tool", fingerprint: fp("8") }],
    },
    {
      kind: "tool",
      server: "refuse-me",
      package: "npm:@example-org/refuse-me@1.0.0",
      tools: [{ name: "optional_tool", fingerprint: fp("9") }],
    },
    {
      kind: "tool",
      server: "keep-me",
      url: "https://keep.example.org/mcp",
      tools: [{ name: "kept_tool", fingerprint: fp("a") }],
    },
  ]);
  const known = [
    { server: "conflict-server", package: "npm:@example-org/conflict@1.0.0" },
  ];
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );
  const originalBelt = structuredClone(belt);
  const originalPlan = structuredClone(plan);

  const values = formValuesFor(plan, {
    "refuse-me": "refuse",
    "keep-me": "add",
  });
  // Attempt to inject a field for the blocked conflicting server; it must be ignored.
  values["offer-2"] = ["add"];

  const result = readServerOfferChoicesWithNameConflictReview(
    values,
    plan,
    belt,
    known,
  );
  assert.equal(result.status, "proposed");
  assert.equal(result.proposedOnly, true);
  assert.equal(result.hasRefused, true);
  assert.equal(result.hasUnanswered, false);
  assert.deepEqual(
    result.choices.map((entry) => ({
      server: entry.server,
      decision: entry.decision,
    })),
    [
      { server: "refuse-me", decision: "refuse" },
      { server: "keep-me", decision: "add" },
    ],
  );
  assert.deepEqual(result.nameConflicts.offeredServers, [
    "refuse-me",
    "keep-me",
  ]);
  assert.deepEqual(result.nameConflicts.skills, ["alpha-skill", "beta-skill"]);
  assert.equal(result.nameConflicts.conflicts.length, 1);
  assert.equal(result.nameConflicts.conflicts[0].hasSetupChoice, false);

  const html = renderPage(result.view);
  const missingSection = sectionHtml(html, "Missing servers");
  assert.match(missingSection, /refuse-me/);
  assert.match(missingSection, /keep-me/);
  assert.doesNotMatch(missingSection, /conflict-server/);
  assert.doesNotMatch(missingSection, /blocked_tool/);

  const skillsSection = sectionHtml(html, "Skills in this belt");
  assert.match(skillsSection, /alpha-skill/);
  assert.match(skillsSection, /beta-skill/);
  assert.match(skillsSection, /remain available even if you refuse/i);

  assert.deepEqual(belt, originalBelt);
  assert.deepEqual(plan, originalPlan);
});

test("rejects invalid form submissions without defaulting to add and strips unsafe characters", () => {
  const belt = makeBelt([
    {
      kind: "tool",
      server: "bad\u202eserver",
      package: "npm:@example-org/safe@2.0.0",
      tools: [{ name: "safe\u0007tool", fingerprint: fp("b") }],
    },
    {
      kind: "tool",
      server: "other-offer",
      package: "npm:@example-org/other@1.0.0",
      tools: [{ name: "other_tool", fingerprint: fp("c") }],
    },
  ]);
  const known = [
    { server: "bad\u202eserver", package: "npm:@example-org/safe@1.0.0" },
  ];
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );

  const invalid = readServerOfferChoicesWithNameConflictReview(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      "offer-0": ["replace"],
    },
    plan,
    belt,
    known,
  );
  assert.equal(invalid.status, "invalid");
  assert.equal(invalid.proposedOnly, true);
  assert.deepEqual(invalid.invalidFields, ["offer-0"]);
  assert.equal(invalid.choices[0].decision, "unanswered");

  const html = renderPage(invalid.view);
  assert.equal(html.includes("\u202e"), false);
  assert.equal(html.includes("\u0007"), false);
  assert.match(html, /badserver/);
  assert.match(html, /safetool/);
});

test("renders cleanly when there are no name-in-use conflicts", () => {
  const belt = makeBelt([
    makeSkill("only-skill"),
    {
      kind: "tool",
      server: "fresh-offer",
      package: "npm:@example-org/fresh@1.0.0",
      tools: [{ name: "fresh_tool", fingerprint: fp("d") }],
    },
  ]);
  const known = [];
  const plan = planServerOffers(
    belt.items.filter((item) => item.kind === "tool"),
    known,
  );

  const result = serverOfferNameConflictReviewView(plan, belt, known);
  assert.equal(result.hasConflicts, false);
  assert.equal(result.conflicts.length, 0);
  assert.equal(result.blockedToolCount, 0);
  assert.deepEqual(result.offeredServers, ["fresh-offer"]);

  const html = renderPage(result.view);
  const conflictSection = sectionHtml(html, "Name-in-use conflicts");
  assert.match(conflictSection, /No name-in-use conflicts in this plan/);
  const missingSection = sectionHtml(html, "Missing servers");
  assert.match(missingSection, /fresh-offer/);
});
