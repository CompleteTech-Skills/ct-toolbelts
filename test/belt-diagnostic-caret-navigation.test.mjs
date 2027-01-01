import test from "node:test";
import assert from "node:assert/strict";
import { readBeltWithDiagnosticSelections } from "../packages/core/src/belt-diagnostic-selection-range.ts";
import {
  indexBeltDiagnosticsForCaret,
  diagnosticsAtCaret,
  nextDiagnosticFromCaret,
  previousDiagnosticFromCaret,
} from "../packages/core/src/belt-diagnostic-caret-navigation.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;

test("valid document has empty spans and explicit boundary navigation", () => {
  const yaml = [
    "format_version: 1",
    "name: valid-belt",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${VALID_COMMIT}`,
    "",
  ].join("\n");

  const index = indexBeltDiagnosticsForCaret(yaml, "portable");
  assert.equal(index.ok, true);
  assert.equal(index.length, yaml.length);
  assert.deepEqual(index.spans, []);
  assert.deepEqual(index.unlocated, []);

  assert.deepEqual(diagnosticsAtCaret(index, 0), []);
  assert.deepEqual(diagnosticsAtCaret(index, yaml.length), []);

  assert.deepEqual(nextDiagnosticFromCaret(index, 0), {
    span: undefined,
    wrapped: false,
    boundary: "end",
  });
  assert.deepEqual(nextDiagnosticFromCaret(index, 0, { wrap: true }), {
    span: undefined,
    wrapped: false,
    boundary: "end",
  });
  assert.deepEqual(previousDiagnosticFromCaret(index, yaml.length), {
    span: undefined,
    wrapped: false,
    boundary: "start",
  });
  assert.deepEqual(
    previousDiagnosticFromCaret(index, yaml.length, { wrap: true }),
    {
      span: undefined,
      wrapped: false,
      boundary: "start",
    },
  );
});

test("caret inside a field, between two errors on one line, and at exclusive ends", () => {
  const flowLine = `{"format_version": 1, "name": "BAD NAME", "version": "not-semver", "items": [{"kind": "skill", "name": "sample-skill", "repo": "github.com/example-org/sample-skills", "path": "skills/sample-skill", "commit": "${VALID_COMMIT}"}]}`;
  const snapshot = flowLine;
  const index = indexBeltDiagnosticsForCaret(snapshot, "portable");

  assert.equal(index.ok, false);
  assert.equal(index.unlocated.length, 0);
  assert.equal(index.spans.length, 2);

  const [nameSpan, versionSpan] = index.spans;
  assert.equal(nameSpan.kind, "value");
  assert.equal(snapshot.slice(nameSpan.start, nameSpan.end), '"BAD NAME"');
  assert.equal(versionSpan.kind, "value");
  assert.equal(
    snapshot.slice(versionSpan.start, versionSpan.end),
    '"not-semver"',
  );

  // Inside first error span (start and interior)
  assert.deepEqual(
    diagnosticsAtCaret(index, nameSpan.start).map((s) => s.problems[0].field),
    ["name"],
  );
  assert.deepEqual(
    diagnosticsAtCaret(index, nameSpan.start + 3).map(
      (s) => s.problems[0].field,
    ),
    ["name"],
  );

  // Exactly at exclusive end of first error
  assert.deepEqual(diagnosticsAtCaret(index, nameSpan.end), []);
  assert.equal(
    previousDiagnosticFromCaret(index, nameSpan.end).span?.problems[0].field,
    "name",
  );
  assert.equal(
    nextDiagnosticFromCaret(index, nameSpan.end).span?.problems[0].field,
    "version",
  );

  // Strictly between the two errors on the same line
  const between = nameSpan.end + 5;
  assert.ok(between > nameSpan.end && between < versionSpan.start);
  assert.deepEqual(diagnosticsAtCaret(index, between), []);
  assert.equal(
    previousDiagnosticFromCaret(index, between).span?.problems[0].field,
    "name",
  );
  assert.equal(
    nextDiagnosticFromCaret(index, between).span?.problems[0].field,
    "version",
  );

  // Exactly at exclusive end of second error
  assert.deepEqual(diagnosticsAtCaret(index, versionSpan.end), []);
  assert.deepEqual(nextDiagnosticFromCaret(index, versionSpan.end), {
    span: undefined,
    wrapped: false,
    boundary: "end",
  });
  assert.deepEqual(
    nextDiagnosticFromCaret(index, versionSpan.end, { wrap: true }),
    {
      span: nameSpan,
      wrapped: true,
      boundary: "end",
    },
  );

  // Before the first error
  assert.deepEqual(previousDiagnosticFromCaret(index, 0), {
    span: undefined,
    wrapped: false,
    boundary: "start",
  });
  assert.deepEqual(previousDiagnosticFromCaret(index, 0, { wrap: true }), {
    span: versionSpan,
    wrapped: true,
    boundary: "start",
  });

  // Snapshot unchanged
  assert.equal(snapshot, flowLine);
});

test("after a final newline returns no active diagnostic and explicit end boundary", () => {
  const yaml = [
    "format_version: 1",
    "name: BAD NAME",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${VALID_COMMIT}`,
    "",
  ].join("\n");

  const index = indexBeltDiagnosticsForCaret(yaml, "portable");
  assert.equal(index.ok, false);
  assert.equal(index.spans.length, 1);

  const afterNewline = yaml.length;
  assert.deepEqual(diagnosticsAtCaret(index, afterNewline), []);
  assert.deepEqual(nextDiagnosticFromCaret(index, afterNewline), {
    span: undefined,
    wrapped: false,
    boundary: "end",
  });
  assert.deepEqual(
    nextDiagnosticFromCaret(index, afterNewline, { wrap: true }),
    {
      span: index.spans[0],
      wrapped: true,
      boundary: "end",
    },
  );
  assert.deepEqual(previousDiagnosticFromCaret(index, afterNewline), {
    span: index.spans[0],
    wrapped: false,
    boundary: "none",
  });
});

