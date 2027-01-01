import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readBeltWithDiagnosticColumns } from "../packages/core/src/belt-diagnostic-column-locator.ts";
import { readBeltWithDiagnosticSelections } from "../packages/core/src/belt-diagnostic-selection-range.ts";
import { readBeltWithDiagnosticEditorPositions } from "../packages/core/src/belt-diagnostic-editor-positions.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;

function buildRawLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      starts.push(i + 1);
    } else if (ch === "\n") {
      starts.push(i + 1);
    }
  }
  return starts;
}

function offsetFromEditorPosition(text, pos) {
  const starts = buildRawLineStarts(text);
  assert.equal(Number.isInteger(pos.line), true);
  assert.equal(Number.isInteger(pos.character), true);
  assert.ok(pos.line >= 0 && pos.line < starts.length);
  assert.ok(pos.character >= 0);
  return starts[pos.line] + pos.character;
}

function sliceByEditorRange(text, range) {
  const start = offsetFromEditorPosition(text, range.start);
  const end = offsetFromEditorPosition(text, range.end);
  assert.ok(start <= end);
  return text.slice(start, end);
}

function nthIndexOf(text, needle, occurrence) {
  let from = 0;
  let index = -1;
  for (let i = 0; i < occurrence; i++) {
    index = text.indexOf(needle, from);
    assert.notEqual(
      index,
      -1,
      `missing occurrence ${occurrence} of ${JSON.stringify(needle)}`,
    );
    from = index + needle.length;
  }
  return index;
}

function assertPreservesDiagnosticsAndRanges(text, mode) {
  const base = readBelt(text, mode);
  const located = readBeltWithDiagnosticColumns(text, mode);
  const selected = readBeltWithDiagnosticSelections(text, mode);
  const positioned = readBeltWithDiagnosticEditorPositions(text, mode);

  assert.equal(positioned.ok, base.ok);
  assert.equal(positioned.ok, located.ok);
  assert.equal(positioned.ok, selected.ok);
  assert.equal(Object.hasOwn(positioned, "belt"), base.ok);

  if (base.ok) {
    assert.deepEqual(positioned.belt, base.belt);
    return positioned;
  }

  assert.equal(positioned.problems.length, selected.problems.length);
  for (let i = 0; i < selected.problems.length; i++) {
    const exp = selected.problems[i];
    const act = positioned.problems[i];

    assert.equal(act.line, exp.line);
    assert.equal(act.field, exp.field);
    assert.equal(act.message, exp.message);
    assert.equal(act.fix, exp.fix);
    assert.equal(Object.hasOwn(act, "column"), Object.hasOwn(exp, "column"));
    if (exp.column !== undefined) {
      assert.equal(act.column, exp.column);
    }

    assert.equal(
      Object.hasOwn(act, "selection"),
      Object.hasOwn(exp, "selection"),
    );
    assert.equal(Object.hasOwn(act, "range"), Object.hasOwn(exp, "selection"));

    if (exp.selection !== undefined) {
      assert.deepEqual(act.selection, exp.selection);
      assert.equal(act.range.kind, exp.selection.kind);
      assert.equal(
        offsetFromEditorPosition(text, act.range.start),
        exp.selection.start,
      );
      assert.equal(
        offsetFromEditorPosition(text, act.range.end),
        exp.selection.end,
      );
      assert.equal(
        sliceByEditorRange(text, act.range),
        text.slice(exp.selection.start, exp.selection.end),
      );
    }
  }

  return positioned;
}

test("valid belt passes through unchanged in local and portable modes", () => {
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

  for (const mode of ["local", "portable"]) {
    const result = assertPreservesDiagnosticsAndRanges(yaml, mode);
    assert.equal(result.ok, true);
  }
});

test("distinguishes local and portable mode for tool servers without origin", () => {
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

  const localResult = assertPreservesDiagnosticsAndRanges(yaml, "local");
  assert.equal(localResult.ok, true);

  const portableResult = assertPreservesDiagnosticsAndRanges(yaml, "portable");
  assert.equal(portableResult.ok, false);
  const originProblem = portableResult.problems.find(
    (problem) => problem.message === "Portable tool servers require an origin.",
  );
  assert.ok(originProblem);
  assert.equal(originProblem.field, "items[0]");
  assert.ok(originProblem.range);
  assert.equal(originProblem.range.start.line, originProblem.line - 1);
  assert.equal(
    sliceByEditorRange(yaml, originProblem.range),
    textLineAt(yaml, originProblem.line - 1),
  );
});

