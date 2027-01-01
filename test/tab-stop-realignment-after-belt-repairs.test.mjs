import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  displayColumnAtTabStops,
  readBeltWithDiagnosticTabStopLocations,
} from "../packages/core/src/belt-diagnostic-tab-stop-locations.ts";
import { readBeltWithDiagnosticSelections } from "../packages/core/src/belt-diagnostic-selection-range.ts";

const INVALID_TOOL_NAME = "bad name";
const INVALID_FINGERPRINT = "sha256:bad";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const TAB_WIDTHS = [2, 4, 8];
const REPAIR_NAMES = ["a", "ab", "ok_tool", "check_links_v2"];

function buildJsonBelt(toolName, fingerprint, ending = "\n") {
  return [
    "{",
    '  "format_version": 1,',
    '  "name": "tab-realign",',
    '  "version": "1.0.0",',
    '  "description": "Check 🧰 café 日本語 before release.",',
    '  "items": [',
    `    {"kind": "tool",\t"server": "site-tools",\t"package": "npm:@example-org/site-tools@1.2.3",\t"tools": [{"name": "${toolName}",\t"fingerprint": "${fingerprint}"}]}`,
    "  ]",
    "}",
    "",
  ].join(ending);
}

function expectedBelt(toolName) {
  return {
    format_version: 1,
    name: "tab-realign",
    version: "1.0.0",
    description: "Check 🧰 café 日本語 before release.",
    items: [
      {
        kind: "tool",
        server: "site-tools",
        package: "npm:@example-org/site-tools@1.2.3",
        tools: [
          {
            name: toolName,
            fingerprint: VALID_FINGERPRINT,
          },
        ],
      },
    ],
  };
}

function expectedDisplayColumn(line, column, tabWidth) {
  let display = 1;
  let source = 1;
  for (const ch of line) {
    if (source >= column) break;
    display =
      ch === "\t"
        ? display + tabWidth - ((display - 1) % tabWidth)
        : display + 1;
    source++;
  }
  assert.equal(source, column, "column should be within line bounds");
  return display;
}

function expectedCodePointColumn(line, key) {
  const index = line.indexOf(key);
  assert.notEqual(index, -1, `missing key ${JSON.stringify(key)} on line`);
  return [...line.slice(0, index)].length + 1;
}

function expectedUtf8Offset(source, needle) {
  const index = source.indexOf(needle);
  assert.notEqual(index, -1, `missing ${JSON.stringify(needle)} in source`);
  return Buffer.byteLength(source.slice(0, index), "utf8");
}

function assertNoPartialBelt(result, label) {
  assert.equal(result.ok, false, `${label}: expected failure`);
  assert.equal(
    Object.hasOwn(result, "belt"),
    false,
    `${label}: invalid belt must not yield a partial belt`,
  );
  assert.ok(Array.isArray(result.problems), `${label}: expected problems list`);
}

function findProblem(result, field, label) {
  const problem = result.problems.find((entry) => entry.field === field);
  assert.ok(problem, `${label}: missing problem for ${field}`);
  return problem;
}

