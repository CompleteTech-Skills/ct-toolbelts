import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";

function itemKey(event) {
  return JSON.stringify([
    event.kind,
    event.kind === "tool" ? event.serverId : "",
    event.name,
  ]);
}

function findItem(items, event) {
  return items.find(
    (candidate) =>
      candidate.kind === event.kind &&
      candidate.name === event.name &&
      (candidate.kind !== "tool" || candidate.serverId === event.serverId),
  );
}

function roundedTokens(codePoints) {
  return Math.ceil(codePoints / 4);
}

function charactersUntilNextToken(codePoints) {
  return 4 * roundedTokens(codePoints) - codePoints + 1;
}

// Independent synthetic oracle: assembles each item's text directly without
// calling either estimator under test.
function assembleExpected(events) {
  const stateByKey = new Map();
  const rows = [];

  for (const [position, event] of events.entries()) {
    const key = itemKey(event);
    let state = stateByKey.get(key);
    if (state === undefined) {
      state = {
        text: "",
        represented: new Set(),
        parts: new Map(),
        residentCodePoints: undefined,
      };
      stateByKey.set(key, state);
    }

    const beforeCodePoints = [...state.text].length;
    const beforeTokens = roundedTokens(beforeCodePoints);
    let contentEffect = "none";

    if (event.text !== undefined) {
      if (event.textMode === "current") {
        contentEffect = "replaced";
        state.text = event.text;
        state.represented = new Set(
          [...state.represented].filter((fragment) =>
            event.text.includes(fragment),
          ),
        );
        for (const [part, fragments] of state.parts) {
          const retained = new Set(
            [...fragments].filter((fragment) => event.text.includes(fragment)),
          );
          if (retained.size === 0) state.parts.delete(part);
          else state.parts.set(part, retained);
        }
        state.represented.add(event.text);
      } else if (event.part !== undefined) {
        let fragments = state.parts.get(event.part);
        if (fragments === undefined) {
          fragments = new Set();
          state.parts.set(event.part, fragments);
        }
        if (!fragments.has(event.text)) {
          contentEffect = "added";
          state.text += event.text;
          fragments.add(event.text);
          state.represented.add(event.text);
        } else {
          contentEffect = "repeated";
        }
      } else if (!state.represented.has(event.text)) {
        contentEffect = "added";
        state.text += event.text;
        state.represented.add(event.text);
      } else {
        contentEffect = "repeated";
      }
    }

    const afterCodePoints = [...state.text].length;
    const afterTokens = roundedTokens(afterCodePoints);

    if (event.resident === true) {
      state.residentCodePoints = afterCodePoints;
    } else if (event.resident === false) {
      state.residentCodePoints = undefined;
    }

    rows.push({
      position,
      kind: event.kind,
      ...(event.kind === "tool" ? { serverId: event.serverId } : {}),
      name: event.name,
      event: event.event,
      text: state.text,
      codePoints: afterCodePoints,
      beforeTokens,
      afterTokens,
      tokenDelta: afterTokens - beforeTokens,
      contentEffect,
      charactersUntilNextToken: charactersUntilNextToken(afterCodePoints),
      residentCodePoints: state.residentCodePoints,
      residentTokens:
        state.residentCodePoints === undefined
          ? undefined
          : roundedTokens(state.residentCodePoints),
    });
  }

  return rows;
}

