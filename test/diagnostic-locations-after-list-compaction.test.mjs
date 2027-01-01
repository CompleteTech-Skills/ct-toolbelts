import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readBeltWithDiagnosticColumns } from "../packages/core/src/belt-diagnostic-column-locator.ts";
import { readBeltWithDiagnosticSelections } from "../packages/core/src/belt-diagnostic-selection-range.ts";
import { readBeltWithDiagnosticByteLocations } from "../packages/core/src/belt-diagnostic-byte-locations.ts";
import { compareBeltCorrectionSession } from "../packages/core/src/belt-correction-session.ts";
import { trackBeltDiagnosticEdits } from "../packages/core/src/belt-diagnostic-edit-tracking.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FP = `sha256:${"a".repeat(64)}`;
const BAD_FP_ALPHA = "sha256:bad-alpha";
const BAD_FP_BETA = "sha256:bad-beta";
const FP_FIX_PATTERN =
  /sha256: followed by exactly 64 lowercase hexadecimal characters/;
const DESCRIPTION = "Line one: café naïve 🚀\nLine two: 日本語 — résumé";
const TASK_TEXT = "verify résumé — 🔧";

function makeSkillItem(name) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit: VALID_COMMIT,
  };
}

function makeBeltData({
  includePrelude = true,
  fixAlpha = false,
  fixBeta = false,
} = {}) {
  const items = [];
  if (includePrelude) {
    items.push(makeSkillItem("prelude-entry"));
  }
  for (let i = 1; i <= 8; i++) {
    items.push(makeSkillItem(`filler-${i}`));
  }
  // Two adjacent tool groups with distinct servers but repeated tool names.
  items.push({
    kind: "tool",
    server: "alpha-tools",
    package: "npm:@example-org/alpha-tools@1.0.0",
    tools: [
      {
        name: "shared-fetch",
        fingerprint: fixAlpha ? VALID_FP : BAD_FP_ALPHA,
      },
      {
        name: "shared-check",
        fingerprint: VALID_FP,
      },
    ],
  });
  items.push({
    kind: "tool",
    server: "beta-tools",
    package: "npm:@example-org/beta-tools@1.0.0",
    tools: [
      {
        name: "shared-fetch",
        fingerprint: VALID_FP,
      },
      {
        name: "shared-check",
        fingerprint: fixBeta ? VALID_FP : BAD_FP_BETA,
      },
    ],
  });

  return {
    format_version: 1,
    name: "list-compaction-check",
    version: "1.0.0",
    description: DESCRIPTION,
    tasks: [TASK_TEXT],
    items,
  };
}

function renderBlockYaml(belt, eol = "\n") {
  const lines = [
    "format_version: 1",
    `name: ${belt.name}`,
    `version: ${JSON.stringify(belt.version)}`,
    `description: ${JSON.stringify(belt.description)}`,
    "tasks:",
    ...belt.tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "# Non-ASCII note before items: café 日本語 🚀",
    "items:",
  ];

  const fieldLines = new Map();
  belt.items.forEach((item, itemIndex) => {
    if (item.kind === "skill") {
      lines.push("  - kind: skill");
      lines.push(`    name: ${item.name}`);
      lines.push(`    repo: ${item.repo}`);
      lines.push(`    path: ${item.path}`);
      lines.push(`    commit: ${item.commit}`);
      return;
    }

    lines.push("  - kind: tool");
    lines.push(`    server: ${item.server}`);
    lines.push(`    package: ${item.package}`);
    lines.push("    tools:");
    item.tools.forEach((tool, toolIndex) => {
      lines.push(`      - name: ${tool.name}`);
      fieldLines.set(
        `items[${itemIndex}].tools[${toolIndex}].name`,
        lines.length,
      );
      lines.push(`        fingerprint: ${JSON.stringify(tool.fingerprint)}`);
      fieldLines.set(
        `items[${itemIndex}].tools[${toolIndex}].fingerprint`,
        lines.length,
      );
    });
  });

  return {
    text: `${lines.join(eol)}${eol}`,
    fieldLines,
    valueText: (value) => JSON.stringify(value),
  };
}

