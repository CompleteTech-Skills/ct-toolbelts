import assert from "node:assert/strict";
import test from "node:test";
import { beltApprovalView } from "../packages/picker/src/belt-approval.ts";
import { el, renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  REPOSITORY_ROOT_LABEL,
  buildSkillFolderDisambiguation,
  reviewSkillFolderDisambiguationSection,
  reviewSkillFolderDisambiguationView,
} from "../packages/picker/src/review-skill-folder-disambiguation.ts";

const REPO = "github.com/example/skills";
const COMMIT_1 = "a".repeat(39) + "1";
const COMMIT_2 = "a".repeat(39) + "2";
const COMMIT_3 = "b".repeat(40);

function decision(outcome, reason = outcome) {
  return {
    outcome,
    reason,
    requiresHumanApproval: outcome === "approval-required",
  };
}

function skillItem({
  id,
  name = "check",
  repo = REPO,
  path,
  version = COMMIT_1,
  provider = "Example",
  trust = "Reviewed source",
  flags = [],
  outcome = "approval-required",
}) {
  return {
    id,
    kind: "skill",
    name,
    version,
    provider,
    trust,
    flags,
    decision: decision(outcome),
    origin: { kind: "skill", repo, path },
  };
}

function toolItem({
  id,
  name = "check",
  server = "checks",
  version = "sha256:" + "c".repeat(64),
  provider = "Example",
  outcome = "approval-required",
}) {
  return {
    id,
    kind: "tool",
    name,
    version,
    provider,
    trust: "Reviewed source",
    flags: [],
    decision: decision(outcome),
    origin: { kind: "tool", server },
  };
}

function makeRequest(items, requestId = "req-1", belt = "demo-belt") {
  return { requestId, belt, items };
}

test("computes per-item shortest distinguishing suffixes for deep shared suffixes", () => {
  const request = makeRequest([
    skillItem({
      id: "s-alpha",
      name: "check",
      path: "alpha/shared/nested/deep/check",
      version: COMMIT_1,
      flags: ["one & two"],
    }),
    skillItem({
      id: "s-beta",
      name: "check",
      path: "beta/shared/nested/deep/check",
      version: COMMIT_2,
    }),
    skillItem({
      id: "s-other",
      name: "check",
      path: "other/check",
      version: COMMIT_3,
    }),
    skillItem({
      id: "s-unique",
      name: "lint",
      path: "tools/lint",
      version: COMMIT_1,
    }),
    toolItem({ id: "t-1" }),
  ]);
  const snapshot = structuredClone(request);

  const report = buildSkillFolderDisambiguation(request);
  assert.equal(report.readOnly, true);
  assert.equal(report.groupCount, 1);
  assert.deepEqual(request, snapshot);

  const [group] = report.groups;
  assert.equal(group.providerLabel, "Example");
  assert.equal(group.repo, REPO);
  assert.equal(group.finalFolder, "check");
  assert.deepEqual(
    group.rows.map((row) => [row.id, row.suffix, row.fullPath, row.version]),
    [
      [
        "s-alpha",
        "alpha/shared/nested/deep/check",
        "alpha/shared/nested/deep/check",
        COMMIT_1,
      ],
      [
        "s-beta",
        "beta/shared/nested/deep/check",
        "beta/shared/nested/deep/check",
        COMMIT_2,
      ],
      ["s-other", "other/check", "other/check", COMMIT_3],
    ],
  );

  const section = reviewSkillFolderDisambiguationSection(request);
  assert.ok(section);
  const html = renderNodes([section]);
  assert.match(html, /alpha\/shared\/nested\/deep\/check/);
  assert.match(html, /beta\/shared\/nested\/deep\/check/);
  assert.match(html, /other\/check/);
  assert.match(html, /one &amp; two/);
  assert.ok(html.includes(COMMIT_1));
  assert.ok(html.includes(COMMIT_2));
  assert.ok(html.includes(COMMIT_3));
  assert.doesNotMatch(html, /tools\/lint|<form|<input|<button|<select|<a /);
});

