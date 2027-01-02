import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";

function countDeliveredText(...texts) {
  return Math.ceil([...texts.join("")].length / 4);
}

function tokensFor(usage, kind, name) {
  const item = usage.items.find(
    (entry) => entry.kind === kind && entry.name === name,
  );
  assert.ok(item, `${kind} ${name} should be present`);
  return item.tokens;
}

test("estimates visually equivalent Unicode from the exact delivered strings", () => {
  const composed = "caf\u00e9";
  const decomposed = "cafe\u0301";
  assert.equal(composed.normalize("NFC"), decomposed.normalize("NFC"));
  assert.equal([...composed].length, 4);
  assert.equal([...decomposed].length, 5);

  const usage = contextUsage({
    events: [
      { kind: "skill", name: "composed", event: "loaded", text: composed },
      { kind: "skill", name: "decomposed", event: "loaded", text: decomposed },
    ],
  });

  assert.equal(usage.basis, "estimated");
  assert.equal(
    tokensFor(usage, "skill", "composed"),
    countDeliveredText(composed),
  );
  assert.equal(
    tokensFor(usage, "skill", "decomposed"),
    countDeliveredText(decomposed),
  );
});

test("counts summary, full instructions, and displayed tool definitions at four point boundaries", () => {
  const summary = `S:${"x".repeat(1)}\u00e9`; // 4 code points
  const instructions = `I:${"y".repeat(1)}e\u0301`; // 5 code points
  const displayedDefinition = `T:${"z".repeat(1)}\u00e9`; // 4 code points
  assert.equal([...summary].length, 4);
  assert.equal([...instructions].length, 5);
  assert.equal([...displayedDefinition].length, 4);

  const usage = contextUsage({
    events: [
      { kind: "skill", name: "guide", event: "loaded", text: summary },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: instructions,
      },
      {
        kind: "tool",
        serverId: "synthetic-server",
        name: "lookup",
        event: "definition-shown",
        text: displayedDefinition,
        codeMode: true,
      },
    ],
  });

  assert.equal(
    tokensFor(usage, "skill", "guide"),
    countDeliveredText(summary, instructions),
  );
  assert.equal(
    tokensFor(usage, "tool", "lookup"),
    countDeliveredText(displayedDefinition),
  );
});

test("tracks additive file observations, current replacements, and unloads step by step", () => {
  const fileComposed = "abcd\u00e9"; // 5 code points
  const fileDecomposed = "abcde\u0301"; // 6 code points
  const extra = "uv\u00e9"; // 3 code points
  const replacement = "replacement e\u0301";
  assert.equal(fileComposed.normalize("NFC"), fileDecomposed.normalize("NFC"));

  const events = [];
  const observe = () => contextUsage({ events });

  events.push({ kind: "skill", name: "files", event: "loaded" });
  events.push({
    kind: "skill",
    name: "files",
    event: "instructions-read",
    part: "one.md",
    text: fileComposed,
  });
  assert.equal(
    tokensFor(observe(), "skill", "files"),
    countDeliveredText(fileComposed),
  );

  events.push({
    kind: "skill",
    name: "files",
    event: "instructions-read",
    part: "two.md",
    text: fileDecomposed,
  });
  assert.equal(
    tokensFor(observe(), "skill", "files"),
    countDeliveredText(fileComposed, fileDecomposed),
  );

  events.push({
    kind: "skill",
    name: "files",
    event: "instructions-read",
    part: "one.md",
    text: fileComposed,
  });
  assert.equal(
    tokensFor(observe(), "skill", "files"),
    countDeliveredText(fileComposed, fileDecomposed),
  );

  events.push({
    kind: "skill",
    name: "files",
    event: "instructions-read",
    text: extra,
  });
  assert.equal(
    tokensFor(observe(), "skill", "files"),
    countDeliveredText(fileComposed, fileDecomposed, extra),
  );

  events.push({
    kind: "skill",
    name: "files",
    event: "instructions-read",
    text: replacement,
    textMode: "current",
  });
  assert.equal(
    tokensFor(observe(), "skill", "files"),
    countDeliveredText(replacement),
  );

  events.push({ kind: "skill", name: "files", event: "unloaded" });
  const unloaded = observe();
  assert.equal(
    tokensFor(unloaded, "skill", "files"),
    countDeliveredText(replacement),
  );
  assert.equal(
    unloaded.items.find((item) => item.name === "files").loaded,
    false,
  );
});

test("uses an exact supplied usage report and labels event fallback as estimated", () => {
  const report = [
    {
      kind: "skill",
      name: "reported",
      tokens: 137,
      loaded: true,
      resident: true,
    },
  ];
  const events = [
    {
      kind: "skill",
      name: "fallback",
      event: "loaded",
      text: "synthetic e\u0301",
    },
  ];
  assert.deepEqual(contextUsage({ reported: report, events }), {
    basis: "reported",
    items: report.map((item) => ({
      ...item,
      charactersUntilNextToken: null,
      trailingCharactersToRemoveForOneToken: null,
    })),
  });

  const fallback = contextUsage({ events });
  assert.equal(fallback.basis, "estimated");
  assert.equal(
    tokensFor(fallback, "skill", "fallback"),
    countDeliveredText("synthetic e\u0301"),
  );
});
