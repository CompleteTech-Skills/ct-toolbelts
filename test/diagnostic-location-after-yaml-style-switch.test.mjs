import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { compareBeltCorrectionSession } from "../packages/core/src/belt-correction-session.ts";
import { readBeltWithDiagnosticByteLocations } from "../packages/core/src/belt-diagnostic-byte-locations.ts";
import { readBeltWithDiagnosticSelections } from "../packages/core/src/belt-diagnostic-selection-range.ts";

const BAD_NAME = '"bad tool"';
const BAD_FINGERPRINT = "sha256:bad";
const GOOD_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const VERSION_FIX =
  "Use a SemVer version such as 1.2.3, with optional prerelease or build metadata.";

function blockDocument({ name = BAD_NAME, fingerprint = BAD_FINGERPRINT }) {
  return [
    "format_version: 1",
    'name: "style-switch-fixture"',
    'version: "1.0.0"',
    'description: "café 🧭 before compact tool values"',
    "items:",
    "  - kind: tool",
    "    server: sample-tools",
    "    package: npm:@example-org/sample-tools@1.0.0",
    "    tools:",
    `      - name: ${name}`,
    `        fingerprint: ${GOOD_FINGERPRINT}`,
    "      - name: healthy_tool",
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
}

function flowDocument({
  name = BAD_NAME,
  fingerprint = GOOD_FINGERPRINT,
  version = '"1.0.0"',
}) {
  return [
    "format_version: 1",
    'name: "style-switch-fixture"',
    `version: ${version}`,
    'description: "café 🧭 before compact tool values"',
    `items: [{ kind: tool, server: sample-tools, package: npm:@example-org/sample-tools@1.0.0, tools: [{ name: moved_tool, fingerprint: ${fingerprint} }, { name: ${name}, fingerprint: ${GOOD_FINGERPRINT} }] }]`,
  ].join("\n");
}

function invalid(text) {
  const result = readBeltWithDiagnosticByteLocations(text, "portable");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  return result;
}

function assertLocated(text, result, expected) {
  const selected = readBeltWithDiagnosticSelections(text, "portable");
  assert.equal(selected.ok, false);
  for (const item of expected) {
    const problem = result.problems.find(({ field }) => field === item.field);
    const selectedProblem = selected.problems.find(
      ({ field }) => field === item.field,
    );
    assert.ok(problem);
    assert.ok(selectedProblem);
    assert.equal(problem.line, selectedProblem.line);
    assert.equal(problem.column, selectedProblem.column);
    assert.equal(problem.fix, item.fix);
    assert.equal(selectedProblem.selection?.kind, "value");
    assert.equal(
      text.slice(
        selectedProblem.selection.start,
        selectedProblem.selection.end,
      ),
      item.value,
    );
    const keyIndex = text.indexOf(item.anchor ?? `${item.key} ${item.value}`);
    assert.notEqual(keyIndex, -1);
    assert.equal(
      problem.byteOffset,
      Buffer.byteLength(text.slice(0, keyIndex), "utf8"),
    );
    assert.equal(
      Buffer.from(text, "utf8")
        .subarray(
          problem.byteOffset,
          problem.byteOffset + Buffer.byteLength(item.key, "utf8"),
        )
        .toString("utf8"),
      item.key,
    );
  }
}

test("keeps correction locations current when a multi-tool server switches YAML style", () => {
  const nameProblem = {
    field: "items[0].tools[0].name",
    key: "name:",
    value: BAD_NAME,
    anchor: `name: ${BAD_NAME}`,
    fix: "Use text matching the documented belt format.",
  };
  const fingerprintProblem = {
    field: "items[0].tools[1].fingerprint",
    key: "fingerprint:",
    value: BAD_FINGERPRINT,
    fix: "Use sha256: followed by exactly 64 lowercase hexadecimal characters.",
  };
  const movedNameProblem = { ...nameProblem, field: "items[0].tools[1].name" };
  const versionProblem = {
    field: "version",
    key: "version:",
    value: '"invalid"',
    fix: VERSION_FIX,
  };

  const initialText = blockDocument({});
  const initial = invalid(initialText);
  assertLocated(initialText, initial, [nameProblem, fingerprintProblem]);

  const switchedText = flowDocument({
    name: BAD_NAME,
    fingerprint: GOOD_FINGERPRINT,
  });
  const switched = invalid(switchedText);
  const afterSwitch = compareBeltCorrectionSession(
    initial,
    initialText,
    switched,
    switchedText,
  );
  assert.deepEqual(afterSwitch.remaining, []);
  assert.deepEqual(
    afterSwitch.resolved.map(({ field }) => field),
    [nameProblem.field, fingerprintProblem.field],
  );
  assert.deepEqual(
    afterSwitch.newlyReported.map(({ field }) => field),
    [movedNameProblem.field],
  );
  assertLocated(switchedText, switched, [movedNameProblem]);
  assertLocated(
    switchedText,
    { ...switched, problems: afterSwitch.newlyReported },
    [movedNameProblem],
  );

  const withUnrelatedErrorText = flowDocument({
    name: BAD_NAME,
    fingerprint: GOOD_FINGERPRINT,
    version: '"invalid"',
  });
  const withUnrelatedError = invalid(withUnrelatedErrorText);
  const afterUnrelatedError = compareBeltCorrectionSession(
    switched,
    switchedText,
    withUnrelatedError,
    withUnrelatedErrorText,
  );
  assert.deepEqual(
    afterUnrelatedError.remaining.map(({ field }) => field),
    [movedNameProblem.field],
  );
  assert.deepEqual(afterUnrelatedError.resolved, []);
  assert.deepEqual(
    afterUnrelatedError.newlyReported.map(({ field }) => field),
    [versionProblem.field],
  );
  assertLocated(withUnrelatedErrorText, withUnrelatedError, [
    versionProblem,
    movedNameProblem,
  ]);
  assertLocated(
    withUnrelatedErrorText,
    { ...withUnrelatedError, problems: afterUnrelatedError.remaining },
    [movedNameProblem],
  );

  const fixedText = flowDocument({
    name: "repaired_tool",
    fingerprint: GOOD_FINGERPRINT,
  });
  const fixed = readBeltWithDiagnosticByteLocations(fixedText, "portable");
  assert.equal(fixed.ok, true);
  assert.equal(fixed.belt.items.length, 1);
  assert.equal(fixed.belt.items[0].tools.length, 2);
  const afterFixes = compareBeltCorrectionSession(
    withUnrelatedError,
    withUnrelatedErrorText,
    fixed,
    fixedText,
  );
  assert.deepEqual(afterFixes.remaining, []);
  assert.deepEqual(
    afterFixes.resolved.map(({ field }) => field),
    [versionProblem.field, movedNameProblem.field],
  );
  assert.deepEqual(afterFixes.newlyReported, []);
  assert.equal(Object.hasOwn(afterFixes, "belt"), false);
});
