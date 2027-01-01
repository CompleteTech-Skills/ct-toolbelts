import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import {
  SCRIPT_BUCKET_ORDER,
  classifyScriptBucket,
  reportEstimateScriptCoverage,
} from "../packages/core/src/estimate-script-coverage.ts";

const SOURCE = "synthetic:skill-expansion-fixture";
const SKILL_NAME = "mixed-script-guide";
const SKILL_ID = `skill:${SKILL_NAME}`;

/**
 * Rebuild a single-skill current delivery string from a fixture ledger of
 * actual supplied events, matching contextUsage replacement and de-duplication.
 */
function currentDeliveryFromLedger(events) {
  let delivered = "";
  let represented = new Set();
  let parts = new Map();

  for (const event of events) {
    if (event.text === undefined) continue;
    const text = event.text;

    if (event.textMode === "current") {
      delivered = text;
      represented = new Set(
        [...represented].filter((fragment) => text.includes(fragment)),
      );
      for (const [part, fragments] of parts) {
        const retained = new Set(
          [...fragments].filter((fragment) => text.includes(fragment)),
        );
        if (retained.size === 0) parts.delete(part);
        else parts.set(part, retained);
      }
      represented.add(text);
    } else if (event.part !== undefined) {
      let fragments = parts.get(event.part);
      if (fragments === undefined) {
        fragments = new Set();
        parts.set(event.part, fragments);
      }
      if (!fragments.has(text)) {
        delivered += text;
        fragments.add(text);
        represented.add(text);
      }
    } else if (!represented.has(text)) {
      delivered += text;
      represented.add(text);
    }
  }

  return delivered;
}

