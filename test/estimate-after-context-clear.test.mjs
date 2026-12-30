import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";

function expectedEstimatedTokens(text) {
  return Math.ceil(Array.from(text).length / 4);
}

test("estimates skill loss on empty current unload, second load, and cleared fragment reuse across every prefix", () => {
  // Synthetic observations containing astral-plane Unicode (🧭) so code points differ from UTF-16 length.
  const summary = "🧭sum1"; // 5 Unicode code points -> ceil(5/4) = 2
  const instructions = "Ωinst!"; // 6 Unicode code points -> ceil(6/4) = 2; combined 11 -> 3
  const secondLoad = "café!"; // 5 Unicode code points -> ceil(5/4) = 2

  const events = [
    {
      kind: "skill",
      name: "field-guide",
      event: "loaded",
      text: summary,
      textMode: "additional",
      part: "summary",
      resident: true,
    },
    {
      kind: "skill",
      name: "field-guide",
      event: "instructions-read",
      text: instructions,
      textMode: "additional",
      part: "instructions",
    },
    {
      kind: "skill",
      name: "field-guide",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "field-guide",
      event: "loaded",
      text: secondLoad,
      textMode: "additional",
      part: "summary",
    },
    {
      kind: "skill",
      name: "field-guide",
      event: "instructions-read",
      text: summary,
      textMode: "additional",
      part: "summary",
    },
    {
      kind: "skill",
      name: "field-guide",
      event: "instructions-read",
      text: instructions,
      textMode: "additional",
      part: "instructions",
    },
  ];

  const expected = [
    {
      tokens: expectedEstimatedTokens(summary),
      resident: true,
      residentTokens: expectedEstimatedTokens(summary),
      loaded: true,
      inContext: true,
    },
    {
      tokens: expectedEstimatedTokens(summary + instructions),
      resident: true,
      residentTokens: expectedEstimatedTokens(summary),
      loaded: true,
      inContext: true,
    },
    {
      tokens: 0,
      resident: true,
      residentTokens: expectedEstimatedTokens(summary),
      loaded: false,
      inContext: false,
    },
    {
      tokens: expectedEstimatedTokens(secondLoad),
      resident: true,
      residentTokens: expectedEstimatedTokens(summary),
      loaded: true,
      inContext: true,
    },
    {
      tokens: expectedEstimatedTokens(secondLoad + summary),
      resident: true,
      residentTokens: expectedEstimatedTokens(summary),
      loaded: true,
      inContext: true,
    },
    {
      tokens: expectedEstimatedTokens(secondLoad + summary + instructions),
      resident: true,
      residentTokens: expectedEstimatedTokens(summary),
      loaded: true,
      inContext: true,
    },
  ];

  assert.equal(Array.from(summary).length, 5);
  assert.notEqual(summary.length, Array.from(summary).length);
  assert.equal(expected.length, events.length);

  for (let i = 0; i < events.length; i += 1) {
    const usage = contextUsage({ events: events.slice(0, i + 1) });
    assert.equal(usage.basis, "estimated", `prefix ${i + 1} basis`);
    assert.equal(usage.items.length, 1, `prefix ${i + 1} item count`);

    const item = usage.items[0];
    assert.equal(item.kind, "skill", `prefix ${i + 1} kind`);
    assert.equal(item.name, "field-guide", `prefix ${i + 1} name`);
    assert.equal(item.tokens, expected[i].tokens, `prefix ${i + 1} tokens`);
    assert.equal(
      item.resident,
      expected[i].resident,
      `prefix ${i + 1} resident`,
    );
    assert.equal(
      item.residentTokens,
      expected[i].residentTokens,
      `prefix ${i + 1} residentTokens`,
    );
    assert.equal(item.loaded, expected[i].loaded, `prefix ${i + 1} loaded`);
    assert.equal(
      item.inContext,
      expected[i].inContext,
      `prefix ${i + 1} inContext`,
    );

    const serialized = JSON.stringify(usage);
    assert.equal(serialized.includes(summary), false);
    assert.equal(serialized.includes(instructions), false);
    assert.equal(serialized.includes(secondLoad), false);
  }
});

