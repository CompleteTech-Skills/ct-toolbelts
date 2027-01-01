import assert from "node:assert/strict";
import test from "node:test";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";

function simpleReplay(events) {
  const items = new Map();
  const checkpoints = [];

  for (const [position, event] of events.entries()) {
    const key = `${event.kind}\0${event.serverId ?? ""}\0${event.name}`;
    let item = items.get(key);
    if (item === undefined) {
      item = {
        text: "",
        represented: new Set(),
        parts: new Map(),
        residentCodePoints: undefined,
      };
      items.set(key, item);
    }

    if (event.text !== undefined) {
      if (event.textMode === "current") {
        item.text = event.text;
        item.represented = new Set(
          [...item.represented].filter((fragment) =>
            event.text.includes(fragment),
          ),
        );
        for (const [part, fragments] of item.parts) {
          const retained = new Set(
            [...fragments].filter((fragment) => event.text.includes(fragment)),
          );
          if (retained.size === 0) item.parts.delete(part);
          else item.parts.set(part, retained);
        }
        item.represented.add(event.text);
      } else if (event.part !== undefined) {
        let fragments = item.parts.get(event.part);
        if (fragments === undefined) {
          fragments = new Set();
          item.parts.set(event.part, fragments);
        }
        if (!fragments.has(event.text)) {
          item.text += event.text;
          fragments.add(event.text);
          item.represented.add(event.text);
        }
      } else if (!item.represented.has(event.text)) {
        item.text += event.text;
        item.represented.add(event.text);
      }
    }

    const codePoints = [...item.text].length;
    if (event.resident === true) item.residentCodePoints = codePoints;
    else if (event.resident === false) item.residentCodePoints = undefined;

    const estimatedTokens = Math.ceil(codePoints / 4);
    let headroom = 1;
    while (Math.ceil((codePoints + headroom) / 4) <= estimatedTokens) {
      headroom += 1;
    }

    checkpoints.push({
      position,
      kind: event.kind,
      ...(event.kind === "tool" ? { serverId: event.serverId } : {}),
      name: event.name,
      event: event.event,
      estimatedCodePoints: codePoints,
      estimatedTokens,
      estimatedCharactersUntilNextToken: headroom,
      residentEstimatedCodePoints: item.residentCodePoints,
      residentEstimatedTokens:
        item.residentCodePoints === undefined
          ? undefined
          : Math.ceil(item.residentCodePoints / 4),
    });
  }

  return checkpoints;
}

