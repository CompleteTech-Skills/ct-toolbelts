import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateSharedFragmentSavings } from "../packages/core/src/estimate-shared-fragment-savings.ts";

function countCodePoints(text) {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

function appendCodePoints(acc, text) {
  acc.codePoints += countCodePoints(text);
  if (text.length === 0) return;

  const first = text.charCodeAt(0);
  if (
    acc.lastCodeUnit !== undefined &&
    acc.lastCodeUnit >= 0xd800 &&
    acc.lastCodeUnit <= 0xdbff &&
    first >= 0xdc00 &&
    first <= 0xdfff
  ) {
    acc.codePoints -= 1;
  }
  acc.lastCodeUnit = text.charCodeAt(text.length - 1);
}

/**
 * Independent prefix-by-prefix oracle calling contextUsage without trace: true.
 */
function prefixOracle(events) {
  contextUsage({ events });

  const trackers = new Map();
  for (let eventIndex = 0; eventIndex < events.length; eventIndex += 1) {
    const event = events[eventIndex];
    if (event.kind !== "skill") continue;

    let tracker = trackers.get(event.name);
    if (tracker === undefined) {
      tracker = {
        result: {
          name: event.name,
          basis: "estimated",
          currentTokens: 0,
          naiveTokens: 0,
          naivePerFragmentTokens: 0,
          repeatedTokens: 0,
          replacementDeltaTokens: 0,
          roundingDriftTokens: 0,
          hasReplacement: false,
          hasRemoval: false,
          duplicateEventIndices: [],
          addedEventIndices: [],
          replacementEventIndices: [],
          counts: {
            added: 0,
            duplicate: 0,
            replaced: 0,
            removed: 0,
            noText: 0,
            sharedTextAcrossParts: 0,
          },
          steps: [],
        },
        represented: new Set(),
        parts: new Map(),
        naive: { codePoints: 0 },
        uniqueAdditive: { codePoints: 0 },
      };
      trackers.set(event.name, tracker);
    }

    const { result } = tracker;
    const beforeTokens = result.currentTokens;
    const currentTokens =
      contextUsage({ events: events.slice(0, eventIndex + 1) }).items.find(
        (item) => item.kind === "skill" && item.name === event.name,
      )?.tokens ?? 0;
    const deltaTokens = currentTokens - beforeTokens;

    let outcome = "no-text";
    let sharedTextAcrossParts = false;
    let codePoints = 0;

    if (event.text === undefined) {
      result.counts.noText += 1;
    } else {
      const text = event.text;
      codePoints = countCodePoints(text);

      if (event.textMode === "current") {
        result.replacementDeltaTokens += deltaTokens;
        result.replacementEventIndices.push(eventIndex);
        if (text.length === 0) {
          outcome = "removed";
          result.hasRemoval = true;
          result.counts.removed += 1;
        } else {
          outcome = "replaced";
          result.hasReplacement = true;
          result.counts.replaced += 1;
        }

        tracker.represented = new Set(
          [...tracker.represented].filter((fragment) =>
            text.includes(fragment),
          ),
        );
        for (const [part, fragments] of tracker.parts) {
          const retained = new Set(
            [...fragments].filter((fragment) => text.includes(fragment)),
          );
          if (retained.size === 0) tracker.parts.delete(part);
          else tracker.parts.set(part, retained);
        }
        tracker.represented.add(text);
      } else {
        appendCodePoints(tracker.naive, text);
        result.naivePerFragmentTokens += Math.ceil(codePoints / 4);

        if (event.part !== undefined) {
          let fragments = tracker.parts.get(event.part);
          if (fragments === undefined) {
            fragments = new Set();
            tracker.parts.set(event.part, fragments);
          }
          if (fragments.has(text)) {
            outcome = "duplicate";
            result.counts.duplicate += 1;
            result.duplicateEventIndices.push(eventIndex);
          } else {
            outcome = "added";
            sharedTextAcrossParts = tracker.represented.has(text);
            if (sharedTextAcrossParts) {
              result.counts.sharedTextAcrossParts += 1;
            }
            appendCodePoints(tracker.uniqueAdditive, text);
            fragments.add(text);
            tracker.represented.add(text);
            result.counts.added += 1;
            result.addedEventIndices.push(eventIndex);
          }
        } else if (tracker.represented.has(text)) {
          outcome = "duplicate";
          result.counts.duplicate += 1;
          result.duplicateEventIndices.push(eventIndex);
        } else {
          outcome = "added";
          appendCodePoints(tracker.uniqueAdditive, text);
          tracker.represented.add(text);
          result.counts.added += 1;
          result.addedEventIndices.push(eventIndex);
        }
      }
    }

    const naiveTokens = Math.ceil(tracker.naive.codePoints / 4);
    const uniqueAdditiveTokens = Math.ceil(
      tracker.uniqueAdditive.codePoints / 4,
    );
    const repeatedTokens = naiveTokens - uniqueAdditiveTokens;
    const roundingDriftTokens =
      currentTokens - uniqueAdditiveTokens - result.replacementDeltaTokens;

    result.currentTokens = currentTokens;
    result.naiveTokens = naiveTokens;
    result.repeatedTokens = repeatedTokens;
    result.roundingDriftTokens = roundingDriftTokens;

    result.steps.push({
      eventIndex,
      event: event.event,
      ...(event.textMode === "current" || event.part === undefined
        ? {}
        : { part: event.part }),
      outcome,
      sharedTextAcrossParts,
      codePoints,
      deltaTokens,
      currentTokens,
      naiveTokens,
      naivePerFragmentTokens: result.naivePerFragmentTokens,
      repeatedTokens,
      replacementDeltaTokens: result.replacementDeltaTokens,
      roundingDriftTokens,
    });
  }

  return [...trackers.values()].map(({ result }) => result);
}

test("matches prefix oracle across interleaved identical names, duplicates, partial snapshots, clears, and split Unicode", () => {
  const highSurrogate = String.fromCharCode(0xd83d);
  const lowSurrogate = String.fromCharCode(0xde80);
  const secrets = [
    "KEEP_SECRET_ONE",
    "DROP_SECRET_TWO",
    "TOOL_SECRET_THREE",
    "AFTER_CLEAR_FOUR",
    "SHARED_CROSS_PART",
  ];
  const events = [
    {
      kind: "tool",
      serverId: "srv-a",
      name: "shared-name",
      event: "loaded",
      text: secrets[2],
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "shared-name",
      event: "loaded",
      text: secrets[0],
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "tool",
      serverId: "srv-b",
      name: "shared-name",
      event: "definition-shown",
      text: "tool-replacement-body-1234567890",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "shared-name",
      event: "instructions-read",
      text: secrets[1],
      textMode: "additional",
      part: "refs/drop.md",
    },
    {
      kind: "skill",
      name: "shared-name",
      event: "instructions-read",
      text: secrets[1],
      textMode: "additional",
      part: "refs/drop.md",
    },
    {
      kind: "skill",
      name: "shared-name",
      event: "instructions-read",
      text: secrets[4],
      textMode: "additional",
      part: "refs/a.md",
    },
    {
      kind: "skill",
      name: "shared-name",
      event: "instructions-read",
      text: secrets[4],
      textMode: "additional",
      part: "refs/b.md",
    },
    {
      kind: "skill",
      name: "shared-name",
      event: "instructions-read",
      text: `${secrets[0]}|extra`,
      textMode: "current",
    },
    {
      kind: "skill",
      name: "shared-name",
      event: "instructions-read",
      text: secrets[0],
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "shared-name",
      event: "instructions-read",
      text: secrets[1],
      textMode: "additional",
      part: "refs/drop.md",
    },
    {
      kind: "skill",
      name: "shared-name",
      event: "instructions-read",
      text: `x${highSurrogate}`,
      textMode: "additional",
      part: "refs/uni-1.md",
    },
    {
      kind: "skill",
      name: "shared-name",
      event: "instructions-read",
      text: `${lowSurrogate}y`,
      textMode: "additional",
      part: "refs/uni-2.md",
    },
    {
      kind: "skill",
      name: "shared-name",
      event: "instructions-read",
    },
    {
      kind: "tool",
      serverId: "srv-a",
      name: "shared-name",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "shared-name",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "shared-name",
      event: "loaded",
      text: secrets[3],
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "constructor",
      event: "loaded",
      text: "a",
      textMode: "additional",
      part: "__proto__",
    },
    {
      kind: "skill",
      name: "constructor",
      event: "instructions-read",
      text: "abc",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "constructor",
      event: "instructions-read",
      text: "def",
      textMode: "additional",
      part: "toString",
    },
  ];

  const actual = estimateSharedFragmentSavings(events);
  const expected = prefixOracle(events);
  assert.deepEqual(actual, expected);

  const [sharedSkill, driftSkill] = actual;
  assert.equal(sharedSkill.basis, "estimated");
  assert.equal(sharedSkill.hasReplacement, true);
  assert.equal(sharedSkill.hasRemoval, true);
  assert.equal(sharedSkill.counts.sharedTextAcrossParts, 1);
  assert.equal(sharedSkill.counts.duplicate, 2);
  assert.equal(sharedSkill.counts.noText, 1);
  assert.equal(driftSkill.basis, "estimated");
  assert.equal(driftSkill.roundingDriftTokens, 1);
  assert.equal(driftSkill.replacementDeltaTokens, 0);
  assert.equal(driftSkill.repeatedTokens, 0);

  const serialized = JSON.stringify(actual);
  for (const secret of secrets) {
    assert.equal(
      serialized.includes(secret),
      false,
      `output must not contain delivered text: ${secret}`,
    );
  }
});

test("matches prefix oracle on repeated unparted reads and clears across same-named tools and skills", () => {
  const events = [
    {
      kind: "tool",
      serverId: "alpha",
      name: "dup",
      event: "loaded",
      text: "tool-alpha-definition",
    },
    {
      kind: "skill",
      name: "dup",
      event: "loaded",
      text: "UNPARTED_TEXT",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "dup",
      event: "instructions-read",
      text: "UNPARTED_TEXT",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "dup",
      event: "instructions-read",
      text: "UNPARTED_TEXT",
      textMode: "additional",
      part: "refs/same.md",
    },
    {
      kind: "skill",
      name: "dup",
      event: "instructions-read",
      text: "UNPARTED_TEXT",
      textMode: "additional",
      part: "refs/same.md",
    },
    {
      kind: "skill",
      name: "dup",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "dup",
      event: "instructions-read",
      text: "UNPARTED_TEXT",
      textMode: "additional",
    },
  ];

  const actual = estimateSharedFragmentSavings(events);
  assert.deepEqual(actual, prefixOracle(events));
  assert.equal(actual[0].basis, "estimated");
  assert.equal(actual[0].counts.sharedTextAcrossParts, 1);
  assert.equal(actual[0].counts.duplicate, 2);
  assert.equal(actual[0].steps[2].sharedTextAcrossParts, true);
  assert.equal(JSON.stringify(actual).includes("UNPARTED_TEXT"), false);
  assert.equal(JSON.stringify(actual).includes("tool-alpha-definition"), false);
});

test("uses bounded input visits on a long repeated-read history", () => {
  let reads = 0;
  const events = Array.from(
    { length: 1200 },
    (_, index) =>
      new Proxy(
        {
          kind: index % 4 === 0 ? "tool" : "skill",
          ...(index % 4 === 0 ? { serverId: "srv" } : {}),
          name: `item-${index % 5}`,
          event: index % 20 === 0 ? "unloaded" : "instructions-read",
          ...(index % 20 === 0
            ? {}
            : {
                text: `synthetic-fragment-${index % 7}`,
                textMode: "additional",
                part: `refs/part-${index % 9}.md`,
              }),
        },
        {
          get(target, property, receiver) {
            reads += 1;
            return Reflect.get(target, property, receiver);
          },
        },
      ),
  );

  const results = estimateSharedFragmentSavings(events);
  assert.ok(results.length > 0);
  for (const result of results) {
    assert.equal(result.basis, "estimated");
    assert.equal(
      result.currentTokens,
      result.naiveTokens -
        result.repeatedTokens +
        result.replacementDeltaTokens +
        result.roundingDriftTokens,
    );
  }
  assert.equal(JSON.stringify(results).includes("synthetic-fragment-"), false);
  assert.ok(
    reads < events.length * 40,
    `expected bounded linear event visits, got ${reads} reads for ${events.length} events`,
  );
});

test("returns empty array for empty history and rejects invalid events", () => {
  assert.deepEqual(estimateSharedFragmentSavings([]), []);
  assert.throws(
    () =>
      estimateSharedFragmentSavings([
        {
          kind: "skill",
          name: "invalid",
          event: "loaded",
          text: "secret",
          part: "",
        },
      ]),
    TypeError,
  );
});