function assertEveryPrefixAgrees(events, label) {
  const expected = assembleExpected(events);

  for (let length = 1; length <= events.length; length += 1) {
    const prefix = events.slice(0, length);
    const withoutTrace = contextUsage({ events: prefix });
    const withTrace = contextUsage({ events: prefix, trace: true });
    const accounted = accountUsageText(prefix);

    assert.equal(withoutTrace.basis, "estimated", `${label} prefix ${length}`);
    assert.equal(
      "eventTrace" in withoutTrace,
      false,
      `${label} prefix ${length} omits eventTrace when not requested`,
    );
    assert.equal(withTrace.basis, "estimated", `${label} prefix ${length}`);
    assert.equal(accounted.basis, "estimated", `${label} prefix ${length}`);
    assert.deepEqual(
      withTrace.items,
      withoutTrace.items,
      `${label} prefix ${length} trace does not alter items`,
    );
    assert.equal(withTrace.eventTrace.length, length);
    assert.equal(accounted.checkpoints.length, length);

    for (let position = 0; position < length; position += 1) {
      const event = prefix[position];
      const traceRow = withTrace.eventTrace[position];
      const textRow = accounted.checkpoints[position];
      const oracleRow = expected[position];

      assert.equal(traceRow.position, position);
      assert.equal(textRow.position, position);
      assert.equal(traceRow.kind, oracleRow.kind);
      assert.equal(textRow.kind, oracleRow.kind);
      assert.equal(traceRow.name, oracleRow.name);
      assert.equal(textRow.name, oracleRow.name);
      assert.equal(traceRow.event, oracleRow.event);
      assert.equal(textRow.event, oracleRow.event);
      if (oracleRow.kind === "tool") {
        assert.equal(traceRow.serverId, oracleRow.serverId);
        assert.equal(textRow.serverId, oracleRow.serverId);
      } else {
        assert.equal("serverId" in traceRow, false);
        assert.equal("serverId" in textRow, false);
      }

      assert.equal(
        traceRow.beforeTokens,
        oracleRow.beforeTokens,
        `${label} prefix ${length} pos ${position} beforeTokens`,
      );
      assert.equal(
        traceRow.afterTokens,
        oracleRow.afterTokens,
        `${label} prefix ${length} pos ${position} afterTokens`,
      );
      assert.equal(
        traceRow.afterTokens,
        textRow.estimatedTokens,
        `${label} prefix ${length} pos ${position} trace vs accountUsageText tokens`,
      );
      assert.equal(
        traceRow.tokenDelta,
        oracleRow.tokenDelta,
        `${label} prefix ${length} pos ${position} tokenDelta`,
      );
      assert.equal(
        traceRow.contentEffect,
        oracleRow.contentEffect,
        `${label} prefix ${length} pos ${position} contentEffect`,
      );
      assert.equal(
        textRow.estimatedCodePoints,
        oracleRow.codePoints,
        `${label} prefix ${length} pos ${position} codePoints`,
      );
      assert.equal(
        textRow.estimatedCharactersUntilNextToken,
        oracleRow.charactersUntilNextToken,
        `${label} prefix ${length} pos ${position} charactersUntilNextToken`,
      );
      assert.equal(
        textRow.residentEstimatedCodePoints,
        oracleRow.residentCodePoints,
        `${label} prefix ${length} pos ${position} residentEstimatedCodePoints`,
      );
      assert.equal(
        textRow.residentEstimatedTokens,
        oracleRow.residentTokens,
        `${label} prefix ${length} pos ${position} residentEstimatedTokens`,
      );

      assert.deepEqual(
        Object.keys(traceRow).sort(),
        oracleRow.kind === "tool"
          ? [
              "afterTokens",
              "beforeTokens",
              "contentEffect",
              "event",
              "kind",
              "name",
              "position",
              "serverId",
              "tokenDelta",
            ]
          : [
              "afterTokens",
              "beforeTokens",
              "contentEffect",
              "event",
              "kind",
              "name",
              "position",
              "tokenDelta",
            ],
        `${label} trace row exposes only expected metadata fields`,
      );
    }

    const lastEvent = prefix[length - 1];
    const lastOracle = expected[length - 1];
    const lastItem = findItem(withTrace.items, lastEvent);
    assert.ok(lastItem, `${label} prefix ${length} item present`);
    assert.equal(lastItem.tokens, lastOracle.afterTokens);
    assert.equal(lastItem.residentTokens, lastOracle.residentTokens);
  }

  return {
    trace: contextUsage({ events, trace: true }).eventTrace,
    checkpoints: accountUsageText(events).checkpoints,
    items: contextUsage({ events }).items,
    expected,
  };
}

