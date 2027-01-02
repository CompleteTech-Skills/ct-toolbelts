import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";
import { estimateFileReadMargins } from "../packages/core/src/estimate-file-read-margins.ts";

/**
 * Simple prefix-replay reference using the shared offline estimators.
 * Labels all synthetic observations as estimates with no claim about measured
 * tokenizer error.
 */
function referenceMarginsFromPrefixes(events) {
  const output = new Map();
  const prevCodePoints = new Map();

  for (let eventIndex = 0; eventIndex < events.length; eventIndex += 1) {
    const event = events[eventIndex];
    if (event.kind !== "skill") continue;

    const prefix = events.slice(0, eventIndex + 1);
    const usage = contextUsage({ events: prefix, trace: true });
    assert.equal(usage.basis, "estimated");
    const trace = usage.eventTrace[eventIndex];
    const accounting = accountUsageText(prefix);
    assert.equal(accounting.basis, "estimated");
    const checkpoint = accounting.checkpoints[eventIndex];

    let result = output.get(event.name);
    if (result === undefined) {
      result = {
        name: event.name,
        standaloneTotalTokens: 0,
        sumDeltaTokens: 0,
        totalMarginTokens: 0,
        totalTokens: 0,
        absorbedEventIndices: [],
        repeatedEventIndices: [],
        shrunkEventIndices: [],
        steps: [],
      };
      output.set(event.name, result);
    }

    const beforeCodePoints = prevCodePoints.get(event.name) ?? 0;
    const afterCodePoints = checkpoint.estimatedCodePoints;
    prevCodePoints.set(event.name, afterCodePoints);

    if (event.text === undefined && event.event !== "instructions-read") {
      continue;
    }

    const mode = event.textMode === "current" ? "current" : "additional";
    const codePointDelta = afterCodePoints - beforeCodePoints;
    const totalTokens =
      usage.items.find(
        (item) => item.kind === "skill" && item.name === event.name,
      )?.tokens ?? 0;
    const deltaTokens = trace.tokenDelta;
    const standaloneTokens =
      event.text === undefined
        ? 0
        : (contextUsage({ events: [event] }).items[0]?.tokens ?? 0);
    const roundingMarginTokens = standaloneTokens - deltaTokens;

    let classification;
    if (mode === "current") {
      if (deltaTokens < 0) classification = "shrunk";
      else if (deltaTokens > 0) classification = "expanded";
      else classification = "unchanged";
    } else if (trace.contentEffect === "none") {
      classification = "unchanged";
    } else if (trace.contentEffect === "repeated") {
      classification = "repeated";
    } else if (deltaTokens > 0) {
      classification = "expanded";
    } else if (codePointDelta > 0) {
      classification = "absorbed";
    } else {
      classification = "unchanged";
    }

    if (classification === "absorbed") {
      result.absorbedEventIndices.push(eventIndex);
    } else if (classification === "repeated") {
      result.repeatedEventIndices.push(eventIndex);
    } else if (classification === "shrunk") {
      result.shrunkEventIndices.push(eventIndex);
    }

    result.standaloneTotalTokens += standaloneTokens;
    result.sumDeltaTokens += deltaTokens;
    result.totalMarginTokens =
      result.standaloneTotalTokens - result.sumDeltaTokens;
    result.totalTokens = totalTokens;

    result.steps.push({
      eventIndex,
      event: event.event,
      ...(mode === "additional" && event.part !== undefined
        ? { part: event.part }
        : {}),
      mode,
      classification,
      codePointDelta,
      standaloneTokens,
      deltaTokens,
      roundingMarginTokens,
      totalTokens,
    });
  }

  return [...output.values()];
}

