import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import { compareWarningConfirmationBasis } from "../packages/picker/src/warning-confirmation-basis-comparison.ts";

function basis({
  tokens,
  capacity,
  multiplier = 5,
  estimate = false,
  personPresent = true,
  usageBasis,
  contextBasis,
}) {
  return {
    score: calculateLoadScore({
      items: [{ kind: "tool", tokens, loaded: true }],
      ...(capacity === undefined ? {} : { totalContext: capacity }),
      multiplier,
    }),
    options: {
      estimate,
      personPresent,
      ...(usageBasis === undefined ? {} : { usageBasis }),
      ...(contextBasis === undefined ? {} : { contextBasis }),
    },
  };
}

function sectionHtml(html, label) {
  const match = html.match(
    new RegExp(
      `<section aria-label="${label} load basis">([\\s\\S]*?)</section>`,
    ),
  );
  assert.ok(match, `Expected ${label} section in rendered HTML`);
  return match[1];
}

function fieldValue(section, name) {
  const match = section.match(new RegExp(`<dt>${name}</dt><dd>([^<]*)</dd>`));
  assert.ok(match, `Expected ${name} field in section`);
  return match[1];
}

test("distinguishes token totals that round alike across the strong-warning threshold", () => {
  // With 1 item and multiplier 5: score = (1 + 500 * tokens / capacity) / 2
  // 2978 / 10000 -> 74.95 -> rounds half up to 75 (strong-warning)
  // 2977.999 / 10000 -> 74.949975 -> 74.9 (slow-down)
  const beforeWaiting = basis({
    tokens: 2977.999,
    capacity: 10_000,
    personPresent: false,
  });
  const afterWaiting = basis({
    tokens: 2978,
    capacity: 10_000,
    personPresent: false,
  });

  const waiting = compareWarningConfirmationBasis({
    before: beforeWaiting,
    after: afterWaiting,
  });
  const waitingHtml = renderUpdate(waiting.view).main;
  const beforeSection = sectionHtml(waitingHtml, "Before");
  const afterSection = sectionHtml(waitingHtml, "After");

  assert.equal(waiting.rows[0].warning.score, "74.9");
  assert.equal(waiting.rows[0].warning.level, "slow-down");
  assert.equal(waiting.rows[0].warning.confirm, "none");
  assert.equal(waiting.rows[1].warning.score, "75");
  assert.equal(waiting.rows[1].warning.level, "strong-warning");
  assert.equal(waiting.rows[1].warning.confirm, "waiting");

  const beforeTokens = fieldValue(beforeSection, "Occupied tokens");
  const afterTokens = fieldValue(afterSection, "Occupied tokens");
  assert.equal(beforeTokens, "2,977.999");
  assert.equal(afterTokens, "2,978");
  assert.notEqual(beforeTokens, afterTokens);

  assert.equal(fieldValue(beforeSection, "Measured capacity"), "10,000");
  assert.equal(fieldValue(afterSection, "Measured capacity"), "10,000");

  assert.match(
    beforeSection,
    /Hey bro, slow down\. This may not perform as well as you think\./,
  );
  assert.match(
    afterSection,
    /Hey bro, slow down\. This may not perform as well as you think\./,
  );
  assert.equal(
    fieldValue(beforeSection, "Confirmation"),
    "No confirmation required",
  );
  assert.equal(
    fieldValue(afterSection, "Confirmation"),
    "Waiting for a person; load paused",
  );

  assert.match(
    waiting.view.announcement ?? "",
    /Before: Slow down, score 74\.9; 1 items, 2,977\.999 occupied tokens, 10,000 capacity; No confirmation required\./,
  );
  assert.match(
    waiting.view.announcement ?? "",
    /After: Strong warning, score 75; 1 items, 2,978 occupied tokens, 10,000 capacity; Waiting for a person; load paused\./,
  );

  const click = compareWarningConfirmationBasis({
    before: basis({ tokens: 2977.999, capacity: 10_000, personPresent: true }),
    after: basis({ tokens: 2978, capacity: 10_000, personPresent: true }),
  });
  const clickHtml = renderUpdate(click.view).main;
  assert.equal(click.rows[1].warning.confirm, "click");
  assert.equal(
    fieldValue(sectionHtml(clickHtml, "After"), "Confirmation"),
    "Person present: click confirmation required",
  );
  assert.match(
    click.view.announcement ?? "",
    /After: Strong warning, score 75; 1 items, 2,978 occupied tokens, 10,000 capacity; Person present: click confirmation required\./,
  );
});