test("equal-cost snapshots with different final-token headroom diverge on identical appends and reconcile on replacement", () => {
  const shortParts = ["p", "q", "r", "s"];
  const reconciledText = "reconciled-synthetic-instructions";
  const pairs = [
    { name: "5-vs-8", left: "aaaaa", right: "bbbbbbbb", firstDivergence: 0 },
    { name: "5-vs-7", left: "aaaaa", right: "bbbbbbb", firstDivergence: 1 },
    { name: "6-vs-8", left: "aaaaaa", right: "bbbbbbbb", firstDivergence: 0 },
    { name: "5-vs-6", left: "aaaaa", right: "bbbbbb", firstDivergence: 2 },
  ];

  for (const pair of pairs) {
    const baseEvents = (snapshot) => [
      {
        kind: "skill",
        name: "guide",
        event: "loaded",
        text: snapshot,
        textMode: "current",
        resident: true,
      },
      ...shortParts.map((text, index) => ({
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text,
        textMode: "additional",
        part: `part-${index}`,
      })),
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: reconciledText,
        textMode: "current",
      },
    ];

    const leftEvents = baseEvents(pair.left);
    const rightEvents = baseEvents(pair.right);

    const left = assertEveryPrefixAgrees(leftEvents, `${pair.name}-left`);
    const right = assertEveryPrefixAgrees(rightEvents, `${pair.name}-right`);

    assert.equal(left.trace[0].afterTokens, 2);
    assert.equal(right.trace[0].afterTokens, 2);
    assert.equal(left.trace[0].contentEffect, "replaced");
    assert.equal(right.trace[0].contentEffect, "replaced");
    assert.equal(
      left.checkpoints[0].estimatedCharactersUntilNextToken,
      charactersUntilNextToken(pair.left.length),
    );
    assert.equal(
      right.checkpoints[0].estimatedCharactersUntilNextToken,
      charactersUntilNextToken(pair.right.length),
    );

    const appendDeltasLeft = left.trace
      .slice(1, 1 + shortParts.length)
      .map((row) => row.tokenDelta);
    const appendDeltasRight = right.trace
      .slice(1, 1 + shortParts.length)
      .map((row) => row.tokenDelta);

    const divergentIndex = appendDeltasLeft.findIndex(
      (delta, index) => delta !== appendDeltasRight[index],
    );
    assert.equal(
      divergentIndex,
      pair.firstDivergence,
      `${pair.name} first divergent append index`,
    );
    assert.equal(appendDeltasLeft[divergentIndex], 0);
    assert.equal(appendDeltasRight[divergentIndex], 1);

    for (let index = 0; index < divergentIndex; index += 1) {
      assert.equal(appendDeltasLeft[index], 0);
      assert.equal(appendDeltasRight[index], 0);
    }

    const leftReconciled = left.trace.at(-1);
    const rightReconciled = right.trace.at(-1);
    const leftReconciledText = left.checkpoints.at(-1);
    const rightReconciledText = right.checkpoints.at(-1);

    assert.equal(leftReconciled.contentEffect, "replaced");
    assert.equal(rightReconciled.contentEffect, "replaced");
    assert.equal(leftReconciled.afterTokens, rightReconciled.afterTokens);
    assert.equal(
      leftReconciledText.estimatedCodePoints,
      rightReconciledText.estimatedCodePoints,
    );
    assert.equal(
      leftReconciledText.estimatedCharactersUntilNextToken,
      rightReconciledText.estimatedCharactersUntilNextToken,
    );
    assert.equal(
      leftReconciledText.residentEstimatedCodePoints,
      pair.left.length,
    );
    assert.equal(
      rightReconciledText.residentEstimatedCodePoints,
      pair.right.length,
    );
    assert.equal(leftReconciledText.residentEstimatedTokens, 2);
    assert.equal(rightReconciledText.residentEstimatedTokens, 2);
  }
});

test("complete rewrite that preserves rounded tokens shifts future append delta and keeps resident snapshot", () => {
  const shortParts = ["w", "x", "y", "z"];
  const commonReplacement = "common-final-rewrite";

  const growingRewrite = [
    {
      kind: "skill",
      name: "rewrite-grow",
      event: "loaded",
      text: "12345",
      textMode: "current",
      resident: true,
    },
    {
      kind: "skill",
      name: "rewrite-grow",
      event: "instructions-read",
      text: "abcdefgh",
      textMode: "current",
    },
    ...shortParts.map((text, index) => ({
      kind: "skill",
      name: "rewrite-grow",
      event: "instructions-read",
      text,
      textMode: "additional",
      part: `append-${index}`,
    })),
    {
      kind: "skill",
      name: "rewrite-grow",
      event: "instructions-read",
      text: commonReplacement,
      textMode: "current",
    },
  ];

  const shrinkingRewrite = [
    {
      kind: "skill",
      name: "rewrite-shrink",
      event: "loaded",
      text: "12345678",
      textMode: "current",
      resident: true,
    },
    {
      kind: "skill",
      name: "rewrite-shrink",
      event: "instructions-read",
      text: "abcde",
      textMode: "current",
    },
    ...shortParts.map((text, index) => ({
      kind: "skill",
      name: "rewrite-shrink",
      event: "instructions-read",
      text,
      textMode: "additional",
      part: `append-${index}`,
    })),
    {
      kind: "skill",
      name: "rewrite-shrink",
      event: "instructions-read",
      text: commonReplacement,
      textMode: "current",
    },
  ];

  const grown = assertEveryPrefixAgrees(growingRewrite, "rewrite-grow");
  const shrunk = assertEveryPrefixAgrees(shrinkingRewrite, "rewrite-shrink");

  // Both rewrites keep rounded tokens at 2 with tokenDelta 0 while swapping headroom.
  assert.equal(grown.trace[1].beforeTokens, 2);
  assert.equal(grown.trace[1].afterTokens, 2);
  assert.equal(grown.trace[1].tokenDelta, 0);
  assert.equal(grown.trace[1].contentEffect, "replaced");
  assert.equal(grown.checkpoints[0].estimatedCharactersUntilNextToken, 4);
  assert.equal(grown.checkpoints[1].estimatedCharactersUntilNextToken, 1);

  assert.equal(shrunk.trace[1].beforeTokens, 2);
  assert.equal(shrunk.trace[1].afterTokens, 2);
  assert.equal(shrunk.trace[1].tokenDelta, 0);
  assert.equal(shrunk.trace[1].contentEffect, "replaced");
  assert.equal(shrunk.checkpoints[0].estimatedCharactersUntilNextToken, 1);
  assert.equal(shrunk.checkpoints[1].estimatedCharactersUntilNextToken, 4);

  // First append after the rewrites is the first divergent increment.
  assert.equal(grown.trace[2].tokenDelta, 1);
  assert.equal(shrunk.trace[2].tokenDelta, 0);
  assert.equal(grown.checkpoints[2].estimatedCodePoints, 9);
  assert.equal(shrunk.checkpoints[2].estimatedCodePoints, 6);

  // Both paths reconcile to the same replacement while keeping their own resident snapshots.
  assert.equal(grown.trace.at(-1).afterTokens, shrunk.trace.at(-1).afterTokens);
  assert.equal(
    grown.checkpoints.at(-1).estimatedCodePoints,
    shrunk.checkpoints.at(-1).estimatedCodePoints,
  );
  assert.equal(
    grown.checkpoints.at(-1).estimatedCharactersUntilNextToken,
    shrunk.checkpoints.at(-1).estimatedCharactersUntilNextToken,
  );
  assert.equal(grown.checkpoints.at(-1).residentEstimatedCodePoints, 5);
  assert.equal(shrunk.checkpoints.at(-1).residentEstimatedCodePoints, 8);
  assert.equal(grown.checkpoints.at(-1).residentEstimatedTokens, 2);
  assert.equal(shrunk.checkpoints.at(-1).residentEstimatedTokens, 2);
});

