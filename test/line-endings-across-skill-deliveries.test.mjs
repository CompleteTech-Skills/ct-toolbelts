import assert from "node:assert/strict";
import test from "node:test";
import { estimateLineEndingEffects } from "../packages/core/src/estimate-line-ending-effects.ts";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";

function countCodePoints(text) {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

function roundUpPerFour(codePoints) {
  return Math.ceil(codePoints / 4);
}

function toCrlf(lfText) {
  assert.equal(lfText.includes("\r"), false, "fixture source must use LF only");
  return lfText.replaceAll("\n", "\r\n");
}

function itemByName(usage, kind, name) {
  const item = usage.items.find(
    (entry) => entry.kind === kind && entry.name === name,
  );
  assert.ok(item, `expected ${kind} ${name} in usage result`);
  return item;
}

test("matches paired LF and CRLF snapshots across all four summary rounding residues with supplementary Unicode", () => {
  const instructionsLf = "Step 1: inspect 🧭\nStep 2: record 🧪\n";
  const instructionsCrlf = toCrlf(instructionsLf);
  const referenceLf = "Ref: 😀\nNotes\n";
  const referenceCrlf = toCrlf(referenceLf);

  for (let residue = 0; residue < 4; residue += 1) {
    const baseSummary = "🧭\n"; // 2 code points (1 supplementary + 1 LF)
    const padLength = (residue - (countCodePoints(baseSummary) % 4) + 4) % 4;
    const summaryLf = `${"a".repeat(padLength)}${baseSummary}`;
    const summaryCrlf = toCrlf(summaryLf);
    assert.equal(countCodePoints(summaryLf) % 4, residue);
    assert.ok(summaryLf.length > countCodePoints(summaryLf));

    const paired = estimateLineEndingEffects([
      {
        id: `summary-r${residue}`,
        lfText: summaryLf,
        crlfText: summaryCrlf,
      },
      {
        id: `summary-plus-instructions-r${residue}`,
        lfText: summaryLf + instructionsLf,
        crlfText: summaryCrlf + instructionsCrlf,
      },
      {
        id: `complete-r${residue}`,
        lfText: summaryLf + instructionsLf + referenceLf,
        crlfText: summaryCrlf + instructionsCrlf + referenceCrlf,
      },
    ]);

    assert.equal(JSON.stringify(paired).includes("Step 1"), false);
    for (const entry of paired.items) {
      assert.equal(entry.estimateBasis, "synthetic");
    }

    const [summaryPair, expandedPair, completePair] = paired.items;
    assert.equal(summaryPair.lfCodePoints, countCodePoints(summaryLf));
    assert.equal(summaryPair.crlfCodePoints, countCodePoints(summaryCrlf));
    assert.equal(
      summaryPair.lfEstimatedTokens,
      roundUpPerFour(countCodePoints(summaryLf)),
    );
    assert.equal(
      summaryPair.crlfEstimatedTokens,
      roundUpPerFour(countCodePoints(summaryCrlf)),
    );

    const expectedTotalLfTokens =
      summaryPair.lfEstimatedTokens +
      expandedPair.lfEstimatedTokens +
      completePair.lfEstimatedTokens;
    const expectedTotalCrlfTokens =
      summaryPair.crlfEstimatedTokens +
      expandedPair.crlfEstimatedTokens +
      completePair.crlfEstimatedTokens;
    assert.equal(paired.totals.lfEstimatedTokens, expectedTotalLfTokens);
    assert.equal(paired.totals.crlfEstimatedTokens, expectedTotalCrlfTokens);

    // Pure LF snapshot replay through contextUsage matches estimateLineEndingEffects.
    const lfUsage = contextUsage({
      events: [
        {
          kind: "skill",
          name: `skill-r${residue}`,
          event: "loaded",
          text: summaryLf,
          textMode: "additional",
          part: "summary",
        },
        {
          kind: "skill",
          name: `skill-r${residue}`,
          event: "instructions-read",
          text: instructionsLf,
          textMode: "additional",
          part: "SKILL.md",
        },
        {
          kind: "skill",
          name: `skill-r${residue}`,
          event: "instructions-read",
          text: referenceLf,
          textMode: "additional",
          part: "references/notes.md",
        },
      ],
    });
    assert.equal(lfUsage.basis, "estimated");
    assert.equal(
      itemByName(lfUsage, "skill", `skill-r${residue}`).tokens,
      completePair.lfEstimatedTokens,
    );

    // Pure CRLF snapshot replay through contextUsage matches estimateLineEndingEffects.
    const crlfUsage = contextUsage({
      events: [
        {
          kind: "skill",
          name: `skill-r${residue}`,
          event: "loaded",
          text: summaryCrlf,
          textMode: "additional",
          part: "summary",
        },
        {
          kind: "skill",
          name: `skill-r${residue}`,
          event: "instructions-read",
          text: instructionsCrlf,
          textMode: "additional",
          part: "SKILL.md",
        },
        {
          kind: "skill",
          name: `skill-r${residue}`,
          event: "instructions-read",
          text: referenceCrlf,
          textMode: "additional",
          part: "references/notes.md",
        },
      ],
    });
    assert.equal(crlfUsage.basis, "estimated");
    assert.equal(
      itemByName(crlfUsage, "skill", `skill-r${residue}`).tokens,
      completePair.crlfEstimatedTokens,
    );

    // Mixed delivery: LF summary, CRLF SKILL.md, LF reference.
    const mixedEvents = [
      {
        kind: "skill",
        name: `skill-r${residue}`,
        event: "loaded",
        text: summaryLf,
        textMode: "additional",
        part: "summary",
      },
      {
        kind: "skill",
        name: `skill-r${residue}`,
        event: "instructions-read",
        text: instructionsCrlf,
        textMode: "additional",
        part: "SKILL.md",
      },
      {
        kind: "skill",
        name: `skill-r${residue}`,
        event: "instructions-read",
        text: referenceLf,
        textMode: "additional",
        part: "references/notes.md",
      },
    ];
    const mixedUsage = contextUsage({ events: mixedEvents, trace: true });
    assert.equal(mixedUsage.basis, "estimated");
    const deliveredMixedPoints =
      countCodePoints(summaryLf) +
      countCodePoints(instructionsCrlf) +
      countCodePoints(referenceLf);
    assert.equal(
      itemByName(mixedUsage, "skill", `skill-r${residue}`).tokens,
      roundUpPerFour(deliveredMixedPoints),
    );
    assert.deepEqual(
      mixedUsage.eventTrace.map((step) => step.contentEffect),
      ["added", "added", "added"],
    );
    assert.equal(
      mixedUsage.eventTrace[0].afterTokens,
      summaryPair.lfEstimatedTokens,
    );
    assert.equal(
      mixedUsage.eventTrace[1].afterTokens,
      roundUpPerFour(
        countCodePoints(summaryLf) + countCodePoints(instructionsCrlf),
      ),
    );
  }
});

test("counts a reread of one part in the opposite line-ending convention and resets on complete replacement", () => {
  const summaryLf = "🧭 summary\n";
  const partOneLf = "part-1 😀\nline-b\n";
  const partOneCrlf = toCrlf(partOneLf);
  const partTwoLf = "part-2 🧪\nend\n";
  const partTwoCrlf = toCrlf(partTwoLf);
  const replacementLf = "clean 🚀\nstate\n";
  const replacementCrlf = toCrlf(replacementLf);

  const paired = estimateLineEndingEffects([
    { id: "summary", lfText: summaryLf, crlfText: toCrlf(summaryLf) },
    { id: "part-1", lfText: partOneLf, crlfText: partOneCrlf },
    { id: "part-2", lfText: partTwoLf, crlfText: partTwoCrlf },
    { id: "replacement", lfText: replacementLf, crlfText: replacementCrlf },
  ]);
  const replacementPair = paired.items.find(
    (entry) => entry.id === "replacement",
  );
  assert.ok(replacementPair);

  const events = [
    {
      kind: "skill",
      name: "field-notes",
      event: "loaded",
      text: summaryLf,
      textMode: "additional",
      part: "summary",
    },
    {
      kind: "skill",
      name: "field-notes",
      event: "instructions-read",
      text: partOneCrlf,
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "field-notes",
      event: "instructions-read",
      text: partTwoLf,
      textMode: "additional",
      part: "references/guide.md",
    },
  ];
  const beforeRepeat = contextUsage({ events, trace: true });
  const expectedBeforeRepeatPoints =
    countCodePoints(summaryLf) +
    countCodePoints(partOneCrlf) +
    countCodePoints(partTwoLf);
  assert.equal(
    itemByName(beforeRepeat, "skill", "field-notes").tokens,
    roundUpPerFour(expectedBeforeRepeatPoints),
  );

  // Exact same text for the same part is deduplicated.
  events.push({
    kind: "skill",
    name: "field-notes",
    event: "instructions-read",
    text: partTwoLf,
    textMode: "additional",
    part: "references/guide.md",
  });
  const afterSameRepeat = contextUsage({ events, trace: true });
  assert.equal(afterSameRepeat.eventTrace.at(-1).contentEffect, "repeated");
  assert.equal(
    itemByName(afterSameRepeat, "skill", "field-notes").tokens,
    roundUpPerFour(expectedBeforeRepeatPoints),
  );

  // Rereading the same part in the opposite line-ending convention delivers distinct text.
  events.push({
    kind: "skill",
    name: "field-notes",
    event: "instructions-read",
    text: partTwoCrlf,
    textMode: "additional",
    part: "references/guide.md",
  });
  const afterOppositeReread = contextUsage({ events, trace: true });
  const expectedAfterOppositePoints =
    expectedBeforeRepeatPoints + countCodePoints(partTwoCrlf);
  assert.equal(afterOppositeReread.eventTrace.at(-1).contentEffect, "added");
  assert.equal(
    itemByName(afterOppositeReread, "skill", "field-notes").tokens,
    roundUpPerFour(expectedAfterOppositePoints),
  );

  // Complete replacement in LF replaces all prior accumulated text.
  events.push({
    kind: "skill",
    name: "field-notes",
    event: "instructions-read",
    text: replacementLf,
    textMode: "current",
  });
  const afterLfReplacement = contextUsage({ events, trace: true });
  assert.equal(afterLfReplacement.eventTrace.at(-1).contentEffect, "replaced");
  assert.equal(
    itemByName(afterLfReplacement, "skill", "field-notes").tokens,
    replacementPair.lfEstimatedTokens,
  );
  assert.equal(
    itemByName(afterLfReplacement, "skill", "field-notes").tokens,
    roundUpPerFour(countCodePoints(replacementLf)),
  );

  // Complete replacement in CRLF uses the CRLF delivered text.
  events.push({
    kind: "skill",
    name: "field-notes",
    event: "instructions-read",
    text: replacementCrlf,
    textMode: "current",
  });
  const afterCrlfReplacement = contextUsage({ events, trace: true });
  assert.equal(
    afterCrlfReplacement.eventTrace.at(-1).contentEffect,
    "replaced",
  );
  assert.equal(
    itemByName(afterCrlfReplacement, "skill", "field-notes").tokens,
    replacementPair.crlfEstimatedTokens,
  );

  // Unloading without clearing text retains the current estimated context.
  events.push({ kind: "skill", name: "field-notes", event: "unloaded" });
  const afterUnload = contextUsage({ events });
  const unloadedItem = itemByName(afterUnload, "skill", "field-notes");
  assert.equal(unloadedItem.loaded, false);
  assert.equal(unloadedItem.inContext, true);
  assert.equal(unloadedItem.tokens, replacementPair.crlfEstimatedTokens);
});

test("rounds once per item before summing totals and keeps synthetic estimates separate from reported counts", () => {
  // Each LF item has 5 code points (residue 1) and CRLF adds 1 code point (residue 2):
  // per-item LF tokens = 2 + 2 + 2 = 6, whereas ceil(15 / 4) = 4.
  const firstLf = "a😀\nbc"; // 5 code points, 1 LF
  const secondLf = "d🧭\nef"; // 5 code points, 1 LF
  const thirdLf = "g🧪\nhi"; // 5 code points, 1 LF
  assert.equal(countCodePoints(firstLf), 5);
  assert.equal(countCodePoints(secondLf), 5);
  assert.equal(countCodePoints(thirdLf), 5);

  const pairs = [
    { id: "skill-a", lfText: firstLf, crlfText: toCrlf(firstLf) },
    { id: "skill-b", lfText: secondLf, crlfText: toCrlf(secondLf) },
    { id: "tool-c", lfText: thirdLf, crlfText: toCrlf(thirdLf) },
  ];
  const paired = estimateLineEndingEffects(pairs);

  // 5 LF code points -> ceil(5/4) = 2 each (sum = 6; ceil(15/4) = 4)
  // 6 CRLF code points -> ceil(6/4) = 2 each (sum = 6; ceil(18/4) = 5)
  assert.equal(paired.totals.lfCodePoints, 15);
  assert.equal(paired.totals.crlfCodePoints, 18);
  assert.equal(paired.totals.lfEstimatedTokens, 6);
  assert.notEqual(
    paired.totals.lfEstimatedTokens,
    roundUpPerFour(paired.totals.lfCodePoints),
  );
  assert.equal(paired.totals.crlfEstimatedTokens, 6);
  assert.notEqual(
    paired.totals.crlfEstimatedTokens,
    roundUpPerFour(paired.totals.crlfCodePoints),
  );
  for (const entry of paired.items) {
    assert.equal(entry.estimateBasis, "synthetic");
  }

  const events = [
    {
      kind: "skill",
      name: "skill-a",
      event: "loaded",
      text: firstLf,
    },
    {
      kind: "skill",
      name: "skill-b",
      event: "loaded",
      text: toCrlf(secondLf),
    },
    {
      kind: "tool",
      serverId: "synthetic-tools",
      name: "tool-c",
      event: "definition-shown",
      text: thirdLf,
      codeMode: true,
    },
  ];
  const estimated = contextUsage({ events });
  assert.equal(estimated.basis, "estimated");

  const expectedItems = [
    ["skill", "skill-a", roundUpPerFour(countCodePoints(firstLf))],
    ["skill", "skill-b", roundUpPerFour(countCodePoints(toCrlf(secondLf)))],
    ["tool", "tool-c", roundUpPerFour(countCodePoints(thirdLf))],
  ];
  let summedTokens = 0;
  for (const [kind, name, expectedTokens] of expectedItems) {
    const actualTokens = itemByName(estimated, kind, name).tokens;
    assert.equal(actualTokens, expectedTokens);
    summedTokens += actualTokens;
  }
  assert.equal(summedTokens, 6);
  assert.notEqual(
    summedTokens,
    roundUpPerFour(
      countCodePoints(firstLf) +
        countCodePoints(toCrlf(secondLf)) +
        countCodePoints(thirdLf),
    ),
  );

  // Reported counts stay separate from synthetic estimates and are returned verbatim.
  const reported = [
    {
      kind: "skill",
      name: "skill-a",
      tokens: 19,
      loaded: true,
      resident: true,
    },
  ];
  const reportedUsage = contextUsage({ reported, events });
  assert.equal(reportedUsage.basis, "reported");
  assert.deepEqual(reportedUsage.items, reported);
});