test("rebuilds script coverage cleanly as a skill expands from Latin to mixed-script and non-Latin replacements", () => {
  const latinSummary = "a"; // 1 code point -> ceil(1/4) = 1
  const suppHanWithCombining = "\u{20000}e\u0301"; // 3 code points, 4 UTF-16 units -> ceil(3/4) = 1
  const punctuationOnly = "—!?"; // 3 code points -> ceil(3/4) = 1
  const hanOnlyReplacement = "\u{20000}\u{20001}\u0301。"; // 4 code points, 6 UTF-16 units -> ceil(4/4) = 1
  const punctOnlyReplacement = "..., !?;"; // 8 code points -> ceil(8/4) = 2

  const stages = [
    {
      label: "latin summary",
      event: {
        kind: "skill",
        name: SKILL_NAME,
        event: "loaded",
        text: latinSummary,
      },
      expectedEffect: "added",
      expectedText: latinSummary,
      expectedScript: "latin",
      expectedTokens: 1,
      expectedInContext: true,
    },
    {
      label: "supplementary Han and combining mark expansion",
      event: {
        kind: "skill",
        name: SKILL_NAME,
        event: "instructions-read",
        part: "supp-han",
        text: suppHanWithCombining,
      },
      expectedEffect: "added",
      expectedText: `${latinSummary}${suppHanWithCombining}`,
      expectedScript: "mixed",
      // Concatenated: 1 + 3 = 4 code points -> 1 token (not 1 + 1 = 2, and not ceil(5/4) = 2 from UTF-16 units).
      expectedTokens: 1,
      expectedInContext: true,
    },
    {
      label: "punctuation-only material",
      event: {
        kind: "skill",
        name: SKILL_NAME,
        event: "instructions-read",
        part: "punct",
        text: punctuationOnly,
      },
      expectedEffect: "added",
      expectedText: `${latinSummary}${suppHanWithCombining}${punctuationOnly}`,
      expectedScript: "mixed",
      // Concatenated: 1 + 3 + 3 = 7 code points -> 2 tokens (not 1 + 1 + 1 = 3).
      expectedTokens: 2,
      expectedInContext: true,
    },
    {
      label: "repeated part",
      event: {
        kind: "skill",
        name: SKILL_NAME,
        event: "instructions-read",
        part: "supp-han",
        text: suppHanWithCombining,
      },
      expectedEffect: "repeated",
      expectedText: `${latinSummary}${suppHanWithCombining}${punctuationOnly}`,
      expectedScript: "mixed",
      expectedTokens: 2,
      expectedInContext: true,
    },
    {
      label: "replacement removing all Latin text",
      event: {
        kind: "skill",
        name: SKILL_NAME,
        event: "instructions-read",
        textMode: "current",
        text: hanOnlyReplacement,
      },
      expectedEffect: "replaced",
      expectedText: hanOnlyReplacement,
      expectedScript: "han",
      // 4 code points (6 UTF-16 units) -> 1 token.
      expectedTokens: 1,
      expectedInContext: true,
    },
    {
      label: "replacement with punctuation-only text",
      event: {
        kind: "skill",
        name: SKILL_NAME,
        event: "instructions-read",
        textMode: "current",
        text: punctOnlyReplacement,
      },
      expectedEffect: "replaced",
      expectedText: punctOnlyReplacement,
      expectedScript: "other",
      expectedTokens: 2,
      expectedInContext: true,
    },
    {
      label: "empty delivery replacement",
      event: {
        kind: "skill",
        name: SKILL_NAME,
        event: "instructions-read",
        textMode: "current",
        text: "",
      },
      expectedEffect: "replaced",
      expectedText: "",
      expectedScript: "other",
      expectedTokens: 0,
      expectedInContext: false,
    },
  ];

  // Confirm per-chunk rounding exceeds concatenated ceiling for the mixed expansion.
  const separateChunkSum =
    estimateItemSize(latinSummary) +
    estimateItemSize(suppHanWithCombining) +
    estimateItemSize(punctuationOnly);
  const concatenatedEstimate = estimateItemSize(
    `${latinSummary}${suppHanWithCombining}${punctuationOnly}`,
  );
  assert.equal(separateChunkSum, 3);
  assert.equal(concatenatedEstimate, 2);
  assert.equal(classifyScriptBucket(punctuationOnly), "other");
  assert.equal(classifyScriptBucket(hanOnlyReplacement), "han");

  const ledger = [];
  for (const stage of stages) {
    ledger.push(stage.event);

    const usage = contextUsage({ events: ledger, trace: true });
    assert.equal(usage.basis, "estimated");
    assert.equal(usage.items.length, 1);

    const item = usage.items[0];
    assert.equal(item.kind, "skill");
    assert.equal(item.name, SKILL_NAME);
    assert.equal(item.inContext, stage.expectedInContext);

    const lastTrace = usage.eventTrace?.at(-1);
    assert.equal(lastTrace?.contentEffect, stage.expectedEffect, stage.label);

    const delivered = currentDeliveryFromLedger(ledger);
    assert.equal(delivered, stage.expectedText, stage.label);
    assert.equal(
      estimateItemSize(delivered),
      stage.expectedTokens,
      stage.label,
    );
    assert.equal(item.tokens, stage.expectedTokens, stage.label);

    // Rebuild the coverage report from only the current delivery so prior stages cannot linger.
    const report = reportEstimateScriptCoverage([
      {
        id: SKILL_ID,
        context: delivered,
        source: SOURCE,
      },
    ]);

    assert.equal(report.totalCount, 1, stage.label);
    assert.equal(report.measuredCount, 0, stage.label);
    assert.equal(report.missingCount, 1, stage.label);
    assert.equal(report.items.length, 1, stage.label);
    assert.match(report.groupingBasis, /Unicode script/i);
    assert.match(report.evidenceNote, /no real accuracy claim/i);

    const reported = report.items[0];
    assert.equal(reported.id, SKILL_ID, stage.label);
    assert.equal(reported.source, SOURCE, stage.label);
    assert.equal(reported.script, stage.expectedScript, stage.label);
    assert.equal(reported.estimatedTokens, stage.expectedTokens, stage.label);
    assert.equal(reported.status, "unknown", stage.label);
    assert.equal(reported.measuredTokens, null, stage.label);
    assert.equal(reported.signedError, null, stage.label);
    assert.equal(reported.absoluteError, null, stage.label);

    assert.equal(report.sources.length, 1, stage.label);
    const sourceReport = report.sources[0];
    assert.equal(sourceReport.coverageStatus, "absent", stage.label);
    assert.deepEqual(sourceReport.measuredScripts, [], stage.label);
    assert.deepEqual(
      sourceReport.unmeasuredScripts,
      [stage.expectedScript],
      stage.label,
    );
    assert.deepEqual(
      sourceReport.absentScripts,
      SCRIPT_BUCKET_ORDER.filter((script) => script !== stage.expectedScript),
      stage.label,
    );

    const serialized = JSON.stringify(report);
    assert.equal(Object.hasOwn(reported, "context"), false, stage.label);
    assert.equal(serialized.includes("context"), false, stage.label);
    if (delivered.length > 1) {
      assert.equal(serialized.includes(delivered), false, stage.label);
    }
  }
});

