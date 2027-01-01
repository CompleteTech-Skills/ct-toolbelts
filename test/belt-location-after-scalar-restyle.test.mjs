import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readBeltWithDiagnosticColumns } from "../packages/core/src/belt-diagnostic-column-locator.ts";
import { readBeltWithDiagnosticByteLocations } from "../packages/core/src/belt-diagnostic-byte-locations.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;

function document(description) {
  return [
    "format_version: 1",
    "name: scalar-restyle",
    'version: "1.0.0"',
    description,
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: ../private",
    "    path: skills/sample-skill",
    `    commit: ${VALID_COMMIT}`,
    "  - kind: tool",
    "    server: sample-tools",
    "    package: npm:@example-org/sample-tools@1.2.3",
    "    tools:",
    "      - name: lookup",
    '        fingerprint: "not-a-fingerprint"',
  ].join("\n");
}

function assertReportedLocations(text, expected) {
  const base = readBelt(text, "portable");
  const columns = readBeltWithDiagnosticColumns(text, "portable");
  const bytes = readBeltWithDiagnosticByteLocations(text, "portable");
  assert.equal(base.ok, false);
  assert.equal(columns.ok, false);
  assert.equal(bytes.ok, false);
  assert.deepEqual(
    columns.problems.map(({ field, fix }) => ({ field, fix })),
    expected.map(({ field, fix }) => ({ field, fix })),
  );
  assert.deepEqual(
    bytes.problems.map(({ field, fix }) => ({ field, fix })),
    expected.map(({ field, fix }) => ({ field, fix })),
  );
  assert.deepEqual(
    base.problems.map(({ field, fix }) => ({ field, fix })),
    expected.map(({ field, fix }) => ({ field, fix })),
  );

  for (let i = 0; i < expected.length; i++) {
    const problem = bytes.problems[i];
    const lines = text.split(/\r\n|\r|\n/);
    const line = lines[problem.line - 1];
    assert.ok(line, `missing source line ${problem.line}`);
    assert.equal(problem.column, line.indexOf(expected[i].key) + 1);
    assert.equal(
      line.slice(problem.column - 1).startsWith(expected[i].key),
      true,
    );
    const lineStart = lines
      .slice(0, problem.line - 1)
      .reduce(
        (offset, previous) =>
          offset +
          previous.length +
          (text.match(/\r\n|\r|\n/)?.[0].length ?? 1),
        0,
      );
    const keyIndex = lineStart + problem.column - 1;
    assert.equal(
      text.slice(keyIndex, keyIndex + expected[i].key.length),
      expected[i].key,
    );
    assert.equal(
      problem.byteOffset,
      Buffer.byteLength(text.slice(0, keyIndex), "utf8"),
    );
    assert.equal(
      Buffer.from(text, "utf8")
        .subarray(problem.byteOffset)
        .toString("utf8")
        .startsWith(expected[i].key),
      true,
    );
  }
}

test("restyling a long description does not leave stale later-item locations", async (t) => {
  for (const [style, block] of [
    [
      "folded",
      "description: >2-\n    Résumé 🚀 release notes\n    with a wrapped second line",
    ],
    [
      "literal",
      "description: |2+\n    Résumé 🚀 release notes\n    with a wrapped second line\n",
    ],
  ]) {
    await t.test(`${style} block reports its own source and fix`, () => {
      const text = document(block);
      assertReportedLocations(text, [
        {
          field: "description",
          key: "description:",
          fix: "Use a quoted single-line string.",
        },
      ]);
    });

    await t.test(
      `${style} block correction tracks later fields one at a time`,
      async (t) => {
        let text = document(
          'description: "Résumé 🚀 release notes, wrapped into one line."',
        );
        const repoFix =
          "Use github.com/owner/repository in lowercase, with no URL scheme.";
        const fingerprintFix =
          "Use sha256: followed by exactly 64 lowercase hexadecimal characters.";

        await t.test(
          "repo and nested tool errors point to their current source keys",
          () => {
            assertReportedLocations(text, [
              { field: "items[0].repo", key: "repo:", fix: repoFix },
              {
                field: "items[1].tools[0].fingerprint",
                key: "fingerprint:",
                fix: fingerprintFix,
              },
            ]);
          },
        );

        text = text.replace(
          "repo: ../private",
          "repo: github.com/example-org/private",
        );
        await t.test(
          "after the skill correction only the nested tool remains",
          () => {
            assertReportedLocations(text, [
              {
                field: "items[1].tools[0].fingerprint",
                key: "fingerprint:",
                fix: fingerprintFix,
              },
            ]);
          },
        );

        text = text.replace(
          'fingerprint: "not-a-fingerprint"',
          `fingerprint: "${VALID_FINGERPRINT}"`,
        );
        await t.test(
          "the last correction yields the complete valid belt",
          () => {
            const result = readBelt(text, "portable");
            assert.equal(result.ok, true);
            assert.equal(
              result.belt.description,
              "Résumé 🚀 release notes, wrapped into one line.",
            );
          },
        );
      },
    );
  }
});
