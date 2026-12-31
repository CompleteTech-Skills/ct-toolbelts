import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { projectSessionLoad } from "../packages/server/src/project-session-load.ts";
import { scoreSession } from "../packages/server/src/session-score-input.ts";
import { itemKey } from "../packages/server/src/unload-plan.ts";

const skill = (name, shown) => ({ kind: "skill", name, shown });
const tool = (server, name, shown) => ({ kind: "tool", server, name, shown });

test("session score preferences apply to projections, retained items, and displayed boundaries", () => {
  const loaded = skill("guide", "g".repeat(9_384 * 4));
  const retained = tool("docs", "read", "r".repeat(200 * 4));
  const proposed = tool("docs", "search", "s".repeat(400 * 4));
  const state = {
    loads: { research: [loaded] },
    inContext: {
      [itemKey(loaded)]: { kind: "skill", name: "guide", tokens: 9_384 },
      [itemKey(retained)]: { kind: "tool", name: "docs/read", tokens: 200 },
    },
  };
  const settings = {
    warning: 20,
    slowDown: 25,
    strongWarning: 26,
    multiplier: 5,
  };
  const snapshot = structuredClone(state);

  const projection = projectSessionLoad(state, [proposed], {
    totalContext: 100_000,
    settings,
  });
  assert.equal(projection.before.itemCount, 2);
  assert.equal(projection.before.tokensUsed, 9_584);
  assert.ok(projection.before.rawScore < 25);
  assert.equal(projection.before.display, "25");
  assert.equal(projection.before.level, "slow-down");
  assert.equal(projection.after.itemCount, 3);
  assert.equal(projection.after.level, "strong-warning");
  assert.deepEqual(state, snapshot);

  const restored = scoreSession(state, {
    totalContext: 100_000,
    settings: DEFAULT_SCORE_SETTINGS,
  });
  assert.equal(restored.display, "25");
  assert.equal(restored.level, "warning");

  const legacyMultiplier = scoreSession(state, {
    totalContext: 100_000,
    multiplier: 10,
  });
  assert.equal(legacyMultiplier.display, "48.9");
  assert.equal(legacyMultiplier.level, "warning");

  const unknown = scoreSession(state, { settings });
  assert.equal(unknown.display, "unknown");
  assert.equal(unknown.level, null);
});

test("session scoring rejects conflicting and invalid preferences", () => {
  const state = { loads: {}, inContext: {} };
  assert.throws(
    () =>
      scoreSession(state, { settings: DEFAULT_SCORE_SETTINGS, multiplier: 5 }),
    /either settings or multiplier, not both/i,
  );
  assert.throws(
    () =>
      scoreSession(state, {
        totalContext: 100_000,
        settings: {
          warning: 25,
          slowDown: 25,
          strongWarning: 75,
          multiplier: 5,
        },
      }),
    /lower than slow down limit/i,
  );
});