test("is deterministic across input order changes", () => {
  const items = [
    skillItem({
      id: "s-1",
      path: "packages/alpha/shared/check",
      version: COMMIT_1,
    }),
    skillItem({
      id: "s-2",
      path: "packages/beta/shared/check",
      version: COMMIT_2,
    }),
    skillItem({
      id: "s-3",
      path: "packages/alpha/shared/check",
      version: COMMIT_3,
    }),
    skillItem({
      id: "s-4",
      path: "solo/check",
      version: COMMIT_1,
      outcome: "allowed",
    }),
  ];

  const forward = buildSkillFolderDisambiguation(makeRequest(items));
  const reversed = buildSkillFolderDisambiguation(
    makeRequest([...items].reverse()),
  );
  const rotated = buildSkillFolderDisambiguation(
    makeRequest([items[2], items[0], items[3], items[1]]),
  );

  assert.deepEqual(reversed, forward);
  assert.deepEqual(rotated, forward);
});

test("handles repository roots and identical folders at different revisions without merging rows", () => {
  const request = makeRequest([
    skillItem({
      id: "root-1",
      name: "root-skill",
      path: ".",
      version: COMMIT_1,
    }),
    skillItem({
      id: "root-2",
      name: "root-skill",
      path: "./",
      version: COMMIT_2,
    }),
    skillItem({
      id: "same-1",
      name: "check",
      path: "team/skills/check",
      version: COMMIT_1,
    }),
    skillItem({
      id: "same-2",
      name: "check",
      path: "team/skills/check",
      version: COMMIT_2,
    }),
    skillItem({
      id: "other-3",
      name: "check",
      path: "other/skills/check",
      version: COMMIT_3,
    }),
  ]);

  const report = buildSkillFolderDisambiguation(request);
  assert.equal(report.groupCount, 2);

  const rootGroup = report.groups.find((group) => group.finalFolder === ".");
  assert.ok(rootGroup);
  assert.equal(rootGroup.rows.length, 2);
  assert.deepEqual(
    rootGroup.rows.map((row) => [
      row.id,
      row.suffix,
      row.fullPath,
      row.isRepositoryRoot,
      row.duplicatePath,
      row.version,
    ]),
    [
      ["root-1", REPOSITORY_ROOT_LABEL, ".", true, true, COMMIT_1],
      ["root-2", REPOSITORY_ROOT_LABEL, "./", true, true, COMMIT_2],
    ],
  );

  const checkGroup = report.groups.find(
    (group) => group.finalFolder === "check",
  );
  assert.ok(checkGroup);
  assert.equal(checkGroup.rows.length, 3);
  assert.deepEqual(
    checkGroup.rows.map((row) => [
      row.id,
      row.suffix,
      row.duplicatePath,
      row.version,
    ]),
    [
      ["other-3", "other/skills/check", false, COMMIT_3],
      ["same-1", "team/skills/check", true, COMMIT_1],
      ["same-2", "team/skills/check", true, COMMIT_2],
    ],
  );

  const html = renderNodes([reviewSkillFolderDisambiguationSection(request)]);
  assert.match(html, /\. \(repository root\)/);
  assert.match(html, /Same folder at another revision or entry/);
  assert.ok(html.includes("root-1"));
  assert.ok(html.includes("root-2"));
  assert.ok(html.includes("same-1"));
  assert.ok(html.includes("same-2"));
});

test("keeps paths and repositories case-sensitive", () => {
  const request = makeRequest([
    skillItem({ id: "upper-dir", path: "packages/A/check", version: COMMIT_1 }),
    skillItem({ id: "lower-dir", path: "packages/a/check", version: COMMIT_2 }),
    skillItem({
      id: "upper-repo",
      repo: "github.com/Example/Skills",
      path: "skills/check",
      version: COMMIT_1,
    }),
  ]);

  const report = buildSkillFolderDisambiguation(request);
  assert.equal(report.groupCount, 1);
  const [group] = report.groups;
  assert.equal(group.repo, REPO);
  assert.deepEqual(
    group.rows.map((row) => [row.id, row.suffix, row.duplicatePath]),
    [
      ["upper-dir", "A/check", false],
      ["lower-dir", "a/check", false],
    ],
  );
});

