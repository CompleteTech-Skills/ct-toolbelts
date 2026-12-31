import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { trackBeltDiagnosticEdits } from "../packages/core/src/belt-diagnostic-edit-tracking.ts";
import { buildBeltDiagnosticModeOutline } from "../packages/core/src/belt-diagnostic-mode-outline.ts";

const FINGERPRINT = `sha256:${"a".repeat(64)}`;

function lineOf(text, needle) {
  const line = text.split(/\r?\n/).findIndex((entry) => entry.includes(needle));
  assert.notEqual(line, -1, `missing authored line containing ${needle}`);
  return line + 1;
}

function expectedProblems(result) {
  return result.ok
    ? []
    : result.problems.map(({ field, line, fix }) => ({ field, line, fix }));
}

function assertOutlineMatchesReads(text, reads) {
  const outline = buildBeltDiagnosticModeOutline(text);
  const details = outline.groups.flatMap((group) => group.problems);

  for (const mode of ["local", "portable"]) {
    const expected = expectedProblems(reads[mode]);
    const actual = details
      .filter((problem) => problem.mode === "shared" || problem.mode === mode)
      .map(({ field, line, fix }) => ({ field, line, fix }));
    assert.deepEqual(actual, expected, `${mode} outline matches its read`);
    for (const problem of expected) {
      if (problem.field === "version") {
        const line = text
          .split(/\r?\n/)
          .findIndex((entry) => entry.startsWith("version:"));
        assert.notEqual(line, -1);
        assert.equal(problem.line, line + 1);
        continue;
      }
      const anchor = fieldAnchor(problem.field);
      assert.equal(problem.line, lineOf(text, anchor.needle) + anchor.offset);
    }
  }

  return outline;
}

function fieldAnchor(field) {
  if (field.startsWith("items[")) {
    const itemIndex = Number(field.match(/^items\[(\d+)\]/)?.[1]);
    const server = itemIndex === 0 ? "first-local" : "second-local";
    if (field === `items[${itemIndex}]`) {
      return { needle: `server: ${server}`, offset: -1 };
    }
  }
  assert.fail(`unexpected diagnostic field ${field}`);
}

function readModes(text) {
  return {
    local: readBelt(text, "local"),
    portable: readBelt(text, "portable"),
  };
}

function assertEditReconciliation(previous, current) {
  for (const mode of ["local", "portable"]) {
    const summary = trackBeltDiagnosticEdits(previous[mode], current[mode]);
    const currentExpected = expectedProblems(current[mode]);
    const trackedCurrent = [
      ...summary.unchanged,
      ...summary.moved,
      ...summary.added,
    ].map(({ field, line, fix }) => ({ field, line, fix }));
    assert.deepEqual(
      trackedCurrent,
      currentExpected,
      `${mode} tracked current problems`,
    );
    assert.equal(summary.currentOk, current[mode].ok);
    assert.equal(summary.previousOk, previous[mode].ok);
    assert.equal(summary.ambiguous.length, 0);
  }
}

test("tracks local and portable diagnostics through authored repairs", () => {
  const initial = [
    "format_version: 1",
    "name: diagnostic-progress",
    "version: invalid-version",
    "items:",
    "  - kind: tool",
    "    server: first-local",
    "    tools:",
    "      - name: inspect_first",
    `        fingerprint: ${FINGERPRINT}`,
    "  - kind: tool",
    "    server: second-local",
    "    tools:",
    "      - name: inspect_second",
    `        fingerprint: ${FINGERPRINT}`,
  ].join("\n");
  const moved = [
    "# edits shift the reported lines",
    "# both portable-only warnings must remain visible",
    ...initial.split("\n"),
  ].join("\n");
  const sharedFixed = moved.replace(
    "version: invalid-version",
    "version: 1.0.0",
  );
  const firstAddressed = sharedFixed.replace(
    "    server: first-local",
    "    server: first-local\n    package: npm:@example-org/first@1.2.3",
  );
  const allAddressed = firstAddressed.replace(
    "    server: second-local",
    "    server: second-local\n    package: npm:@example-org/second@2.3.4",
  );

  const texts = [initial, moved, sharedFixed, firstAddressed, allAddressed];
  const reads = texts.map(readModes);
  for (let index = 0; index < texts.length; index++) {
    assertOutlineMatchesReads(texts[index], reads[index]);
    if (index > 0) assertEditReconciliation(reads[index - 1], reads[index]);
  }

  assert.equal(reads[0].local.ok, false);
  assert.equal(reads[0].portable.ok, false);
  assert.equal(
    reads[1].local.problems.find((problem) => problem.field === "version").line,
    moved.split(/\r?\n/).findIndex((entry) => entry.startsWith("version:")) + 1,
  );

  assert.equal(
    reads[2].local.ok,
    true,
    "local validation succeeds after the shared repair",
  );
  assert.equal(reads[2].portable.ok, false);
  assert.deepEqual(
    reads[2].portable.problems.map(({ field, line, fix }) => ({
      field,
      line,
      fix,
    })),
    [
      {
        field: "items[0]",
        line: lineOf(sharedFixed, "server: first-local") - 1,
        fix: "Add exactly one package or URL origin.",
      },
      {
        field: "items[1]",
        line: lineOf(sharedFixed, "server: second-local") - 1,
        fix: "Add exactly one package or URL origin.",
      },
    ],
  );

  assert.deepEqual(
    reads[3].portable.problems.map((problem) => problem.field),
    ["items[1]"],
    "addressing one server must not remove both portable warnings",
  );
  assert.equal(reads[4].local.ok, true);
  assert.equal(reads[4].portable.ok, true);
  for (const result of [
    reads[0].local,
    reads[0].portable,
    reads[1].local,
    reads[1].portable,
    reads[2].portable,
    reads[3].portable,
  ]) {
    assert.equal(
      Object.hasOwn(result, "belt"),
      false,
      "failed reads expose no partial belt",
    );
  }
  assert.equal(reads[4].local.belt.version, "1.0.0");
  assert.equal(reads[4].portable.belt.version, "1.0.0");
});
