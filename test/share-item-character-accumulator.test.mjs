import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";

function independentReplay(events) {
  const items = new Map();
  const checkpoints = [];

  for (const [position, event] of events.entries()) {
    const key = JSON.stringify([
      event.kind,
      event.kind === "tool" ? event.serverId : "",
      event.name,
    ]);
    let state = items.get(key);
    if (!state) {
      state = {
        text: "",
        represented: new Set(),
        parts: new Map(),
        residentCodePoints: undefined,
      };
      items.set(key, state);
    }

    const beforeTokens = Math.ceil([...state.text].length / 4);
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
        if (!fragments) {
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

    const codePoints = [...state.text].length;
    const tokens = Math.ceil(codePoints / 4);
    if (event.resident === true) state.residentCodePoints = codePoints;
    else if (event.resident === false) state.residentCodePoints = undefined;

    let charsUntilNext = 1;
    while (Math.ceil((codePoints + charsUntilNext) / 4) <= tokens) {
      charsUntilNext += 1;
    }

    checkpoints.push({
      position,
      kind: event.kind,
      ...(event.kind === "tool" ? { serverId: event.serverId } : {}),
      name: event.name,
      event: event.event,
      codePoints,
      tokens,
      beforeTokens,
      tokenDelta: tokens - beforeTokens,
      contentEffect,
      charsUntilNext,
      residentCodePoints: state.residentCodePoints,
      residentTokens:
        state.residentCodePoints === undefined
          ? undefined
          : Math.ceil(state.residentCodePoints / 4),
    });
  }

  return { checkpoints, items };
}

function assertParityWithIndependent(events, rawSecrets = []) {
  const snapshot = structuredClone(events);
  const accounting = accountUsageText(events);
  const usage = contextUsage({ events, trace: true });
  const expected = independentReplay(events);

  assert.deepEqual(events, snapshot);
  assert.equal(accounting.basis, "estimated");
  assert.equal(usage.basis, "estimated");
  assert.equal(accounting.checkpoints.length, events.length);
  assert.equal(usage.eventTrace?.length, events.length);

  for (let i = 0; i < events.length; i += 1) {
    const exp = expected.checkpoints[i];
    const acc = accounting.checkpoints[i];
    const tr = usage.eventTrace[i];

    assert.equal(acc.position, exp.position);
    assert.equal(acc.kind, exp.kind);
    assert.equal(acc.serverId, exp.serverId);
    assert.equal(acc.name, exp.name);
    assert.equal(acc.event, exp.event);
    assert.equal(acc.estimatedCodePoints, exp.codePoints);
    assert.equal(acc.estimatedTokens, exp.tokens);
    assert.equal(acc.estimatedCharactersUntilNextToken, exp.charsUntilNext);
    assert.equal(acc.residentEstimatedCodePoints, exp.residentCodePoints);
    assert.equal(acc.residentEstimatedTokens, exp.residentTokens);

    assert.equal(tr.position, exp.position);
    assert.equal(tr.kind, exp.kind);
    assert.equal(tr.serverId, exp.serverId);
    assert.equal(tr.name, exp.name);
    assert.equal(tr.event, exp.event);
    assert.equal(tr.beforeTokens, exp.beforeTokens);
    assert.equal(tr.afterTokens, exp.tokens);
    assert.equal(tr.tokenDelta, exp.tokenDelta);
    assert.equal(tr.contentEffect, exp.contentEffect);
  }

  for (const item of usage.items) {
    const key = JSON.stringify([
      item.kind,
      item.kind === "tool" ? item.serverId : "",
      item.name,
    ]);
    const expState = expected.items.get(key);
    assert.equal(item.tokens, Math.ceil([...expState.text].length / 4));
    assert.equal(
      item.residentTokens,
      expState.residentCodePoints === undefined
        ? undefined
        : Math.ceil(expState.residentCodePoints / 4),
    );
  }

  const accJson = JSON.stringify(accounting);
  const usageJson = JSON.stringify(usage);
  for (const raw of rawSecrets) {
    assert.ok(!accJson.includes(raw), "raw text leaked into accountUsageText");
    assert.ok(!usageJson.includes(raw), "raw text leaked into contextUsage");
  }

  return { accounting, usage };
}

test("skill summary expands into multiple files and rounds once per item after combining text", () => {
  const events = [
    {
      kind: "skill",
      name: "synth-guide",
      event: "loaded",
      text: "SYNTH_SUM",
      resident: true,
    },
    {
      kind: "skill",
      name: "synth-guide",
      event: "instructions-read",
      text: "FILE_ONE_",
      part: "guide.md",
    },
    {
      kind: "skill",
      name: "synth-guide",
      event: "instructions-read",
      text: "FILE_TWO!",
      part: "extra.md",
    },
    {
      kind: "skill",
      name: "synth-guide",
      event: "instructions-read",
      text: "a",
      part: "note-a.txt",
    },
    {
      kind: "skill",
      name: "synth-guide",
      event: "instructions-read",
      text: "b",
      part: "note-b.txt",
    },
  ];
  const { accounting, usage } = assertParityWithIndependent(events, [
    "SYNTH_SUM",
    "FILE_ONE_",
    "FILE_TWO!",
  ]);
  // Combined code points: 9 + 9 + 9 + 1 + 1 = 29 => ceil(29/4) = 8 (not ceil(9/4)*3 + 1 + 1 = 11).
  assert.equal(accounting.checkpoints[4].estimatedCodePoints, 29);
  assert.equal(accounting.checkpoints[4].estimatedTokens, 8);
  assert.equal(usage.items[0].tokens, 8);
  assert.equal(usage.items[0].residentTokens, 3);
});

test("repeated text in distinct parts counts per part, while repeating inside the same part is deduplicated", () => {
  const events = [
    {
      kind: "skill",
      name: "synth-parts",
      event: "loaded",
      text: "SYNTH_HEAD",
    },
    {
      kind: "skill",
      name: "synth-parts",
      event: "instructions-read",
      text: "SYNTH_DUP",
      part: "part-1",
    },
    {
      kind: "skill",
      name: "synth-parts",
      event: "instructions-read",
      text: "SYNTH_DUP",
      part: "part-1",
    },
    {
      kind: "skill",
      name: "synth-parts",
      event: "instructions-read",
      text: "SYNTH_DUP",
      part: "part-2",
    },
    {
      kind: "skill",
      name: "synth-parts",
      event: "instructions-read",
      text: "SYNTH_DUP",
    },
    {
      kind: "skill",
      name: "synth-parts",
      event: "instructions-read",
      text: "SYNTH_DUP",
    },
  ];
  const { accounting, usage } = assertParityWithIndependent(events, [
    "SYNTH_HEAD",
    "SYNTH_DUP",
  ]);
  assert.deepEqual(
    accounting.checkpoints.map((c) => c.estimatedCodePoints),
    [10, 19, 19, 28, 28, 28],
  );
  assert.deepEqual(
    usage.eventTrace.map((t) => t.contentEffect),
    ["added", "added", "repeated", "added", "repeated", "repeated"],
  );
});

test("current text shrinks to empty, resets resident snapshot, and updates context flags", () => {
  const events = [
    {
      kind: "tool",
      serverId: "alpha",
      name: "synth-tool",
      event: "loaded",
      text: "SYNTH_DEF_ONE",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "synth-tool",
      event: "definition-shown",
      text: "SYNTH_DEF_ONE+MORE",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "synth-tool",
      event: "definition-shown",
      text: "",
      textMode: "current",
      resident: false,
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "synth-tool",
      event: "unloaded",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "synth-tool",
      event: "definition-shown",
      text: "SYNTH_DEF_ONE",
      part: "reloaded",
    },
  ];
  const { accounting, usage } = assertParityWithIndependent(events, [
    "SYNTH_DEF_ONE",
    "SYNTH_DEF_ONE+MORE",
  ]);
  assert.equal(accounting.checkpoints[2].estimatedCodePoints, 0);
  assert.equal(accounting.checkpoints[2].estimatedTokens, 0);
  assert.equal(accounting.checkpoints[2].estimatedCharactersUntilNextToken, 1);
  assert.equal(
    accounting.checkpoints[2].residentEstimatedCodePoints,
    undefined,
  );
  assert.equal(accounting.checkpoints[2].residentEstimatedTokens, undefined);
  assert.equal(accounting.checkpoints[3].residentEstimatedCodePoints, 0);
  assert.equal(accounting.checkpoints[3].residentEstimatedTokens, 0);
  assert.equal(accounting.checkpoints[4].estimatedCodePoints, 13);
  assert.equal(usage.items[0].inContext, true);
  assert.equal(usage.items[0].definitionInContext, true);
});

test("current text shrinking to empty sets tool inContext and definitionInContext to false", () => {
  const usage = contextUsage({
    events: [
      {
        kind: "tool",
        serverId: "alpha",
        name: "clear-me",
        event: "definition-shown",
        text: "abcdef",
      },
      {
        kind: "tool",
        serverId: "alpha",
        name: "clear-me",
        event: "definition-shown",
        text: "",
        textMode: "current",
      },
    ],
    trace: true,
  });
  assert.equal(usage.items[0].tokens, 0);
  assert.equal(usage.items[0].inContext, false);
  assert.equal(usage.items[0].definitionInContext, false);
  assert.equal(usage.eventTrace[1].contentEffect, "replaced");
});

test("split supplementary Unicode character merges across additive chunks and growing current text", () => {
  const additiveEvents = [
    { kind: "skill", name: "synth-uni", event: "loaded", text: "a\ud83d" },
    {
      kind: "skill",
      name: "synth-uni",
      event: "instructions-read",
      text: "\ude00b",
    },
    {
      kind: "skill",
      name: "synth-uni",
      event: "instructions-read",
      text: "c",
      resident: true,
    },
  ];
  const { accounting: addAcc } = assertParityWithIndependent(additiveEvents);
  assert.deepEqual(
    addAcc.checkpoints.map((c) => c.estimatedCodePoints),
    [2, 3, 4],
  );
  assert.deepEqual(
    addAcc.checkpoints.map((c) => c.estimatedTokens),
    [1, 1, 1],
  );
  assert.equal(addAcc.checkpoints[2].estimatedCharactersUntilNextToken, 1);

  const currentEvents = [
    {
      kind: "skill",
      name: "synth-uni-current",
      event: "loaded",
      text: "x\ud83d",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "synth-uni-current",
      event: "instructions-read",
      text: "x\ud83d\ude80y",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "synth-uni-current",
      event: "instructions-read",
      text: "x\ud83d\ude80y",
      textMode: "current",
    },
  ];
  const { accounting: curAcc, usage: curUsage } =
    assertParityWithIndependent(currentEvents);
  assert.deepEqual(
    curAcc.checkpoints.map((c) => c.estimatedCodePoints),
    [2, 3, 3],
  );
  assert.deepEqual(
    curUsage.eventTrace.map((t) => t.contentEffect),
    ["replaced", "replaced", "replaced"],
  );
});

test("two same-named tools on different servers stay isolated including resident resets", () => {
  const events = [
    {
      kind: "tool",
      serverId: "server-one",
      name: "lookup",
      event: "definition-shown",
      text: "ONE_DEFINITION",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "server-two",
      name: "lookup",
      event: "definition-shown",
      text: "TWO_MUCH_LONGER_DEFINITION",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "server-one",
      name: "lookup",
      event: "definition-shown",
      text: "ONE",
      textMode: "current",
      resident: false,
    },
    {
      kind: "tool",
      serverId: "server-two",
      name: "lookup",
      event: "called",
      text: "TWO_MUCH_LONGER_DEFINITION",
    },
    {
      kind: "tool",
      serverId: "server-one",
      name: "lookup",
      event: "called",
      resident: true,
    },
  ];
  const { accounting, usage } = assertParityWithIndependent(events, [
    "ONE_DEFINITION",
    "TWO_MUCH_LONGER_DEFINITION",
  ]);
  assert.equal(usage.items.length, 2);
  assert.equal(usage.items[0].serverId, "server-one");
  assert.equal(usage.items[0].tokens, 1);
  assert.equal(usage.items[0].residentTokens, 1);
  assert.equal(usage.items[1].serverId, "server-two");
  assert.equal(usage.items[1].tokens, 7);
  assert.equal(usage.items[1].residentTokens, 7);
  assert.equal(
    accounting.checkpoints[2].residentEstimatedCodePoints,
    undefined,
  );
  assert.equal(accounting.checkpoints[3].residentEstimatedCodePoints, 26);
  assert.equal(accounting.checkpoints[4].residentEstimatedCodePoints, 3);
});

test("keeps public reported-usage shortcut distinct in contextUsage", () => {
  const reported = [
    {
      kind: "skill",
      name: "given",
      tokens: 9,
      loaded: true,
      resident: true,
    },
  ];
  const result = contextUsage({
    reported,
    events: [
      {
        kind: "tool",
        serverId: "srv",
        name: "ignored",
        event: "definition-shown",
        text: "SHOULD_NOT_BE_COUNTED",
      },
    ],
    trace: true,
  });
  assert.deepEqual(result, {
    basis: "reported",
    items: reported,
    eventTrace: [],
  });
  assert.notEqual(result.items[0], reported[0]);
});

test("growing-prefix current updates preserve incremental performance and exact counts", () => {
  const chunk = "abcd1234";
  const steps = 400;
  let text = "";
  const events = [];
  for (let i = 0; i < steps; i += 1) {
    text += chunk;
    events.push({
      kind: "skill",
      name: "growing",
      event: i === 0 ? "loaded" : "instructions-read",
      text,
      textMode: "current",
    });
  }
  const accounting = accountUsageText(events);
  const usage = contextUsage({ events, trace: true });
  assert.equal(accounting.checkpoints.length, steps);
  assert.equal(usage.eventTrace.length, steps);
  assert.equal(
    accounting.checkpoints[steps - 1].estimatedCodePoints,
    steps * chunk.length,
  );
  assert.equal(usage.items[0].tokens, Math.ceil((steps * chunk.length) / 4));
  assert.equal(
    accounting.checkpoints[steps - 1].estimatedCharactersUntilNextToken,
    1,
  );
});
