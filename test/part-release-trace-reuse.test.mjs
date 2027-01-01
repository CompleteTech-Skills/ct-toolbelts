import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimatePartReleaseAttribution } from "../packages/core/src/estimate-part-release-attribution.ts";

/**
 * Small independent prefix-replay reference used only by tests to verify that
 * the single-trace implementation produces identical attribution at every step.
 */
function referencePrefixReplay(events) {
  contextUsage({ events });

  const output = new Map();
  const hasSummary = new Set();
  const partsBySkill = new Map();

  for (let eventIndex = 0; eventIndex < events.length; eventIndex += 1) {
    const event = events[eventIndex];
    if (event.kind !== "skill") continue;

    let result = output.get(event.name);
    if (result === undefined) {
      result = {
        name: event.name,
        initialSummaryTokens: 0,
        parts: {},
        unattributedTokens: 0,
        totalTokens: 0,
        steps: [],
      };
      output.set(event.name, result);
      partsBySkill.set(event.name, new Map());
    }
    if (event.text === undefined && event.event !== "instructions-read") {
      continue;
    }

    const before = result.totalTokens;
    const totalTokens =
      contextUsage({ events: events.slice(0, eventIndex + 1) }).items.find(
        (item) => item.kind === "skill" && item.name === event.name,
      )?.tokens ?? 0;
    const deltaTokens = totalTokens - before;

    if (event.text === undefined) {
      // Zero-change read step.
    } else if (event.textMode === "current") {
      result.initialSummaryTokens = 0;
      partsBySkill.set(event.name, new Map());
      result.parts = {};
      result.unattributedTokens = totalTokens;
      hasSummary.add(event.name);
    } else if (event.event === "loaded" && !hasSummary.has(event.name)) {
      result.initialSummaryTokens += deltaTokens;
      hasSummary.add(event.name);
    } else if (event.part !== undefined) {
      const parts = partsBySkill.get(event.name);
      parts.set(event.part, (parts.get(event.part) ?? 0) + deltaTokens);
      result.parts = Object.fromEntries(parts);
    } else {
      result.unattributedTokens += deltaTokens;
    }

    result.totalTokens = totalTokens;
    result.steps.push({
      eventIndex,
      ...(event.textMode === "current" ? {} : { part: event.part }),
      deltaTokens,
      totalTokens,
    });
  }

  return [...output.values()];
}

function countEventReads(events) {
  let reads = 0;
  const proxy = new Proxy(events, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) {
        reads += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return { proxy, getReads: () => reads };
}

test("matches prefix replay across interleaved skills, same-named tools, repeated fragments, and Unicode boundaries", () => {
  const sentinelSecrets = [
    "alpha-summary-secret",
    "beta-emoji-🚀🔥✨🎯",
    "repeated-fragment-🔒",
    "unattributed-payload-中文字",
    "snapshot-replacement-token",
    "reread-tail-secret",
  ];
  const events = [
    // Tool with the same name as a skill before any skill appears.
    {
      kind: "tool",
      serverId: "server-one",
      name: "alpha",
      event: "loaded",
      text: "tool-definition-should-not-leak",
      textMode: "additional",
    },
    // First skill summary: 3 ASCII chars -> 1 token.
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: "a🚀",
      textMode: "additional",
      part: "SKILL.md",
    },
    // Textless load for beta: registers skill without a step or summary charge.
    {
      kind: "skill",
      name: "beta",
      event: "loaded",
    },
    // Same-named tool on a second server.
    {
      kind: "tool",
      serverId: "server-two",
      name: "beta",
      event: "definition-shown",
      text: "1234567890",
      textMode: "additional",
    },
    // Zero-change read without observed text.
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      part: "refs/empty.md",
    },
    // Cross the 4-code-point boundary on alpha with multi-byte Unicode (2 + 2 = 4 -> still 1 token).
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "中火",
      textMode: "additional",
      part: "refs/unicode.md",
    },
    // Push alpha to 5 code points (ceil(5/4) = 2 tokens).
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "✨",
      textMode: "additional",
      part: "refs/boundary.md",
    },
    // Repeated fragment in the same part -> zero delta.
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "✨",
      textMode: "additional",
      part: "refs/boundary.md",
    },
    // Same fragment text in a different part -> counted distinctly.
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "✨",
      textMode: "additional",
      part: "constructor",
    },
    // First text on beta arrives on a loaded event after an earlier textless load.
    {
      kind: "skill",
      name: "beta",
      event: "loaded",
      text: sentinelSecrets[1],
      textMode: "additional",
      part: "SKILL.md",
    },
    // Unattributed additive fragment on beta.
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: sentinelSecrets[3],
      textMode: "additional",
    },
    // Repeated unattributed fragment on beta -> zero delta.
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: sentinelSecrets[3],
      textMode: "additional",
    },
    // Part name matching inherited object property.
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: sentinelSecrets[2],
      textMode: "additional",
      part: "__proto__",
    },
    // Unrelated tool call sharing skill name alpha.
    {
      kind: "tool",
      serverId: "server-one",
      name: "alpha",
      event: "called",
      text: "call-result-not-skill-context",
      textMode: "additional",
    },
    // Current-text replacement shrinks alpha and resets named parts & summary.
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "xy",
      textMode: "current",
    },
    // Current-text prefix extension on alpha.
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "xyzw🚀",
      textMode: "current",
    },
    // Current-text clear on alpha.
    {
      kind: "skill",
      name: "alpha",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    // Reread after clear restores named part attribution without new summary.
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: sentinelSecrets[5],
      textMode: "additional",
      part: "SKILL.md",
    },
    // Current-text replacement on beta clears prior parts and summary.
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: sentinelSecrets[4],
      textMode: "current",
    },
    // Additive read on beta after current reset.
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: "1234",
      textMode: "additional",
      part: "refs/after.md",
    },
  ];

  const actual = estimatePartReleaseAttribution(events);
  const expected = referencePrefixReplay(events);

  assert.deepEqual(actual, expected);
  assert.deepEqual(
    actual.map(({ name }) => name),
    ["alpha", "beta"],
  );

  // Confirm no negative-change reset or zero-change read was dropped.
  const alpha = actual[0];
  assert.ok(alpha.steps.some((step) => step.deltaTokens < 0));
  assert.ok(alpha.steps.some((step) => step.deltaTokens === 0));
  assert.equal(alpha.initialSummaryTokens, 0);
  assert.equal(alpha.unattributedTokens, 0);

  // Confirm prototype-named part survived cleanly without polluting prototype.
  const beta = actual[1];
  assert.equal(Object.hasOwn(beta.parts, "refs/after.md"), true);
  assert.equal(Object.hasOwn(beta.parts, "__proto__"), false);

  // Confirm no observed text leaks into the returned structure.
  const serialized = JSON.stringify(actual);
  for (const secret of sentinelSecrets) {
    assert.equal(serialized.includes(secret), false);
  }
  assert.equal(serialized.includes("tool-definition-should-not-leak"), false);
  assert.equal(serialized.includes("call-result-not-skill-context"), false);
});