function textLineAt(text, zeroBasedLine) {
  return text.split(/\r\n|\r|\n/)[zeroBasedLine];
}

test("handles astral characters, combining marks, and tabs with UTF-16 character offsets", () => {
  const flowLine =
    'items: [{kind: tool, server: "🧰 e\u0301 café",\tpackage: "npm:@example-org/alpha@1.0.0", tools: [{name: "bad tool",\tfingerprint: "not-a-sha"}]}]';
  const yaml = [
    "format_version: 1",
    "name: unicode-flow",
    "version: 1.0.0",
    flowLine,
  ].join("\n");

  const result = assertPreservesDiagnosticsAndRanges(yaml, "portable");
  assert.equal(result.ok, false);

  const byField = new Map(result.problems.map((p) => [p.field, p]));
  const nameProblem = byField.get("items[0].tools[0].name");
  const fpProblem = byField.get("items[0].tools[0].fingerprint");

  assert.equal(nameProblem?.range?.kind, "value");
  assert.equal(nameProblem.range.start.line, 3);
  assert.equal(nameProblem.range.end.line, 3);
  assert.equal(
    nameProblem.range.start.character,
    flowLine.indexOf('"bad tool"'),
  );
  assert.equal(
    nameProblem.range.end.character,
    flowLine.indexOf('"bad tool"') + '"bad tool"'.length,
  );
  assert.equal(sliceByEditorRange(yaml, nameProblem.range), '"bad tool"');

  assert.equal(fpProblem?.range?.kind, "value");
  assert.equal(fpProblem.range.start.line, 3);
  assert.equal(fpProblem.range.end.line, 3);
  assert.equal(
    fpProblem.range.start.character,
    flowLine.indexOf('"not-a-sha"'),
  );
  assert.equal(
    fpProblem.range.end.character,
    flowLine.indexOf('"not-a-sha"') + '"not-a-sha"'.length,
  );
  assert.equal(sliceByEditorRange(yaml, fpProblem.range), '"not-a-sha"');
});

test("handles leading BOM on line zero and mixed CRLF, CR, and LF line endings", () => {
  const line0 = "\uFEFFformat_version: nope";
  const line1 = "name: 🧰 mixed";
  const line2 = "version: 1.0.0";
  const line3 = "items:";
  const line4 = "  - kind: skill";
  const line5 = "    name: e\u0301-skill";
  const line6 = "    repo: github.com/example-org/sample-skills";
  const line7 = "    path: ../escape";
  const line8 = "    commit: bad-commit";
  const text = `${line0}\r\n${line1}\r${line2}\n${line3}\r\n${line4}\n${line5}\r${line6}\r\n${line7}\n${line8}`;

  const result = assertPreservesDiagnosticsAndRanges(text, "portable");
  assert.equal(result.ok, false);

  const byField = new Map(result.problems.map((p) => [p.field, p]));

  const fv = byField.get("format_version");
  assert.ok(fv?.range);
  assert.equal(fv.range.start.line, 0);
  assert.equal(fv.range.end.line, 0);
  if (fv.range.kind === "value") {
    assert.equal(fv.range.start.character, line0.indexOf("nope"));
    assert.equal(sliceByEditorRange(text, fv.range), "nope");
  } else {
    assert.equal(fv.range.start.character, 0);
    assert.equal(sliceByEditorRange(text, fv.range), line0);
  }

  const path = byField.get("items[0].path");
  assert.equal(path?.range?.kind, "value");
  assert.equal(path.range.start.line, 7);
  assert.equal(path.range.end.line, 7);
  assert.equal(sliceByEditorRange(text, path.range), "../escape");

  // Final line has no trailing newline.
  const commit = byField.get("items[0].commit");
  assert.equal(commit?.range?.kind, "value");
  assert.equal(commit.range.start.line, 8);
  assert.equal(commit.range.end.line, 8);
  assert.equal(commit.range.start.character, line8.indexOf("bad-commit"));
  assert.equal(commit.range.end.character, line8.length);
  assert.equal(sliceByEditorRange(text, commit.range), "bad-commit");
});

