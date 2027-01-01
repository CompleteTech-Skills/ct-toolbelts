import test from "node:test";
import assert from "node:assert/strict";
import { readBeltWithDiagnosticSelections } from "../packages/core/src/belt-diagnostic-selection-range.ts";
import {
  displayColumnAtTabStops,
  readBeltWithDiagnosticTabStopLocations,
} from "../packages/core/src/belt-diagnostic-tab-stop-locations.ts";

const TAB_WIDTHS = [2, 8];
const VALID_FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const VALID_FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const INVALID_SERVER_A = "'alpha-1\t🧰'";
const REPAIRED_SERVER_A = "'alpha-1'";
const INVALID_SERVER_B = "'beta-1\t𐐷'";
const REPAIRED_SERVER_B = "'beta-1'";
const INVALID_TOOL_NAME = "'bad name'";
const REPAIRED_TOOL_NAME = "'check_links_ok'";
const INVALID_FINGERPRINT = "sha256:not-a-valid-hex";

function splitLinesPreservingOffsets(text) {
  const lines = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\r" || ch === "\n") {
      lines.push({ start, end: i, text: text.slice(start, i) });
      if (ch === "\r" && text[i + 1] === "\n") {
        i++;
      }
      start = i + 1;
    }
  }
  lines.push({ start, end: text.length, text: text.slice(start) });
  return lines;
}

function expandPrefixColumn(line, codePointColumn, tabWidth) {
  let displayCol = 1;
  let sourceCol = 1;
  for (const ch of line) {
    if (sourceCol >= codePointColumn) break;
    if (ch === "\t") {
      displayCol += tabWidth - ((displayCol - 1) % tabWidth);
    } else {
      displayCol += 1;
    }
    sourceCol += 1;
  }
  assert.equal(
    sourceCol,
    codePointColumn,
    `column ${codePointColumn} exceeds line length ${sourceCol}`,
  );
  return displayCol;
}

function codePointColumnOf(line, needle) {
  const idx = line.indexOf(needle);
  assert.notEqual(idx, -1, `could not find ${JSON.stringify(needle)} in line`);
  return [...line.slice(0, idx)].length + 1;
}

function assertNoPartialBelt(result, label) {
  assert.equal(result.ok, false, `${label}: expected failure`);
  assert.equal(
    Object.hasOwn(result, "belt"),
    false,
    `${label}: must not return a partial belt`,
  );
  assert.ok(Array.isArray(result.problems), `${label}: expected problems`);
}

function problemKey(problem) {
  return `${problem.field}@${problem.line}:${problem.column ?? "none"}`;
}

function assertDiagnosticsMatchByLocationAndField(
  selectedResult,
  tabResult,
  label,
) {
  assert.equal(
    selectedResult.problems.length,
    tabResult.problems.length,
    `${label}: problem count mismatch`,
  );

  const tabByKey = new Map(
    tabResult.problems.map((problem) => [problemKey(problem), problem]),
  );
  assert.equal(
    tabByKey.size,
    tabResult.problems.length,
    `${label}: duplicate location/field keys`,
  );

  for (const selected of selectedResult.problems) {
    const key = problemKey(selected);
    const located = tabByKey.get(key);
    assert.ok(located, `${label}: missing tab-stop problem for ${key}`);
    assert.equal(located.field, selected.field);
    assert.equal(located.line, selected.line);
    assert.equal(located.column, selected.column);
    assert.equal(located.message, selected.message);
    assert.equal(located.fix, selected.fix);
  }
}

function buildBeltSource({
  firstServer = INVALID_SERVER_A,
  firstToolName = INVALID_TOOL_NAME,
  secondServer = INVALID_SERVER_B,
  secondFingerprint = INVALID_FINGERPRINT,
}) {
  // Mixes CRLF, LF, and CR endings, puts tabs and astral characters inside
  // single-quoted text before invalid values, and repeats the same tool keys
  // across two items.
  const lines = [
    "format_version: 1",
    "name: tab-width-select",
    "version: 1.0.0",
    "description: 'Check 🧰 and 𐐷 before release.'",
    "items:",
    `  - {kind: tool, server: ${firstServer}, package: npm:@example-org/alpha@1.2.3, tools: [{name: ${firstToolName}, fingerprint: ${VALID_FINGERPRINT_A}}]}`,
    `  - {kind: tool, server: ${secondServer}, package: npm:@example-org/beta@2.0.0, tools: [{name: check_docs, fingerprint: ${secondFingerprint}}]}`,
    "",
  ];
  const endings = ["\r\n", "\n", "\r", "\r\n", "\n", "\r", "\r\n"];
  let out = "";
  for (let i = 0; i < lines.length; i++) {
    out += lines[i];
    if (i < endings.length) out += endings[i];
  }
  return out;
}

