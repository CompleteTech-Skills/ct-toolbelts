import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateSharedFragmentSavings } from "../packages/core/src/estimate-shared-fragment-savings.ts";

function skillTokens(events, name) {
  return (
    contextUsage({ events }).items.find(
      (item) => item.kind === "skill" && item.name === name,
    )?.tokens ?? 0
  );
}

function assertReconcilesPrefixes(events, result) {
  assert.equal(result.basis, "estimated");
  assert.equal(
    result.currentTokens,
    result.naiveTokens -
      result.repeatedTokens +
      result.replacementDeltaTokens +
      result.roundingDriftTokens,
  );
  for (const step of result.steps) {
    assert.equal(
      step.currentTokens,
      skillTokens(events.slice(0, step.eventIndex + 1), result.name),
    );
    assert.equal(
      step.currentTokens,
      step.naiveTokens -
        step.repeatedTokens +
        step.replacementDeltaTokens +
        step.roundingDriftTokens,
    );
  }
}

test("counts identical text from different named parts as distinct file text", () => {
  const secretFragment = "SHARED_BODY_1234";
  const events = [
    {
      kind: "skill",
      name: "shared-parts",
      event: "loaded",
      text: "summary!",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "shared-parts",
      event: "instructions-read",
      text: secretFragment,
      textMode: "additional",
      part: "refs/a.md",
    },
    {
      kind: "skill",
      name: "shared-parts",
      event: "instructions-read",
      text: secretFragment,
      textMode: "additional",
      part: "refs/b.md",
    },
  ];

  const [result] = estimateSharedFragmentSavings(events);
  assertReconcilesPrefixes(events, result);

  assert.equal(result.currentTokens, 10);
  assert.equal(result.naiveTokens, 10);
  assert.equal(result.repeatedTokens, 0);
  assert.equal(result.replacementDeltaTokens, 0);
  assert.equal(result.roundingDriftTokens, 0);
  assert.deepEqual(result.addedEventIndices, [0, 1, 2]);
  assert.deepEqual(result.duplicateEventIndices, []);
  assert.deepEqual(result.replacementEventIndices, []);
  assert.equal(result.counts.added, 3);
  assert.equal(result.counts.duplicate, 0);
  assert.equal(result.counts.sharedTextAcrossParts, 1);
  assert.equal(result.steps[1].sharedTextAcrossParts, false);
  assert.equal(result.steps[2].sharedTextAcrossParts, true);
  assert.equal(result.steps[2].outcome, "added");
  assert.equal(JSON.stringify(result).includes("summary!"), false);
  assert.equal(JSON.stringify(result).includes(secretFragment), false);
});

test("records exact rereads as duplicates that add no size", () => {
  const events = [
    {
      kind: "skill",
      name: "reread",
      event: "loaded",
      text: "abcd",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "reread",
      event: "instructions-read",
      text: "EFGH1234",
      textMode: "additional",
      part: "refs/a.md",
    },
    {
      kind: "skill",
      name: "reread",
      event: "instructions-read",
      text: "EFGH1234",
      textMode: "additional",
      part: "refs/a.md",
    },
    {
      kind: "skill",
      name: "reread",
      event: "instructions-read",
      text: "UNPARTED",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "reread",
      event: "instructions-read",
      text: "UNPARTED",
      textMode: "additional",
    },
  ];

  const [result] = estimateSharedFragmentSavings(events);
  assertReconcilesPrefixes(events, result);

  assert.equal(result.currentTokens, 5);
  assert.equal(result.naiveTokens, 9);
  assert.equal(result.repeatedTokens, 4);
  assert.equal(result.replacementDeltaTokens, 0);
  assert.equal(result.roundingDriftTokens, 0);
  assert.deepEqual(result.addedEventIndices, [0, 1, 3]);
  assert.deepEqual(result.duplicateEventIndices, [2, 4]);
  assert.deepEqual(result.replacementEventIndices, []);
  assert.equal(result.steps[2].deltaTokens, 0);
  assert.equal(result.steps[2].outcome, "duplicate");
  assert.equal(result.steps[4].deltaTokens, 0);
  assert.equal(result.steps[4].outcome, "duplicate");
  assert.equal(result.steps[4].part, undefined);
  assert.equal(JSON.stringify(result).includes("EFGH1234"), false);
  assert.equal(JSON.stringify(result).includes("UNPARTED"), false);
});