function measureIncludesCalls(run) {
  const originalIncludes = String.prototype.includes;
  const counts = new Map();
  let totalCalls = 0;

  String.prototype.includes = function measuredIncludes(
    searchString,
    position,
  ) {
    totalCalls += 1;
    const key = `${String(this)}\0${String(searchString)}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return originalIncludes.call(this, searchString, position);
  };

  try {
    const result = run();
    let repeatedCalls = 0;
    for (const count of counts.values()) {
      if (count > 1) repeatedCalls += count - 1;
    }
    return { result, totalCalls, uniquePairs: counts.size, repeatedCalls };
  } finally {
    String.prototype.includes = originalIncludes;
  }
}

function assertMatchesReplay(actual, events) {
  const expected = simpleReplay(events);
  assert.equal(actual.basis, "estimated");
  assert.equal(actual.checkpoints.length, expected.length);

  for (const [index, checkpoint] of actual.checkpoints.entries()) {
    assert.deepEqual(
      checkpoint,
      expected[index],
      `checkpoint ${index} should match simple replay`,
    );
  }
}

test("reuses fragment membership checks per replacement across many parts with shared headings and overlaps", () => {
  const sharedHeading = "# Shared Guide\n";
  const overlapA = "alpha-beta-";
  const overlapB = "beta-gamma-";
  const fileCount = 16;

  const events = [
    {
      kind: "skill",
      name: "manual",
      event: "loaded",
      text: sharedHeading,
      resident: true,
    },
    {
      kind: "tool",
      serverId: "server-east",
      name: "search",
      event: "definition-shown",
      text: "east-tool-schema-v1",
      resident: true,
    },
  ];

  // Add many files with identical headings, partial overlaps, and unique bodies.
  for (let i = 0; i < fileCount; i += 1) {
    const part = `docs/part-${String(i).padStart(2, "0")}.md`;
    events.push({
      kind: "skill",
      name: "manual",
      event: "instructions-read",
      part,
      text: sharedHeading,
    });
    events.push({
      kind: "skill",
      name: "manual",
      event: "instructions-read",
      part,
      text: i % 2 === 0 ? overlapA : overlapB,
    });
    events.push({
      kind: "skill",
      name: "manual",
      event: "instructions-read",
      part,
      text: `body-${i}-😀`,
    });

    if (i === 4) {
      events.push({
        kind: "tool",
        serverId: "server-west",
        name: "search",
        event: "definition-shown",
        text: "west-tool-schema-v1",
      });
    }
    if (i === 8) {
      events.push({
        kind: "skill",
        name: "manual",
        event: "instructions-read",
        part: "docs/checkpoint.md",
        text: "checkpoint-note",
        resident: true,
      });
    }
    if (i === 12) {
      events.push({
        kind: "tool",
        serverId: "server-east",
        name: "search",
        event: "called",
        resident: false,
      });
    }
  }

  // Shortened current observation retains the shared heading and overlapA,
  // while dropping overlapB and per-file bodies.
  const shortened = `${sharedHeading}${overlapA}trimmed`;
  events.push({
    kind: "skill",
    name: "manual",
    event: "instructions-read",
    text: shortened,
    textMode: "current",
  });

  // Interleave tool definition update on server-west before repeated reads.
  events.push({
    kind: "tool",
    serverId: "server-west",
    name: "search",
    event: "definition-shown",
    text: "west-tool-schema-v2",
    textMode: "current",
    resident: true,
  });

  // Repeated file reads after shortening:
  // - sharedHeading and overlapA remain retained on their original parts (suppressed)
  // - overlapB and body-0-😀 were dropped (counted again)
  // - a new part reading sharedHeading contributes independently
  events.push(
    {
      kind: "skill",
      name: "manual",
      event: "instructions-read",
      part: "docs/part-00.md",
      text: sharedHeading,
    },
    {
      kind: "skill",
      name: "manual",
      event: "instructions-read",
      part: "docs/part-00.md",
      text: overlapA,
    },
    {
      kind: "skill",
      name: "manual",
      event: "instructions-read",
      part: "docs/part-01.md",
      text: overlapB,
    },
    {
      kind: "skill",
      name: "manual",
      event: "instructions-read",
      part: "docs/part-00.md",
      text: "body-0-😀",
    },
    {
      kind: "skill",
      name: "manual",
      event: "instructions-read",
      part: "docs/part-99.md",
      text: sharedHeading,
    },
    {
      kind: "tool",
      serverId: "server-east",
      name: "search",
      event: "definition-shown",
      text: "east-tool-schema-v1",
    },
  );

  const before = structuredClone(events);
  const { result, totalCalls, uniquePairs, repeatedCalls } =
    measureIncludesCalls(() => accountUsageText(events));

  assert.deepEqual(events, before);
  assertMatchesReplay(result, events);
  assert.equal(
    repeatedCalls,
    0,
    `expected no repeated substring searches, observed ${repeatedCalls} repeated calls out of ${totalCalls}`,
  );
  assert.equal(totalCalls, uniquePairs);
  // Confirm the replacement actually checked the known prior unique fragments:
  // manual: sharedHeading, overlapA, overlapB, 16 body fragments, checkpoint-note (20)
  // server-west search: west-tool-schema-v1 (1)
  assert.equal(uniquePairs, 21);

  // Check estimate-only labelling on returned checkpoints.
  for (const checkpoint of result.checkpoints) {
    assert.deepEqual(
      Object.keys(checkpoint).filter(
        (key) =>
          key.includes("CodePoints") ||
          key.includes("Tokens") ||
          key.includes("Characters"),
      ),
      [
        "estimatedCodePoints",
        "estimatedTokens",
        "estimatedCharactersUntilNextToken",
        "residentEstimatedCodePoints",
        "residentEstimatedTokens",
      ],
    );
  }
});

test("empty current replacement searches each unique fragment at most once and clears part suppression", () => {
  const events = [
    {
      kind: "skill",
      name: "resettable",
      event: "loaded",
      text: "header",
      resident: true,
    },
    {
      kind: "skill",
      name: "resettable",
      event: "instructions-read",
      part: "a.md",
      text: "shared",
    },
    {
      kind: "skill",
      name: "resettable",
      event: "instructions-read",
      part: "b.md",
      text: "shared",
    },
    {
      kind: "skill",
      name: "resettable",
      event: "instructions-read",
      part: "c.md",
      text: "shared",
    },
    {
      kind: "skill",
      name: "resettable",
      event: "instructions-read",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "resettable",
      event: "instructions-read",
      part: "a.md",
      text: "shared",
    },
  ];

  const { result, totalCalls, uniquePairs, repeatedCalls } =
    measureIncludesCalls(() => accountUsageText(events));

  assertMatchesReplay(result, events);
  assert.equal(repeatedCalls, 0);
  assert.equal(totalCalls, uniquePairs);
  assert.equal(uniquePairs, 2);
});
