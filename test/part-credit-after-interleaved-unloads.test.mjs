import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimatePartReleaseAttribution } from "../packages/core/src/estimate-part-release-attribution.ts";

function countCodePoints(text) {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

/**
 * Independent ledger of delivered code points rounded up once per skill
 * (Math.ceil(codePoints / 4)). Tracks no raw text in its returned records.
 */
function buildIndependentSkillLedger(events) {
  const skills = new Map();

  for (let eventIndex = 0; eventIndex < events.length; eventIndex += 1) {
    const event = events[eventIndex];
    if (event.kind !== "skill") continue;

    let state = skills.get(event.name);
    if (state === undefined) {
      state = {
        name: event.name,
        codePoints: 0,
        lastCodeUnit: undefined,
        represented: new Set(),
        partFragments: new Map(),
        hasSummary: false,
        initialSummaryTokens: 0,
        parts: new Map(),
        unattributedTokens: 0,
        totalTokens: 0,
        steps: [],
      };
      skills.set(event.name, state);
    }

    if (event.text === undefined && event.event !== "instructions-read") {
      continue;
    }

    const beforeTokens = state.totalTokens;

    if (event.text !== undefined) {
      const text = event.text;
      if (event.textMode === "current") {
        state.codePoints = countCodePoints(text);
        state.lastCodeUnit =
          text.length === 0 ? undefined : text.charCodeAt(text.length - 1);
        state.represented = new Set(
          [...state.represented].filter((fragment) => text.includes(fragment)),
        );
        for (const [part, fragments] of state.partFragments) {
          const retained = new Set(
            [...fragments].filter((fragment) => text.includes(fragment)),
          );
          if (retained.size === 0) state.partFragments.delete(part);
          else state.partFragments.set(part, retained);
        }
        state.represented.add(text);
      } else if (event.part !== undefined) {
        let fragments = state.partFragments.get(event.part);
        if (fragments === undefined) {
          fragments = new Set();
          state.partFragments.set(event.part, fragments);
        }
        if (!fragments.has(text)) {
          state.codePoints += countCodePoints(text);
          if (text.length > 0) {
            const first = text.charCodeAt(0);
            if (
              state.lastCodeUnit !== undefined &&
              state.lastCodeUnit >= 0xd800 &&
              state.lastCodeUnit <= 0xdbff &&
              first >= 0xdc00 &&
              first <= 0xdfff
            ) {
              state.codePoints -= 1;
            }
            state.lastCodeUnit = text.charCodeAt(text.length - 1);
          }
          fragments.add(text);
          state.represented.add(text);
        }
      } else if (!state.represented.has(text)) {
        state.codePoints += countCodePoints(text);
        state.represented.add(text);
      }
      state.totalTokens = Math.ceil(state.codePoints / 4);
    }

    const deltaTokens = state.totalTokens - beforeTokens;

    if (event.text === undefined) {
      // Textless instructions-read produces a zero-change step.
    } else if (event.textMode === "current") {
      state.initialSummaryTokens = 0;
      state.parts = new Map();
      state.unattributedTokens = state.totalTokens;
      state.hasSummary = true;
    } else if (event.event === "loaded" && !state.hasSummary) {
      state.initialSummaryTokens += deltaTokens;
      state.hasSummary = true;
    } else if (event.part !== undefined) {
      state.parts.set(
        event.part,
        (state.parts.get(event.part) ?? 0) + deltaTokens,
      );
    } else {
      state.unattributedTokens += deltaTokens;
    }

    state.steps.push({
      eventIndex,
      ...(event.textMode === "current" ? {} : { part: event.part }),
      deltaTokens,
      totalTokens: state.totalTokens,
    });
  }

  return [...skills.values()].map((state) => ({
    name: state.name,
    initialSummaryTokens: state.initialSummaryTokens,
    parts: Object.fromEntries(state.parts),
    unattributedTokens: state.unattributedTokens,
    totalTokens: state.totalTokens,
    steps: state.steps,
  }));
}

test("attributes interleaved skills across staggered unloads, reread, single-skill replacement, replay, and a same-name tool", () => {
  const events = [
    // 0: skill alpha initial summary, marked resident
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: "a",
      textMode: "additional",
      part: "SKILL.md",
      resident: true,
    },
    // 1: tool sharing skill name "alpha"
    {
      kind: "tool",
      serverId: "shared-server",
      name: "alpha",
      event: "loaded",
      text: "synthetic-tool-definition",
      textMode: "current",
      resident: true,
    },
    // 2: skill beta initial summary, marked resident
    {
      kind: "skill",
      name: "beta",
      event: "loaded",
      text: "abcd",
      textMode: "additional",
      part: "SKILL.md",
      resident: true,
    },
    // 3: skill alpha grows text (1 -> 3 code points) without increasing rounded estimate (1 -> 1)
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "bc",
      textMode: "additional",
      part: "refs/shared.md",
    },
    // 4: skill beta reads identically named part
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: "efghij",
      textMode: "additional",
      part: "refs/shared.md",
    },
    // 5: same-name tool called with additional text
    {
      kind: "tool",
      serverId: "shared-server",
      name: "alpha",
      event: "called",
      text: "synthetic-tool-call-body",
      textMode: "additional",
    },
    // 6: skill alpha reads second identically named part
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "defgh",
      textMode: "additional",
      part: "refs/notes.md",
    },
    // 7: unload alpha without clearing its text; residency explicitly cleared
    {
      kind: "skill",
      name: "alpha",
      event: "unloaded",
      resident: false,
    },
    // 8: skill beta reads refs/notes.md
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: "klm",
      textMode: "additional",
      part: "refs/notes.md",
    },
    // 9: read alpha again after it was unloaded
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "ijk",
      textMode: "additional",
      part: "refs/shared.md",
    },
    // 10: unload beta at a different point, keeping resident: true
    {
      kind: "skill",
      name: "beta",
      event: "unloaded",
      resident: true,
    },
    // 11: deliver a shorter current replacement to alpha only
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "xyzw",
      textMode: "current",
    },
    // 12: clear same-name tool without affecting skill alpha
    {
      kind: "tool",
      serverId: "shared-server",
      name: "alpha",
      event: "unloaded",
      text: "",
      textMode: "current",
      resident: false,
    },
    // 13: replay previously seen part on beta (must produce zero delta)
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: "efghij",
      textMode: "additional",
      part: "refs/shared.md",
    },
    // 14: additive read on alpha after its current replacement
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "12345",
      textMode: "additional",
      part: "refs/shared.md",
    },
  ];

  const snapshot = structuredClone(events);
  const attribution = estimatePartReleaseAttribution(events);
  const ledger = buildIndependentSkillLedger(events);
  const usage = contextUsage({ events, trace: true });

  // Input must not be mutated.
  assert.deepEqual(events, snapshot);

  // Attribution matches independent per-skill rounded ledger.
  assert.deepEqual(attribution, ledger);

  // Only the two skills appear; same-name tool is excluded.
  assert.deepEqual(
    attribution.map(({ name }) => name),
    ["alpha", "beta"],
  );

  const alpha = attribution.find(({ name }) => name === "alpha");
  const beta = attribution.find(({ name }) => name === "beta");
  assert.ok(alpha);
  assert.ok(beta);

  // Signed part changes and unattributed remainder reconcile exactly.
  for (const skill of attribution) {
    const partSum = Object.values(skill.parts).reduce(
      (sum, value) => sum + value,
      0,
    );
    assert.equal(
      skill.initialSummaryTokens + partSum + skill.unattributedTokens,
      skill.totalTokens,
    );
  }

  // alpha had its history reset by the current replacement, then gained refs/shared.md.
  assert.equal(alpha.initialSummaryTokens, 0);
  assert.equal(alpha.unattributedTokens, 1);
  assert.deepEqual(alpha.parts, { "refs/shared.md": 2 });
  assert.equal(alpha.totalTokens, 3);

  // Check the negative replacement delta on alpha at global event 11.
  const replaceStep = alpha.steps.find(({ eventIndex }) => eventIndex === 11);
  assert.ok(replaceStep);
  assert.equal(replaceStep.deltaTokens, -2);
  assert.equal(replaceStep.totalTokens, 1);
  assert.equal(replaceStep.part, undefined);

  // beta was unaffected by alpha's replacement and by the replay at global event 13.
  assert.equal(beta.initialSummaryTokens, 1);
  assert.equal(beta.unattributedTokens, 0);
  assert.deepEqual(beta.parts, { "refs/shared.md": 2, "refs/notes.md": 1 });
  assert.equal(beta.totalTokens, 4);

  // Event where text grew without increasing the rounded estimate (event 3).
  const zeroGrowthStep = alpha.steps.find(({ eventIndex }) => eventIndex === 3);
  assert.ok(zeroGrowthStep);
  assert.equal(zeroGrowthStep.part, "refs/shared.md");
  assert.equal(zeroGrowthStep.deltaTokens, 0);
  assert.equal(zeroGrowthStep.totalTokens, 1);

  const zeroGrowthCheckpoint = usage.eventTrace[3];
  assert.equal(zeroGrowthCheckpoint.position, 3);
  assert.equal(zeroGrowthCheckpoint.kind, "skill");
  assert.equal(zeroGrowthCheckpoint.name, "alpha");
  assert.equal(zeroGrowthCheckpoint.contentEffect, "added");
  assert.equal(zeroGrowthCheckpoint.beforeTokens, 1);
  assert.equal(zeroGrowthCheckpoint.afterTokens, 1);
  assert.equal(zeroGrowthCheckpoint.tokenDelta, 0);

  // Every step's global eventIndex matches contextUsage eventTrace checkpoints.
  for (const skill of attribution) {
    for (const step of skill.steps) {
      const checkpoint = usage.eventTrace[step.eventIndex];
      assert.ok(checkpoint);
      assert.equal(checkpoint.position, step.eventIndex);
      assert.equal(checkpoint.kind, "skill");
      assert.equal(checkpoint.name, skill.name);
      assert.equal(checkpoint.afterTokens, step.totalTokens);
      assert.equal(checkpoint.tokenDelta, step.deltaTokens);
    }
  }

  // Residency stays distinct from historical text attribution.
  const alphaUsage = usage.items.find(
    (item) => item.kind === "skill" && item.name === "alpha",
  );
  const betaUsage = usage.items.find(
    (item) => item.kind === "skill" && item.name === "beta",
  );
  const toolUsage = usage.items.find(
    (item) =>
      item.kind === "tool" &&
      item.serverId === "shared-server" &&
      item.name === "alpha",
  );
  assert.ok(alphaUsage && betaUsage && toolUsage);

  assert.equal(alphaUsage.loaded, false);
  assert.equal(alphaUsage.resident, false);
  assert.equal(alphaUsage.residentTokens, undefined);
  assert.equal(alphaUsage.inContext, true);
  assert.equal(alphaUsage.tokens, alpha.totalTokens);

  assert.equal(betaUsage.loaded, false);
  assert.equal(betaUsage.resident, true);
  assert.equal(betaUsage.residentTokens, 4);
  assert.equal(betaUsage.inContext, true);
  assert.equal(betaUsage.tokens, beta.totalTokens);

  assert.equal(toolUsage.loaded, false);
  assert.equal(toolUsage.resident, false);
  assert.equal(toolUsage.inContext, false);
  assert.equal(toolUsage.definitionInContext, false);
  assert.equal(toolUsage.tokens, 0);

  // Replayed part checkpoint on beta is recorded as repeated with zero delta.
  assert.equal(usage.eventTrace[13].contentEffect, "repeated");
  assert.equal(usage.eventTrace[13].tokenDelta, 0);

  // No raw synthetic text leaks into the attribution report.
  const serialized = JSON.stringify(attribution);
  for (const secret of [
    "synthetic-tool-definition",
    "synthetic-tool-call-body",
    "efghij",
    "xyzw",
    "12345",
  ]) {
    assert.equal(serialized.includes(secret), false);
  }
});

