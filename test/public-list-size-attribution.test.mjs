import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { PUBLIC_LIST_MAX_BYTES } from "../packages/core/src/public-list-limit.ts";
import { publicListSizeBreakdown } from "../packages/core/src/public-list-size-breakdown.ts";

function beltFile(name, description) {
  return {
    name: `${name}.yaml`,
    text: [
      "format_version: 1",
      `name: ${name}`,
      "version: 1.0.0",
      ...(description === undefined
        ? []
        : [`description: ${JSON.stringify(description)}`]),
      "license: CC-BY-4.0",
      "items:",
      "  - kind: skill",
      `    name: ${name}`,
      "    repo: github.com/example-org/skills",
      `    path: skills/${name}`,
      `    commit: ${"a".repeat(40)}`,
      "",
    ].join("\n"),
  };
}

const bytes = (text) => Buffer.byteLength(text, "utf8");

test("empty list accounts for its complete wrapper", () => {
  const result = publicListSizeBreakdown([]);
  const built = buildBeltList([]);

  assert.equal(built.ok, true);
  assert.equal(result.totalBytes, bytes(built.text));
  assert.equal(result.wrapperBytes, result.totalBytes);
  assert.equal(result.separatorBytes, 0);
  assert.deepEqual(result.entries, []);
  assert.deepEqual(result.largest, []);
  assert.equal(
    result.remainingBytes,
    PUBLIC_LIST_MAX_BYTES - result.totalBytes,
  );
  assert.equal(result.excessBytes, 0);
});

test("attributes ordered JSON entries, separators, escapes, and UTF-8 bytes", () => {
  const files = [
    beltFile("zeta", 'quote " slash \\ line\n café 🧰'),
    beltFile("alpha", "éé — 東京"),
  ];
  const built = buildBeltList(files);
  assert.equal(built.ok, true);
  const result = publicListSizeBreakdown(built.list.belts);
  const renderedEntries = built.list.belts.map((entry) =>
    JSON.stringify(entry, null, 2)
      .split("\n")
      .map((line) => `    ${line}`)
      .join("\n"),
  );

  assert.deepEqual(
    result.entries.map(({ file }) => file),
    ["belts/alpha.yaml", "belts/zeta.yaml"],
  );
  assert.deepEqual(
    result.entries.map(({ bytes: count }) => count),
    renderedEntries.map(bytes),
  );
  assert.equal(
    result.separatorBytes,
    bytes(",\n") * (result.entries.length - 1),
  );
  assert.equal(result.totalBytes, bytes(built.text));
  assert.equal(
    result.wrapperBytes +
      result.separatorBytes +
      result.entries.reduce((sum, entry) => sum + entry.bytes, 0),
    result.totalBytes,
  );
  assert.ok(result.entries[0].bytes > renderedEntries[0].length);
});

test("returns every largest contributor on ties", () => {
  const first = buildBeltList([beltFile("equal-a", "same")]);
  const second = buildBeltList([beltFile("equal-b", "same")]);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  const entries = [first.list.belts[0], second.list.belts[0]].map((entry) => ({
    ...entry,
    file: "belts/equal.yaml",
  }));
  const result = publicListSizeBreakdown(entries);

  assert.equal(result.entries[0].bytes, result.entries[1].bytes);
  assert.deepEqual(result.largest, result.entries);
});

test("estimates a prospective list from individually valid oversized-together builds", () => {
  const makeBatch = (prefix) =>
    Array.from({ length: 4_000 }, (_, index) =>
      beltFile(`${prefix}-${String(index).padStart(4, "0")}`, "x".repeat(500)),
    );
  const one = buildBeltList(makeBatch("prospective-a"));
  const two = buildBeltList(makeBatch("prospective-b"));
  assert.equal(one.ok, true);
  assert.equal(two.ok, true);
  const result = publicListSizeBreakdown([
    ...one.list.belts,
    ...two.list.belts,
  ]);
  const combined = buildBeltList([
    ...makeBatch("prospective-a"),
    ...makeBatch("prospective-b"),
  ]);

  assert.equal(combined.ok, false);
  assert.ok(result.totalBytes > PUBLIC_LIST_MAX_BYTES);
  assert.equal(result.excessBytes, result.totalBytes - PUBLIC_LIST_MAX_BYTES);
  assert.equal(result.remainingBytes, -result.excessBytes);
  assert.equal(
    result.totalBytes,
    result.wrapperBytes +
      result.separatorBytes +
      result.entries.reduce((sum, entry) => sum + entry.bytes, 0),
  );
});
