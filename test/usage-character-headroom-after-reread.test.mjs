import assert from "node:assert/strict";
import test from "node:test";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";

function key(event) {
  return JSON.stringify([
    event.kind,
    event.kind === "tool" ? event.serverId : "",
    event.name,
  ]);
}

// This oracle tracks accepted text directly; it does not use the estimator's
// token or headroom fields to calculate expected checkpoints.
function independentlyAcceptedText(events) {
  const items = new Map();
  const checkpoints = [];
  for (const event of events) {
    const id = key(event);
    let item = items.get(id);
    if (item === undefined) {
      item = { text: "", represented: new Set(), parts: new Map() };
      items.set(id, item);
    }

    if (event.text !== undefined) {
      if (event.textMode === "current") {
        item.text = event.text;
        item.represented = new Set(
          [...item.represented].filter((part) => event.text.includes(part)),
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
    checkpoints.push({ id, codePoints: [...item.text].length });
  }
  return checkpoints;
}

function assertTraceMatchesAcceptedText(events) {
  const result = accountUsageText(events);
  const accepted = independentlyAcceptedText(events);
  assert.equal(result.basis, "estimated");
  assert.equal(result.checkpoints.length, accepted.length);
  for (const [index, checkpoint] of result.checkpoints.entries()) {
    const { codePoints } = accepted[index];
    const estimatedTokens = Math.ceil(codePoints / 4);
    assert.equal(checkpoint.estimatedCodePoints, codePoints, `event ${index}`);
    assert.equal(checkpoint.estimatedTokens, estimatedTokens, `event ${index}`);
    assert.equal(
      checkpoint.estimatedCharactersUntilNextToken,
      4 * estimatedTokens - codePoints + 1,
      `event ${index} estimated distance`,
    );
  }
  return result.checkpoints;
}

test("estimated character headroom after a repeated read predicts fresh text growth", () => {
  for (let remainder = 0; remainder < 4; remainder += 1) {
    const base = "s".repeat(8 + remainder);
    const prefix = [
      {
        kind: "skill",
        name: `skill-${remainder}`,
        event: "loaded",
        text: base,
        part: "instructions",
        resident: true,
      },
      {
        kind: "tool",
        serverId: "server",
        name: "lookup",
        event: "definition-shown",
        text: "tool-definition",
      },
      {
        kind: "skill",
        name: `skill-${remainder}`,
        event: "instructions-read",
        text: base,
        part: "instructions",
      },
    ];
    const prefixTrace = assertTraceMatchesAcceptedText(prefix);
    const measured = prefixTrace.at(-1);
    const skillEarlier = prefixTrace[0];
    const expectedDistance = remainder === 0 ? 1 : 5 - remainder;
    assert.equal(measured.estimatedCharactersUntilNextToken, expectedDistance);
    assert.equal(measured.estimatedCodePoints, 8 + remainder);
    assert.equal(measured.residentEstimatedCodePoints, 8 + remainder);
    assert.equal(
      prefixTrace[2].estimatedCodePoints,
      skillEarlier.estimatedCodePoints,
    );

    for (const appendedLength of [
      expectedDistance - 1,
      expectedDistance,
      expectedDistance + 1,
    ]) {
      const events = [
        ...prefix,
        {
          kind: "tool",
          serverId: "server",
          name: "lookup",
          event: "called",
          text: `call-${remainder}-${appendedLength}`,
        },
        {
          kind: "skill",
          name: `skill-${remainder}`,
          event: "instructions-read",
          text: "x".repeat(appendedLength),
          part: `fresh-${remainder}-${appendedLength}`,
        },
      ];
      const trace = assertTraceMatchesAcceptedText(events);
      const before = trace[prefix.length - 1];
      const after = trace.at(-1);
      const beforeTokens = Math.ceil(before.estimatedCodePoints / 4);
      const expectedAfterCodePoints =
        before.estimatedCodePoints + appendedLength;
      assert.equal(after.estimatedCodePoints, expectedAfterCodePoints);
      assert.equal(
        after.estimatedTokens - beforeTokens,
        Math.ceil(expectedAfterCodePoints / 4) - beforeTokens,
      );
      assert.equal(
        after.estimatedTokens - beforeTokens,
        appendedLength === expectedDistance - 1 ? 0 : 1,
      );
      assert.equal(
        after.residentEstimatedCodePoints,
        before.residentEstimatedCodePoints,
      );
      assert.equal(before.estimatedCharactersUntilNextToken, expectedDistance);
    }
  }
});

test("replacement can preserve estimated tokens while changing estimated character headroom", () => {
  const events = [
    {
      kind: "skill",
      name: "replace",
      event: "loaded",
      text: "abcde",
      textMode: "current",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "server",
      name: "lookup",
      event: "definition-shown",
      text: "definition",
    },
    {
      kind: "skill",
      name: "replace",
      event: "instructions-read",
      text: "abcdefgh",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "replace",
      event: "instructions-read",
      text: "abcdefgh",
      textMode: "current",
    },
  ];
  const trace = assertTraceMatchesAcceptedText(events);
  assert.equal(trace[0].estimatedTokens, 2);
  assert.equal(trace[2].estimatedTokens, 2);
  assert.equal(trace[0].estimatedCharactersUntilNextToken, 4);
  assert.equal(trace[2].estimatedCharactersUntilNextToken, 1);
  assert.equal(trace[0].residentEstimatedCodePoints, 5);
  assert.equal(trace[2].residentEstimatedCodePoints, 5);
  assert.equal(trace[3].estimatedCodePoints, trace[2].estimatedCodePoints);
  assert.equal(
    trace[3].estimatedCharactersUntilNextToken,
    trace[2].estimatedCharactersUntilNextToken,
  );
});