test("reuses a single contextUsage trace on a long history without repeated scans", () => {
  const events = [];
  const skillNames = ["skill-a", "skill-b", "skill-c"];

  for (let i = 0; i < 200; i += 1) {
    const skillName = skillNames[i % skillNames.length];
    if (i < skillNames.length) {
      events.push({
        kind: "skill",
        name: skillName,
        event: "loaded",
        text: `summary-${skillName}`,
        textMode: "additional",
        part: "SKILL.md",
      });
    } else if (i % 10 === 0) {
      events.push({
        kind: "skill",
        name: skillName,
        event: "instructions-read",
        part: `refs/empty-${i}.md`,
      });
    } else if (i % 25 === 0) {
      events.push({
        kind: "skill",
        name: skillName,
        event: "instructions-read",
        text: `snap-${i}`,
        textMode: "current",
      });
    } else {
      events.push({
        kind: "skill",
        name: skillName,
        event: "instructions-read",
        text: `chunk-${i}-🚀`,
        textMode: "additional",
        part: `refs/part-${i % 15}.md`,
      });
    }

    events.push({
      kind: "tool",
      serverId: i % 2 === 0 ? "srv-a" : "srv-b",
      name: skillName,
      event: i % 3 === 0 ? "definition-shown" : "called",
      text: `tool-${i}`,
      textMode: "additional",
    });
  }

  const { proxy, getReads } = countEventReads(events);
  const actual = estimatePartReleaseAttribution(proxy);
  const reads = getReads();

  // contextUsage validates (1x) and traces (1x), then attribution reads each
  // skill event once (<= 1x). A growing prefix replay would perform O(n^2) reads.
  assert.ok(
    reads <= events.length * 3,
    `expected linear event reads (<= ${events.length * 3}), got ${reads}`,
  );
  assert.equal(actual.length, skillNames.length);

  for (const result of actual) {
    const partsSum = Object.values(result.parts).reduce(
      (sum, tokens) => sum + tokens,
      0,
    );
    assert.equal(
      result.initialSummaryTokens + partsSum + result.unattributedTokens,
      result.totalTokens,
    );
    assert.equal(result.steps.at(-1)?.totalTokens, result.totalTokens);
  }

  // Verify the final output matches the full contextUsage totals.
  const finalItems = contextUsage({ events }).items;
  for (const result of actual) {
    const match = finalItems.find(
      (item) => item.kind === "skill" && item.name === result.name,
    );
    assert.equal(result.totalTokens, match?.tokens ?? 0);
  }

  const serialized = JSON.stringify(actual);
  assert.equal(serialized.includes("chunk-"), false);
  assert.equal(serialized.includes("summary-"), false);
  assert.equal(serialized.includes("snap-"), false);
});

test("validates the complete history before producing attribution", () => {
  assert.throws(
    () =>
      estimatePartReleaseAttribution([
        {
          kind: "tool",
          serverId: "",
          name: "broken",
          event: "loaded",
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      estimatePartReleaseAttribution([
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
