import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { compareTrustScopesSideBySide } from "../packages/picker/src/trust-scope-side-by-side.ts";
import {
  inspectTrustComparison,
  renderTrustComparisonWarningReturn,
  replaceTrustComparisonEvidence,
  returnToTrustWarning,
  trustComparisonWarningReturn,
} from "../packages/picker/src/trust-comparison-warning-return.ts";

function proposals(source = "skills.sh") {
  return {
    skill: {
      reviewId: "review-1",
      scope: "skill",
      subjectId: "github.com/acme/tools:skills/lint/SKILL.md",
      subjectName: "Lint helper",
    },
    provider: {
      reviewId: "review-1",
      scope: "provider",
      subjectId: "acme",
      subjectName: "Acme",
    },
    source: {
      reviewId: "review-1",
      scope: "source",
      subjectId: source,
      subjectName: source,
    },
  };
}

function listing(id, overrides = {}) {
  return {
    listingId: id,
    skillId: `github.com/acme/tools:skills/${id}/SKILL.md`,
    skillName: "Same display name",
    repo: "github.com/acme/tools",
    path: `skills/${id}`,
    version: "1.0.0",
    publisher: { status: "official", providerId: "acme", name: "Acme" },
    commitOnDefaultBranch: true,
    sources: ["skills.sh"],
    scan: "passed",
    ...overrides,
  };
}

test("shows skill, provider, and source warning wording and returns to the exact proposal", () => {
  for (const [scope, text] of [
    ["skill", "Skill trust has no extra scope warning."],
    ["provider", "Confirm that you trust provider Acme."],
    ["source", "Anyone can be listed on skills.sh."],
  ]) {
    const all = proposals();
    const state = trustComparisonWarningReturn(
      all,
      [listing("one")],
      all[scope],
    );
    assert.match(
      renderPage(renderTrustComparisonWarningReturn(state)),
      new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
    const comparison = inspectTrustComparison(state);
    const comparePage = renderPage(
      renderTrustComparisonWarningReturn(comparison),
    );
    assert.match(comparePage, /Return to this proposed scope/);
    assert.match(comparePage, new RegExp(`${scope} trust for`));
    const returned = returnToTrustWarning(comparison);
    assert.equal(returned.proposed, all[scope]);
    assert.equal(returned.stage, "warning");
  }
});

test("comparison preserves separate listings with identical display labels and shared source attribution", () => {
  const all = proposals();
  const entries = [
    listing("shared", {
      skillId: all.skill.subjectId,
      path: "skills/lint",
      sources: ["skills.sh", "skillsmp"],
    }),
    listing("skill-only", {
      skillId: all.skill.subjectId,
      path: "skills/lint",
      commitOnDefaultBranch: false,
      sources: ["skillsmp"],
    }),
    listing("provider-only", { sources: ["skillsmp"] }),
    listing("source-b", {
      skillId: "github.com/other/tools:skills/lint/SKILL.md",
      repo: "github.com/other/tools",
      path: "skills/lint",
      publisher: { status: "unofficial" },
      sources: ["skills.sh"],
    }),
  ];
  const result = compareTrustScopesSideBySide(all, entries);
  assert.deepEqual(
    result.ordinary.shared.map((item) => item.listingId),
    ["shared"],
  );
  assert.deepEqual(
    result.ordinary.skillOnly.map((item) => item.listingId),
    ["skill-only"],
  );
  assert.deepEqual(
    result.ordinary.providerOnly.map((item) => item.listingId),
    ["provider-only"],
  );
  assert.deepEqual(
    result.ordinary.sourceOnly.map((item) => item.listingId),
    ["source-b"],
  );
  const state = inspectTrustComparison(
    trustComparisonWarningReturn(all, entries, all.source),
  );
  const page = renderPage(renderTrustComparisonWarningReturn(state));
  assert.match(page, /shared/);
  assert.match(page, /skill-only/);
  assert.match(page, /provider-only/);
  assert.match(page, /source-b/);
  assert.equal((page.match(/Same display name/g) ?? []).length, 4);
  assert.match(page, /Multiple sources/);
  assert.match(page, /Unique to source trust/);
  assert.match(page, /Unique to verified provider trust/);
});

test("replacement evidence removes obsolete listings and warnings, and repeated back stays on the current target", () => {
  const first = proposals();
  const initial = inspectTrustComparison(
    trustComparisonWarningReturn(
      first,
      [listing("keep"), listing("remove")],
      first.source,
    ),
  );
  const updated = proposals("skillsmp");
  const replacement = replaceTrustComparisonEvidence(initial, updated, [
    listing("keep", { sources: ["skillsmp"] }),
  ]);
  assert.equal(replacement.stage, "warning");
  assert.equal(replacement.proposed.subjectId, "skillsmp");
  const warningPage = renderPage(
    renderTrustComparisonWarningReturn(replacement),
  );
  assert.match(warningPage, /Anyone can be listed on skillsmp\./);
  assert.doesNotMatch(warningPage, /skills\.sh/);

  const comparison = inspectTrustComparison(replacement);
  const comparePage = renderPage(
    renderTrustComparisonWarningReturn(comparison),
  );
  assert.match(comparePage, /keep/);
  assert.doesNotMatch(comparePage, /remove/);
  const backOnce = returnToTrustWarning(comparison);
  const backTwice = returnToTrustWarning(backOnce);
  assert.equal(backTwice.stage, "warning");
  assert.equal(backTwice.proposed.subjectId, "skillsmp");
  assert.match(
    renderPage(renderTrustComparisonWarningReturn(backTwice)),
    /Anyone can be listed on skillsmp\./,
  );
});

test("cleans proposal display text throughout warning, comparison, and return while retaining identity", () => {
  for (const scope of ["skill", "provider", "source"]) {
    const all = proposals();
    all[scope] = {
      ...all[scope],
      subjectName: "Lint\u202Egnp\u0007.exe",
      subjectId: "id\u202E\u0007",
    };
    const state = trustComparisonWarningReturn(all, [], all[scope]);
    const comparison = inspectTrustComparison(state);
    const returned = returnToTrustWarning(comparison);
    for (const current of [state, comparison, returned]) {
      const view = renderTrustComparisonWarningReturn(current);
      const page = renderPage(view);
      assert.doesNotMatch(page, /[\u202E\u0007]/);
      assert.doesNotMatch(view.announcement, /[\u202E\u0007]/);
      assert.match(page, /Lintgnp\.exe/);
      assert.match(page, /\(id\)/);
      assert.equal(current.proposed.subjectName, "Lint\u202Egnp\u0007.exe");
      assert.equal(current.proposed.subjectId, "id\u202E\u0007");
    }
    if (scope !== "skill") {
      assert.match(
        renderTrustComparisonWarningReturn(state).announcement,
        /Lintgnp\.exe/,
      );
    }
    assert.match(
      renderTrustComparisonWarningReturn(comparison).announcement,
      /trust for Lintgnp\.exe\./,
    );
  }
});