function expectedValuesFor(source, problems) {
  return problems.map((problem) => ({
    field: problem.field,
    line: problem.line,
    kind: problem.selection?.kind,
    text: source.slice(problem.selection.start, problem.selection.end),
  }));
}

test("diagnostic selections stay aligned across tab widths with tabs in quotes, repeated keys, astral chars, and mixed line endings", () => {
  const source = buildBeltSource({});
  const lines = splitLinesPreservingOffsets(source);

  const selectedResult = readBeltWithDiagnosticSelections(source, "portable");
  assertNoPartialBelt(selectedResult, "selections");
  assert.deepEqual(expectedValuesFor(source, selectedResult.problems), [
    {
      field: "items[0].server",
      line: 6,
      kind: "value",
      text: INVALID_SERVER_A,
    },
    {
      field: "items[0].tools[0].name",
      line: 6,
      kind: "value",
      text: INVALID_TOOL_NAME,
    },
    {
      field: "items[1].server",
      line: 7,
      kind: "value",
      text: INVALID_SERVER_B,
    },
    {
      field: "items[1].tools[0].fingerprint",
      line: 7,
      kind: "value",
      text: INVALID_FINGERPRINT,
    },
  ]);

  // Verify line-level columns against independently computed code-point offsets.
  assert.equal(
    selectedResult.problems[0].column,
    codePointColumnOf(lines[5].text, `server: ${INVALID_SERVER_A}`),
  );
  assert.equal(
    selectedResult.problems[1].column,
    codePointColumnOf(lines[5].text, `name: ${INVALID_TOOL_NAME}`),
  );
  assert.equal(
    selectedResult.problems[2].column,
    codePointColumnOf(lines[6].text, `server: ${INVALID_SERVER_B}`),
  );
  assert.equal(
    selectedResult.problems[3].column,
    codePointColumnOf(lines[6].text, `fingerprint: ${INVALID_FINGERPRINT}`),
  );

  const tabResults = TAB_WIDTHS.map((width) => ({
    width,
    result: readBeltWithDiagnosticTabStopLocations(source, "portable", width),
  }));

  for (const { width, result } of tabResults) {
    assertNoPartialBelt(result, `tab width ${width}`);
    assertDiagnosticsMatchByLocationAndField(
      selectedResult,
      result,
      `tab width ${width}`,
    );

    for (const problem of result.problems) {
      const lineText = lines[problem.line - 1].text;
      const expectedDisplay = expandPrefixColumn(
        lineText,
        problem.column,
        width,
      );
      assert.equal(problem.displayColumn, expectedDisplay);
      assert.equal(
        problem.displayColumn,
        displayColumnAtTabStops(lineText, problem.column, width),
      );
      assert.equal(problem.marker, `${" ".repeat(expectedDisplay - 1)}^`);
    }
  }

  // Tabs inside quoted text before the invalid values shift displayColumn
  // between tab widths 2 and 8, while source columns and byte offsets stay fixed.
  const [narrow, wide] = tabResults;
  for (const field of [
    "items[0].tools[0].name",
    "items[1].tools[0].fingerprint",
  ]) {
    const pNarrow = narrow.result.problems.find((p) => p.field === field);
    const pWide = wide.result.problems.find((p) => p.field === field);
    assert.ok(pNarrow && pWide, `missing ${field}`);
    assert.notEqual(
      pNarrow.displayColumn,
      pWide.displayColumn,
      `expected tab width to shift displayColumn for ${field}`,
    );
    assert.equal(pNarrow.column, pWide.column);
    assert.equal(pNarrow.byteOffset, pWide.byteOffset);
  }
});

