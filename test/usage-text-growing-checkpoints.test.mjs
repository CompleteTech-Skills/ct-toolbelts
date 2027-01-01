import assert from "node:assert/strict";
import test from "node:test";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";

function replay(events) {
  const states = new Map();
  return events.map((event) => {
    const key = `${event.kind}\0${event.serverId ?? ""}\0${event.name}`;
    let state = states.get(key);
    if (state === undefined) {
      state = {
        text: "",
        represented: new Set(),
        parts: new Map(),
        resident: undefined,
      };
      states.set(key, state);
    }
    if (event.text !== undefined) {
      if (event.textMode === "current") {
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
          state.text += event.text;
          fragments.add(event.text);
          state.represented.add(event.text);
        }
      } else if (!state.represented.has(event.text)) {
        state.text += event.text;
        state.represented.add(event.text);
      }
    }
    const codePoints = [...state.text].length;
    if (event.resident === true) state.resident = codePoints;
    else if (event.resident === false) state.resident = undefined;
    return {
      codePoints,
      tokens: Math.ceil(codePoints / 4),
      resident: state.resident,
    };
  });
}

function checkReplay(events) {
  const actual = accountUsageText(events).checkpoints;
  const expected = replay(events);
  assert.equal(actual.length, expected.length);
  for (const [index, checkpoint] of actual.entries()) {
    assert.equal(checkpoint.estimatedCodePoints, expected[index].codePoints);
    assert.equal(checkpoint.estimatedTokens, expected[index].tokens);
    assert.equal(
      checkpoint.estimatedCharactersUntilNextToken,
      4 * expected[index].tokens - expected[index].codePoints + 1,
    );
    assert.equal(
      checkpoint.residentEstimatedCodePoints,
      expected[index].resident,
    );
  }
}

test("growing current snapshots match replay across fragments and Unicode edges", () => {
  const cases = [
    ["", "a", "ab", "abc", "abcd"],
    ["x\ud83d", "x🙂", "x🙂z"],
    ["long-prefix", "long-prefix-plus", "short", "shorter-again"],
    ["base", "base-1", "base-12", "base-123"],
  ];
  for (const snapshots of cases) {
    const events = snapshots.map((text, index) => ({
      kind: "skill",
      name: "guide",
      event: index === 0 ? "loaded" : "instructions-read",
      text,
      textMode: "current",
      ...(index === 2 ? { resident: true } : {}),
    }));
    events.push(
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: "intervening",
        part: "one",
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: "intervening",
        part: "two",
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: snapshots.at(-1),
        textMode: "current",
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: "intervening",
        part: "one",
      },
    );
    checkReplay(events);
  }
});

test("long current growth recounts only appended characters", () => {
  const events = [];
  let text = "";
  for (let index = 0; index < 120; index += 1) {
    text += "abcd";
    events.push({
      kind: "skill",
      name: "long",
      event: index === 0 ? "loaded" : "instructions-read",
      text,
      textMode: "current",
    });
  }

  const original = String.prototype[Symbol.iterator];
  let visited = 0;
  String.prototype[Symbol.iterator] = function* () {
    for (const point of original.call(this)) {
      visited += 1;
      yield point;
    }
  };
  try {
    const result = accountUsageText(events);
    assert.equal(result.checkpoints.at(-1).estimatedCodePoints, 480);
    assert.equal(visited, 480);
  } finally {
    String.prototype[Symbol.iterator] = original;
  }
});