test("treats an updated part as distinct text while rereading the prior version stays duplicate", () => {
  const events = [
    {
      kind: "skill",
      name: "updated-part",
      event: "loaded",
      text: "v1-alpha",
      textMode: "additional",
      part: "refs/guide.md",
    },
    {
      kind: "skill",
      name: "updated-part",
      event: "instructions-read",
      text: "v2-alpha-beta",
      textMode: "additional",
      part: "refs/guide.md",
    },
    {
      kind: "skill",
      name: "updated-part",
      event: "instructions-read",
      text: "v1-alpha",
      textMode: "additional",
      part: "refs/guide.md",
    },
  ];

  const [result] = estimateSharedFragmentSavings(events);
  assertReconcilesPrefixes(events, result);

  assert.deepEqual(result.addedEventIndices, [0, 1]);
  assert.deepEqual(result.duplicateEventIndices, [2]);
  assert.equal(result.counts.added, 2);
  assert.equal(result.counts.duplicate, 1);
  assert.equal(result.steps[1].outcome, "added");
  assert.ok(result.steps[1].deltaTokens > 0);
  assert.equal(result.steps[2].outcome, "duplicate");
  assert.equal(result.steps[2].deltaTokens, 0);
  assert.equal(result.currentTokens, Math.ceil((8 + 13) / 4));
  assert.equal(result.naiveTokens, Math.ceil((8 + 13 + 8) / 4));
  assert.equal(
    result.repeatedTokens,
    result.naiveTokens - result.currentTokens,
  );
  assert.equal(JSON.stringify(result).includes("v2-alpha-beta"), false);
});

test("separates current snapshot replacement and removal from repetition savings", () => {
  const events = [
    {
      kind: "skill",
      name: "snapshot",
      event: "loaded",
      text: "keep",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "snapshot",
      event: "instructions-read",
      text: "evicted-body",
      textMode: "additional",
      part: "refs/evicted.md",
    },
    {
      kind: "skill",
      name: "snapshot",
      event: "instructions-read",
      text: "evicted-body",
      textMode: "additional",
      part: "refs/evicted.md",
    },
    {
      kind: "skill",
      name: "snapshot",
      event: "instructions-read",
      text: "keep",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "snapshot",
      event: "instructions-read",
      text: "keep",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "snapshot",
      event: "instructions-read",
      text: "evicted-body",
      textMode: "additional",
      part: "refs/evicted.md",
    },
    {
      kind: "skill",
      name: "snapshot",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "snapshot",
      event: "loaded",
      text: "after-clear!",
      textMode: "additional",
      part: "SKILL.md",
    },
  ];

  const [result] = estimateSharedFragmentSavings(events);
  assertReconcilesPrefixes(events, result);

  assert.equal(result.hasReplacement, true);
  assert.equal(result.hasRemoval, true);
  assert.deepEqual(result.replacementEventIndices, [3, 6]);
  assert.deepEqual(result.duplicateEventIndices, [2, 4]);
  assert.deepEqual(result.addedEventIndices, [0, 1, 5, 7]);
  assert.equal(result.steps[3].outcome, "replaced");
  assert.equal(result.steps[3].part, undefined);
  assert.equal(result.steps[3].deltaTokens, -3);
  assert.equal(result.steps[4].outcome, "duplicate");
  assert.equal(result.steps[4].deltaTokens, 0);
  assert.equal(result.steps[5].outcome, "added");
  assert.equal(result.steps[5].deltaTokens, 3);
  assert.equal(result.steps[6].outcome, "removed");
  assert.equal(result.steps[6].deltaTokens, -4);
  assert.equal(result.replacementDeltaTokens, -7);
  assert.equal(result.repeatedTokens, 4);
  assert.equal(result.roundingDriftTokens, 0);
  assert.equal(result.currentTokens, 3);
  assert.equal(result.naiveTokens, 14);
  assert.equal(JSON.stringify(result).includes("evicted-body"), false);
  assert.equal(JSON.stringify(result).includes("after-clear!"), false);
});