test("keeps missing measurements unknown for repeated and empty deliveries", () => {
  const mixedText = "a\u{20000}\u0301!?"; // 4 code points -> 1 token

  const repeatedEvents = [
    { kind: "skill", name: SKILL_NAME, event: "loaded", text: "a" },
    {
      kind: "skill",
      name: SKILL_NAME,
      event: "instructions-read",
      text: "\u{20000}\u0301",
    },
    {
      kind: "skill",
      name: SKILL_NAME,
      event: "instructions-read",
      text: "\u{20000}\u0301",
    },
    {
      kind: "skill",
      name: SKILL_NAME,
      event: "instructions-read",
      text: "!?",
    },
  ];
  const repeatedUsage = contextUsage({ events: repeatedEvents, trace: true });
  const repeatedDelivered = currentDeliveryFromLedger(repeatedEvents);
  assert.equal(repeatedDelivered, mixedText);
  assert.equal(repeatedUsage.items[0].tokens, estimateItemSize(mixedText));
  assert.equal(repeatedUsage.eventTrace?.[2].contentEffect, "repeated");
  assert.equal(repeatedUsage.eventTrace?.[2].tokenDelta, 0);

  const emptyEvents = [
    ...repeatedEvents,
    {
      kind: "skill",
      name: SKILL_NAME,
      event: "instructions-read",
      textMode: "current",
      text: "",
    },
  ];
  const emptyUsage = contextUsage({ events: emptyEvents, trace: true });
  const emptyDelivered = currentDeliveryFromLedger(emptyEvents);
  assert.equal(emptyDelivered, "");
  assert.equal(emptyUsage.items[0].tokens, 0);
  assert.equal(emptyUsage.items[0].inContext, false);
  assert.equal(emptyUsage.eventTrace?.at(-1)?.contentEffect, "replaced");

  // Neither null nor undefined measurements may be treated as measured zero.
  const report = reportEstimateScriptCoverage([
    {
      id: `${SKILL_ID}:mixed`,
      context: repeatedDelivered,
      measuredTokens: undefined,
      source: SOURCE,
    },
    {
      id: `${SKILL_ID}:empty`,
      context: emptyDelivered,
      measuredTokens: null,
      source: SOURCE,
    },
  ]);

  assert.equal(report.totalCount, 2);
  assert.equal(report.measuredCount, 0);
  assert.equal(report.missingCount, 2);

  const byId = new Map(report.items.map((item) => [item.id, item]));
  assert.equal(byId.get(`${SKILL_ID}:mixed`)?.script, "mixed");
  assert.equal(byId.get(`${SKILL_ID}:mixed`)?.status, "unknown");
  assert.equal(byId.get(`${SKILL_ID}:mixed`)?.measuredTokens, null);
  assert.equal(byId.get(`${SKILL_ID}:empty`)?.script, "other");
  assert.equal(byId.get(`${SKILL_ID}:empty`)?.estimatedTokens, 0);
  assert.equal(byId.get(`${SKILL_ID}:empty`)?.status, "unknown");
  assert.equal(byId.get(`${SKILL_ID}:empty`)?.measuredTokens, null);

  const sourceReport = report.sources[0];
  assert.equal(sourceReport.coverageStatus, "absent");
  assert.deepEqual(sourceReport.measuredScripts, []);
  assert.deepEqual(sourceReport.unmeasuredScripts, ["mixed", "other"]);
  assert.deepEqual(sourceReport.absentScripts, ["latin", "han"]);
});