function renderPrettyJson(belt) {
  const text = `${JSON.stringify(belt, null, 2)}\n`;
  const lines = text.split("\n");
  const fieldLines = new Map();

  let itemIndex = -1;
  let toolIndex = -1;
  let inTools = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === "    {") {
      itemIndex++;
      inTools = false;
      toolIndex = -1;
    } else if (line.includes('"tools": [')) {
      inTools = true;
    } else if (inTools && line === "        {") {
      toolIndex++;
    } else if (inTools && line.includes('"fingerprint": ')) {
      fieldLines.set(
        `items[${itemIndex}].tools[${toolIndex}].fingerprint`,
        i + 1,
      );
    }
  }

  return {
    text,
    fieldLines,
    valueText: (value) => JSON.stringify(value),
  };
}

function renderCompactJson(belt) {
  const text = JSON.stringify(belt);
  const fieldLines = new Map();
  belt.items.forEach((item, itemIndex) => {
    if (item.kind === "tool") {
      item.tools.forEach((_tool, toolIndex) => {
        fieldLines.set(
          `items[${itemIndex}].tools[${toolIndex}].fingerprint`,
          1,
        );
      });
    }
  });
  return {
    text,
    fieldLines,
    valueText: (value) => JSON.stringify(value),
  };
}

function lineAndColumnToUtf16Offset(text, lineNumber, column) {
  const lines = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\r" || ch === "\n") {
      lines.push({ start, end: i });
      if (ch === "\r" && text[i + 1] === "\n") i++;
      start = i + 1;
    }
  }
  lines.push({ start, end: text.length });

  const line = lines[lineNumber - 1];
  assert.ok(line, `line ${lineNumber} must exist`);
  let offset = line.start;
  let currentColumn = 1;
  while (currentColumn < column && offset < line.end) {
    const cp = text.codePointAt(offset);
    offset += cp > 0xffff ? 2 : 1;
    currentColumn++;
  }
  assert.equal(
    currentColumn,
    column,
    `column ${column} must exist on line ${lineNumber}`,
  );
  return offset;
}

function assertInvalidRevision(rendered, expectedEntries, label) {
  const { text, fieldLines, valueText } = rendered;
  const plain = readBelt(text, "portable");
  const withColumns = readBeltWithDiagnosticColumns(text, "portable");
  const withSelections = readBeltWithDiagnosticSelections(text, "portable");
  const withBytes = readBeltWithDiagnosticByteLocations(text, "portable");

  for (const [apiName, result] of [
    ["readBelt", plain],
    ["readBeltWithDiagnosticColumns", withColumns],
    ["readBeltWithDiagnosticSelections", withSelections],
    ["readBeltWithDiagnosticByteLocations", withBytes],
  ]) {
    assert.equal(result.ok, false, `${label} (${apiName}): expected failure`);
    assert.equal(
      "belt" in result,
      false,
      `${label} (${apiName}): must not expose partial belt`,
    );
    assert.equal(
      result.problems.length,
      expectedEntries.length,
      `${label} (${apiName}): problem count mismatch`,
    );
  }

  const encoder = new TextEncoder();
  const fullBytes = encoder.encode(text);

  expectedEntries.forEach((expected, index) => {
    const p = plain.problems[index];
    const colP = withColumns.problems[index];
    const selP = withSelections.problems[index];
    const byteP = withBytes.problems[index];
    const expectedLine = fieldLines.get(expected.field);
    const expectedSubstring = valueText(expected.value);

    assert.equal(p.field, expected.field, `${label}: plain field mismatch`);
    assert.equal(
      p.line,
      expectedLine,
      `${label}: plain line mismatch for ${expected.field}`,
    );
    assert.match(p.fix, FP_FIX_PATTERN, `${label}: fix guidance mismatch`);

    assert.equal(colP.field, expected.field);
    assert.equal(colP.line, expectedLine);
    assert.ok(
      Number.isInteger(colP.column) && colP.column >= 1,
      `${label}: expected positive integer column for ${expected.field}`,
    );

    const keyOffset = lineAndColumnToUtf16Offset(text, colP.line, colP.column);
    const keySlice = text.slice(keyOffset, keyOffset + 15);
    assert.match(
      keySlice,
      /^"?fingerprint"?:/,
      `${label}: column ${colP.column} on line ${colP.line} pointed to ${JSON.stringify(keySlice)}`,
    );

    assert.ok(
      selP.selection,
      `${label}: missing selection for ${expected.field}`,
    );
    assert.equal(
      selP.selection.kind,
      "value",
      `${label}: expected value selection`,
    );
    const actualSubstring = text.slice(
      selP.selection.start,
      selP.selection.end,
    );
    assert.equal(
      actualSubstring,
      expectedSubstring,
      `${label}: selection substring mismatch for ${expected.field}`,
    );
    assert.equal(selP.fix, p.fix);

    assert.ok(
      Number.isInteger(byteP.byteOffset) && byteP.byteOffset >= 0,
      `${label}: missing byteOffset for ${expected.field}`,
    );
    const expectedByteOffset = encoder.encode(text.slice(0, keyOffset)).length;
    assert.equal(
      byteP.byteOffset,
      expectedByteOffset,
      `${label}: UTF-8 byteOffset mismatch for ${expected.field}`,
    );
    const byteSlice = new TextDecoder().decode(
      fullBytes.slice(byteP.byteOffset, byteP.byteOffset + 15),
    );
    assert.match(
      byteSlice,
      /^"?fingerprint"?:/,
      `${label}: byteOffset ${byteP.byteOffset} pointed to ${JSON.stringify(byteSlice)}`,
    );
  });

  return plain;
}

