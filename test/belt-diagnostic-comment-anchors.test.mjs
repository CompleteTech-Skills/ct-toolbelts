import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareBeltDiagnosticCommentAnchors } from "../packages/core/src/belt-diagnostic-comment-anchors.ts";

const base = [
  "format_version: 1",
  "name: anchors",
  "version: bad-version # invalid version",
  "items:",
  "  - kind: tool",
  "    server: site-tools",
  "    package: npm:site-tools@1.0.0",
  "    tools:",
  "      - name: check_links",
  '        fingerprint: "sha256:#quoted-hash" # invalid fingerprint',
  "      - name: check_other",
  '        fingerprint: "sha256:#quoted-hash" # invalid fingerprint',
].join("\n");

function assertCurrentEntriesResolve(text, comparison) {
  const fresh = readBelt(text, "portable");
  const diagnostics = fresh.ok ? [] : fresh.problems;
  for (const item of [
    ...comparison.unchanged,
    ...comparison.moved,
    ...comparison.uncertain,
    ...comparison.added,
  ]) {
    const match = diagnostics.find(
      (problem) =>
        problem.line === item.line &&
        problem.field === item.field &&
        problem.message === item.message &&
        problem.fix === item.fix,
    );
    assert.ok(match, `line ${item.line} should resolve to ${item.field}`);
  }
}

test("pairs comment and blank-line edits, preserving quoted hashes and nested fields", () => {
  const edited = [
    "# header note",
    "format_version: 1",
    "name: anchors",
    "",
    "# note before version",
    "version: bad-version # still invalid",
    "items:",
    "  - kind: tool",
    "    server: site-tools",
    "    package: npm:site-tools@1.0.0",
    "    tools:",
    "      - name: check_links",
    '        fingerprint: "sha256:#quoted-hash" # still invalid',
    "      # comment between nested tools",
    "      - name: check_other",
    '        fingerprint: "sha256:#quoted-hash" # still invalid',
  ].join("\n");
  const comparison = compareBeltDiagnosticCommentAnchors(
    base,
    edited,
    "portable",
  );
  assert.equal(comparison.moved.length, 3);
  assert.deepEqual(
    comparison.moved.map(({ field, previousLine, line }) => [
      field,
      previousLine,
      line,
    ]),
    [
      ["version", 3, 6],
      ["items[0].tools[0].fingerprint", 10, 13],
      ["items[0].tools[1].fingerprint", 12, 16],
    ],
  );
  assert.equal(comparison.uncertain.length, 0);
  assertCurrentEntriesResolve(edited, comparison);
});

test("uses CRLF line numbers and does not confuse repeated nested values", () => {
  const edited = `# inserted\r\n${base.replaceAll("\n", "\r\n")}`;
  const comparison = compareBeltDiagnosticCommentAnchors(
    base,
    edited,
    "portable",
  );
  assert.equal(comparison.moved.length, 3);
  assert.deepEqual(
    comparison.moved.map(({ field }) => field),
    [
      "version",
      "items[0].tools[0].fingerprint",
      "items[0].tools[1].fingerprint",
    ],
  );
  assertCurrentEntriesResolve(edited, comparison);
});

test("matches duplicate diagnostics after comment insertion while returning fresh fixes", () => {
  const duplicate = [
    "format_version: 1",
    "name: duplicate-anchors",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: first",
    "    repo: github.com/example-org/skills",
    "    path: skills/guide",
    "    commit: 0123456789abcdef0123456789abcdef01234567",
    "  - kind: skill",
    "    name: second",
    "    repo: github.com/example-org/skills",
    "    path: skills/guide",
    "    commit: 0123456789abcdef0123456789abcdef01234567",
  ].join("\n");
  const edited = `# inserted comment\n${duplicate}`;
  const comparison = compareBeltDiagnosticCommentAnchors(
    duplicate,
    edited,
    "portable",
  );
  const repeated = comparison.moved.find(
    (item) => item.message === "Skill repository and path are repeated.",
  );
  assert.ok(repeated);
  assert.equal(repeated.previousLine, 10);
  assert.equal(repeated.line, 11);
  assert.match(repeated.fix, /line 6/);
  assert.equal(comparison.uncertain.length, 0);
  assertCurrentEntriesResolve(edited, comparison);
});

test("keeps changed values as uncertain and comments before missing-field anchors useful", () => {
  const before = [
    "format_version: 1",
    "name: missing-anchor",
    "version: bad-version",
    "items:",
    "  - kind: skill",
    "    name: missing-path",
    "    repo: github.com/example-org/skills",
    "    commit: short",
  ].join("\n");
  const after = [
    "# comment",
    "format_version: 1",
    "name: missing-anchor",
    "version: a-different-bad-version",
    "items:",
    "  # inserted before missing path diagnostic context",
    "  - kind: skill",
    "    name: missing-path",
    "    repo: github.com/example-org/skills",
    "    commit: short",
  ].join("\n");
  const comparison = compareBeltDiagnosticCommentAnchors(
    before,
    after,
    "portable",
  );
  const changed = comparison.uncertain.find((item) => item.field === "version");
  assert.ok(changed);
  assert.equal(changed.previousLine, 3);
  assert.equal(changed.line, 4);
  assert.match(changed.fix, /SemVer/);
  const missing = comparison.moved.find(
    (item) => item.field === "items[0].path",
  );
  assert.ok(missing);
  assert.equal(missing.previousLine, 5);
  assert.equal(missing.line, 7);
  assertCurrentEntriesResolve(after, comparison);
});
