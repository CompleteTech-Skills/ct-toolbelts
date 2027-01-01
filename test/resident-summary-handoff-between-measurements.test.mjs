import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

function tool(id, tokens, overrides = {}) {
  return {
    id,
    kind: "tool",
    tokens,
    loaded: true,
    ...overrides,
  };
}

function summarize(entries, summarizeIds) {
  const summarized = entries.filter((entry) => summarizeIds.has(entry.id));
  const listed = entries.filter((entry) => !summarizeIds.has(entry.id));
  const residentTokens = summarized.reduce(
    (total, entry) => total + (entry.residentTokens ?? entry.tokens),
    0,
  );
  return {
    items: listed,
    residentCount: summarized.length,
    residentTokens,
  };
}

function assertScore(actual, expected, label) {
  assert.equal(actual.itemCount, expected.itemCount, `${label}: itemCount`);
  assert.equal(actual.tokensUsed, expected.tokensUsed, `${label}: tokensUsed`);
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${label}: contextCapacity`,
  );
  assert.equal(actual.display, expected.display, `${label}: display`);
  assert.equal(actual.level, expected.level, `${label}: level`);
}

function createInitialTools() {
  return Array.from({ length: 20 }, (_, index) =>
    tool(`tool-${index}`, 300, {
      resident: true,
      residentTokens: 300,
    }),
  );
}

test("switching summarized subsets across measurements matches the fully listed timeline", () => {
  // Subset A: tool-10, tool-11, tool-12 -> 3 items, 900 measured tokens.
  const subsetA = new Set(["tool-10", "tool-11", "tool-12"]);
  // Subset B: tool-0 after expansion -> 1 item, 900 measured tokens.
  const subsetB = new Set(["tool-0"]);

  // Measurement 0 (issue baseline, before load): 20 tools x 300, 32,000 free, 0 resident.
  // Capacity = 32,000. Raw score = (20 + 5 * 6000 / 32000 * 100) / 2 = 56.875 -> 56.9.
  const beforeLoad = calculateLoadScore({
    items: Array.from({ length: 20 }, (_, index) => tool(`tool-${index}`, 300)),
    freeContext: 32_000,
  });
  const baselineExpected = {
    itemCount: 20,
    tokensUsed: 6_000,
    contextCapacity: 32_000,
    display: "56.9",
    level: "slow-down",
  };
  assertScore(beforeLoad, baselineExpected, "M0 before load");

  // Measurement 1 (issue's 20 resident tools): 26,000 free + 6,000 resident = 32,000 capacity.
  const m1Entries = createInitialTools();
  const m1Full = calculateLoadScore({
    items: m1Entries,
    freeContext: 26_000,
  });
  assertScore(m1Full, baselineExpected, "M1 fully listed");

  // Issue split: 10 resident tools listed + 10 summarized (3,000 tokens).
  const firstHalf = new Set(
    Array.from({ length: 10 }, (_, index) => `tool-${index}`),
  );
  const m1Split = calculateLoadScore({
    ...summarize(m1Entries, firstHalf),
    freeContext: 26_000,
  });
  assertScore(m1Split, baselineExpected, "M1 split 10+10");
  assert.deepEqual(m1Split, m1Full, "M1 split matches full");

  // Measurement 2: expand tool-0 (300 -> 900) while keeping its measurement-time size at 300.
  // Free space falls (26,000 -> 24,000) while usage rises (6,000 -> 6,600).
  // Summarize unchanged Subset A (3 items, 900 tokens).
  // Capacity = 24,000 + 6,000 = 30,000. Raw score = (20 + 5 * 6600 / 30000 * 100) / 2 = 65.
  const m2Entries = m1Entries.map((entry) =>
    entry.id === "tool-0"
      ? { ...entry, tokens: 900, residentTokens: 300 }
      : entry,
  );
  const m2Summarized = summarize(m2Entries, subsetA);
  assert.equal(m2Summarized.residentCount, 3);
  assert.equal(m2Summarized.residentTokens, 900);
  const m2Full = calculateLoadScore({
    items: m2Entries,
    freeContext: 24_000,
  });
  const m2Summary = calculateLoadScore({
    ...m2Summarized,
    freeContext: 24_000,
  });
  const m2Expected = {
    itemCount: 20,
    tokensUsed: 6_600,
    contextCapacity: 30_000,
    display: "65",
    level: "slow-down",
  };
  assertScore(m2Full, m2Expected, "M2 fully listed");
  assertScore(m2Summary, m2Expected, "M2 Subset A summarized");
  assert.deepEqual(m2Summary, m2Full, "M2 summary matches full");
  assert.ok(m2Full.tokensUsed > m1Full.tokensUsed, "M1->M2 usage rises");
  assert.ok(24_000 < 26_000, "M1->M2 free space falls");

  // Measurement 3: bring Subset A back explicitly and summarize Subset B (tool-0: 1 item, 900 tokens).
  // Equal resident token total (900) as Subset A, but different count (1 vs 3).
  // Expand tool-1 (300 -> 1,500) keeping its measurement-time size at 300.
  // tool-0 is now measured at 900.
  // Free space falls (24,000 -> 23,400) while usage rises (6,600 -> 7,800).
  // Capacity = 23,400 + (900 + 19 * 300) = 23,400 + 6,600 = 30,000.
  // Raw score = (20 + 5 * 7800 / 30000 * 100) / 2 = 75 -> strong-warning boundary.
  const m3Entries = m2Entries.map((entry) => {
    if (entry.id === "tool-0") return { ...entry, residentTokens: 900 };
    if (entry.id === "tool-1")
      return { ...entry, tokens: 1_500, residentTokens: 300 };
    return entry;
  });
  const m3Summarized = summarize(m3Entries, subsetB);
  assert.equal(m3Summarized.residentCount, 1);
  assert.equal(m3Summarized.residentTokens, 900);
  const m3Full = calculateLoadScore({
    items: m3Entries,
    freeContext: 23_400,
  });
  const m3Summary = calculateLoadScore({
    ...m3Summarized,
    freeContext: 23_400,
  });
  const m3Expected = {
    itemCount: 20,
    tokensUsed: 7_800,
    contextCapacity: 30_000,
    display: "75",
    level: "strong-warning",
  };
  assertScore(m3Full, m3Expected, "M3 fully listed");
  assertScore(m3Summary, m3Expected, "M3 Subset B summarized");
  assert.deepEqual(m3Summary, m3Full, "M3 summary matches full");
  assert.ok(m3Full.tokensUsed > m2Full.tokensUsed, "M2->M3 usage rises");
  assert.ok(23_400 < 24_000, "M2->M3 free space falls");

  // Measurement 4: retained unload of tool-1 (loaded: false, inContext: true).
  // Keep tool-1's current size (1,500) separate from its measurement-time size (300).
  // Bring tool-0 back explicitly and summarize Subset A (3 items, 900 tokens) again.
  // Capacity = 23,400 + 6,600 = 30,000. Score remains 75 (strong-warning).
  const m4Entries = m3Entries.map((entry) =>
    entry.id === "tool-1"
      ? { ...entry, loaded: false, inContext: true }
      : entry,
  );
  const m4Summarized = summarize(m4Entries, subsetA);
  assert.equal(m4Summarized.residentCount, 3);
  assert.equal(m4Summarized.residentTokens, 900);
  const m4Full = calculateLoadScore({
    items: m4Entries,
    freeContext: 23_400,
  });
  const m4Summary = calculateLoadScore({
    ...m4Summarized,
    freeContext: 23_400,
  });
  assertScore(m4Full, m3Expected, "M4 retained unload fully listed");
  assertScore(m4Summary, m3Expected, "M4 retained unload Subset A summarized");
  assert.deepEqual(m4Summary, m4Full, "M4 summary matches full");

  // Measurement 5: later removal of tool-1 from context (loaded: false, inContext: false),
  // while its measurement-time size (300) still counts in capacity for this measurement.
  // Free space rises (23,400 -> 28,400) while usage drops (7,800 -> 6,300). Opposite directions!
  // Capacity = 28,400 + 6,600 = 35,000.
  // Raw score = (19 + 5 * 6300 / 35000 * 100) / 2 = (19 + 90) / 2 = 54.5 -> slow-down.
  const m5Entries = m4Entries.map((entry) =>
    entry.id === "tool-1"
      ? { ...entry, loaded: false, inContext: false }
      : entry,
  );
  const m5Summarized = summarize(m5Entries, subsetB);
  assert.equal(m5Summarized.residentCount, 1);
  assert.equal(m5Summarized.residentTokens, 900);
  const m5Full = calculateLoadScore({
    items: m5Entries,
    freeContext: 28_400,
  });
  const m5Summary = calculateLoadScore({
    ...m5Summarized,
    freeContext: 28_400,
  });
  const m5Expected = {
    itemCount: 19,
    tokensUsed: 6_300,
    contextCapacity: 35_000,
    display: "54.5",
    level: "slow-down",
  };
  assertScore(m5Full, m5Expected, "M5 removal fully listed");
  assertScore(m5Summary, m5Expected, "M5 removal Subset B summarized");
  assert.deepEqual(m5Summary, m5Full, "M5 summary matches full");
  assert.ok(m5Full.tokensUsed < m4Full.tokensUsed, "M4->M5 usage falls");
  assert.ok(28_400 > 23_400, "M4->M5 free space rises");

  // Measurement 6: re-measured without tool-1 (no longer resident), with freeContext adjusted
  // to preserve capacity at 35,000 (28,700 + 6,300). Switch back to summarizing Subset A.
  // Score remains 54.5 (slow-down).
  const m6Entries = m5Entries.filter((entry) => entry.id !== "tool-1");
  const m6Summarized = summarize(m6Entries, subsetA);
  assert.equal(m6Summarized.residentCount, 3);
  assert.equal(m6Summarized.residentTokens, 900);
  const m6Full = calculateLoadScore({
    items: m6Entries,
    freeContext: 28_700,
  });
  const m6Summary = calculateLoadScore({
    ...m6Summarized,
    freeContext: 28_700,
  });
  assertScore(m6Full, m5Expected, "M6 post-removal fully listed");
  assertScore(m6Summary, m5Expected, "M6 post-removal Subset A summarized");
  assert.deepEqual(m6Summary, m6Full, "M6 summary matches full");
});

test("handoff between equal-token subsets preserves half-up display and level boundaries", () => {
  // Construct a 19-item load where the unrounded score is 49.95 exactly,
  // which rounds half-up to "50" and must report "slow-down" (not "warning").
  // For count = 19, capacity = 10,000, multiplier = 5:
  // (19 + 5 * tokens / 10000 * 100) / 2 = 49.95
  // 19 + tokens / 20 = 99.9 => tokens / 20 = 80.9 => tokens = 1,618.
  // Use 3 tools of 100 tokens (Subset A: count 3, tokens 300) and
  // 1 tool of 300 tokens (Subset B: count 1, tokens 300), plus 15 items summing to 1,018.
  const subsetA = new Set(["a-0", "a-1", "a-2"]);
  const subsetB = new Set(["b-0"]);
  const entries = [
    tool("a-0", 100, { resident: true, residentTokens: 100 }),
    tool("a-1", 100, { resident: true, residentTokens: 100 }),
    tool("a-2", 100, { resident: true, residentTokens: 100 }),
    tool("b-0", 300, { resident: true, residentTokens: 300 }),
    ...Array.from({ length: 14 }, (_, index) =>
      tool(`c-${index}`, 68, { resident: true, residentTokens: 68 }),
    ),
    tool("c-14", 66, { resident: true, residentTokens: 66 }),
  ];

  // Verify exact sum: 3*100 + 300 + 14*68 + 66 = 600 + 952 + 66 = 1,618.
  // freeContext = 8,382 => capacity = 8,382 + 1,618 = 10,000.
  const expected = {
    itemCount: 19,
    tokensUsed: 1_618,
    contextCapacity: 10_000,
    display: "50",
    level: "slow-down",
  };

  const full = calculateLoadScore({ items: entries, freeContext: 8_382 });
  const withA = calculateLoadScore({
    ...summarize(entries, subsetA),
    freeContext: 8_382,
  });
  const withB = calculateLoadScore({
    ...summarize(entries, subsetB),
    freeContext: 8_382,
  });

  assertScore(full, expected, "half-up tie fully listed");
  assertScore(withA, expected, "half-up tie Subset A summarized");
  assertScore(withB, expected, "half-up tie Subset B summarized");
  assert.deepEqual(withA, full);
  assert.deepEqual(withB, full);
});