function assertCleanRevision(rendered, label) {
  const { text } = rendered;
  const plain = readBelt(text, "portable");
  const withColumns = readBeltWithDiagnosticColumns(text, "portable");
  const withSelections = readBeltWithDiagnosticSelections(text, "portable");
  const withBytes = readBeltWithDiagnosticByteLocations(text, "portable");

  for (const [apiName, result] of [
    ["readBelt", plain],
    ["readBeltWithDiagnosticColumns", withColumns],
    ["readBeltWithDiagnosticSelections", withSelections],
    ["readBeltWithDiagnosticByteLocations", withBytes],
  ]) {
    assert.equal(result.ok, true, `${label} (${apiName}): expected ok`);
    assert.equal(
      "problems" in result,
      false,
      `${label} (${apiName}): must not expose problems on success`,
    );
    assert.equal(result.belt.items.length, 11);
    assert.equal(result.belt.items[0].name, "prelude-entry");
    assert.equal(result.belt.description, DESCRIPTION);
    assert.deepEqual(result.belt.tasks, [TASK_TEXT]);
    assert.equal(result.belt.items[9].server, "alpha-tools");
    assert.equal(result.belt.items[10].server, "beta-tools");
    assert.deepEqual(
      result.belt.items[9].tools.map((tool) => tool.name),
      ["shared-fetch", "shared-check"],
    );
    assert.deepEqual(
      result.belt.items[10].tools.map((tool) => tool.name),
      ["shared-fetch", "shared-check"],
    );
  }

  return plain;
}

