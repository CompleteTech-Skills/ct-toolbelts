import test from "node:test";
import assert from "node:assert/strict";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";

function reconstruct(events) {
  const items = new Map();
  const checkpoints = [];
  for (const [position, event] of events.entries()) {
    const key = `${event.kind}\0${event.serverId ?? ""}\0${event.name}`;
    let item = items.get(key);
    if (!item) {
      item = { text: "", residentCodePoints: undefined };
      items.set(key, item);
    }
    if (event.text !== undefined) {
      if (event.textMode === "current") {
        item.text = event.text;
        item.represented = new Set(
          [...(item.represented ?? [])].filter((fragment) =>
            event.text.includes(fragment),
          ),
        );
        item.represented.add(event.text);
        if (item.parts) {
          for (const [part, fragments] of item.parts) {
            const retained = new Set(
              [...fragments].filter((fragment) =>
                event.text.includes(fragment),
              ),
            );
            if (retained.size === 0) item.parts.delete(part);
            else item.parts.set(part, retained);
          }
        }
      } else if (event.part !== undefined) {
        item.parts ??= new Map();
        const fragments = item.parts.get(event.part) ?? new Set();
        if (!fragments.has(event.text)) {
          item.text += event.text;
          fragments.add(event.text);
          item.parts.set(event.part, fragments);
          item.represented ??= new Set();
          item.represented.add(event.text);
        }
      } else {
        item.represented ??= new Set();
        if (!item.represented.has(event.text)) {
          item.text += event.text;
          item.represented.add(event.text);
        }
      }
    }
    const codePoints = [...item.text].length;
    if (event.resident === true) item.residentCodePoints = codePoints;
    else if (event.resident === false) item.residentCodePoints = undefined;
    checkpoints.push({
      position,
      codePoints,
      residentCodePoints: item.residentCodePoints,
    });
  }
  return checkpoints;
}

function assertMatchesReconstruction(events) {
  const actual = accountUsageText(events);
  const reconstructed = reconstruct(events);
  assert.equal(actual.basis, "estimated");
  assert.equal(actual.checkpoints.length, events.length);
  for (const [index, checkpoint] of actual.checkpoints.entries()) {
    const expected = reconstructed[index];
    assert.equal(
      checkpoint.estimatedCodePoints,
      expected.codePoints,
      `checkpoint ${index} code points`,
    );
    assert.equal(
      checkpoint.estimatedTokens,
      Math.ceil(expected.codePoints / 4),
      `checkpoint ${index} token ceiling`,
    );
    let charactersUntilNextToken = 1;
    while (
      Math.ceil((expected.codePoints + charactersUntilNextToken) / 4) <=
      Math.ceil(expected.codePoints / 4)
    ) {
      charactersUntilNextToken += 1;
    }
    assert.equal(
      checkpoint.estimatedCharactersUntilNextToken,
      charactersUntilNextToken,
      `checkpoint ${index} characters until next token`,
    );
    assert.equal(
      checkpoint.residentEstimatedCodePoints,
      expected.residentCodePoints,
      `checkpoint ${index} resident snapshot`,
    );
  }
}

test("tracks a summary growing into full instructions and keeps resident measurement separate", () => {
  const events = [
    {
      kind: "skill",
      name: "writer",
      event: "loaded",
      text: "brief",
      resident: true,
    },
    {
      kind: "skill",
      name: "writer",
      event: "instructions-read",
      text: "longer instructions",
      textMode: "current",
    },
  ];
  assertMatchesReconstruction(events);
  const { checkpoints } = accountUsageText(events);
  assert.equal(checkpoints[0].residentEstimatedCodePoints, 5);
  assert.equal(checkpoints[1].estimatedCodePoints, 19);
  assert.equal(checkpoints[1].residentEstimatedTokens, 2);
});

test("repeated file reads and repeated observations follow per-item distinct-part semantics", () => {
  const events = [
    { kind: "skill", name: "reader", event: "loaded", text: "head" },
    {
      kind: "skill",
      name: "reader",
      event: "instructions-read",
      text: "body",
      part: "file-a",
    },
    {
      kind: "skill",
      name: "reader",
      event: "instructions-read",
      text: "body",
      part: "file-a",
    },
    {
      kind: "skill",
      name: "reader",
      event: "instructions-read",
      text: "body",
      part: "file-b",
    },
    { kind: "skill", name: "reader", event: "instructions-read", text: "body" },
    { kind: "skill", name: "reader", event: "instructions-read", text: "body" },
  ];
  assertMatchesReconstruction(events);
  assert.deepEqual(
    accountUsageText(events).checkpoints.map((c) => c.estimatedCodePoints),
    [4, 8, 8, 12, 12, 12],
  );
});

test("counts a tool definition only from the event that first shows it and separates same names by server", () => {
  const events = [
    { kind: "tool", serverId: "one", name: "lookup", event: "called" },
    {
      kind: "tool",
      serverId: "two",
      name: "lookup",
      event: "definition-shown",
      text: "definition",
    },
    {
      kind: "tool",
      serverId: "one",
      name: "lookup",
      event: "definition-shown",
      text: "late definition",
    },
  ];
  assertMatchesReconstruction(events);
  assert.deepEqual(
    accountUsageText(events).checkpoints.map((c) => c.estimatedCodePoints),
    [0, 10, 15],
  );
});

test("joins adjacent surrogate halves across additive observations as one Unicode code point", () => {
  const events = [
    { kind: "skill", name: "unicode", event: "loaded", text: "\ud83d" },
    {
      kind: "skill",
      name: "unicode",
      event: "instructions-read",
      text: "\ude42",
    },
  ];
  assertMatchesReconstruction(events);
  assert.deepEqual(
    accountUsageText(events).checkpoints.map((c) => c.estimatedCodePoints),
    [1, 1],
  );
});

test("an empty replacement clears current text and opens a fresh token bucket", () => {
  const events = [
    { kind: "skill", name: "empty", event: "loaded", text: "abcd" },
    {
      kind: "skill",
      name: "empty",
      event: "instructions-read",
      text: "",
      textMode: "current",
      resident: true,
    },
  ];
  assertMatchesReconstruction(events);
  const last = accountUsageText(events).checkpoints[1];
  assert.equal(last.estimatedCodePoints, 0);
  assert.equal(last.estimatedTokens, 0);
  assert.equal(last.estimatedCharactersUntilNextToken, 1);
  assert.equal(last.residentEstimatedCodePoints, 0);
});

test("replacement retains only still represented fragments for later deduplication", () => {
  const events = [
    { kind: "skill", name: "replace", event: "loaded", text: "alpha" },
    {
      kind: "skill",
      name: "replace",
      event: "instructions-read",
      text: "beta",
      part: "file",
    },
    {
      kind: "skill",
      name: "replace",
      event: "instructions-read",
      text: "alpha",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "replace",
      event: "instructions-read",
      text: "beta",
      part: "file",
    },
    {
      kind: "skill",
      name: "replace",
      event: "instructions-read",
      text: "alpha",
    },
  ];
  assertMatchesReconstruction(events);
  assert.deepEqual(
    accountUsageText(events).checkpoints.map((c) => c.estimatedCodePoints),
    [5, 9, 5, 9, 9],
  );
});

test("does not mutate input events and labels all computed values as estimates", () => {
  const events = [{ kind: "skill", name: "x", event: "loaded", text: "abc" }];
  const before = structuredClone(events);
  const result = accountUsageText(events);
  assert.deepEqual(events, before);
  assert.equal(result.basis, "estimated");
  assert.deepEqual(
    Object.keys(result.checkpoints[0]).filter(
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
});
