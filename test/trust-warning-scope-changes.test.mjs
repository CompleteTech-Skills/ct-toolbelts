import assert from "node:assert/strict";
import test from "node:test";
import { decideByTrust } from "../packages/core/src/trust-levels.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  createTrustWarningScopeChangeState,
  explainTrustWarningScopeChange,
  renderTrustWarningScopeChangeView,
} from "../packages/picker/src/trust-warning-scope-changes.ts";

function skillTarget(overrides = {}) {
  return {
    selectionId: "sel-1",
    scope: "skill",
    targetId: "skill-check",
    label: "site-check",
    available: true,
    skill: {
      skillId: "skill-check",
      skillName: "site-check",
      repo: "github.com/example-org/sample-skills",
      path: "skills/site-check",
    },
    ...overrides,
  };
}

function providerTarget(overrides = {}) {
  return {
    selectionId: "sel-1",
    scope: "provider",
    targetId: "provider-example",
    label: "Example Org",
    available: true,
    publisher: {
      status: "official",
      providerId: "provider-example",
      name: "Example Org",
    },
    ...overrides,
  };
}

function sourceTarget(overrides = {}) {
  return {
    selectionId: "sel-1",
    scope: "source",
    targetId: "source-a",
    label: "Community Catalog",
    available: true,
    source: {
      sourceId: "source-a",
      name: "Community Catalog",
    },
    ...overrides,
  };
}

test("switches across all six directions between skill, provider, and source trust", async (t) => {
  const initial = createTrustWarningScopeChangeState();
  const s = explainTrustWarningScopeChange(initial, skillTarget());
  const p = explainTrustWarningScopeChange(initial, providerTarget());
  const src = explainTrustWarningScopeChange(initial, sourceTarget());

  await t.test("skill -> provider", () => {
    const res = explainTrustWarningScopeChange(s.state, providerTarget());
    assert.equal(res.status, "explained");
    assert.equal(res.explanation.warning.level, "confirm");
    assert.equal(
      res.explanation.warning.text,
      "Confirm that you trust provider Example Org.",
    );
    assert.equal(res.explanation.retiredWarning, null);
    assert.equal(res.modifiesTrust, false);
    assert.equal(res.grantsAccess, false);
  });

  await t.test("skill -> source", () => {
    const res = explainTrustWarningScopeChange(s.state, sourceTarget());
    assert.equal(res.status, "explained");
    assert.equal(res.explanation.warning.level, "strong");
    assert.equal(
      res.explanation.warning.text,
      "Anyone can be listed on Community Catalog.",
    );
    assert.match(
      res.explanation.sourceCoverageNote,
      /covers only listings from that source/i,
    );
    assert.equal(res.explanation.retiredWarning, null);
  });

  await t.test("provider -> skill", () => {
    const res = explainTrustWarningScopeChange(p.state, skillTarget());
    assert.equal(res.status, "explained");
    assert.equal(res.explanation.warning.level, "none");
    assert.equal(res.explanation.warning.text, null);
    assert.equal(
      res.explanation.retiredWarning.text,
      "Confirm that you trust provider Example Org.",
    );
    assert.match(res.explanation.retiredWarningMessage, /no longer applies/i);
    assert.match(res.explanation.retiredWarningMessage, /provider-example/);
  });

  await t.test("provider -> source", () => {
    const res = explainTrustWarningScopeChange(p.state, sourceTarget());
    assert.equal(res.status, "explained");
    assert.equal(res.explanation.warning.level, "strong");
    assert.equal(
      res.explanation.retiredWarning.text,
      "Confirm that you trust provider Example Org.",
    );
    assert.match(
      res.explanation.retiredWarningMessage,
      /Confirm that you trust provider Example Org\./,
    );
  });

  await t.test(
    "source -> skill (returning to a single skill after source trust)",
    () => {
      const res = explainTrustWarningScopeChange(src.state, skillTarget());
      assert.equal(res.status, "explained");
      assert.equal(res.explanation.warning.level, "none");
      assert.equal(res.explanation.warning.text, null);
      assert.equal(res.explanation.sourceCoverageNote, null);
      assert.equal(res.explanation.retiredWarning.level, "strong");
      assert.equal(
        res.explanation.retiredWarning.text,
        "Anyone can be listed on Community Catalog.",
      );
      assert.match(res.explanation.retiredWarningMessage, /source-a/);
      const html = renderPage(res.view);
      assert.match(html, /Skill trust shows no warning/);
      assert.match(html, /Previous warning no longer applies/);
      assert.match(html, /skills\/site-check/);
    },
  );

  await t.test("source -> provider", () => {
    const res = explainTrustWarningScopeChange(src.state, providerTarget());
    assert.equal(res.status, "explained");
    assert.equal(res.explanation.warning.level, "confirm");
    assert.equal(
      res.explanation.retiredWarning.text,
      "Anyone can be listed on Community Catalog.",
    );
  });
});