test("tracks Unicode text across rounding boundaries and split surrogate pairs", () => {
  const highSurrogate = String.fromCharCode(0xd83d);
  const lowSurrogate = String.fromCharCode(0xde80);
  const events = [
    {
      kind: "skill",
      name: "unicode",
      event: "loaded",
      text: "😀",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "unicode",
      event: "instructions-read",
      text: "漢字",
      textMode: "additional",
      part: "refs/cjk.md",
    },
    {
      kind: "skill",
      name: "unicode",
      event: "instructions-read",
      text: "é",
      textMode: "additional",
      part: "refs/accent.md",
    },
    {
      kind: "skill",
      name: "unicode",
      event: "instructions-read",
      text: "é",
      textMode: "additional",
      part: "refs/accent.md",
    },
    {
      kind: "skill",
      name: "unicode",
      event: "instructions-read",
      text: `ab${highSurrogate}`,
      textMode: "additional",
      part: "refs/pair-1.md",
    },
    {
      kind: "skill",
      name: "unicode",
      event: "instructions-read",
      text: `${lowSurrogate}cd`,
      textMode: "additional",
      part: "refs/pair-2.md",
    },
    {
      kind: "skill",
      name: "unicode",
      event: "instructions-read",
      text: "🚀",
      textMode: "additional",
      part: "refs/rocket.md",
    },
  ];

  const [result] = estimateSharedFragmentSavings(events);
  assertReconcilesPrefixes(events, result);

  // 1 (😀) + 2 (漢字) + 1 (é) = 4 code points -> 1 token (not 3 per-fragment).
  assert.equal(result.steps[0].codePoints, 1);
  assert.equal(result.steps[1].codePoints, 2);
  assert.equal(result.steps[2].codePoints, 1);
  assert.equal(result.steps[2].currentTokens, 1);
  assert.equal(result.steps[2].naivePerFragmentTokens, 3);
  // Duplicate "é" pushes naive from 4 -> 5 code points (1 -> 2 tokens).
  assert.equal(result.steps[3].outcome, "duplicate");
  assert.equal(result.steps[3].currentTokens, 1);
  assert.equal(result.steps[3].naiveTokens, 2);
  assert.equal(result.steps[3].repeatedTokens, 1);
  // Split surrogate pair merges to 1 code point across pair-1 and pair-2.
  assert.equal(
    result.steps[5].currentTokens,
    skillTokens(events.slice(0, 6), "unicode"),
  );
  assert.equal(result.currentTokens, Math.ceil((4 + 3 + 3 - 1 + 1) / 4));
  assert.equal(JSON.stringify(result).includes("漢字"), false);
  assert.equal(JSON.stringify(result).includes("🚀"), false);
});

test("isolates rounding drift from replacement when remainder shifts without duplicates", () => {
  const events = [
    {
      kind: "skill",
      name: "drift",
      event: "loaded",
      text: "a",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "drift",
      event: "instructions-read",
      text: "abc",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "drift",
      event: "instructions-read",
      text: "def",
      textMode: "additional",
      part: "refs/more.md",
    },
  ];

  const [result] = estimateSharedFragmentSavings(events);
  assertReconcilesPrefixes(events, result);

  assert.equal(result.repeatedTokens, 0);
  assert.equal(result.replacementDeltaTokens, 0);
  assert.equal(result.roundingDriftTokens, 1);
  assert.equal(result.naiveTokens, 1);
  assert.equal(result.currentTokens, 2);
});

test("ignores interleaved tool events, handles prototype-like names, and tracks no-text events", () => {
  const events = [
    {
      kind: "tool",
      serverId: "srv",
      name: "lookup",
      event: "loaded",
      text: "tool-definition-text",
    },
    {
      kind: "skill",
      name: "constructor",
      event: "loaded",
      text: "abcd",
      textMode: "additional",
      part: "__proto__",
    },
    {
      kind: "skill",
      name: "constructor",
      event: "instructions-read",
      part: "toString",
    },
    {
      kind: "skill",
      name: "constructor",
      event: "instructions-read",
      text: "abcd",
      textMode: "additional",
      part: "__proto__",
    },
    {
      kind: "skill",
      name: "other",
      event: "loaded",
      text: "xyz!",
      textMode: "additional",
      part: "SKILL.md",
    },
  ];

  const results = estimateSharedFragmentSavings(events);
  assert.deepEqual(
    results.map((r) => r.name),
    ["constructor", "other"],
  );
  assertReconcilesPrefixes(events, results[0]);
  assertReconcilesPrefixes(events, results[1]);

  assert.equal(results[0].counts.noText, 1);
  assert.equal(results[0].steps[1].outcome, "no-text");
  assert.equal(results[0].steps[1].eventIndex, 2);
  assert.equal(results[0].steps[2].outcome, "duplicate");
  assert.equal(results[0].steps[2].eventIndex, 3);
  assert.equal(results[0].repeatedTokens, 1);
  assert.equal(results[1].steps[0].eventIndex, 4);
  assert.equal(JSON.stringify(results).includes("tool-definition-text"), false);
});

test("returns empty array for empty history and rejects invalid events", () => {
  assert.deepEqual(estimateSharedFragmentSavings([]), []);
  assert.throws(
    () =>
      estimateSharedFragmentSavings([
        {
          kind: "skill",
          name: "bad",
          event: "loaded",
          text: "x",
          part: "",
        },
      ]),
    TypeError,
  );
});
