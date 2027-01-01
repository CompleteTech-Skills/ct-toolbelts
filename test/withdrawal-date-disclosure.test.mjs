import assert from "node:assert/strict";
import test from "node:test";

import { withdrawalDateChronology } from "../packages/picker/src/withdrawal-date-disclosure.ts";

const notice = {
  belt: "sample-belt",
  version: null,
  state: "withdrawn",
  reason: "A test reason",
  at: "2026-12-01T10:00:00.000Z",
};

function list(generatedAt = "2026-12-02T10:00:00.000Z") {
  return { format_version: 1, generated_at: generatedAt, notices: [notice] };
}

function check(lastChecked, changes = {}) {
  return {
    status: "warn",
    notice,
    needsPerson: true,
    stale: false,
    lastChecked,
    text: "The original reason and choice text remain intact.",
    ...changes,
  };
}

test("shows issue, list generation and a recent check as separate dates", () => {
  const chronology = withdrawalDateChronology({
    notice,
    sourceList: list("2026-12-29T09:00:00.000Z"),
    noticeCheck: check("2026-12-29T09:05:00.000Z"),
  });

  assert.deepEqual(
    chronology.map(({ meaning, date }) => [meaning, date]),
    [
      ["notice-issued", "2026-12-01T10:00:00.000Z"],
      ["list-generated", "2026-12-29T09:00:00.000Z"],
      ["last-checked", "2026-12-29T09:05:00.000Z"],
    ],
  );
  assert.deepEqual(
    chronology.map(({ label }) => label),
    ["Notice issued", "List generated", "Last checked"],
  );
});

test("shows a stale offline copy without treating an old withdrawal as freshness", () => {
  const existingCheck = check("2026-10-02T10:00:00.000Z", { stale: true });
  const chronology = withdrawalDateChronology({
    notice,
    sourceList: list("2026-10-01T10:00:00.000Z"),
    noticeCheck: existingCheck,
  });

  assert.deepEqual(
    chronology.map(({ meaning }) => meaning),
    ["list-generated", "last-checked", "notice-issued"],
  );
  assert.equal(chronology[2].date, notice.at);
  assert.equal(chronology[1].date, "2026-10-02T10:00:00.000Z");
  assert.equal(existingCheck.stale, true);
});

test("keeps an unknown last-check entry when no check date is available", () => {
  const chronology = withdrawalDateChronology({
    notice,
    sourceList: list(),
    noticeCheck: check(null, { stale: true }),
  });

  assert.deepEqual(chronology.at(-1), {
    meaning: "last-checked",
    label: "Last checked",
    date: null,
    text: "Unknown",
  });
});

test("orders equivalent instants from different offsets by meaning", () => {
  const chronology = withdrawalDateChronology({
    notice: { ...notice, at: "2026-12-01T12:00:00+02:00" },
    sourceList: list("2026-12-01T07:00:00-03:00"),
    noticeCheck: check("2026-12-01T10:00:00Z"),
  });

  assert.deepEqual(
    chronology.map(({ meaning }) => meaning),
    ["notice-issued", "list-generated", "last-checked"],
  );
  assert.deepEqual(
    new Set(chronology.map(({ date }) => Date.parse(date))),
    new Set([Date.parse("2026-12-01T10:00:00Z")]),
  );
});

test("does not alter check reason text or the person's choice", () => {
  const existingCheck = check("2026-12-29T09:05:00Z");
  const chronology = withdrawalDateChronology({
    notice,
    sourceList: list(),
    noticeCheck: existingCheck,
  });

  assert.equal(
    existingCheck.text,
    "The original reason and choice text remain intact.",
  );
  assert.equal(existingCheck.needsPerson, true);
  assert.equal(chronology.length, 3);
});