test("replays after a current replacement distinguish retained from evicted fragments", () => {
  const events = [
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: "head",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "kept-part",
      textMode: "additional",
      part: "refs/shared.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "gone-part",
      textMode: "additional",
      part: "refs/notes.md",
    },
    // Replacement keeps "kept-part" but drops "gone-part"
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "kept-part!",
      textMode: "current",
    },
    // Replaying retained fragment adds nothing
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "kept-part",
      textMode: "additional",
      part: "refs/shared.md",
    },
    // Replaying evicted fragment adds it back
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "gone-part",
      textMode: "additional",
      part: "refs/notes.md",
    },
  ];

  const attribution = estimatePartReleaseAttribution(events);
  const ledger = buildIndependentSkillLedger(events);
  const usage = contextUsage({ events, trace: true });

  assert.deepEqual(attribution, ledger);
  assert.equal(usage.eventTrace[4].contentEffect, "repeated");
  assert.equal(usage.eventTrace[4].tokenDelta, 0);
  assert.equal(usage.eventTrace[5].contentEffect, "added");
  assert.ok(usage.eventTrace[5].tokenDelta > 0);
  assert.deepEqual(attribution[0].parts, {
    "refs/shared.md": 0,
    "refs/notes.md": 2,
  });
  assert.equal(attribution[0].unattributedTokens, 3);
  assert.equal(attribution[0].totalTokens, 5);
  assert.equal(
    attribution[0].initialSummaryTokens +
      Object.values(attribution[0].parts).reduce((a, b) => a + b, 0) +
      attribution[0].unattributedTokens,
    attribution[0].totalTokens,
  );
  assert.equal(JSON.stringify(attribution).includes("kept-part"), false);
  assert.equal(JSON.stringify(attribution).includes("gone-part"), false);
});