function runCompactionScenario(name, render) {
  test(`${name}: tracks diagnostic locations when deleting shifts index 10 to 9 and back`, () => {
    // 1. Initial revision: 11 items, errors at items[9] and items[10].
    const rev1 = render(
      makeBeltData({ includePrelude: true, fixAlpha: false, fixBeta: false }),
    );
    const res1 = assertInvalidRevision(
      rev1,
      [
        { field: "items[9].tools[0].fingerprint", value: BAD_FP_ALPHA },
        { field: "items[10].tools[1].fingerprint", value: BAD_FP_BETA },
      ],
      `${name} initial`,
    );

    // 2. Delete valid preceding entry: 10 items, errors shift to items[8] and items[9].
    const rev2 = render(
      makeBeltData({ includePrelude: false, fixAlpha: false, fixBeta: false }),
    );
    const res2 = assertInvalidRevision(
      rev2,
      [
        { field: "items[8].tools[0].fingerprint", value: BAD_FP_ALPHA },
        { field: "items[9].tools[1].fingerprint", value: BAD_FP_BETA },
      ],
      `${name} after delete`,
    );

    const session12 = compareBeltCorrectionSession(
      res1,
      rev1.text,
      res2,
      rev2.text,
    );
    assert.deepEqual(
      session12.remaining.map((problem) => problem.field),
      ["items[8].tools[0].fingerprint", "items[9].tools[1].fingerprint"],
    );
    assert.deepEqual(session12.resolved, []);
    assert.deepEqual(session12.newlyReported, []);
    assert.equal(
      session12.remaining[0].line,
      rev2.fieldLines.get("items[8].tools[0].fingerprint"),
    );
    assert.equal(
      session12.remaining[1].line,
      rev2.fieldLines.get("items[9].tools[1].fingerprint"),
    );

    const tracked12 = trackBeltDiagnosticEdits(res1, res2);
    assert.equal(tracked12.previousOk, false);
    assert.equal(tracked12.currentOk, false);
    assert.equal(tracked12.previousCount, 2);
    assert.equal(tracked12.currentCount, 2);
    assert.equal(tracked12.unchanged.length, 0);

    // 3. Repair only one nested field (alpha-tools tools[0].fingerprint).
    const rev3 = render(
      makeBeltData({ includePrelude: false, fixAlpha: true, fixBeta: false }),
    );
    const res3 = assertInvalidRevision(
      rev3,
      [{ field: "items[9].tools[1].fingerprint", value: BAD_FP_BETA }],
      `${name} after single repair`,
    );

    const session23 = compareBeltCorrectionSession(
      res2,
      rev2.text,
      res3,
      rev3.text,
    );
    assert.deepEqual(
      session23.resolved.map((problem) => problem.field),
      ["items[8].tools[0].fingerprint"],
    );
    assert.deepEqual(
      session23.remaining.map((problem) => problem.field),
      ["items[9].tools[1].fingerprint"],
    );
    assert.deepEqual(session23.newlyReported, []);

    // 4. Restore the deleted preceding entry: remaining error shifts back from 9 to 10.
    const rev4 = render(
      makeBeltData({ includePrelude: true, fixAlpha: true, fixBeta: false }),
    );
    const res4 = assertInvalidRevision(
      rev4,
      [{ field: "items[10].tools[1].fingerprint", value: BAD_FP_BETA }],
      `${name} after restore`,
    );

    const session34 = compareBeltCorrectionSession(
      res3,
      rev3.text,
      res4,
      rev4.text,
    );
    assert.deepEqual(session34.resolved, []);
    assert.deepEqual(
      session34.remaining.map((problem) => problem.field),
      ["items[10].tools[1].fingerprint"],
    );
    assert.deepEqual(session34.newlyReported, []);
    assert.equal(
      session34.remaining[0].line,
      rev4.fieldLines.get("items[10].tools[1].fingerprint"),
    );

    // 5. Repair the remaining nested field: document reads cleanly.
    const rev5 = render(
      makeBeltData({ includePrelude: true, fixAlpha: true, fixBeta: true }),
    );
    const res5 = assertCleanRevision(rev5, `${name} fully corrected`);

    const session45 = compareBeltCorrectionSession(
      res4,
      rev4.text,
      res5,
      rev5.text,
    );
    assert.deepEqual(
      session45.resolved.map((problem) => problem.field),
      ["items[10].tools[1].fingerprint"],
    );
    assert.deepEqual(session45.remaining, []);
    assert.deepEqual(session45.newlyReported, []);
  });
}

runCompactionScenario("block YAML (LF)", (belt) => renderBlockYaml(belt, "\n"));
runCompactionScenario("block YAML (CRLF)", (belt) =>
  renderBlockYaml(belt, "\r\n"),
);
runCompactionScenario("pretty JSON", renderPrettyJson);
runCompactionScenario("compact single-line JSON", renderCompactJson);