test("distinguishes capacities that round alike across the strong-warning threshold", () => {
  const comparison = compareWarningConfirmationBasis({
    before: basis({ tokens: 2978, capacity: 10_000.001, personPresent: true }),
    after: basis({ tokens: 2978, capacity: 10_000, personPresent: true }),
  });
  const html = renderUpdate(comparison.view).main;
  const beforeSection = sectionHtml(html, "Before");
  const afterSection = sectionHtml(html, "After");

  assert.equal(comparison.rows[0].warning.score, "74.9");
  assert.equal(comparison.rows[0].warning.level, "slow-down");
  assert.equal(comparison.rows[1].warning.score, "75");
  assert.equal(comparison.rows[1].warning.level, "strong-warning");

  assert.equal(fieldValue(beforeSection, "Occupied tokens"), "2,978");
  assert.equal(fieldValue(afterSection, "Occupied tokens"), "2,978");
  assert.equal(fieldValue(beforeSection, "Measured capacity"), "10,000.001");
  assert.equal(fieldValue(afterSection, "Measured capacity"), "10,000");

  assert.match(
    comparison.view.announcement ?? "",
    /Before: Slow down, score 74\.9; 1 items, 2,978 occupied tokens, 10,000\.001 capacity;/,
  );
  assert.match(
    comparison.view.announcement ?? "",
    /After: Strong warning, score 75; 1 items, 2,978 occupied tokens, 10,000 capacity;/,
  );
});

test("distinguishes half-up transitions at warning and slow-down thresholds", () => {
  const warningTransition = compareWarningConfirmationBasis({
    before: basis({ tokens: 977.999, capacity: 10_000 }),
    after: basis({ tokens: 978, capacity: 10_000 }),
  });
  assert.equal(warningTransition.rows[0].warning.score, "24.9");
  assert.equal(warningTransition.rows[0].warning.level, "good");
  assert.equal(warningTransition.rows[1].warning.score, "25");
  assert.equal(warningTransition.rows[1].warning.level, "warning");
  assert.match(
    renderUpdate(warningTransition.view).main,
    /Occupied tokens<\/dt><dd>977\.999<\/dd>/,
  );
  assert.match(
    renderUpdate(warningTransition.view).main,
    /Occupied tokens<\/dt><dd>978<\/dd>/,
  );
  assert.match(
    warningTransition.view.announcement ?? "",
    /977\.999 occupied tokens.*978 occupied tokens/,
  );

  const slowDownTransition = compareWarningConfirmationBasis({
    before: basis({ tokens: 1978, capacity: 10_000.001 }),
    after: basis({ tokens: 1978, capacity: 10_000 }),
  });
  assert.equal(slowDownTransition.rows[0].warning.score, "49.9");
  assert.equal(slowDownTransition.rows[0].warning.level, "warning");
  assert.equal(slowDownTransition.rows[1].warning.score, "50");
  assert.equal(slowDownTransition.rows[1].warning.level, "slow-down");
  assert.match(
    renderUpdate(slowDownTransition.view).main,
    /Measured capacity<\/dt><dd>10,000\.001<\/dd>/,
  );
  assert.match(
    renderUpdate(slowDownTransition.view).main,
    /Measured capacity<\/dt><dd>10,000<\/dd>/,
  );
  assert.match(
    slowDownTransition.view.announcement ?? "",
    /10,000\.001 capacity.*10,000 capacity/,
  );
});

