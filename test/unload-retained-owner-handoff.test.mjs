import assert from "node:assert/strict";
import test from "node:test";
import { scoreSession } from "../packages/server/src/session-score-input.ts";
import { itemKey, planUnload } from "../packages/server/src/unload-plan.ts";

const skill = (name, shown) => ({ kind: "skill", name, shown });
const tool = (server, name, shown) => ({ kind: "tool", server, name, shown });
const contextEntry = (item, tokens) => ({
  kind: item.kind,
  name: item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
  tokens,
});

test("expanded skill transfers owners before its final unload and remains scored", () => {
  const expanded = skill("handoff-guide", `instructions ${"x".repeat(396)}`);
  const alphaOnly = skill("alpha-only", `alpha ${"a".repeat(76)}`);
  const betaOnly = skill("beta-only", `beta ${"b".repeat(36)}`);
  const unseenTool = tool("hidden", "lookup", `definition ${"h".repeat(196)}`);
  const earlier = skill("earlier-retained", `old ${"r".repeat(116)}`);

  const tokens = {
    [itemKey(expanded)]: 101,
    [itemKey(alphaOnly)]: 20,
    [itemKey(betaOnly)]: 10,
    [itemKey(earlier)]: 30,
  };
  const inContext = {
    [itemKey(expanded)]: contextEntry(expanded, tokens[itemKey(expanded)]),
    [itemKey(alphaOnly)]: contextEntry(alphaOnly, tokens[itemKey(alphaOnly)]),
    [itemKey(betaOnly)]: contextEntry(betaOnly, tokens[itemKey(betaOnly)]),
    [itemKey(earlier)]: contextEntry(earlier, tokens[itemKey(earlier)]),
  };
  const initial = {
    loads: {
      alpha: [expanded, alphaOnly],
      beta: [expanded, betaOnly, unseenTool],
    },
    inContext,
  };
  const score = (state) =>
    scoreSession(state, {
      totalContext: 10_000,
      definitionAbsentKeys: [itemKey(unseenTool)],
    });

  // The expanded instructions and earlier retained item count before any unload.
  const before = score(initial);
  assert.equal(before.itemCount, 4);
  assert.equal(before.tokensUsed, 161);

  const alpha = planUnload(initial, "alpha");
  assert.deepEqual(alpha.removed, [alphaOnly]);
  assert.deepEqual(alpha.sharedKept, ["handoff-guide"]);
  assert.deepEqual(alpha.staysInContext, [contextEntry(alphaOnly, 20)]);
  const afterAlpha = { loads: alpha.loads, inContext };
  const afterAlphaScore = score(afterAlpha);
  assert.equal(afterAlphaScore.itemCount, 4);
  assert.equal(afterAlphaScore.tokensUsed, 161);

  // Gamma takes ownership after alpha leaves and before beta leaves.
  const withGamma = {
    loads: { ...afterAlpha.loads, gamma: [expanded] },
    inContext,
  };
  const gammaScore = score(withGamma);
  assert.equal(gammaScore.itemCount, 4);
  assert.equal(gammaScore.tokensUsed, 161);

  const beta = planUnload(withGamma, "beta");
  assert.deepEqual(beta.removed, [betaOnly, unseenTool]);
  assert.deepEqual(beta.sharedKept, ["handoff-guide"]);
  assert.deepEqual(beta.staysInContext, [contextEntry(betaOnly, 10)]);
  assert.deepEqual(beta.earlierInContext, [
    contextEntry(alphaOnly, 20),
    contextEntry(earlier, 30),
  ]);
  const afterBeta = { loads: beta.loads, inContext };
  const afterBetaScore = score(afterBeta);
  assert.equal(afterBetaScore.itemCount, 4);
  assert.equal(afterBetaScore.tokensUsed, 161);
  assert.ok(
    !beta.staysInContext.some((entry) => entry.name === "hidden/lookup"),
  );

  const gamma = planUnload(afterBeta, "gamma");
  assert.deepEqual(gamma.removed, [expanded]);
  assert.deepEqual(gamma.sharedKept, []);
  assert.deepEqual(gamma.stillLoaded, []);
  assert.deepEqual(gamma.staysInContext, [contextEntry(expanded, 101)]);
  assert.deepEqual(gamma.earlierInContext, [
    contextEntry(alphaOnly, 20),
    contextEntry(betaOnly, 10),
    contextEntry(earlier, 30),
  ]);
  assert.match(gamma.message, /Unloaded gamma\./);
  assert.match(
    gamma.message,
    /Stays in the conversation and keeps counting in the load score until a new session: handoff-guide \(101 tokens\)/,
  );
  assert.match(gamma.message, /Start a new session to clear it\./);
  assert.doesNotMatch(gamma.message, /Still loaded:/);
  assert.deepEqual(gamma.loads, {});

  const afterGamma = { loads: gamma.loads, inContext };
  const retainedScore = score(afterGamma);
  assert.equal(retainedScore.itemCount, 4);
  assert.equal(retainedScore.tokensUsed, 161);

  const cleanSessionScore = score({ loads: {}, inContext: {} });
  assert.equal(cleanSessionScore.itemCount, 0);
  assert.equal(cleanSessionScore.tokensUsed, 0);
  assert.equal(
    planUnload({ loads: {}, inContext: {} }).message,
    "Nothing was loaded.",
  );
});
