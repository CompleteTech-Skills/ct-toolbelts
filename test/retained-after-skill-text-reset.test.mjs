import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import {
  applyUsageContext,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import { usagePartResetBoundaries } from "../packages/core/src/usage-part-reset-boundaries.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  findRetained,
  isNewSessionRequest,
  retainedAnnouncement,
  retainedSection,
} from "../packages/picker/src/retained-items.ts";

const TOTAL_WINDOW = 10_000;

function derivedSizeFromBreakdown(breakdown) {
  const base = breakdown.lastReset?.totalTokens ?? 0;
  const partDelta = Object.values(breakdown.subsequentParts).reduce(
    (sum, delta) => sum + delta,
    0,
  );
  return base + partDelta + breakdown.subsequentUnattributedTokens;
}

function toSessionItem(item) {
  return {
    id: item.id,
    kind: item.kind,
    name: item.name,
    tokens: item.tokens,
    loaded: item.loaded,
    inContext: item.inContext,
    ...(item.definitionInContext === undefined
      ? {}
      : { definitionInContext: item.definitionInContext }),
  };
}

function bridgeFromEvents(events) {
  const initial = startUsageContext({
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  });
  return applyUsageContext(initial, { events });
}

test("retained marker uses post-reset size after full replacement and partial reread", () => {
  const events = [
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: "S".repeat(400),
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "beta",
      event: "loaded",
      text: "B".repeat(120),
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "O".repeat(400),
      textMode: "additional",
      part: "old-reference.md",
    },
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: "R".repeat(80),
      textMode: "additional",
      part: "guide.md",
    },
    // Replace alpha's instructions in full, discarding all stale text.
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "N".repeat(24),
      textMode: "current",
    },
    // Partially reread one part of alpha after the full reset.
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "P".repeat(16),
      textMode: "additional",
      part: "summary.md",
    },
    { kind: "skill", name: "alpha", event: "unloaded" },
  ];

  const boundaries = usagePartResetBoundaries(events);
  const alphaBoundary = boundaries.find((entry) => entry.name === "alpha");
  const betaBoundary = boundaries.find((entry) => entry.name === "beta");
  assert.ok(alphaBoundary);
  assert.ok(betaBoundary);

  assert.ok(alphaBoundary.lastReset);
  assert.equal(alphaBoundary.lastReset.eventIndex, 4);
  assert.equal(alphaBoundary.lastReset.empty, false);
  assert.ok(alphaBoundary.beforeReplacementTokens > alphaBoundary.totalTokens);
  assert.ok(
    (alphaBoundary.subsequentParts["summary.md"] ?? 0) > 0,
    "partial reread should be tracked after the full reset",
  );

  const alphaDerivedSize = derivedSizeFromBreakdown(alphaBoundary);
  assert.equal(alphaDerivedSize, alphaBoundary.totalTokens);
  assert.equal(betaBoundary.lastReset, undefined);

  const usage = contextUsage({ events });
  const betaUsage = usage.items.find(
    (item) => item.kind === "skill" && item.name === "beta",
  );
  assert.ok(betaUsage);
  assert.equal(betaUsage.tokens, betaBoundary.totalTokens);

  const state = bridgeFromEvents(events);
  const alphaId = usageItemId({ kind: "skill", name: "alpha" });
  const betaId = usageItemId({ kind: "skill", name: "beta" });
  const alphaBridged = state.items.find((item) => item.id === alphaId);
  const betaBridged = state.items.find((item) => item.id === betaId);
  assert.ok(alphaBridged);
  assert.ok(betaBridged);

  assert.equal(alphaBridged.loaded, false);
  assert.equal(alphaBridged.inContext, true);
  assert.equal(alphaBridged.tokens, alphaDerivedSize);
  assert.equal(betaBridged.loaded, true);
  assert.equal(betaBridged.inContext, true);
  assert.equal(betaBridged.tokens, betaBoundary.totalTokens);

  const sessionItems = state.items.map(toSessionItem);
  const retained = findRetained(sessionItems);
  assert.deepEqual(retained, [
    {
      id: alphaId,
      kind: "skill",
      name: "alpha",
      tokens: alphaDerivedSize,
    },
  ]);

  const html = renderNodes([retainedSection(retained, { supported: true })]);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /skill: alpha/);
  assert.match(
    html,
    new RegExp(`about ${alphaDerivedSize} tokens \\(estimate\\)`),
  );
  assert.match(
    html,
    new RegExp(
      `clear an estimated ${alphaDerivedSize} tokens from these items`,
    ),
  );
  assert.match(html, /Unloaded, still in context/);
  assert.match(html, /Start a new session/);
  assert.match(html, /name="action" value="new-session"/);
  assert.match(html, /name="confirm" value="yes"/);
  assert.doesNotMatch(
    html,
    new RegExp(`\\b${alphaBoundary.beforeReplacementTokens} tokens?\\b`),
  );
  assert.doesNotMatch(
    html,
    new RegExp(
      `\\b${alphaBoundary.beforeReplacementTokens + alphaDerivedSize} tokens?\\b`,
    ),
  );
  assert.doesNotMatch(html, /skill: beta/);

  const announcement = retainedAnnouncement(retained);
  assert.equal(
    announcement,
    "Still in the conversation: skill alpha. These unloaded items still use context and count in the load score.",
  );
});