test("rejects invalid event inputs and returns empty array for empty estimate trace", () => {
  assert.deepEqual(estimateFileReadMargins([]), []);
  assert.throws(() => estimateFileReadMargins(null), TypeError);
  assert.throws(
    () =>
      estimateFileReadMargins([
        { kind: "unknown", name: "bad", event: "loaded" },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      estimateFileReadMargins([
        {
          kind: "skill",
          name: "bad-mode",
          event: "loaded",
          text: "abc",
          textMode: "replace",
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      estimateFileReadMargins([
        {
          kind: "skill",
          name: "bad-part",
          event: "instructions-read",
          text: "abc",
          part: "",
        },
      ]),
    TypeError,
  );
});

test("matches prefix reference across replacements, rereads, equal files, empty instructions, split Unicode, unload and expansion", () => {
  const secretSkillText = "SYNTHETIC_ESTIMATE_SECRET_SKILL_TEXT";
  const secretToolText = "SYNTHETIC_ESTIMATE_SECRET_TOOL_TEXT";
  const events = [
    // Interleaved skill loaded with short text
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: "a",
      textMode: "additional",
      part: "SKILL.md",
    },
    // Interleaved tool event must preserve skill positions without leaking text
    {
      kind: "tool",
      serverId: "srv-1",
      name: "search",
      event: "loaded",
      text: secretToolText,
    },
    // New text absorbed by per-item rounding (2 chars added, still <= 4 chars)
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "bc",
      textMode: "additional",
      part: "refs/absorbed.md",
    },
    // Repeated part with same content (distinct from absorbed)
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "bc",
      textMode: "additional",
      part: "refs/absorbed.md",
    },
    // Equal content in a different file counts as new text
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: secretSkillText,
      textMode: "additional",
      part: "refs/one.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: secretSkillText,
      textMode: "additional",
      part: "refs/two.md",
    },
    // Empty instructions (missing text and empty string)
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "refs/missing.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "",
      textMode: "additional",
      part: "refs/empty.md",
    },
    // Interleaved tool call
    {
      kind: "tool",
      serverId: "srv-1",
      name: "search",
      event: "called",
    },
    // Current replacement that shrinks context while retaining a fragment
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "abc",
      textMode: "current",
    },
    // Reread of fragment retained by replacement
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "bc",
      textMode: "additional",
      part: "refs/absorbed.md",
    },
    // Current replacement that expands context
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "abcDEFGHIJ",
      textMode: "current",
    },
    // Unload without text (skipped step, context retained)
    {
      kind: "skill",
      name: "alpha",
      event: "unloaded",
    },
    // Unload clearing context via current empty text
    {
      kind: "skill",
      name: "alpha",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    // Subsequent expansion after unload
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: "reloaded-body",
      textMode: "additional",
      part: "SKILL.md",
    },
    // Second skill with split Unicode surrogate pair across reads
    {
      kind: "skill",
      name: "unicode",
      event: "loaded",
      text: "\uD83D",
      textMode: "additional",
      part: "refs/high.md",
    },
    {
      kind: "skill",
      name: "unicode",
      event: "instructions-read",
      text: "\uDE00",
      textMode: "additional",
      part: "refs/low.md",
    },
    {
      kind: "skill",
      name: "unicode",
      event: "instructions-read",
      text: "é漢字",
      textMode: "additional",
      part: "refs/cjk.md",
    },
    // Reread without part identifier
    {
      kind: "skill",
      name: "unicode",
      event: "instructions-read",
      text: "é漢字",
      textMode: "additional",
    },
    // Current replacement with same rounded token count (unchanged)
    {
      kind: "skill",
      name: "unicode",
      event: "instructions-read",
      text: "😀abc",
      textMode: "current",
    },
  ];

  const actual = estimateFileReadMargins(events);
  const expected = referenceMarginsFromPrefixes(events);

  assert.deepEqual(actual, expected);

  const [alpha, unicode] = actual;
  assert.deepEqual(
    alpha.steps.map((s) => s.eventIndex),
    [0, 2, 3, 4, 5, 6, 7, 9, 10, 11, 13, 14],
  );
  assert.deepEqual(alpha.absorbedEventIndices, [2]);
  assert.deepEqual(alpha.repeatedEventIndices, [3, 10]);
  assert.deepEqual(alpha.shrunkEventIndices, [9, 13]);

  assert.deepEqual(
    unicode.steps.map((s) => ({
      eventIndex: s.eventIndex,
      classification: s.classification,
      codePointDelta: s.codePointDelta,
      deltaTokens: s.deltaTokens,
    })),
    [
      {
        eventIndex: 15,
        classification: "expanded",
        codePointDelta: 1,
        deltaTokens: 1,
      },
      {
        eventIndex: 16,
        classification: "unchanged",
        codePointDelta: 0,
        deltaTokens: 0,
      },
      {
        eventIndex: 17,
        classification: "absorbed",
        codePointDelta: 3,
        deltaTokens: 0,
      },
      {
        eventIndex: 18,
        classification: "repeated",
        codePointDelta: 0,
        deltaTokens: 0,
      },
      {
        eventIndex: 19,
        classification: "unchanged",
        codePointDelta: 0,
        deltaTokens: 0,
      },
    ],
  );

  // Never leak observed text or tool content.
  const serialized = JSON.stringify(actual);
  assert.equal(serialized.includes(secretSkillText), false);
  assert.equal(serialized.includes(secretToolText), false);
});

test("long additive history accesses each event a bounded number of times without prefix replay", () => {
  function measureEventReads(count) {
    const reads = new Array(count).fill(0);
    const events = [];
    for (let i = 0; i < count; i += 1) {
      const event =
        i % 5 === 4
          ? {
              kind: "tool",
              serverId: "srv",
              name: `tool-${i}`,
              event: "called",
            }
          : {
              kind: "skill",
              name: "long-skill",
              event: i === 0 ? "loaded" : "instructions-read",
              text: `f${i}`,
              textMode: "additional",
              part: `refs/part-${i}.md`,
            };
      events.push(event);
    }

    const tracked = new Proxy(events, {
      get(target, prop, receiver) {
        if (typeof prop === "string") {
          const index = Number(prop);
          if (Number.isInteger(index) && index >= 0 && index < count) {
            reads[index] += 1;
          }
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const result = estimateFileReadMargins(tracked);
    const totalSkillEvents = events.filter((e) => e.kind === "skill").length;
    assert.equal(result.length, 1);
    assert.equal(result[0].steps.length, totalSkillEvents);
    assert.equal(result[0].sumDeltaTokens, result[0].totalTokens);
    return {
      maxReadsPerEvent: Math.max(...reads),
      firstEventReads: reads[0],
      lastEventReads: reads[count - 1],
      reads,
    };
  }

  const small = measureEventReads(50);
  const large = measureEventReads(250);

  // If prior events were replayed, reads[0] would grow with count (~50 vs ~250).
  // With bounded passes over contextUsage trace + accountUsageText, reads per
  // event stay constant regardless of history length.
  assert.equal(small.maxReadsPerEvent, large.maxReadsPerEvent);
  assert.equal(small.firstEventReads, large.firstEventReads);
  assert.ok(
    large.maxReadsPerEvent <= 10,
    `expected bounded reads per event, got ${large.maxReadsPerEvent}`,
  );
});