test("isolates cleared on-demand tool definitions from an identically named tool on another server", () => {
  const alphaDef1 = "🧭def1"; // 5 Unicode code points -> 2
  const betaDef1 = "Ωbeta!"; // 6 Unicode code points -> 2
  const alphaDef2 = "🧪new"; // 4 Unicode code points -> 1
  const alphaExtra = "α+β"; // 3 Unicode code points -> 1

  const events = [
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      text: alphaDef1,
      textMode: "additional",
      part: "definition",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "definition-shown",
      text: betaDef1,
      textMode: "additional",
      part: "definition",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      text: alphaDef2,
      textMode: "additional",
      part: "definition",
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      text: alphaDef1,
      textMode: "additional",
      part: "definition",
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      text: alphaExtra,
      textMode: "additional",
    },
  ];

  const alphaSnap = expectedEstimatedTokens(alphaDef1);
  const betaSnap = expectedEstimatedTokens(betaDef1);

  const expected = [
    [
      {
        serverId: "alpha",
        tokens: 0,
        loaded: true,
        inContext: true,
        definitionInContext: false,
        resident: false,
        residentTokens: undefined,
      },
    ],
    [
      {
        serverId: "alpha",
        tokens: 0,
        loaded: true,
        inContext: true,
        definitionInContext: false,
        resident: false,
        residentTokens: undefined,
      },
      {
        serverId: "beta",
        tokens: 0,
        loaded: true,
        inContext: true,
        definitionInContext: false,
        resident: false,
        residentTokens: undefined,
      },
    ],
    [
      {
        serverId: "alpha",
        tokens: alphaSnap,
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentTokens: alphaSnap,
      },
      {
        serverId: "beta",
        tokens: 0,
        loaded: true,
        inContext: true,
        definitionInContext: false,
        resident: false,
        residentTokens: undefined,
      },
    ],
    [
      {
        serverId: "alpha",
        tokens: alphaSnap,
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentTokens: alphaSnap,
      },
      {
        serverId: "beta",
        tokens: betaSnap,
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentTokens: betaSnap,
      },
    ],
    [
      {
        serverId: "alpha",
        tokens: 0,
        loaded: false,
        inContext: false,
        definitionInContext: false,
        resident: true,
        residentTokens: alphaSnap,
      },
      {
        serverId: "beta",
        tokens: betaSnap,
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentTokens: betaSnap,
      },
    ],
    [
      {
        serverId: "alpha",
        tokens: expectedEstimatedTokens(alphaDef2),
        loaded: false,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentTokens: alphaSnap,
      },
      {
        serverId: "beta",
        tokens: betaSnap,
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentTokens: betaSnap,
      },
    ],
    [
      {
        serverId: "alpha",
        tokens: expectedEstimatedTokens(alphaDef2 + alphaDef1),
        loaded: false,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentTokens: alphaSnap,
      },
      {
        serverId: "beta",
        tokens: betaSnap,
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentTokens: betaSnap,
      },
    ],
    [
      {
        serverId: "alpha",
        tokens: expectedEstimatedTokens(alphaDef2 + alphaDef1 + alphaExtra),
        loaded: false,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentTokens: alphaSnap,
      },
      {
        serverId: "beta",
        tokens: betaSnap,
        loaded: true,
        inContext: true,
        definitionInContext: true,
        resident: true,
        residentTokens: betaSnap,
      },
    ],
  ];

  assert.notEqual(alphaDef1.length, Array.from(alphaDef1).length);
  assert.notEqual(alphaDef2.length, Array.from(alphaDef2).length);
  assert.equal(expected.length, events.length);

  for (let i = 0; i < events.length; i += 1) {
    const usage = contextUsage({ events: events.slice(0, i + 1) });
    assert.equal(usage.basis, "estimated", `prefix ${i + 1} basis`);
    assert.equal(
      usage.items.length,
      expected[i].length,
      `prefix ${i + 1} item count`,
    );

    let perItemSum = 0;
    for (let j = 0; j < expected[i].length; j += 1) {
      const actual = usage.items[j];
      const want = expected[i][j];
      assert.equal(actual.kind, "tool", `prefix ${i + 1} item ${j} kind`);
      assert.equal(actual.name, "lookup", `prefix ${i + 1} item ${j} name`);
      assert.equal(
        actual.serverId,
        want.serverId,
        `prefix ${i + 1} item ${j} serverId`,
      );
      assert.equal(
        actual.tokens,
        want.tokens,
        `prefix ${i + 1} item ${j} tokens`,
      );
      assert.equal(
        actual.loaded,
        want.loaded,
        `prefix ${i + 1} item ${j} loaded`,
      );
      assert.equal(
        actual.inContext,
        want.inContext,
        `prefix ${i + 1} item ${j} inContext`,
      );
      assert.equal(
        actual.definitionInContext,
        want.definitionInContext,
        `prefix ${i + 1} item ${j} definitionInContext`,
      );
      assert.equal(
        actual.resident,
        want.resident,
        `prefix ${i + 1} item ${j} resident`,
      );
      assert.equal(
        actual.residentTokens,
        want.residentTokens,
        `prefix ${i + 1} item ${j} residentTokens`,
      );
      perItemSum += actual.tokens;
    }

    const expectedSum = expected[i].reduce((sum, item) => sum + item.tokens, 0);
    assert.equal(perItemSum, expectedSum, `prefix ${i + 1} per-item sum`);

    const serialized = JSON.stringify(usage);
    assert.equal(serialized.includes(alphaDef1), false);
    assert.equal(serialized.includes(betaDef1), false);
    assert.equal(serialized.includes(alphaDef2), false);
    assert.equal(serialized.includes(alphaExtra), false);
  }
});