test("handles repeated keys on one flow line and across lines accurately", () => {
  const flowLine =
    'items: [{kind: tool, server: "s1", package: "npm:@example-org/a@1.0.0", tools: [{name: "bad", fingerprint: "nope"}, {name: "bad", fingerprint: "nope"}]}]';
  const yaml = [
    "format_version: 1",
    "name: repeated-flow",
    "version: 1.0.0",
    flowLine,
  ].join("\n");

  const result = assertPreservesDiagnosticsAndRanges(yaml, "portable");
  assert.equal(result.ok, false);

  const byField = new Map(result.problems.map((p) => [p.field, p]));
  const fp0 = byField.get("items[0].tools[0].fingerprint");
  const fp1 = byField.get("items[0].tools[1].fingerprint");
  const name1 = byField.get("items[0].tools[1].name");

  assert.equal(fp0?.range?.kind, "value");
  assert.equal(fp1?.range?.kind, "value");
  assert.equal(name1?.range?.kind, "value");

  assert.equal(
    offsetFromEditorPosition(yaml, fp0.range.start),
    nthIndexOf(yaml, '"nope"', 1),
  );
  assert.equal(
    offsetFromEditorPosition(yaml, fp1.range.start),
    nthIndexOf(yaml, '"nope"', 2),
  );
  assert.equal(
    offsetFromEditorPosition(yaml, name1.range.start),
    nthIndexOf(yaml, '"bad"', 2),
  );

  assert.equal(sliceByEditorRange(yaml, fp0.range), '"nope"');
  assert.equal(sliceByEditorRange(yaml, fp1.range), '"nope"');
  assert.equal(sliceByEditorRange(yaml, name1.range), '"bad"');
});

test("preserves missing column and line-only selection when only a line is known", () => {
  const yaml = "format_version: 1\n\tname: tabbed-indent\nversion: 1.0.0";

  const result = assertPreservesDiagnosticsAndRanges(yaml, "portable");
  assert.equal(result.ok, false);
  assert.equal(result.problems.length, 1);

  const problem = result.problems[0];
  assert.equal(problem.line, 2);
  assert.equal(Object.hasOwn(problem, "column"), false);
  assert.equal(problem.selection?.kind, "line");
  assert.equal(problem.range?.kind, "line");
  assert.deepEqual(problem.range.start, { line: 1, character: 0 });
  assert.deepEqual(problem.range.end, {
    line: 1,
    character: "\tname: tabbed-indent".length,
  });
  assert.equal(
    sliceByEditorRange(yaml, problem.range),
    "\tname: tabbed-indent",
  );
});

test("handles duplicate mapping key selection with exact key range", () => {
  const yaml = [
    "format_version: 1",
    "name: dup-key",
    "name: second-name",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${VALID_COMMIT}`,
    "",
  ].join("\n");

  const result = assertPreservesDiagnosticsAndRanges(yaml, "portable");
  assert.equal(result.ok, false);
  assert.equal(result.problems.length, 1);

  const problem = result.problems[0];
  assert.equal(problem.message, "Duplicate mapping key.");
  assert.equal(problem.line, 3);
  assert.ok(problem.range);
  assert.equal(problem.range.start.line, 2);
  assert.equal(problem.range.end.line, 2);
  assert.equal(
    sliceByEditorRange(yaml, problem.range),
    problem.range.kind === "key" ? "name" : "name: second-name",
  );
});

test("handles leading BOM line-only fallback on line zero", () => {
  const line0 = "\uFEFF\tformat_version: 1";
  const result = assertPreservesDiagnosticsAndRanges(line0, "portable");
  assert.equal(result.ok, false);
  assert.equal(result.problems.length, 1);

  const problem = result.problems[0];
  assert.equal(Object.hasOwn(problem, "column"), false);
  assert.equal(problem.range?.kind, "line");
  assert.deepEqual(problem.range.start, { line: 0, character: 0 });
  assert.deepEqual(problem.range.end, { line: 0, character: line0.length });
  assert.equal(sliceByEditorRange(line0, problem.range), line0);
});

test("handles unsorted diagnostic order in one pass over line breaks", () => {
  const yaml = [
    "format_version: 1",
    "name: order-check",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: 🧰 bad name",
    "    repo: github.com/example-org/sample-skills",
    "    path: ../escape",
    "    commit: invalid",
    "extra_unknown: true",
  ].join("\n");

  const result = assertPreservesDiagnosticsAndRanges(yaml, "portable");
  assert.equal(result.ok, false);

  const byField = new Map(result.problems.map((p) => [p.field, p]));
  assert.equal(
    sliceByEditorRange(yaml, byField.get("extra_unknown").range),
    "extra_unknown",
  );
  assert.equal(
    sliceByEditorRange(yaml, byField.get("items[0].path").range),
    "../escape",
  );
  assert.equal(
    sliceByEditorRange(yaml, byField.get("items[0].commit").range),
    "invalid",
  );
});