test("changed source under the same display label retires prior warning and identifies new scope in full", () => {
  const first = explainTrustWarningScopeChange(
    createTrustWarningScopeChangeState(),
    sourceTarget({
      targetId: "source-origin-a",
      label: "Community Catalog",
      source: { sourceId: "source-origin-a", name: "Community Catalog" },
    }),
  );

  const second = explainTrustWarningScopeChange(
    first.state,
    sourceTarget({
      targetId: "source-origin-b",
      label: "Community Catalog",
      source: { sourceId: "source-origin-b", name: "Community Catalog" },
    }),
  );

  assert.equal(second.status, "explained");
  assert.equal(second.explanation.labelsMatch, true);
  assert.match(second.explanation.scopeIdentity, /source-origin-b/);
  assert.equal(second.explanation.retiredWarning.level, "strong");
  assert.match(second.explanation.retiredWarningMessage, /source-origin-a/);
  assert.match(second.explanation.sourceCoverageNote, /source-origin-b/);

  const html = renderPage(renderTrustWarningScopeChangeView(second));
  assert.match(html, /label matches the previous selection/i);
  assert.match(html, /source-origin-b/);
  assert.match(html, /source-origin-a/);
});

test("clears prior explanation when target becomes unavailable or publisher evidence is unknown", async (t) => {
  const prior = explainTrustWarningScopeChange(
    createTrustWarningScopeChangeState(),
    sourceTarget(),
  );

  await t.test("null target clears prior explanation", () => {
    const cleared = explainTrustWarningScopeChange(prior.state, null);
    assert.equal(cleared.status, "cleared");
    assert.equal(cleared.explanation, null);
    assert.equal(cleared.state.target, null);
    assert.equal(cleared.state.explanation, null);
    assert.equal(cleared.previousExplanationCleared, true);
    const html = renderPage(cleared.view);
    assert.doesNotMatch(html, /Anyone can be listed on Community Catalog/);
    assert.match(html, /cleared/i);
  });

  await t.test("explicitly unavailable target clears prior explanation", () => {
    const cleared = explainTrustWarningScopeChange(
      prior.state,
      providerTarget({
        available: false,
        unavailableReason: "Listing was removed from catalog.",
      }),
    );
    assert.equal(cleared.status, "cleared");
    assert.equal(cleared.previousExplanationCleared, true);
    assert.equal(
      cleared.unavailableReason,
      "Listing was removed from catalog.",
    );
    const html = renderPage(cleared.view);
    assert.doesNotMatch(html, /Anyone can be listed on Community Catalog/);
    assert.match(html, /Listing was removed from catalog\./);
  });

  await t.test(
    "unknown publisher evidence rejects provider scope and clears prior explanation",
    () => {
      const cleared = explainTrustWarningScopeChange(
        prior.state,
        providerTarget({
          available: true,
          publisher: { status: "unknown" },
        }),
      );
      assert.equal(cleared.status, "cleared");
      assert.equal(cleared.previousExplanationCleared, true);
      assert.match(cleared.unavailableReason, /Publisher evidence is unknown/i);
      assert.equal(cleared.explanation, null);
    },
  );
});

test("keeps a failed security scan paused using supplied decisions across all scopes", () => {
  const failedDecision = decideByTrust(
    {
      itemId: "skill-check",
      version: "1.0.0",
      operation: "load",
      isNewItem: false,
      scan: "failed",
      source: "source-a",
      publisher: { status: "official", providerId: "provider-example" },
      commitOnDefaultBranch: true,
    },
    [
      {
        valid: true,
        scope: "source",
        scopeId: "source-a",
        setting: "never-ask",
        operations: ["download", "load"],
      },
    ],
  );

  assert.equal(failedDecision.outcome, "paused");

  let state = createTrustWarningScopeChangeState();
  for (const target of [sourceTarget(), providerTarget(), skillTarget()]) {
    const res = explainTrustWarningScopeChange(state, target, {
      decisions: [failedDecision],
    });
    assert.equal(res.scanPaused, true);
    assert.equal(res.explanation.scanPaused, true);
    assert.ok(res.pausedReasons.length > 0);
    assert.equal(res.modifiesTrust, false);
    assert.equal(res.grantsAccess, false);
    const html = renderPage(res.view);
    assert.match(html, /remains paused/i);
    state = res.state;
  }
});

test("does not mutate inputs and strips control/bidi characters", () => {
  const prior = explainTrustWarningScopeChange(
    createTrustWarningScopeChangeState(),
    sourceTarget({
      label: "Bad\u202eSource",
      source: { sourceId: "source-bidi", name: "Bad\u202eSource" },
    }),
  );
  const snapshot = JSON.stringify(prior.state);
  const next = explainTrustWarningScopeChange(
    prior.state,
    skillTarget({ label: "Clean\u0007Skill" }),
  );
  assert.equal(JSON.stringify(prior.state), snapshot);
  assert.doesNotMatch(renderPage(next.view), /\u202e|\u0007/);
  assert.equal(Object.isFrozen(next), true);
  assert.equal(Object.isFrozen(next.explanation), true);
});