test("repairing the first error preserves remaining selections and tab-expanded columns against revised text", () => {
  const initialSource = buildBeltSource({});
  const initialSelected = readBeltWithDiagnosticSelections(
    initialSource,
    "portable",
  );
  assertNoPartialBelt(initialSelected, "initial");
  const firstProblem = initialSelected.problems[0];
  assert.equal(firstProblem.field, "items[0].server");
  assert.equal(firstProblem.selection?.kind, "value");

  // Repair the first error using the reported selection range itself.
  const revisedSource =
    initialSource.slice(0, firstProblem.selection.start) +
    REPAIRED_SERVER_A +
    initialSource.slice(firstProblem.selection.end);
  const revisedLines = splitLinesPreservingOffsets(revisedSource);

  const revisedSelected = readBeltWithDiagnosticSelections(
    revisedSource,
    "portable",
  );
  assertNoPartialBelt(revisedSelected, "after repairing first error");
  assert.deepEqual(expectedValuesFor(revisedSource, revisedSelected.problems), [
    {
      field: "items[0].tools[0].name",
      line: 6,
      kind: "value",
      text: INVALID_TOOL_NAME,
    },
    {
      field: "items[1].server",
      line: 7,
      kind: "value",
      text: INVALID_SERVER_B,
    },
    {
      field: "items[1].tools[0].fingerprint",
      line: 7,
      kind: "value",
      text: INVALID_FINGERPRINT,
    },
  ]);

  // Every remaining selection must shift by the exact UTF-16 length delta of the repair.
  const lengthDelta = REPAIRED_SERVER_A.length - INVALID_SERVER_A.length;
  for (let i = 0; i < revisedSelected.problems.length; i++) {
    const before = initialSelected.problems[i + 1];
    const after = revisedSelected.problems[i];
    assert.equal(after.field, before.field);
    assert.equal(after.selection.start, before.selection.start + lengthDelta);
    assert.equal(after.selection.end, before.selection.end + lengthDelta);
  }

  for (const width of TAB_WIDTHS) {
    const tabResult = readBeltWithDiagnosticTabStopLocations(
      revisedSource,
      "portable",
      width,
    );
    assertNoPartialBelt(tabResult, `revised tab width ${width}`);
    assertDiagnosticsMatchByLocationAndField(
      revisedSelected,
      tabResult,
      `revised tab width ${width}`,
    );

    for (const problem of tabResult.problems) {
      const lineText = revisedLines[problem.line - 1].text;
      const expectedDisplay = expandPrefixColumn(
        lineText,
        problem.column,
        width,
      );
      assert.equal(problem.displayColumn, expectedDisplay);
      assert.equal(problem.marker, `${" ".repeat(expectedDisplay - 1)}^`);
    }
  }

  // Repair all remaining errors and verify a clean load.
  const finalSource = buildBeltSource({
    firstServer: REPAIRED_SERVER_A,
    firstToolName: REPAIRED_TOOL_NAME,
    secondServer: REPAIRED_SERVER_B,
    secondFingerprint: VALID_FINGERPRINT_B,
  });

  const finalSelected = readBeltWithDiagnosticSelections(
    finalSource,
    "portable",
  );
  assert.equal(finalSelected.ok, true);
  assert.equal(finalSelected.belt.items[0].server, "alpha-1");
  assert.equal(finalSelected.belt.items[0].tools[0].name, "check_links_ok");
  assert.equal(finalSelected.belt.items[1].server, "beta-1");
  assert.equal(
    finalSelected.belt.items[1].tools[0].fingerprint,
    VALID_FINGERPRINT_B,
  );

  for (const width of TAB_WIDTHS) {
    const finalTab = readBeltWithDiagnosticTabStopLocations(
      finalSource,
      "portable",
      width,
    );
    assert.equal(finalTab.ok, true);
    assert.deepEqual(finalTab.belt, finalSelected.belt);
  }
});

test("syntax errors retain line fallback selections and match across tab widths", () => {
  const brokenSource = [
    "format_version: 1",
    'name: "tab\t🧰\tsyntax"',
    'version: "1.0.0"',
    'description: "unterminated\t𐐷 quote',
    "items: []",
    "",
  ].join("\r\n");
  const lines = splitLinesPreservingOffsets(brokenSource);

  const selectedResult = readBeltWithDiagnosticSelections(
    brokenSource,
    "portable",
  );
  assertNoPartialBelt(selectedResult, "syntax error selections");
  assert.ok(selectedResult.problems.length >= 1);

  for (const problem of selectedResult.problems) {
    assert.equal(
      problem.selection?.kind,
      "line",
      `expected line fallback for syntax error on line ${problem.line}`,
    );
    const line = lines[problem.line - 1];
    assert.ok(line, `reported line ${problem.line} must exist`);
    assert.equal(problem.selection.start, line.start);
    assert.equal(problem.selection.end, line.end);
    assert.equal(
      brokenSource.slice(problem.selection.start, problem.selection.end),
      line.text,
    );
  }

  for (const width of TAB_WIDTHS) {
    const tabResult = readBeltWithDiagnosticTabStopLocations(
      brokenSource,
      "portable",
      width,
    );
    assertNoPartialBelt(tabResult, `syntax error tab width ${width}`);
    assertDiagnosticsMatchByLocationAndField(
      selectedResult,
      tabResult,
      `syntax error tab width ${width}`,
    );

    for (const problem of tabResult.problems) {
      if (problem.column !== undefined) {
        const lineText = lines[problem.line - 1].text;
        const expectedDisplay = expandPrefixColumn(
          lineText,
          problem.column,
          width,
        );
        assert.equal(problem.displayColumn, expectedDisplay);
        assert.equal(problem.marker, `${" ".repeat(expectedDisplay - 1)}^`);
      }
    }
  }
});
