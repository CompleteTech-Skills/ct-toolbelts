import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";
import {
  applyUsageContext,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";

const startMeasure = {
  phase: "start",
  report: { totalWindow: 100_000, freeSpace: null },
  userSetting: null,
};

const idFor = (event) =>
  JSON.stringify([
    event.kind,
    ...(event.kind === "tool" ? [event.serverId] : []),
    event.name,
  ]);

function assertCheckpointMatchesScoreInput(events, checkpoint) {
  const textCheckpoint = accountUsageText(events).checkpoints.at(-1);
  assert.ok(textCheckpoint);
  assert.equal(textCheckpoint.kind, checkpoint.kind);
  assert.equal(textCheckpoint.name, checkpoint.name);
  if (checkpoint.kind === "tool") {
    assert.equal(textCheckpoint.serverId, checkpoint.serverId);
  }

  const bridged = applyUsageContext(
    startUsageContext(startMeasure),
    { events },
    startMeasure,
  );
  const bridgedItem = bridged.items.find(
    (item) => item.id === idFor(checkpoint),
  );
  assert.ok(bridgedItem, `missing bridge item for ${idFor(checkpoint)}`);
  const scoreIndex = bridged.items.indexOf(bridgedItem);
  const scoreItem = bridged.scoreInput.items[scoreIndex];
  assert.ok(scoreItem, `missing score input for ${idFor(checkpoint)}`);
  assert.equal(bridgedItem.tokens, textCheckpoint.estimatedTokens);
  assert.equal(scoreItem.tokens, textCheckpoint.estimatedTokens);
  assert.equal(
    bridgedItem.residentTokens,
    textCheckpoint.residentEstimatedTokens,
  );
  assert.equal(bridgedItem.estimated, true);
  return textCheckpoint;
}

test("fragment text checkpoints agree with bridge score inputs per item", () => {
  const events = [];
  const expected = new Map();
  const checkpoints = [];

  function deliver(event, representedCodePoints, residentCodePoints) {
    events.push(event);
    const checkpoint = assertCheckpointMatchesScoreInput(events, event);
    const key = idFor(event);
    const prior = expected.get(key) ?? { representedCodePoints: 0 };
    const next = {
      representedCodePoints,
      residentCodePoints: residentCodePoints ?? prior.residentCodePoints,
    };
    expected.set(key, next);
    assert.equal(checkpoint.estimatedCodePoints, next.representedCodePoints);
    assert.equal(
      checkpoint.estimatedTokens,
      Math.ceil(next.representedCodePoints / 4),
    );
    assert.equal(
      checkpoint.residentEstimatedCodePoints,
      next.residentCodePoints,
    );
    checkpoints.push(checkpoint);
    return checkpoint;
  }

  // The header and instruction text are separate skill fragments. The emoji
  // contributes one represented character despite occupying two UTF-16 units.
  deliver(
    {
      kind: "skill",
      name: "field-guide",
      event: "loaded",
      text: "Hdr",
      textMode: "current",
    },
    3,
  );
  deliver(
    {
      kind: "tool",
      serverId: "docs-east",
      name: "lookup",
      event: "loaded",
      text: "xy",
    },
    2,
  );
  deliver(
    {
      kind: "skill",
      name: "field-guide",
      event: "instructions-read",
      part: "intro.md",
      text: "😀x",
      textMode: "additional",
      resident: true,
    },
    5,
    5,
  );
  deliver(
    {
      kind: "tool",
      serverId: "docs-west",
      name: "lookup",
      event: "loaded",
      text: "wxyz",
    },
    4,
  );
  deliver(
    {
      kind: "skill",
      name: "field-guide",
      event: "instructions-read",
      part: "examples.md",
      text: "lmno",
      textMode: "additional",
    },
    9,
  );

  const repeated = deliver(
    {
      kind: "skill",
      name: "field-guide",
      event: "instructions-read",
      part: "intro.md",
      text: "😀x",
      textMode: "additional",
    },
    9,
  );
  assert.equal(repeated.estimatedTokens, 3);

  // A shorter current snapshot partially releases the represented text while
  // retaining the prior resident contribution captured at the measurement.
  deliver(
    {
      kind: "skill",
      name: "field-guide",
      event: "instructions-read",
      text: "Hdr😀",
      textMode: "current",
    },
    4,
  );
  deliver(
    {
      kind: "skill",
      name: "field-guide",
      event: "instructions-read",
      part: "intro.md",
      text: "Q",
      textMode: "additional",
    },
    5,
  );

  assert.deepEqual(
    checkpoints.map(({ estimatedCodePoints, estimatedTokens }) => [
      estimatedCodePoints,
      estimatedTokens,
    ]),
    [
      [3, 1],
      [2, 1],
      [5, 2],
      [4, 1],
      [9, 3],
      [9, 3],
      [4, 1],
      [5, 2],
    ],
  );

  const finalUsage = contextUsage({ events });
  const skill = finalUsage.items.find(
    (item) => item.kind === "skill" && item.name === "field-guide",
  );
  assert.ok(skill);
  assert.equal(skill.tokens, 2);
  assert.equal(skill.residentTokens, 2);
  assert.equal(skill.tokens, Math.ceil(5 / 4));

  // Delivering the same final text in equivalent batches preserves estimates.
  const batched = contextUsage({
    events: [
      {
        kind: "skill",
        name: "field-guide",
        event: "loaded",
        text: "Hdr😀Q",
        textMode: "current",
        resident: true,
      },
      {
        kind: "tool",
        serverId: "docs-east",
        name: "lookup",
        event: "loaded",
        text: "xy",
      },
      {
        kind: "tool",
        serverId: "docs-west",
        name: "lookup",
        event: "loaded",
        text: "wxyz",
      },
    ],
  });
  assert.deepEqual(
    finalUsage.items.map(({ kind, serverId, name, tokens, residentTokens }) => [
      kind,
      serverId,
      name,
      tokens,
      residentTokens,
    ]),
    batched.items.map(({ kind, serverId, name, tokens, residentTokens }) => [
      kind,
      serverId,
      name,
      tokens,
      residentTokens,
    ]),
  );
});