test("separates duplicate names across providers and preserves provider labels", () => {
  const crossProviderOnly = makeRequest([
    skillItem({ id: "p-a", provider: "Alpha", path: "a/check" }),
    skillItem({ id: "p-b", provider: "Beta", path: "b/check" }),
  ]);
  assert.equal(reviewSkillFolderDisambiguationSection(crossProviderOnly), null);

  const collision = makeRequest([
    skillItem({
      id: "named-1",
      provider: "Provider not known",
      path: "one/check",
      version: COMMIT_1,
    }),
    skillItem({
      id: "named-2",
      provider: "Provider not known",
      path: "two/check",
      version: COMMIT_2,
    }),
    skillItem({
      id: "null-1",
      provider: null,
      path: "one/check",
      version: COMMIT_1,
    }),
    skillItem({
      id: "null-2",
      provider: null,
      path: "two/check",
      version: COMMIT_2,
    }),
  ]);

  const report = buildSkillFolderDisambiguation(collision);
  assert.equal(report.groupCount, 2);
  assert.deepEqual(
    report.groups.map((group) => group.providerLabel),
    [
      "Provider not known (named provider)",
      "Provider not known (unknown publisher)",
    ],
  );
  assert.deepEqual(
    report.groups[0].rows.map((row) => row.id),
    ["named-1", "named-2"],
  );
  assert.deepEqual(
    report.groups[1].rows.map((row) => row.id),
    ["null-1", "null-2"],
  );
});

test("includes covered and blocked siblings read-only while keeping them out of approval questions", () => {
  const request = makeRequest([
    skillItem({
      id: "ask-1",
      path: "packages/new/check",
      version: COMMIT_1,
      outcome: "approval-required",
    }),
    skillItem({
      id: "covered-1",
      path: "packages/existing/check",
      version: COMMIT_2,
      outcome: "allowed",
      flags: ["prior"],
    }),
    skillItem({
      id: "soft-1",
      path: "packages/warned/check",
      version: COMMIT_3,
      outcome: "soft-warning",
    }),
    skillItem({
      id: "blocked-1",
      path: "packages/paused/check",
      version: COMMIT_3,
      outcome: "paused",
    }),
  ]);

  const choices = [
    el("input", { type: "radio", name: "scope", value: "once" }),
  ];
  const submit = { submitAction: "next-page", submitLabel: "Continue" };
  const base = beltApprovalView(request, choices, new Map(), submit);
  const view = reviewSkillFolderDisambiguationView(
    request,
    choices,
    new Map(),
    submit,
  );
  const section = reviewSkillFolderDisambiguationSection(request);

  assert.ok(section);
  assert.deepEqual(view, {
    ...base,
    body: [base.body[0], section, ...base.body.slice(1)],
  });

  const sectionHtml = renderNodes([section]);
  assert.match(sectionHtml, /Needs approval.*new\/check/);
  assert.match(sectionHtml, /Covered.*existing\/check.*prior/);
  assert.match(sectionHtml, /Covered.*warned\/check/);
  assert.match(sectionHtml, /Blocked.*paused\/check/);
  assert.doesNotMatch(sectionHtml, /<form|<input|<button|<select|<a /);

  const pageHtml = renderNodes(view.body);
  const hiddenItems = pageHtml.match(/name="item"/g) ?? [];
  assert.equal(hiddenItems.length, 1);
  assert.doesNotMatch(pageHtml, /name="item" value="\[&quot;covered-1/);
  assert.doesNotMatch(pageHtml, /name="item" value="\[&quot;soft-1/);
  assert.doesNotMatch(pageHtml, /name="item" value="\[&quot;blocked-1/);
});

test("omits disambiguation when no group contains an item needing approval or origins are missing", () => {
  const coveredAndBlocked = makeRequest([
    skillItem({ id: "c-1", path: "a/check", outcome: "allowed" }),
    skillItem({ id: "c-2", path: "b/check", outcome: "paused" }),
  ]);
  assert.equal(reviewSkillFolderDisambiguationSection(coveredAndBlocked), null);
  assert.deepEqual(
    reviewSkillFolderDisambiguationView(coveredAndBlocked, []),
    beltApprovalView(coveredAndBlocked, []),
  );

  const missingOrigins = makeRequest([
    { ...skillItem({ id: "m-1", path: "a/check" }), origin: undefined },
    {
      ...skillItem({ id: "m-2", path: "b/check" }),
      origin: { kind: "tool", server: "x" },
    },
    skillItem({ id: "m-3", path: "   " }),
    skillItem({ id: "m-4", repo: "  ", path: "c/check" }),
  ]);
  assert.equal(reviewSkillFolderDisambiguationSection(missingOrigins), null);
});
