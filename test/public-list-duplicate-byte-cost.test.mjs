import test from "node:test";
import assert from "node:assert/strict";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { measurePublicListDuplicateByteCost } from "../packages/core/src/public-list-duplicate-byte-cost.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function belt(name, items, description = "A belt") {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - check a site",
    "category: testing-and-quality",
    "items:",
    ...items.flatMap((item) => [
      "  - kind: skill",
      `    name: ${JSON.stringify(item.name)}`,
      `    repo: ${item.repo}`,
      `    path: ${item.path}`,
      `    commit: ${item.commit}`,
      ...(item.found_on
        ? [
            `    found_on: [${item.found_on.map((site) => JSON.stringify(site)).join(", ")}]`,
          ]
        : []),
    ]),
    "",
  ].join("\n");
}

function skill(name, overrides = {}) {
  return {
    name,
    repo: "github.com/example/skills",
    path: "skills/check",
    commit: COMMIT,
    ...overrides,
  };
}

function build(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result.problems));
  return result;
}

function serializedRowFromText(text, entry) {
  const marker = `"name": ${JSON.stringify(entry.name)}`;
  const markerIndex = text.indexOf(marker);
  assert.notEqual(markerIndex, -1);
  const start = text.lastIndexOf("          {", markerIndex);
  const closingLineEnd = text.indexOf(
    "\n",
    text.indexOf("          }", markerIndex),
  );
  assert.notEqual(start, -1);
  assert.notEqual(closingLineEnd, -1);
  return text.slice(start, closingLineEnd).replace(/,$/, "");
}

test("counts UTF-8 bytes in the builder's serialized rows and separates file size", () => {
  const built = build([
    {
      name: "alpha.yaml",
      text: belt("alpha", [skill("site-check")], 'naïve "site"'),
    },
    { name: "bravo.yaml", text: belt("bravo", [skill("site-check")]) },
  ]);
  const report = measurePublicListDuplicateByteCost(built);
  const entry = built.list.belts[0].belt.items[0];
  const formattedRow = serializedRowFromText(built.text, entry);

  assert.equal(
    report.totalFileBytes,
    new TextEncoder().encode(built.text).byteLength,
  );
  assert.equal(
    report.skillEntryBytes,
    2 * new TextEncoder().encode(formattedRow).byteLength,
  );
  assert.equal(
    report.repeatedPinBytesBeyondFirst,
    new TextEncoder().encode(formattedRow).byteLength,
  );
  assert.equal(new TextEncoder().encode(formattedRow).byteLength, 236);
  assert.equal(
    report.repeatedIdenticalRowBytes,
    report.repeatedPinBytesBeyondFirst,
  );
  assert.equal(report.repeatedMetadataVariantBytes, 0);
  assert.equal(report.groups[0].occurrenceCount, 2);
  assert.equal(
    report.groups[0].repeatedBytesBeyondFirst,
    report.repeatedPinBytesBeyondFirst,
  );
});

test("separates repeated exact rows from pins with differing names or discovery metadata", () => {
  const built = build([
    { name: "alpha.yaml", text: belt("alpha", [skill("same")]) },
    { name: "bravo.yaml", text: belt("bravo", [skill("same")]) },
    { name: "charlie.yaml", text: belt("charlie", [skill("renamed")]) },
    {
      name: "delta.yaml",
      text: belt("delta", [skill("same", { found_on: ["skills.sh"] })]),
    },
  ]);
  const report = measurePublicListDuplicateByteCost(built);

  assert.equal(report.pinGroupCount, 1);
  assert.equal(report.repeatedPinOccurrenceCount, 3);
  assert.ok(report.repeatedIdenticalRowBytes > 0);
  assert.ok(report.repeatedMetadataVariantBytes > 0);
  assert.equal(
    report.repeatedPinBytesBeyondFirst,
    report.repeatedIdenticalRowBytes + report.repeatedMetadataVariantBytes,
  );
});

test("counts non-ASCII labels and escaped skill strings from the serialized fixture", () => {
  const list = {
    list_version: 1,
    belts: [
      {
        file: "belts/fixture.yaml",
        sha256: "a".repeat(64),
        belt: {
          format_version: 1,
          name: "fixture",
          version: "1.0.0",
          items: [
            {
              kind: "skill",
              name: "café",
              repo: "github.com/example/skills",
              path: 'skills/a\\b"c',
              commit: COMMIT,
            },
          ],
        },
      },
    ],
  };
  const serializedFixture = `${JSON.stringify(list, null, 2)}\n`;
  const built = { ok: true, list, text: serializedFixture };
  const report = measurePublicListDuplicateByteCost(built);
  const row = serializedRowFromText(
    serializedFixture,
    list.belts[0].belt.items[0],
  );

  assert.equal(
    report.skillEntryBytes,
    new TextEncoder().encode(row).byteLength,
  );
  assert.equal(
    report.totalFileBytes,
    new TextEncoder().encode(serializedFixture).byteLength,
  );
});

test("keeps repository, folder, and commit as distinct pin identity fields", () => {
  const built = build([
    { name: "alpha.yaml", text: belt("alpha", [skill("same")]) },
    {
      name: "bravo.yaml",
      text: belt("bravo", [skill("same", { path: "skills/other" })]),
    },
    {
      name: "charlie.yaml",
      text: belt("charlie", [
        skill("same", { commit: "fedcba9876543210fedcba9876543210fedcba98" }),
      ]),
    },
    {
      name: "delta.yaml",
      text: belt("delta", [skill("same", { repo: "github.com/else/skills" })]),
    },
  ]);
  const report = measurePublicListDuplicateByteCost(built);

  assert.equal(report.pinGroupCount, 4);
  assert.equal(report.repeatedPinOccurrenceCount, 0);
  assert.equal(report.repeatedPinBytesBeyondFirst, 0);
  assert.deepEqual(
    report.groups.map(({ repo, path, commit }) => [repo, path, commit]),
    [
      ["github.com/example/skills", "skills/check", COMMIT],
      ["github.com/example/skills", "skills/other", COMMIT],
      [
        "github.com/example/skills",
        "skills/check",
        "fedcba9876543210fedcba9876543210fedcba98",
      ],
      ["github.com/else/skills", "skills/check", COMMIT],
    ],
  );
});

test("matches row byte counts against the serialized list fixture, and handles an empty list", () => {
  const built = build([]);
  const fixture = JSON.parse(built.text);
  const report = measurePublicListDuplicateByteCost(built);

  assert.equal(built.text, `${JSON.stringify(fixture, null, 2)}\n`);
  assert.equal(
    report.totalFileBytes,
    new TextEncoder().encode(built.text).byteLength,
  );
  assert.equal(report.skillEntryBytes, 0);
  assert.equal(report.pinGroupCount, 0);
  assert.equal(report.repeatedPinOccurrenceCount, 0);
  assert.equal(report.repeatedPinBytesBeyondFirst, 0);
  assert.equal(report.repeatedIdenticalRowBytes, 0);
  assert.equal(report.repeatedMetadataVariantBytes, 0);
  assert.deepEqual(report.groups, []);
});
