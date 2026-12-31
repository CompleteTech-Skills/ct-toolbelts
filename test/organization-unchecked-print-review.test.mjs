import test from "node:test";
import assert from "node:assert/strict";
import { organizationMembershipCounts } from "../packages/picker/src/organization-list-view.ts";
import { organizationUncheckedPrintReview } from "../packages/picker/src/organization-unchecked-print-review.ts";

test("fresh empty organization list has an explicit empty state", () => {
  const text = organizationUncheckedPrintReview([]);

  assert.match(text, /your organizations/i);
  assert.match(text, /no organizations are marked as yours/i);
  assert.doesNotMatch(text, /membership confirmed|unchecked/i);
  assert.doesNotMatch(text, /new downloads and updates/i);
});

test("mixed records put login and membership status on each line", () => {
  const records = [
    { login: "confirmed-lab", membership: "confirmed" },
    { login: "unchecked-team", membership: "unchecked" },
  ];
  const text = organizationUncheckedPrintReview(records);
  const lines = text.split("\n");
  const counts = organizationMembershipCounts(records);

  assert.equal(counts.confirmed, 1);
  assert.equal(counts.unchecked, 1);
  assert.match(text, /new downloads and updates/i);
  assert.match(text, /without confirmed membership/i);
  assert.equal((text.match(/new downloads and updates/gi) ?? []).length, 1);
  assert.ok(
    lines.some((line) => /confirmed-lab.*membership confirmed/i.test(line)),
  );
  assert.ok(
    lines.some((line) => /unchecked-team.*membership unchecked/i.test(line)),
  );
});

test("long similar logins remain distinct and follow record ordering", () => {
  const first = `organization-${"a".repeat(25)}-one`;
  const second = `organization-${"a".repeat(25)}-two`;
  const records = [
    { login: second, membership: "unchecked" },
    { login: first, membership: "confirmed" },
  ];
  const text = organizationUncheckedPrintReview(records);
  const lines = text.split("\n");

  assert.ok(
    lines.findIndex((line) => line.includes(second)) <
      lines.findIndex((line) => line.includes(first)),
  );
  assert.ok(
    lines.some((line) => line.includes(second) && /unchecked/i.test(line)),
  );
  assert.ok(
    lines.some((line) => line.includes(first) && /confirmed/i.test(line)),
  );
});

test("removing and reordering records is reflected in the printed list and counts", () => {
  const records = [
    { login: "alpha-team", membership: "confirmed" },
    { login: "beta-team", membership: "unchecked" },
    { login: "gamma-team", membership: "confirmed" },
  ];
  const nextRecords = [records[2], records[0]];
  const text = organizationUncheckedPrintReview(nextRecords);
  const counts = organizationMembershipCounts(nextRecords);
  const lines = text.split("\n");

  assert.deepEqual(counts, { confirmed: 2, unchecked: 0 });
  assert.ok(
    lines.findIndex((line) => line.includes("gamma-team")) <
      lines.findIndex((line) => line.includes("alpha-team")),
  );
  assert.doesNotMatch(text, /beta-team|membership unchecked/i);
});
