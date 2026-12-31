import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import { compareWarningConfirmationBasis } from "../packages/picker/src/warning-confirmation-basis-comparison.ts";

function basis({
  count,
  tokensEach,
  capacity,
  multiplier = 5,
  estimate = false,
  personPresent = true,
}) {
  return {
    score: calculateLoadScore({
      items: Array.from({ length: count }, () => ({
        kind: "tool",
        tokens: tokensEach,
        loaded: true,
      })),
      totalContext: capacity,
      multiplier,
    }),
    options: { estimate, personPresent },
  };
}

test("shows fewer items with higher warning when the measured window shrinks", () => {
  const before = basis({ count: 20, tokensEach: 300, capacity: 100_000 });
  const after = basis({
    count: 8,
    tokensEach: 900,
    capacity: 10_000,
    estimate: true,
  });
  const comparison = compareWarningConfirmationBasis({ before, after });
  const html = renderUpdate(comparison.view).main;

  assert.equal(comparison.rows[0].warning.level, "warning");
  assert.equal(comparison.rows[1].warning.level, "strong-warning");
  assert.match(html, /lower item count can still have a higher warning/i);
  assert.match(html, /Items counted<\/dt><dd>20<\/dd>/);
  assert.match(html, /Items counted<\/dt><dd>8<\/dd>/);
  assert.match(html, /Occupied tokens<\/dt><dd>6,000<\/dd>/);
  assert.match(html, /Occupied tokens<\/dt><dd>7,200<\/dd>/);
  assert.match(html, /Measured capacity<\/dt><dd>100,000<\/dd>/);
  assert.match(html, /Measured capacity<\/dt><dd>10,000<\/dd>/);
  assert.match(html, /Estimate: the agent did not report its context size\./);
});

test("keeps equal rounded scores side by side with distinct factors", () => {
  const first = basis({ count: 10, tokensEach: 100, capacity: 10_000 });
  const second = basis({ count: 8, tokensEach: 130, capacity: 10_000 });
  const comparison = compareWarningConfirmationBasis({
    before: first,
    after: second,
  });

  assert.equal(
    comparison.rows[0].warning.score,
    comparison.rows[1].warning.score,
  );
  assert.notEqual(
    comparison.rows[0].score.itemCount,
    comparison.rows[1].score.itemCount,
  );
  assert.notEqual(
    comparison.rows[0].score.tokensUsed,
    comparison.rows[1].score.tokensUsed,
  );
  assert.match(renderUpdate(comparison.view).main, /10<\/dd>/);
  assert.match(renderUpdate(comparison.view).main, /8<\/dd>/);
});

test("shows confirmation returning below threshold and distinguishes waiting from click", () => {
  const strong = basis({
    count: 1,
    tokensEach: 14_900,
    capacity: 20_000,
    personPresent: false,
  });
  const lower = basis({ count: 1, tokensEach: 100, capacity: 20_000 });
  const waiting = compareWarningConfirmationBasis({
    before: strong,
    after: lower,
  });
  assert.equal(waiting.rows[0].warning.confirm, "waiting");
  assert.equal(waiting.rows[1].warning.confirm, "none");
  assert.match(
    renderUpdate(waiting.view).main,
    /Waiting for a person; load paused/,
  );
  assert.match(renderUpdate(waiting.view).main, /No confirmation required/);

  const click = compareWarningConfirmationBasis({
    before: { ...strong, options: { estimate: false, personPresent: true } },
    after: lower,
  });
  assert.equal(click.rows[0].warning.confirm, "click");
  assert.match(
    renderUpdate(click.view).main,
    /Person present: click confirmation required/,
  );
});

test("labels missing capacity and unavailable score inputs plainly", () => {
  const unknown = {
    score: calculateLoadScore({
      items: [{ kind: "tool", tokens: 100, loaded: true }],
    }),
    options: { estimate: true, personPresent: true },
  };
  const comparison = compareWarningConfirmationBasis({
    before: unknown,
    after: unknown,
  });
  const html = renderUpdate(comparison.view).main;

  assert.match(html, /Displayed score and level<\/dt><dd>\? Unknown — unknown/);
  assert.match(html, /Measured capacity<\/dt><dd>Unavailable<\/dd>/);
  assert.match(html, /The context size is not known, so there is no score\./);
});