test("interleaved same-named tools from different servers round per item against manually assembled text", () => {
  const events = [
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      text: "12345",
      textMode: "current",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "definition-shown",
      text: "12345678",
      textMode: "current",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      text: "abcdef",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "called",
      text: "q",
      textMode: "additional",
      part: "call-1",
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "called",
      text: "q",
      textMode: "additional",
      part: "call-1",
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "called",
      text: "q",
      textMode: "additional",
      part: "call-1",
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      text: "rebuilt-alpha",
      textMode: "current",
    },
  ];

  const { trace, checkpoints, items } = assertEveryPrefixAgrees(
    events,
    "interleaved-same-named-tools",
  );

  // Alpha rewrite keeps rounded tokens at 2 while changing headroom from 4 to 3.
  assert.equal(trace[2].serverId, "alpha");
  assert.equal(trace[2].tokenDelta, 0);
  assert.equal(trace[2].contentEffect, "replaced");
  assert.equal(checkpoints[0].estimatedCharactersUntilNextToken, 4);
  assert.equal(checkpoints[2].estimatedCharactersUntilNextToken, 3);

  // Adding the same 1-char part raises beta (8 -> 9 chars) by 1 token, not alpha (6 -> 7 chars).
  assert.equal(trace[3].serverId, "beta");
  assert.equal(trace[3].contentEffect, "added");
  assert.equal(trace[3].tokenDelta, 1);
  assert.equal(trace[4].serverId, "alpha");
  assert.equal(trace[4].contentEffect, "added");
  assert.equal(trace[4].tokenDelta, 0);

  // Repeating the same part on beta is classified as repeated with zero delta.
  assert.equal(trace[5].serverId, "beta");
  assert.equal(trace[5].contentEffect, "repeated");
  assert.equal(trace[5].tokenDelta, 0);

  // Manually assembled final texts:
  const alphaText = "rebuilt-alpha"; // 13 chars -> ceil(13/4) = 4 tokens
  const betaText = "12345678q"; // 9 chars -> ceil(9/4) = 3 tokens
  const alphaItem = items.find((item) => item.serverId === "alpha");
  const betaItem = items.find((item) => item.serverId === "beta");
  assert.ok(alphaItem);
  assert.ok(betaItem);
  assert.equal(alphaItem.tokens, Math.ceil(alphaText.length / 4));
  assert.equal(betaItem.tokens, Math.ceil(betaText.length / 4));
  assert.equal(alphaItem.residentTokens, 2);
  assert.equal(betaItem.residentTokens, 2);

  // Per-item rounding sum (4 + 3 = 7) differs from rounding combined length (22 -> 6).
  const perItemSum = alphaItem.tokens + betaItem.tokens;
  const combinedRounded = Math.ceil((alphaText.length + betaText.length) / 4);
  assert.equal(perItemSum, 7);
  assert.equal(combinedRounded, 6);
  assert.notEqual(perItemSum, combinedRounded);
});
