import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";

function estimatedTokensFromText(text) {
  return Math.ceil(Array.from(text).length / 4);
}

function estimatedCodePointsFromText(text) {
  return Array.from(text).length;
}

function estimatedCharsUntilNextToken(codePoints) {
  return 4 * Math.ceil(codePoints / 4) - codePoints + 1;
}

test("skill estimate distinguishes empty current replacement, no-text event, and empty additional part across every prefix", () => {
  // Synthetic observations spanning both sides of the four-character boundary.
  const summary = "abc"; // 3 code points -> estimated 1 token
  const fileText = "de"; // 2 code points; summary + file = "abcde" (5 code points -> estimated 2 tokens)
  const extraFile = "fgh"; // 3 code points; file + extra = "defgh" (5 code points -> estimated 2 tokens)
  const boundaryStep = "i"; // 1 code point; "abc" + "i" = 4 (1 token) vs "abcde" (5 -> 2 tokens)

  assert.equal(estimatedCodePointsFromText(summary), 3);
  assert.equal(estimatedCodePointsFromText(summary + boundaryStep), 4);
  assert.equal(estimatedCodePointsFromText(summary + fileText), 5);
  assert.equal(estimatedCodePointsFromText(fileText + extraFile), 5);

  const events = [
    {
      kind: "skill",
      name: "synth-skill",
      event: "loaded",
      text: summary,
      textMode: "additional",
      part: "summary",
    },
    {
      kind: "skill",
      name: "synth-skill",
      event: "instructions-read",
      text: boundaryStep,
      textMode: "additional",
      part: "step",
      resident: true,
    },
    {
      kind: "skill",
      name: "synth-skill",
      event: "instructions-read",
      text: fileText,
      textMode: "additional",
      part: "file:notes.md",
    },
    {
      kind: "skill",
      name: "synth-skill",
      event: "called",
    },
    {
      kind: "skill",
      name: "synth-skill",
      event: "instructions-read",
      text: "",
      textMode: "additional",
      part: "file:empty.md",
    },
    {
      kind: "skill",
      name: "synth-skill",
      event: "instructions-read",
      text: "",
      textMode: "additional",
      part: "file:empty.md",
    },
    {
      kind: "skill",
      name: "synth-skill",
      event: "instructions-read",
      text: fileText,
      textMode: "additional",
      part: "file:notes.md",
    },
    {
      kind: "skill",
      name: "synth-skill",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "synth-skill",
      event: "called",
    },
    {
      kind: "skill",
      name: "synth-skill",
      event: "instructions-read",
      text: fileText,
      textMode: "additional",
      part: "file:notes.md",
    },
    {
      kind: "skill",
      name: "synth-skill",
      event: "instructions-read",
      text: extraFile,
      textMode: "additional",
      part: "file:extra.md",
    },
    {
      kind: "skill",
      name: "synth-skill",
      event: "instructions-read",
      text: fileText,
      textMode: "additional",
      part: "file:notes.md",
    },
  ];

  // Hand-written current string and expected state after each event.
  const residentSnapshotText = "abci"; // 4 code points -> estimated 1 token
  const expectedSteps = [
    {
      currentText: "abc",
      contentEffect: "added",
      loaded: true,
      inContext: true,
      resident: false,
      residentText: undefined,
    },
    {
      currentText: "abci",
      contentEffect: "added",
      loaded: true,
      inContext: true,
      resident: true,
      residentText: residentSnapshotText,
    },
    {
      currentText: "abcide",
      contentEffect: "added",
      loaded: true,
      inContext: true,
      resident: true,
      residentText: residentSnapshotText,
    },
    {
      // Event carrying no text: leaves estimate and context untouched.
      currentText: "abcide",
      contentEffect: "none",
      loaded: true,
      inContext: true,
      resident: true,
      residentText: residentSnapshotText,
    },
    {
      // Empty additional part: recorded as added, does not clear prior parts or add characters.
      currentText: "abcide",
      contentEffect: "added",
      loaded: true,
      inContext: true,
      resident: true,
      residentText: residentSnapshotText,
    },
    {
      // Repeated empty additional part: recorded as repeated, still no change.
      currentText: "abcide",
      contentEffect: "repeated",
      loaded: true,
      inContext: true,
      resident: true,
      residentText: residentSnapshotText,
    },
    {
      // Previously seen file before empty replacement: still repeated.
      currentText: "abcide",
      contentEffect: "repeated",
      loaded: true,
      inContext: true,
      resident: true,
      residentText: residentSnapshotText,
    },
    {
      // Empty current replacement: clears estimate and inContext, keeps resident snapshot.
      currentText: "",
      contentEffect: "replaced",
      loaded: false,
      inContext: false,
      resident: true,
      residentText: residentSnapshotText,
    },
    {
      // Event carrying no text after empty replacement: stays at 0 and out of context.
      currentText: "",
      contentEffect: "none",
      loaded: false,
      inContext: false,
      resident: true,
      residentText: residentSnapshotText,
    },
    {
      // Previously seen file supplied again after empty replacement: counted again as added.
      currentText: "de",
      contentEffect: "added",
      loaded: false,
      inContext: true,
      resident: true,
      residentText: residentSnapshotText,
    },
    {
      // Later text crosses the 4-character boundary while resident snapshot stays at 4 chars (1 estimated token).
      currentText: "defgh",
      contentEffect: "added",
      loaded: false,
      inContext: true,
      resident: true,
      residentText: residentSnapshotText,
    },
    {
      // Repeating the reappeared file after reappearance is counted as repeated.
      currentText: "defgh",
      contentEffect: "repeated",
      loaded: false,
      inContext: true,
      resident: true,
      residentText: residentSnapshotText,
    },
  ];

  assert.equal(expectedSteps.length, events.length);

  for (let prefixLength = 1; prefixLength <= events.length; prefixLength += 1) {
    const prefix = events.slice(0, prefixLength);
    const usage = contextUsage({ events: prefix, trace: true });
    const accounting = accountUsageText(prefix);

    assert.equal(usage.basis, "estimated", `prefix ${prefixLength} basis`);
    assert.equal(
      accounting.basis,
      "estimated",
      `prefix ${prefixLength} accounting basis`,
    );
    assert.equal(usage.items.length, 1, `prefix ${prefixLength} item count`);
    assert.equal(
      usage.eventTrace?.length,
      prefixLength,
      `prefix ${prefixLength} trace length`,
    );
    assert.equal(
      accounting.checkpoints.length,
      prefixLength,
      `prefix ${prefixLength} checkpoint length`,
    );

    const lastExpected = expectedSteps[prefixLength - 1];
    const expectedCodePoints = estimatedCodePointsFromText(
      lastExpected.currentText,
    );
    const expectedTokens = estimatedTokensFromText(lastExpected.currentText);
    const expectedResidentCodePoints =
      lastExpected.residentText === undefined
        ? undefined
        : estimatedCodePointsFromText(lastExpected.residentText);
    const expectedResidentTokens =
      lastExpected.residentText === undefined
        ? undefined
        : estimatedTokensFromText(lastExpected.residentText);

    const item = usage.items[0];
    assert.equal(item.kind, "skill", `prefix ${prefixLength} kind`);
    assert.equal(item.name, "synth-skill", `prefix ${prefixLength} name`);
    assert.equal(
      item.tokens,
      expectedTokens,
      `prefix ${prefixLength} estimated tokens`,
    );
    assert.equal(
      item.loaded,
      lastExpected.loaded,
      `prefix ${prefixLength} loaded`,
    );
    assert.equal(
      item.inContext,
      lastExpected.inContext,
      `prefix ${prefixLength} inContext`,
    );
    assert.equal(
      item.resident,
      lastExpected.resident,
      `prefix ${prefixLength} resident`,
    );
    assert.equal(
      item.residentTokens,
      expectedResidentTokens,
      `prefix ${prefixLength} residentTokens`,
    );

    let previousTokens = 0;
    for (let index = 0; index < prefixLength; index += 1) {
      const step = expectedSteps[index];
      const stepCodePoints = estimatedCodePointsFromText(step.currentText);
      const stepTokens = estimatedTokensFromText(step.currentText);
      const stepResidentCodePoints =
        step.residentText === undefined
          ? undefined
          : estimatedCodePointsFromText(step.residentText);
      const stepResidentTokens =
        step.residentText === undefined
          ? undefined
          : estimatedTokensFromText(step.residentText);

      const traceEntry = usage.eventTrace[index];
      assert.deepEqual(
        traceEntry,
        {
          kind: "skill",
          position: index,
          name: "synth-skill",
          event: events[index].event,
          beforeTokens: previousTokens,
          afterTokens: stepTokens,
          tokenDelta: stepTokens - previousTokens,
          contentEffect: step.contentEffect,
        },
        `prefix ${prefixLength} trace entry ${index}`,
      );

      const checkpoint = accounting.checkpoints[index];
      assert.deepEqual(
        checkpoint,
        {
          kind: "skill",
          position: index,
          name: "synth-skill",
          event: events[index].event,
          estimatedCodePoints: stepCodePoints,
          estimatedTokens: stepTokens,
          estimatedCharactersUntilNextToken:
            estimatedCharsUntilNextToken(stepCodePoints),
          residentEstimatedCodePoints: stepResidentCodePoints,
          residentEstimatedTokens: stepResidentTokens,
        },
        `prefix ${prefixLength} accounting checkpoint ${index}`,
      );

      previousTokens = stepTokens;
    }

    assert.equal(
      accounting.checkpoints[prefixLength - 1].estimatedCodePoints,
      expectedCodePoints,
    );
    assert.equal(
      accounting.checkpoints[prefixLength - 1].residentEstimatedCodePoints,
      expectedResidentCodePoints,
    );
  }
});