test("keeps untouched second skill size when both skills are unloaded after alpha reset", () => {
  const events = [
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: "A".repeat(320),
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "beta",
      event: "loaded",
      text: "B".repeat(160),
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: "C".repeat(80),
      textMode: "additional",
      part: "details.md",
    },
    // Empty full replacement clears stale text before partial reread.
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "D".repeat(20),
      textMode: "additional",
      part: "excerpt.md",
    },
    { kind: "skill", name: "alpha", event: "unloaded" },
    { kind: "skill", name: "beta", event: "unloaded" },
  ];

  const boundaries = usagePartResetBoundaries(events);
  const alphaBoundary = boundaries.find((entry) => entry.name === "alpha");
  const betaBoundary = boundaries.find((entry) => entry.name === "beta");
  assert.ok(alphaBoundary);
  assert.ok(betaBoundary);

  assert.equal(alphaBoundary.lastReset?.empty, true);
  assert.equal(alphaBoundary.lastReset?.totalTokens, 0);
  assert.equal(betaBoundary.lastReset, undefined);

  const alphaDerivedSize = derivedSizeFromBreakdown(alphaBoundary);
  assert.equal(alphaDerivedSize, alphaBoundary.totalTokens);
  assert.ok(alphaDerivedSize > 0);
  assert.ok(alphaDerivedSize < alphaBoundary.beforeReplacementTokens);
  assert.ok(betaBoundary.totalTokens > alphaDerivedSize);

  const state = bridgeFromEvents(events);
  const alphaId = usageItemId({ kind: "skill", name: "alpha" });
  const betaId = usageItemId({ kind: "skill", name: "beta" });
  const retained = findRetained(state.items.map(toSessionItem));
  assert.deepEqual(retained, [
    {
      id: betaId,
      kind: "skill",
      name: "beta",
      tokens: betaBoundary.totalTokens,
    },
    {
      id: alphaId,
      kind: "skill",
      name: "alpha",
      tokens: alphaDerivedSize,
    },
  ]);

  const combinedTotal = betaBoundary.totalTokens + alphaDerivedSize;
  const staleCombinedTotal =
    betaBoundary.totalTokens + alphaBoundary.beforeReplacementTokens;
  const html = renderNodes([retainedSection(retained, { supported: true })]);
  assert.match(
    html,
    new RegExp(`about ${betaBoundary.totalTokens} tokens \\(estimate\\)`),
  );
  assert.match(
    html,
    new RegExp(`about ${alphaDerivedSize} tokens \\(estimate\\)`),
  );
  assert.match(
    html,
    new RegExp(`clear an estimated ${combinedTotal} tokens from these items`),
  );
  assert.doesNotMatch(html, new RegExp(`\\b${staleCombinedTotal} tokens?\\b`));
  assert.doesNotMatch(
    html,
    new RegExp(`\\b${alphaBoundary.beforeReplacementTokens} tokens?\\b`),
  );

  assert.equal(
    retainedAnnouncement(retained),
    "Still in the conversation: skill beta, skill alpha. These unloaded items still use context and count in the load score.",
  );
});

test("clears marker and announcement for confirmed release and new empty session", () => {
  const initial = startUsageContext({
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  });

  // New empty session has no retained items, section or announcement.
  const emptyRetained = findRetained(initial.items.map(toSessionItem));
  assert.deepEqual(emptyRetained, []);
  assert.equal(retainedSection(emptyRetained, { supported: true }), null);
  assert.equal(retainedAnnouncement(emptyRetained), null);

  // Confirming the new-session offer requires one exact "yes".
  assert.equal(isNewSessionRequest({ confirm: ["yes"] }), true);
  assert.equal(isNewSessionRequest({ confirm: ["no"] }), false);

  // Confirmed release reports the unloaded skill as no longer in context.
  const released = applyUsageContext(initial, {
    basis: "reported",
    items: [
      {
        kind: "skill",
        name: "alpha",
        tokens: 10,
        loaded: false,
        inContext: false,
        resident: false,
      },
      {
        kind: "skill",
        name: "beta",
        tokens: 50,
        loaded: false,
        inContext: false,
        resident: false,
      },
    ],
  });
  const releasedRetained = findRetained(released.items.map(toSessionItem));
  assert.deepEqual(releasedRetained, []);
  assert.equal(retainedSection(releasedRetained, { supported: true }), null);
  assert.equal(retainedAnnouncement(releasedRetained), null);
});

test("renders an explanation without a restart button when new sessions are unsupported", () => {
  const events = [
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: "X".repeat(240),
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "Y".repeat(16),
      textMode: "current",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "Z".repeat(12),
      textMode: "additional",
      part: "notes.md",
    },
    { kind: "skill", name: "alpha", event: "unloaded" },
  ];

  const [alphaBoundary] = usagePartResetBoundaries(events);
  assert.ok(alphaBoundary);
  const derivedSize = derivedSizeFromBreakdown(alphaBoundary);
  assert.equal(derivedSize, alphaBoundary.totalTokens);

  const state = bridgeFromEvents(events);
  const retained = findRetained(state.items.map(toSessionItem));
  assert.equal(retained.length, 1);
  assert.equal(retained[0].tokens, derivedSize);

  const reason = "This agent cannot start a new session.";
  const html = renderNodes([
    retainedSection(retained, { supported: false, reason }),
  ]);
  assert.match(html, /Still in the conversation/);
  assert.match(html, new RegExp(`about ${derivedSize} tokens \\(estimate\\)`));
  assert.match(html, /This agent cannot start a new session\./);
  assert.match(html, /Start a new session in your agent\./);
  assert.doesNotMatch(html, /<button/);
  assert.doesNotMatch(html, /name="action"/);
  assert.doesNotMatch(
    html,
    new RegExp(`\\b${alphaBoundary.beforeReplacementTokens} tokens?\\b`),
  );

  assert.equal(
    retainedAnnouncement(retained),
    "Still in the conversation: skill alpha. These unloaded items still use context and count in the load score.",
  );
});
