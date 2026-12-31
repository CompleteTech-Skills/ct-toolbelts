import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";

const item = { kind: "tool", tokens: 10, loaded: true };

test("warning copy distinguishes missing capacity from a reported zero", () => {
  const missingScore = calculateLoadScore({ items: [item] });
  const missing = describeScore(missingScore, {
    estimate: true,
    personPresent: true,
    usageBasis: "reported",
    contextBasis: "unknown",
    contextEstimate: true,
  });
  assert.equal(missingScore.contextCapacity, null);
  assert.match(scoreWarningText(missing), /context size is not known/);
  assert.match(missing.note, /context capacity is unknown/);

  const zeroScore = calculateLoadScore({ items: [item], freeContext: 0 });
  const zero = describeScore(zeroScore, {
    estimate: false,
    personPresent: true,
    usageBasis: "reported",
    contextBasis: "free-space",
    contextEstimate: false,
  });
  assert.equal(zeroScore.itemCount, 1);
  assert.equal(zeroScore.tokensUsed, 10);
  assert.equal(zeroScore.contextCapacity, 0);
  assert.equal(zero.level, null);
  assert.equal(zero.score, "unknown");
  assert.equal(zero.note, "No context space remains, so there is no score.");
  assert.match(scoreWarningText(zero), /No context space remains/);
  assert.doesNotMatch(scoreWarningText(zero), /did not report/);
  assert.equal(zero.confirm, "none");
  assert.equal(mayLoad(zero, false), true);
});

test("zero capacity keeps only applicable estimate reasons", async (t) => {
  const neutral = "some score inputs are estimated";
  const cases = [
    ["no breakdown", {}, neutral],
    ["reported items only", { usageBasis: "reported" }, neutral],
    [
      "estimated items only",
      { usageBasis: "estimated" },
      "item sizes are estimated",
    ],
    [
      "explicit free-space estimate",
      { contextBasis: "free-space", contextEstimate: true, estimate: false },
      neutral,
    ],
    [
      "estimated items with unknown context basis",
      { contextBasis: "unknown", usageEstimate: true },
      "item sizes are estimated",
    ],
    [
      "manual capacity",
      { contextBasis: "user-setting" },
      "context size uses your setting",
    ],
    [
      "estimated items and reported window",
      {
        contextBasis: "total-window",
        contextEstimate: true,
        usageEstimate: true,
      },
      "item sizes are estimated and free space is estimated from the reported window",
    ],
  ];

  for (const [name, options, reason] of cases) {
    await t.test(name, () => {
      const score = calculateLoadScore({
        items: [item],
        ...(options.contextBasis === "free-space"
          ? { freeContext: 0 }
          : { totalContext: 0 }),
      });
      const warning = describeScore(score, {
        personPresent: true,
        estimate: true,
        ...options,
      });
      assert.equal(
        warning.note,
        `No context space remains, so there is no score. Estimate: ${reason}.`,
      );
    });
  }
});

test("zero free space with residents and a recovered measurement score normally", () => {
  const resident = {
    kind: "skill",
    tokens: 8,
    loaded: true,
    resident: true,
    residentTokens: 100,
  };
  const residentScore = calculateLoadScore({
    items: [resident, item],
    freeContext: 0,
  });
  const residentWarning = describeScore(residentScore, {
    estimate: false,
    personPresent: true,
    usageBasis: "reported",
    contextBasis: "free-space",
    contextEstimate: false,
  });
  assert.equal(residentScore.contextCapacity, 100);
  assert.equal(residentScore.itemCount, 2);
  assert.equal(residentScore.tokensUsed, 18);
  assert.equal(residentScore.rawScore, 46);
  assert.equal(residentWarning.score, "46");
  assert.equal(residentWarning.level, "warning");
  assert.equal(residentWarning.note, null);
  assert.equal(residentWarning.confirm, "none");

  const recoveredScore = calculateLoadScore({
    items: [item],
    totalContext: 100,
  });
  const recovered = describeScore(recoveredScore, {
    estimate: false,
    personPresent: true,
  });
  assert.equal(recoveredScore.contextCapacity, 100);
  assert.equal(recovered.level, "warning");
  assert.equal(recovered.message, "Results may suffer with this much loaded.");
  assert.equal(recovered.score, recoveredScore.display);
  assert.equal(recovered.note, null);
});

test("ordinary warning wording and strong warning click requirements are unchanged", async (t) => {
  const cases = [
    {
      level: "warning",
      score: "25",
      message: "Results may suffer with this much loaded.",
      confirm: "none",
    },
    {
      level: "slow-down",
      score: "50",
      message: "Hey bro, slow down. This may not perform as well as you think.",
      confirm: "none",
    },
    {
      level: "strong-warning",
      score: "75",
      message: "Hey bro, slow down. This may not perform as well as you think.",
      confirm: "click",
    },
  ];

  for (const expected of cases) {
    await t.test(expected.level, () => {
      const warning = describeScore(
        {
          display: expected.score,
          level: expected.level,
          contextCapacity: 100,
        },
        { estimate: false, personPresent: true },
      );
      assert.equal(warning.message, expected.message);
      assert.equal(warning.confirm, expected.confirm);
      assert.equal(mayLoad(warning, false), expected.confirm !== "click");
      assert.equal(mayLoad(warning, true), true);
    });
  }
});