test("handles CRLF and supplementary characters with exact UTF-16 offsets", () => {
  const yaml = [
    "format_version: 1",
    "name: emoji-nav",
    "version: 1.0.0",
    'items: [{kind: tool, server: "🧰🚀 café 日本語", package: "npm:@example-org/alpha@1.0.0", tools: [{name: "bad tool", fingerprint: "bad-fp"}]}]',
    "",
  ].join("\r\n");

  const index = indexBeltDiagnosticsForCaret(yaml, "portable");
  assert.equal(index.ok, false);
  assert.equal(index.spans.length, 3);

  const [serverSpan, toolNameSpan, toolFpSpan] = index.spans;
  assert.equal(serverSpan.kind, "value");
  assert.equal(
    yaml.slice(serverSpan.start, serverSpan.end),
    '"🧰🚀 café 日本語"',
  );
  assert.equal(toolNameSpan.kind, "value");
  assert.equal(yaml.slice(toolNameSpan.start, toolNameSpan.end), '"bad tool"');
  assert.equal(toolFpSpan.kind, "value");
  assert.equal(yaml.slice(toolFpSpan.start, toolFpSpan.end), '"bad-fp"');

  // Inside tool name after supplementary characters
  assert.deepEqual(
    diagnosticsAtCaret(index, toolNameSpan.start + 1).map(
      (s) => s.problems[0].field,
    ),
    ["items[0].tools[0].name"],
  );
  // At exclusive end of tool name
  assert.deepEqual(diagnosticsAtCaret(index, toolNameSpan.end), []);
  // Jumping forward lands on fingerprint
  assert.equal(
    nextDiagnosticFromCaret(index, toolNameSpan.start + 1).span?.problems[0]
      .field,
    "items[0].tools[0].fingerprint",
  );
  // Jumping backward from fingerprint lands on tool name
  assert.equal(
    previousDiagnosticFromCaret(index, toolFpSpan.start + 1).span?.problems[0]
      .field,
    "items[0].tools[0].name",
  );
});

