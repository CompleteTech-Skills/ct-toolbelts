import assert from "node:assert/strict";
import test from "node:test";
import { reviewRecipientRemainderProvenance } from "../packages/core/src/recipient-remainder-provenance.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  findRecipientOmittedNamesakes,
  recipientOmittedNamesakesSection,
  recipientOmittedNamesakesView,
} from "../packages/picker/src/recipient-omitted-namesakes.ts";

const repoA = "github.com/example/alpha";
const repoB = "github.com/example/beta";
const repoC = "github.com/example/gamma";
const commitA = "a".repeat(39) + "1";
const commitB = "b".repeat(39) + "2";
const commitC = "c".repeat(39) + "3";
const fp1 = "sha256:" + "1".repeat(64);
const fp2 = "sha256:" + "2".repeat(64);
const fp3 = "sha256:" + "3".repeat(64);

function skill(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

function toolServer(server, tools, extra = {}) {
  return { kind: "tool", server, tools, ...extra };
}

test("several unavailable skill copies alongside one survivor retain every position, commit and specific reason", () => {
  const items = [
    skill("guide", repoB, "docs/guide-v1", commitB),
    skill("guide", repoA, "skills/guide", commitA),
    skill("unique-ok", repoA, "skills/unique", commitA),
    skill("guide", repoC, "alt/guide", commitC),
  ];
  const review = reviewRecipientRemainderProvenance({
    items,
    facts: {
      repoAccess: (repo) => {
        if (repo === repoA) return "readable";
        if (repo === repoB) return "no-access";
        return "unknown";
      },
      serverPresent: () => false,
    },
    choice: "load-rest",
  });
  const before = structuredClone(review);

  const report = findRecipientOmittedNamesakes(review);
  assert.equal(report.status, "proposed");
  assert.equal(report.proposedOnly, true);
  assert.equal(report.setupPerformed, false);
  assert.equal(report.downloadPerformed, false);
  assert.equal(report.groups.length, 1);

  const [group] = report.groups;
  assert.equal(group.displayName, "guide");
  assert.deepEqual(group.surviving, [
    {
      kind: "skill",
      itemIndex: 1,
      displayName: "guide",
      repo: repoA,
      path: "skills/guide",
      commit: commitA,
    },
  ]);
  assert.deepEqual(group.omitted, [
    {
      kind: "skill",
      itemIndex: 0,
      displayName: "guide",
      repo: repoB,
      path: "docs/guide-v1",
      commit: commitB,
      reason: "repo-no-access",
      reasonLabel: "Repository access unavailable",
      message: `Repository access is unavailable; the repo may be private, deleted or renamed: ${repoB}.`,
    },
    {
      kind: "skill",
      itemIndex: 3,
      displayName: "guide",
      repo: repoC,
      path: "alt/guide",
      commit: commitC,
      reason: "repo-not-checked",
      reasonLabel: "Repository access unknown (could not be checked)",
      message: `Repository access could not be checked: ${repoC}.`,
    },
  ]);
  assert.match(group.note, /does not mean.*replaces/i);

  const html = renderNodes([recipientOmittedNamesakesSection(review)]);
  assert.ok(html.includes(repoA));
  assert.ok(html.includes("skills/guide"));
  assert.ok(html.includes(commitA));
  assert.ok(html.includes(repoB));
  assert.ok(html.includes("docs/guide-v1"));
  assert.ok(html.includes(commitB));
  assert.ok(html.includes(repoC));
  assert.ok(html.includes("alt/guide"));
  assert.ok(html.includes(commitC));
  assert.ok(html.includes("Item 1"));
  assert.ok(html.includes("Item 2"));
  assert.ok(html.includes("Item 4"));
  assert.ok(html.includes("Repository access unavailable"));
  assert.ok(html.includes("Repository access unknown (could not be checked)"));
  assert.doesNotMatch(html, /unique-ok/);
  assert.doesNotMatch(html, /<form|<button/i);
  assert.match(html, /does not mean.*replaces/i);

  assert.deepEqual(review, before);
});

test("matching tool names across servers pair by visible tool name with server and exact fingerprint", () => {
  const items = [
    toolServer("local-missing", [{ name: "check_links", fingerprint: fp2 }]),
    toolServer(
      "remote-addressed",
      [
        { name: "check_links", fingerprint: fp1 },
        { name: "format_page", fingerprint: fp3 },
      ],
      { package: "npm:@example/remote-tools@1.2.3" },
    ),
    toolServer("local-unchecked", [{ name: "check_links", fingerprint: fp3 }]),
  ];
  const review = reviewRecipientRemainderProvenance({
    items,
    facts: {
      repoAccess: () => "readable",
      serverPresent: (server) => {
        if (server === "local-missing") return false;
        throw new Error("inventory unavailable");
      },
    },
    choice: "load-rest",
  });

  const report = findRecipientOmittedNamesakes(review);
  assert.equal(report.status, "proposed");
  assert.equal(report.groups.length, 1);

  const [group] = report.groups;
  assert.equal(group.displayName, "check_links");
  assert.deepEqual(group.surviving, [
    {
      kind: "tool",
      itemIndex: 1,
      toolIndex: 0,
      displayName: "check_links",
      server: "remote-addressed",
      fingerprint: fp1,
    },
  ]);
  assert.deepEqual(group.omitted, [
    {
      kind: "tool",
      itemIndex: 0,
      toolIndex: 0,
      displayName: "check_links",
      server: "local-missing",
      fingerprint: fp2,
      reason: "server-without-address",
      reasonLabel: "Local server absent and has no address",
      message:
        "The local server “local-missing” is not present and has no package or URL address.",
    },
    {
      kind: "tool",
      itemIndex: 2,
      toolIndex: 0,
      displayName: "check_links",
      server: "local-unchecked",
      fingerprint: fp3,
      reason: "server-presence-not-checked",
      reasonLabel: "Local server presence unknown (could not be checked)",
      message:
        "The presence of local server “local-unchecked” could not be checked and it has no package or URL address.",
    },
  ]);

  const view = recipientOmittedNamesakesView(review);
  const page = renderPage(view);
  assert.ok(page.includes("remote-addressed"));
  assert.ok(page.includes(fp1));
  assert.ok(page.includes("local-missing"));
  assert.ok(page.includes(fp2));
  assert.ok(page.includes("local-unchecked"));
  assert.ok(page.includes(fp3));
  assert.ok(page.includes("Local server absent and has no address"));
  assert.ok(
    page.includes("Local server presence unknown (could not be checked)"),
  );
  assert.doesNotMatch(page, /format_page/);
  assert.doesNotMatch(page, /<form|<button/i);
  assert.match(page, /proposal only/i);
});

test("mixed kinds sharing a visible display name retain kind and original position for each occurrence", () => {
  const items = [
    skill("audit", repoA, "skills/audit", commitA),
    toolServer("local-audit", [{ name: "audit", fingerprint: fp2 }]),
    toolServer("present-audit", [{ name: "audit", fingerprint: fp1 }]),
    skill("audit", repoB, "skills/audit-private", commitB),
  ];
  const review = reviewRecipientRemainderProvenance({
    items,
    facts: {
      repoAccess: (repo) => (repo === repoA ? "readable" : "no-access"),
      serverPresent: (server) => server === "present-audit",
    },
    choice: "load-rest",
  });

  const report = findRecipientOmittedNamesakes(review);
  assert.equal(report.groups.length, 1);
  const [group] = report.groups;
  assert.equal(group.displayName, "audit");
  assert.deepEqual(
    group.surviving.map((entry) => [entry.kind, entry.itemIndex]),
    [
      ["skill", 0],
      ["tool", 2],
    ],
  );
  assert.deepEqual(
    group.omitted.map((entry) => [entry.kind, entry.itemIndex, entry.reason]),
    [
      ["tool", 1, "server-without-address"],
      ["skill", 3, "repo-no-access"],
    ],
  );

  const html = renderNodes(recipientOmittedNamesakesView(review).body);
  assert.ok(html.includes(repoA));
  assert.ok(html.includes(commitA));
  assert.ok(html.includes(repoB));
  assert.ok(html.includes(commitB));
  assert.ok(html.includes("present-audit"));
  assert.ok(html.includes(fp1));
  assert.ok(html.includes("local-audit"));
  assert.ok(html.includes(fp2));
  assert.match(html, /Item 1.*skill/i);
  assert.match(html, /Item 2.*tool/i);
  assert.match(html, /Item 3.*tool/i);
  assert.match(html, /Item 4.*skill/i);
  assert.doesNotMatch(html, /<form|<button/i);
});

test("cancelled review renders no namesake pairing and performs no load", () => {
  const items = [
    skill("guide", repoA, "skills/guide", commitA),
    skill("guide", repoB, "docs/guide", commitB),
  ];
  const review = reviewRecipientRemainderProvenance({
    items,
    facts: {
      repoAccess: (repo) => (repo === repoA ? "readable" : "no-access"),
      serverPresent: () => false,
    },
    choice: "cancel",
  });

  const report = findRecipientOmittedNamesakes(review);
  assert.equal(report.status, "cancelled");
  assert.equal(report.proposedOnly, true);
  assert.equal(report.setupPerformed, false);
  assert.equal(report.downloadPerformed, false);
  assert.deepEqual(report.groups, []);
  assert.match(report.summary, /cancelled/i);

  const view = recipientOmittedNamesakesView(review);
  const html = renderNodes(view.body);
  assert.match(html, /cancelled/i);
  assert.doesNotMatch(html, /repoA|repoB|commitA|commitB/);
  assert.doesNotMatch(html, /<form|<button/i);
});

test("fully available belt produces no namesake groups and stays proposal-only", () => {
  const items = [
    skill("guide", repoA, "skills/guide", commitA),
    toolServer("local-ok", [{ name: "guide", fingerprint: fp1 }]),
  ];
  const review = reviewRecipientRemainderProvenance({
    items,
    facts: {
      repoAccess: () => "readable",
      serverPresent: () => true,
    },
    choice: "load-all",
  });

  const report = findRecipientOmittedNamesakes(review);
  assert.equal(report.status, "proposed");
  assert.equal(report.proposedOnly, true);
  assert.equal(report.setupPerformed, false);
  assert.equal(report.downloadPerformed, false);
  assert.deepEqual(report.groups, []);
  assert.match(report.summary, /no surviving item shares its display name/i);

  const view = recipientOmittedNamesakesView(review);
  const html = renderNodes(view.body);
  assert.match(html, /no surviving item shares its display name/i);
  assert.doesNotMatch(html, /<form|<button/i);
});

test("control and bidi characters in visible names are cleaned before pairing and rendering", () => {
  const items = [
    skill("check\u200e", repoA, "skills/check", commitA),
    toolServer("missing-server", [{ name: "check\t", fingerprint: fp2 }]),
  ];
  const review = reviewRecipientRemainderProvenance({
    items,
    facts: {
      repoAccess: () => "readable",
      serverPresent: () => false,
    },
    choice: "load-rest",
  });

  const report = findRecipientOmittedNamesakes(review);
  assert.equal(report.groups.length, 1);
  assert.equal(report.groups[0].displayName, "check");

  const html = renderNodes(recipientOmittedNamesakesView(review).body);
  assert.doesNotMatch(html, /[\u200e\t]/);
});

test("needs-choice and empty reviews produce no namesake groups and invalid input throws", () => {
  const items = [
    skill("guide", repoA, "skills/guide", commitA),
    skill("guide", repoB, "docs/guide", commitB),
  ];
  const needsChoice = reviewRecipientRemainderProvenance({
    items,
    facts: {
      repoAccess: (repo) => (repo === repoA ? "readable" : "no-access"),
      serverPresent: () => false,
    },
  });
  const needsReport = findRecipientOmittedNamesakes(needsChoice);
  assert.equal(needsReport.status, "needs-choice");
  assert.deepEqual(needsReport.groups, []);
  assert.match(needsReport.summary, /choice is still required/i);

  const empty = reviewRecipientRemainderProvenance({
    items: [skill("guide", repoB, "docs/guide", commitB)],
    facts: {
      repoAccess: () => "no-access",
      serverPresent: () => false,
    },
    choice: "load-rest",
  });
  const emptyReport = findRecipientOmittedNamesakes(empty);
  assert.equal(emptyReport.status, "needs-choice");
  assert.deepEqual(emptyReport.groups, []);

  assert.throws(() => findRecipientOmittedNamesakes(null), TypeError);
});