for (const [endingName, ending] of [
  ["LF", "\n"],
  ["CRLF", "\r\n"],
]) {
  test(`realigns tab stops, UTF-8 offsets, and selections after repairs (${endingName})`, () => {
    const initialSource = buildJsonBelt(
      INVALID_TOOL_NAME,
      INVALID_FINGERPRINT,
      ending,
    );
    const initialBase = readBelt(initialSource, "portable");
    assertNoPartialBelt(initialBase, `initial base (${endingName})`);
    assert.deepEqual(
      initialBase.problems.map((problem) => problem.field),
      ["items[0].tools[0].name", "items[0].tools[0].fingerprint"],
    );

    const initialSelectionResult = readBeltWithDiagnosticSelections(
      initialSource,
      "portable",
    );
    assertNoPartialBelt(
      initialSelectionResult,
      `initial selection (${endingName})`,
    );
    const initialNameSel = findProblem(
      initialSelectionResult,
      "items[0].tools[0].name",
      `initial selection (${endingName})`,
    );
    assert.equal(initialNameSel.selection?.kind, "value");
    assert.equal(
      initialSource.slice(
        initialNameSel.selection.start,
        initialNameSel.selection.end,
      ),
      `"${INVALID_TOOL_NAME}"`,
    );

    const initialTabResults = TAB_WIDTHS.map((width) =>
      readBeltWithDiagnosticTabStopLocations(initialSource, "portable", width),
    );
    const initialFpByWidth = new Map();
    for (let i = 0; i < TAB_WIDTHS.length; i++) {
      const width = TAB_WIDTHS[i];
      const result = initialTabResults[i];
      assertNoPartialBelt(result, `initial tab width ${width} (${endingName})`);
      const lineText = initialSource.split(ending)[6];
      const fpProblem = findProblem(
        result,
        "items[0].tools[0].fingerprint",
        `initial tab width ${width} (${endingName})`,
      );
      const expectedColumn = expectedCodePointColumn(lineText, '"fingerprint"');
      const expectedDisplay = expectedDisplayColumn(
        lineText,
        expectedColumn,
        width,
      );
      assert.equal(fpProblem.line, 7);
      assert.equal(fpProblem.column, expectedColumn);
      assert.equal(fpProblem.displayColumn, expectedDisplay);
      assert.equal(
        fpProblem.displayColumn,
        displayColumnAtTabStops(lineText, expectedColumn, width),
      );
      assert.equal(fpProblem.marker, `${" ".repeat(expectedDisplay - 1)}^`);
      assert.equal(
        fpProblem.byteOffset,
        expectedUtf8Offset(initialSource, '"fingerprint":'),
      );
      initialFpByWidth.set(width, fpProblem);
    }

    // Track display-column shifts across repairs to confirm tabs realign.
    const observedShifts = new Set();

    for (const repairedName of REPAIR_NAMES) {
      const repairedSource = buildJsonBelt(
        repairedName,
        INVALID_FINGERPRINT,
        ending,
      );
      const repairedLine = repairedSource.split(ending)[6];
      const expectedFpKey = '"fingerprint":';
      const expectedFpValue = `"${INVALID_FINGERPRINT}"`;
      const expectedFpCharIndex = repairedSource.indexOf(expectedFpKey);
      const expectedFpByteOffset = expectedUtf8Offset(
        repairedSource,
        expectedFpKey,
      );
      assert.ok(
        expectedFpByteOffset > expectedFpCharIndex,
        "multibyte description should push UTF-8 byte offset past UTF-16 index",
      );

      const expectedColumn = expectedCodePointColumn(
        repairedLine,
        '"fingerprint"',
      );
      const expectedSelStart = repairedSource.indexOf(expectedFpValue);
      const expectedSelEnd = expectedSelStart + expectedFpValue.length;

      const base = readBelt(repairedSource, "portable");
      assertNoPartialBelt(base, `repair ${repairedName} base (${endingName})`);
      assert.deepEqual(
        base.problems.map((problem) => problem.field),
        ["items[0].tools[0].fingerprint"],
      );

      const selectionResult = readBeltWithDiagnosticSelections(
        repairedSource,
        "portable",
      );
      assertNoPartialBelt(
        selectionResult,
        `repair ${repairedName} selection (${endingName})`,
      );
      const selectedProblem = findProblem(
        selectionResult,
        "items[0].tools[0].fingerprint",
        `repair ${repairedName} selection (${endingName})`,
      );
      assert.equal(selectedProblem.line, 7);
      assert.equal(selectedProblem.column, expectedColumn);
      assert.equal(selectedProblem.selection?.kind, "value");
      assert.equal(selectedProblem.selection?.start, expectedSelStart);
      assert.equal(selectedProblem.selection?.end, expectedSelEnd);
      assert.equal(
        repairedSource.slice(
          selectedProblem.selection.start,
          selectedProblem.selection.end,
        ),
        expectedFpValue,
      );

      const tabProblems = TAB_WIDTHS.map((width) => {
        const result = readBeltWithDiagnosticTabStopLocations(
          repairedSource,
          "portable",
          width,
        );
        assertNoPartialBelt(
          result,
          `repair ${repairedName} width ${width} (${endingName})`,
        );
        assert.equal(result.problems.length, 1);

        const problem = findProblem(
          result,
          "items[0].tools[0].fingerprint",
          `repair ${repairedName} width ${width} (${endingName})`,
        );
        const expectedDisplay = expectedDisplayColumn(
          repairedLine,
          expectedColumn,
          width,
        );

        assert.equal(problem.line, 7);
        assert.equal(problem.column, expectedColumn);
        assert.equal(problem.byteOffset, expectedFpByteOffset);
        assert.ok(
          Buffer.from(repairedSource, "utf8")
            .subarray(problem.byteOffset)
            .toString("utf8")
            .startsWith('"fingerprint"'),
        );
        assert.equal(problem.displayColumn, expectedDisplay);
        assert.equal(
          problem.displayColumn,
          displayColumnAtTabStops(repairedLine, expectedColumn, width),
        );
        assert.equal(problem.marker, `${" ".repeat(expectedDisplay - 1)}^`);

        const delta =
          problem.displayColumn - initialFpByWidth.get(width).displayColumn;
        observedShifts.add(`${width}:${delta}`);
        return problem;
      });

      // Changing tab width must affect only presentation fields.
      const ref = tabProblems[0];
      for (const candidate of tabProblems.slice(1)) {
        assert.equal(candidate.field, ref.field);
        assert.equal(candidate.line, ref.line);
        assert.equal(candidate.column, ref.column);
        assert.equal(candidate.byteOffset, ref.byteOffset);
        assert.equal(candidate.message, ref.message);
        assert.equal(candidate.fix, ref.fix);
      }

      // Final correction after this replacement must yield the expected items.
      const finalSource = buildJsonBelt(
        repairedName,
        VALID_FINGERPRINT,
        ending,
      );
      const expected = expectedBelt(repairedName);
      const finalBase = readBelt(finalSource, "portable");
      assert.equal(finalBase.ok, true);
      assert.deepEqual(finalBase.belt, expected);

      const finalSelection = readBeltWithDiagnosticSelections(
        finalSource,
        "portable",
      );
      assert.equal(finalSelection.ok, true);
      assert.deepEqual(finalSelection.belt, expected);

      for (const width of TAB_WIDTHS) {
        const finalTab = readBeltWithDiagnosticTabStopLocations(
          finalSource,
          "portable",
          width,
        );
        assert.equal(finalTab.ok, true);
        assert.deepEqual(finalTab.belt, expected);
      }
    }

    assert.ok(
      observedShifts.size > TAB_WIDTHS.length,
      "different-length repairs should produce varied display-column shifts across tab widths",
    );
  });
}