test("prefers precise key/value spans over line fallbacks and retains shared messages", () => {
  // Missing required fields on the item fall back to the item line; bad kind is a precise value span.
  const yaml = [
    "format_version: 1",
    "name: overlap-belt",
    "version: 1.0.0",
    "items:",
    "  - kind: unknown-kind",
  ].join("\n");

  const base = readBeltWithDiagnosticSelections(yaml, "portable");
  assert.equal(base.ok, false);

  const index = indexBeltDiagnosticsForCaret(yaml, "portable");
  assert.equal(index.ok, false);

  const kindStart = yaml.indexOf("unknown-kind");
  const kindEnd = kindStart + "unknown-kind".length;
  const lineStart = yaml.indexOf("  - kind: unknown-kind");

  // Caret on the precise value prefers the value span over any overlapping line fallback.
  const atKind = diagnosticsAtCaret(index, kindStart + 2);
  assert.equal(atKind.length, 1);
  assert.equal(atKind[0].kind, "value");
  assert.equal(atKind[0].start, kindStart);
  assert.equal(atKind[0].end, kindEnd);

  // If multiple diagnostics share the line fallback span, all of them are retained.
  const lineSpans = index.spans.filter(
    (s) => s.kind === "line" && s.start === lineStart,
  );
  const totalIndexed =
    index.spans.reduce((sum, s) => sum + s.problems.length, 0) +
    index.unlocated.length;
  assert.equal(totalIndexed, base.problems.length);

  if (lineSpans.length > 0) {
    assert.ok(lineSpans[0].problems.length >= 1);
    const atLinePrefix = diagnosticsAtCaret(index, lineStart + 1);
    assert.equal(atLinePrefix.length, 1);
    assert.equal(atLinePrefix[0].kind, "line");
    assert.equal(atLinePrefix[0].problems.length, lineSpans[0].problems.length);
  }
});

test("keeps diagnostics without a selection separately in unlocated", () => {
  // Invalid YAML produces diagnostics where line fallback still exists; verify the
  // index partitions every diagnostic without dropping any.
  const hostile = "\t\t: : :\n---\n!custom tag";
  const base = readBeltWithDiagnosticSelections(hostile, "portable");
  assert.equal(base.ok, false);

  const index = indexBeltDiagnosticsForCaret(hostile, "portable");
  assert.equal(index.ok, false);

  const totalIndexed =
    index.spans.reduce((sum, s) => sum + s.problems.length, 0) +
    index.unlocated.length;
  assert.equal(totalIndexed, base.problems.length);

  for (const problem of index.unlocated) {
    assert.equal(problem.selection, undefined);
  }
});

test("reflects local versus portable validation difference", () => {
  const yaml = [
    "format_version: 1",
    "name: local-only-tool",
    "version: 1.0.0",
    "items:",
    "  - kind: tool",
    "    server: local-tools",
    "    tools:",
    "      - name: check_links",
    `        fingerprint: ${VALID_FINGERPRINT}`,
    "",
  ].join("\n");

  const localIndex = indexBeltDiagnosticsForCaret(yaml, "local");
  assert.equal(localIndex.ok, true);
  assert.deepEqual(localIndex.spans, []);

  const portableIndex = indexBeltDiagnosticsForCaret(yaml, "portable");
  assert.equal(portableIndex.ok, false);
  assert.equal(portableIndex.spans.length, 1);
  assert.equal(
    portableIndex.spans[0].problems[0].message,
    "Portable tool servers require an origin.",
  );
  assert.equal(
    nextDiagnosticFromCaret(portableIndex, 0).span?.problems[0].field,
    "items[0]",
  );
});

test("clamps out-of-range and non-finite caret offsets", () => {
  const yaml = [
    "format_version: 1",
    "name: BAD NAME",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${VALID_COMMIT}`,
  ].join("\n");

  const index = indexBeltDiagnosticsForCaret(yaml, "portable");
  assert.equal(index.ok, false);

  assert.deepEqual(diagnosticsAtCaret(index, -50), []);
  assert.deepEqual(diagnosticsAtCaret(index, Number.NaN), []);
  assert.deepEqual(diagnosticsAtCaret(index, yaml.length + 100), []);
  assert.equal(
    nextDiagnosticFromCaret(index, -50).span?.problems[0].field,
    "name",
  );
  assert.equal(
    previousDiagnosticFromCaret(index, yaml.length + 100).span?.problems[0]
      .field,
    "name",
  );
});