test("tool definition estimate distinguishes empty current replacement, no-text event, and empty additional part with an interleaved namesake server", () => {
  // Synthetic observations spanning both sides of the four-character boundary (3, 4, 5, 8, 9).
  const alphaDef = "abc"; // 3 code points -> estimated 1 token
  const alphaOne = "d"; // +1 -> "abcd" (4 code points -> estimated 1 token)
  const alphaTwo = "e"; // +1 -> "abcde" (5 code points -> estimated 2 tokens)
  const alphaGrow = "fghij"; // after empty replacement + alphaDef: "abcfghij" (8 -> 2 tokens)
  const alphaCross = "k"; // "abcfghijk" (9 -> 3 tokens)

  const betaDef = "mnopq"; // 5 code points -> estimated 2 tokens
  const betaExtra = "rst"; // "mnopqrst" (8 code points -> estimated 2 tokens)

  const events = [
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      text: alphaDef,
      textMode: "additional",
      part: "definition",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "definition-shown",
      text: betaDef,
      textMode: "additional",
      part: "definition",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      text: alphaOne,
      textMode: "additional",
      part: "schema:1",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "called",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      text: "",
      textMode: "additional",
      part: "schema:empty",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      text: "",
      textMode: "additional",
      part: "schema:empty",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      text: alphaTwo,
      textMode: "additional",
      part: "schema:2",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "definition-shown",
      text: betaExtra,
      textMode: "additional",
      part: "schema:extra",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      text: alphaDef,
      textMode: "additional",
      part: "definition",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      text: alphaGrow,
      textMode: "additional",
      part: "schema:grow",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      text: alphaCross,
      textMode: "additional",
      part: "schema:cross",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "definition-shown",
      text: betaDef,
      textMode: "additional",
      part: "definition",
    },
  ];

  // Expected per-server state after each event using hand-written current strings.
  const expected = [
    {
      serverId: "server-a",
      contentEffect: "none",
      a: {
        text: "",
        loaded: true,
        inContext: true,
        definitionInContext: false,
        resident: false,
        residentText: undefined,
      },
      b: undefined,
    },
    {
      serverId: "server-b",
      contentEffect: "none",
      a: {
        text: "",
        loaded: true,
        inContext: true,
        definitionInContext: false,
        resident: false,
        residentText: undefined,
      },
      b: {
        text: "",
        loaded: true,
        inContext: true,
        definitionInContext: false,
        resident: false,
        residentText: undefined,
      },
    },
    {
      serverId: "server-a",
      contentEffect: "added",
      a: {
        text: "abc",
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: false,
        residentText: undefined,
      },
      b: {
        text: "",
        loaded: true,
        inContext: true,
        definitionInContext: false,
        resident: false,
        residentText: undefined,
      },
    },
    {
      serverId: "server-b",
      contentEffect: "added",
      a: {
        text: "abc",
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: false,
        residentText: undefined,
      },
      b: {
        text: "mnopq",
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "mnopq",
      },
    },
    {
      serverId: "server-a",
      contentEffect: "added",
      a: {
        text: "abcd",
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "abcd",
      },
      b: {
        text: "mnopq",
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "mnopq",
      },
    },
    {
      // Event carrying no text on server-a: no effect on either server.
      serverId: "server-a",
      contentEffect: "none",
      a: {
        text: "abcd",
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "abcd",
      },
      b: {
        text: "mnopq",
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "mnopq",
      },
    },
    {
      // Empty additional part on server-a: added effect, 0 chars added, definition stays in context.
      serverId: "server-a",
      contentEffect: "added",
      a: {
        text: "abcd",
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "abcd",
      },
      b: {
        text: "mnopq",
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "mnopq",
      },
    },
    {
      // Repeated empty additional part on server-a.
      serverId: "server-a",
      contentEffect: "repeated",
      a: {
        text: "abcd",
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "abcd",
      },
      b: {
        text: "mnopq",
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "mnopq",
      },
    },
    {
      // Crosses 4 -> 5 boundary on server-a; resident snapshot stays "abcd" (4 chars -> estimated 1 token).
      serverId: "server-a",
      contentEffect: "added",
      a: {
        text: "abcde",
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "abcd",
      },
      b: {
        text: "mnopq",
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "mnopq",
      },
    },
    {
      // Interleaved namesake on server-b grows 5 -> 8; server-a unaffected.
      serverId: "server-b",
      contentEffect: "added",
      a: {
        text: "abcde",
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "abcd",
      },
      b: {
        text: "mnopqrst",
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "mnopq",
      },
    },
    {
      // Empty current replacement on server-a clears tokens and definitionInContext; server-b and resident snapshot survive.
      serverId: "server-a",
      contentEffect: "replaced",
      a: {
        text: "",
        loaded: false,
        inContext: false,
        definitionInContext: false,
        resident: true,
        residentText: "abcd",
      },
      b: {
        text: "mnopqrst",
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "mnopq",
      },
    },
    {
      // Previously seen definition supplied again on server-a: counted again as added.
      serverId: "server-a",
      contentEffect: "added",
      a: {
        text: "abc",
        loaded: false,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "abcd",
      },
      b: {
        text: "mnopqrst",
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "mnopq",
      },
    },
    {
      // Empty current replacement on server-b does not disturb server-a.
      serverId: "server-b",
      contentEffect: "replaced",
      a: {
        text: "abc",
        loaded: false,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "abcd",
      },
      b: {
        text: "",
        loaded: false,
        inContext: false,
        definitionInContext: false,
        resident: true,
        residentText: "mnopq",
      },
    },
    {
      // Server-a grows to 8 chars (estimated 2 tokens); resident snapshot remains "abcd" (1 token).
      serverId: "server-a",
      contentEffect: "added",
      a: {
        text: "abcfghij",
        loaded: false,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "abcd",
      },
      b: {
        text: "",
        loaded: false,
        inContext: false,
        definitionInContext: false,
        resident: true,
        residentText: "mnopq",
      },
    },
    {
      // Server-a crosses 8 -> 9 boundary (estimated 3 tokens); resident snapshot remains "abcd" (1 token).
      serverId: "server-a",
      contentEffect: "added",
      a: {
        text: "abcfghijk",
        loaded: false,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "abcd",
      },
      b: {
        text: "",
        loaded: false,
        inContext: false,
        definitionInContext: false,
        resident: true,
        residentText: "mnopq",
      },
    },
    {
      // Previously seen definition supplied again on server-b: counted again as added; server-b resident snapshot survives.
      serverId: "server-b",
      contentEffect: "added",
      a: {
        text: "abcfghijk",
        loaded: false,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "abcd",
      },
      b: {
        text: "mnopq",
        loaded: false,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentText: "mnopq",
      },
    },
  ];

  assert.equal(expected.length, events.length);

  for (let prefixLength = 1; prefixLength <= events.length; prefixLength += 1) {
    const prefix = events.slice(0, prefixLength);
    const usage = contextUsage({ events: prefix, trace: true });
    const accounting = accountUsageText(prefix);

    assert.equal(usage.basis, "estimated", `prefix ${prefixLength} basis`);
    assert.equal(
      accounting.basis,
      "estimated",
      `prefix ${prefixLength} accounting basis`,
    );

    const last = expected[prefixLength - 1];
    const expectedItems = last.b === undefined ? [last.a] : [last.a, last.b];
    const expectedIds =
      last.b === undefined ? ["server-a"] : ["server-a", "server-b"];
    assert.equal(
      usage.items.length,
      expectedItems.length,
      `prefix ${prefixLength} item count`,
    );

    for (let itemIndex = 0; itemIndex < expectedItems.length; itemIndex += 1) {
      const actual = usage.items[itemIndex];
      const want = expectedItems[itemIndex];
      const expectedTokens = estimatedTokensFromText(want.text);
      const expectedResidentTokens =
        want.residentText === undefined
          ? undefined
          : estimatedTokensFromText(want.residentText);

      assert.equal(
        actual.kind,
        "tool",
        `prefix ${prefixLength} item ${itemIndex} kind`,
      );
      assert.equal(
        actual.serverId,
        expectedIds[itemIndex],
        `prefix ${prefixLength} item ${itemIndex} serverId`,
      );
      assert.equal(
        actual.name,
        "lookup",
        `prefix ${prefixLength} item ${itemIndex} name`,
      );
      assert.equal(
        actual.tokens,
        expectedTokens,
        `prefix ${prefixLength} item ${itemIndex} estimated tokens`,
      );
      assert.equal(
        actual.loaded,
        want.loaded,
        `prefix ${prefixLength} item ${itemIndex} loaded`,
      );
      assert.equal(
        actual.inContext,
        want.inContext,
        `prefix ${prefixLength} item ${itemIndex} inContext`,
      );
      assert.equal(
        actual.definitionInContext,
        want.definitionInContext,
        `prefix ${prefixLength} item ${itemIndex} definitionInContext`,
      );
      assert.equal(
        actual.resident,
        want.resident,
        `prefix ${prefixLength} item ${itemIndex} resident`,
      );
      assert.equal(
        actual.residentTokens,
        expectedResidentTokens,
        `prefix ${prefixLength} item ${itemIndex} residentTokens`,
      );
    }

    const previousTokensByServer = new Map([
      ["server-a", 0],
      ["server-b", 0],
    ]);

    for (let index = 0; index < prefixLength; index += 1) {
      const step = expected[index];
      const state = step.serverId === "server-a" ? step.a : step.b;
      const beforeTokens = previousTokensByServer.get(step.serverId);
      const afterTokens = estimatedTokensFromText(state.text);
      const afterCodePoints = estimatedCodePointsFromText(state.text);
      const residentCodePoints =
        state.residentText === undefined
          ? undefined
          : estimatedCodePointsFromText(state.residentText);
      const residentTokens =
        state.residentText === undefined
          ? undefined
          : estimatedTokensFromText(state.residentText);

      assert.deepEqual(
        usage.eventTrace[index],
        {
          kind: "tool",
          serverId: step.serverId,
          position: index,
          name: "lookup",
          event: events[index].event,
          beforeTokens,
          afterTokens,
          tokenDelta: afterTokens - beforeTokens,
          contentEffect: step.contentEffect,
        },
        `prefix ${prefixLength} trace entry ${index}`,
      );

      assert.deepEqual(
        accounting.checkpoints[index],
        {
          kind: "tool",
          serverId: step.serverId,
          position: index,
          name: "lookup",
          event: events[index].event,
          estimatedCodePoints: afterCodePoints,
          estimatedTokens: afterTokens,
          estimatedCharactersUntilNextToken:
            estimatedCharsUntilNextToken(afterCodePoints),
          residentEstimatedCodePoints: residentCodePoints,
          residentEstimatedTokens: residentTokens,
        },
        `prefix ${prefixLength} accounting checkpoint ${index}`,
      );

      previousTokensByServer.set(step.serverId, afterTokens);
    }
  }
});