test("keeps concise formatting for unambiguous pairs and equal underlying values", () => {
  const unambiguous = compareWarningConfirmationBasis({
    before: basis({ tokens: 100.124, capacity: 10_000.004 }),
    after: basis({ tokens: 100.134, capacity: 10_000.004 }),
  });
  const html = renderUpdate(unambiguous.view).main;
  const beforeSection = sectionHtml(html, "Before");
  const afterSection = sectionHtml(html, "After");

  assert.equal(fieldValue(beforeSection, "Occupied tokens"), "100.12");
  assert.equal(fieldValue(afterSection, "Occupied tokens"), "100.13");
  assert.equal(fieldValue(beforeSection, "Measured capacity"), "10,000");
  assert.equal(fieldValue(afterSection, "Measured capacity"), "10,000");
  assert.match(
    unambiguous.view.announcement ?? "",
    /100\.12 occupied tokens, 10,000 capacity.*100\.13 occupied tokens, 10,000 capacity/,
  );
});

test("handles zero, unavailable capacity, and estimated inputs consistently", () => {
  const zeroVsTiny = compareWarningConfirmationBasis({
    before: basis({ tokens: 0, capacity: 0 }),
    after: basis({ tokens: 0.001, capacity: 0.001 }),
  });
  const zeroHtml = renderUpdate(zeroVsTiny.view).main;
  const zeroBefore = sectionHtml(zeroHtml, "Before");
  const zeroAfter = sectionHtml(zeroHtml, "After");

  assert.equal(fieldValue(zeroBefore, "Occupied tokens"), "0");
  assert.equal(fieldValue(zeroAfter, "Occupied tokens"), "0.001");
  assert.equal(fieldValue(zeroBefore, "Measured capacity"), "0");
  assert.equal(fieldValue(zeroAfter, "Measured capacity"), "0.001");
  assert.match(zeroBefore, /No context space remains, so there is no score\./);
  assert.match(
    zeroVsTiny.view.announcement ?? "",
    /0 occupied tokens, 0 capacity.*0\.001 occupied tokens, 0\.001 capacity/,
  );

  const unavailableAndEstimate = compareWarningConfirmationBasis({
    before: basis({
      tokens: 100,
      capacity: undefined,
      estimate: true,
      usageBasis: "estimated",
      contextBasis: "unknown",
    }),
    after: basis({
      tokens: 100.0001,
      capacity: 0,
      estimate: true,
      usageBasis: "estimated",
      contextBasis: "user-setting",
    }),
  });
  const estHtml = renderUpdate(unavailableAndEstimate.view).main;
  const estBefore = sectionHtml(estHtml, "Before");
  const estAfter = sectionHtml(estHtml, "After");

  assert.equal(fieldValue(estBefore, "Occupied tokens"), "100");
  assert.equal(fieldValue(estAfter, "Occupied tokens"), "100.0001");
  assert.equal(fieldValue(estBefore, "Measured capacity"), "Unavailable");
  assert.equal(fieldValue(estAfter, "Measured capacity"), "0");
  assert.match(
    estBefore,
    /Estimate: item sizes are estimated and context capacity is unknown\./,
  );
  assert.match(
    estAfter,
    /Estimate: item sizes are estimated and context size uses your setting\./,
  );
  assert.match(
    unavailableAndEstimate.view.announcement ?? "",
    /100 occupied tokens, Unavailable capacity.*100\.0001 occupied tokens, 0 capacity/,
  );
});

test("falls back beyond 20 fractional digits to distinguish tiny finite differences", () => {
  const comparison = compareWarningConfirmationBasis({
    before: basis({ tokens: 1e-25, capacity: 10_000 }),
    after: basis({ tokens: 2e-25, capacity: 10_000 }),
  });
  const html = renderUpdate(comparison.view).main;
  const beforeTokens = fieldValue(
    sectionHtml(html, "Before"),
    "Occupied tokens",
  );
  const afterTokens = fieldValue(sectionHtml(html, "After"), "Occupied tokens");

  assert.notEqual(beforeTokens, afterTokens);
  assert.match(
    comparison.view.announcement ?? "",
    new RegExp(
      `${beforeTokens.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} occupied tokens`,
    ),
  );
  assert.match(
    comparison.view.announcement ?? "",
    new RegExp(
      `${afterTokens.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} occupied tokens`,
    ),
  );
});
