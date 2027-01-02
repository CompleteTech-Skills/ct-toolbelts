import test from "node:test";
import assert from "node:assert/strict";
import { explainContextResidentEstimateTurnover } from "../packages/core/src/context-resident-estimate-turnover.ts";
import {
  calculateLoadScore,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";

const item = (id, tokens, estimated = false) => ({ id, tokens, estimated });
const snapshot = (freeSpace, residentItems) => ({
  freeSpace,
  totalWindow: 1_000,
  residentItems,
});
const report = (freeSpace) => ({ freeSpace, totalWindow: 1_000 });

function checkLedger(
  name,
  items,
  freeSpace,
  residentTokens,
  residentCount,
  ledger,
) {
  const input = {
    items,
    freeContext: freeSpace,
    residentTokens,
    residentCount,
  };
  const score = calculateLoadScore(input);
  const exact = exactLoadScoreRaw(input);

  assert.equal(score.itemCount, ledger.count, `${name}: item count`);
  assert.equal(score.tokensUsed, ledger.occupied, `${name}: occupied tokens`);
  assert.equal(score.contextCapacity, ledger.free + ledger.occupiedResident);
  assert.deepEqual(
    exact,
    {
      numerator:
        BigInt(ledger.count * ledger.capacity + 500 * ledger.occupied) * 1n,
      denominator: BigInt(2 * ledger.capacity),
    },
    `${name}: exact score numerator and denominator`,
  );
  assert.equal(score.display, ledger.display, `${name}: displayed score`);
}

test("resident estimate evidence survives equal-size swaps and compaction", () => {
  const previous = snapshot(600, [
    item("resident-a", 100, true),
    item("resident-b", 100),
    item("expanded-skill", 200),
  ]);
  const swapped = explainContextResidentEstimateTurnover({
    previous,
    next: report(600),
    currentVisibleItems: [
      item("resident-a", 100),
      item("resident-b", 100, true),
      item("expanded-skill", 200),
    ],
  });

  assert.deepEqual(swapped.previous.estimatedInputs, ["resident-a"]);
  assert.deepEqual(swapped.next.estimatedInputs, ["resident-b"]);
  assert.equal(swapped.previous.availableContextTokens, 1_000);
  assert.equal(swapped.next.availableContextTokens, 1_000);
  assert.equal(swapped.sameTotalWithEvidenceChange, true);

  const expandedSkill = {
    kind: "skill",
    tokens: 200,
    loaded: true,
    resident: true,
  };
  const residentA = {
    kind: "tool",
    tokens: 100,
    loaded: false,
    resident: true,
  };
  const residentB = { ...residentA };
  const startRows = [expandedSkill, residentA, residentB];
  const startLedger = {
    count: 3,
    occupied: 400,
    free: 600,
    occupiedResident: 400,
    capacity: 1_000,
    display: "101.5",
  };
  checkLedger("initial explicit rows", startRows, 600, 0, 0, startLedger);
  checkLedger(
    "initial compacted unchanged residents",
    [expandedSkill, residentA],
    600,
    100,
    1,
    startLedger,
  );

  const swappedRows = [expandedSkill, residentA, residentB];
  checkLedger(
    "swapped estimates explicit rows",
    swappedRows,
    600,
    0,
    0,
    startLedger,
  );
  checkLedger(
    "swapped estimates compacted unchanged resident",
    [expandedSkill, residentB],
    600,
    100,
    1,
    startLedger,
  );

  const afterTurnover = explainContextResidentEstimateTurnover({
    previous: snapshot(600, [
      item("resident-a", 100),
      item("resident-b", 100, true),
      item("expanded-skill", 200),
    ]),
    next: report(600),
    currentVisibleItems: [
      item("resident-b", 200, true),
      item("expanded-skill", 200),
    ],
  });
  assert.deepEqual(afterTurnover.previous.estimatedInputs, ["resident-b"]);
  assert.deepEqual(afterTurnover.next.estimatedInputs, ["resident-b"]);
  assert.equal(afterTurnover.previous.availableContextTokens, 1_000);
  assert.equal(afterTurnover.next.availableContextTokens, 1_000);
  assert.equal(afterTurnover.sameTotalWithEvidenceChange, false);

  const grownResidentB = {
    kind: "tool",
    tokens: 200,
    loaded: false,
    resident: true,
  };
  const turnoverLedger = {
    count: 2,
    occupied: 400,
    free: 600,
    occupiedResident: 400,
    capacity: 1_000,
    display: "101",
  };
  checkLedger(
    "after resident leaves and B grows explicit rows",
    [expandedSkill, grownResidentB],
    600,
    0,
    0,
    turnoverLedger,
  );
  checkLedger(
    "after turnover with unchanged skill listed and B compacted",
    [expandedSkill],
    600,
    200,
    1,
    turnoverLedger,
  );
});
