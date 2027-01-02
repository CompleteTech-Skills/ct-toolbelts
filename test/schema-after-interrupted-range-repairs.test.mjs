import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import {
  groupBeltRepairRangeProblems,
  readBeltRepairRangeInterference,
} from "../packages/core/src/belt-repair-range-interference.ts";
import { createBeltCorrectionSyntaxSession } from "../packages/core/src/belt-correction-syntax-interruption.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

const BAD_PACKAGE = "npm:@example-org/site-tools@latest";
const GOOD_PACKAGE = "npm:@example-org/site-tools@1.2.3";
const BAD_FINGERPRINT = "sha256:bad";
const GOOD_FINGERPRINT = `sha256:${"a".repeat(64)}`;

function compileValidators() {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  return {
    ajv,
    local: ajv.compile(schema),
    portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
  };
}

function makeBeltJson({
  pkg = BAD_PACKAGE,
  fingerprint = BAD_FINGERPRINT,
  pretty = false,
  lineEnding = "\n",
} = {}) {
  const belt = {
    format_version: 1,
    name: "interrupted-range-repair",
    version: "1.0.0",
    description:
      "Belt for strict schema checks across interrupted range repairs.",
    items: [
      {
        kind: "tool",
        server: "site-tools",
        package: pkg,
        tools: [{ name: "check_links", fingerprint }],
      },
    ],
  };
  const text = pretty
    ? `${JSON.stringify(belt, null, 2)}\n`
    : JSON.stringify(belt);
  return text.replaceAll("\n", lineEnding);
}

function problemByField(result) {
  assert.equal(result.ok, false);
  return new Map(
    result.groups
      .flatMap((group) => group.problems)
      .map((problem) => [problem.field, problem]),
  );
}

function patternErrorsByPath(validate) {
  const byPath = new Map();
  for (const error of validate.errors ?? []) {
    if (error.keyword !== "pattern") continue;
    byPath.set(error.instancePath, error);
  }
  return byPath;
}

function sorted(values) {
  return [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function assertMatchesSlice(text, problem, expectedSubstring, message) {
  assert.ok(problem, `${message}: problem should exist`);
  assert.ok(problem.selection, `${message}: selection should exist`);
  assert.ok(problem.selection.start >= 0);
  assert.ok(problem.selection.end <= text.length);
  assert.ok(problem.selection.start < problem.selection.end);
  assert.equal(
    text.slice(problem.selection.start, problem.selection.end),
    expectedSubstring,
    message,
  );
}

test("strict Ajv setup rejects misspelled schema keywords", () => {
  const { ajv } = compileValidators();
  const broken = structuredClone(schema);
  delete broken.$id;
  const fingerprint = broken.$defs.tool.properties.fingerprint;
  fingerprint.patern = fingerprint.pattern;
  delete fingerprint.pattern;
  assert.throws(() => ajv.compile(broken), /unknown keyword: "patern"/);
});

for (const mode of ["local", "portable"]) {
  test(`${mode}: interrupted range repair keeps strict Ajv paths and fresh ranges authoritative`, () => {
    const validators = compileValidators();
    const validate = validators[mode];
    const session = createBeltCorrectionSyntaxSession(mode);

    // 1. Initial valid JSON belt with invalid server version and nested fingerprint.
    const initialText = makeBeltJson({
      pkg: BAD_PACKAGE,
      fingerprint: BAD_FINGERPRINT,
    });
    const initialParsed = JSON.parse(initialText);
    const initialSnapshot = structuredClone(initialParsed);

    assert.equal(validate(initialParsed), false);
    assert.deepEqual(initialParsed, initialSnapshot);
    const initialAjv = patternErrorsByPath(validate);
    assert.deepEqual(sorted(initialAjv.keys()), [
      "/items/0/package",
      "/items/0/tools/0/fingerprint",
    ]);
    assert.equal(
      initialAjv.get("/items/0/package").params.pattern,
      schema.$defs.toolServer.properties.package.pattern,
    );
    assert.equal(
      initialAjv.get("/items/0/tools/0/fingerprint").params.pattern,
      schema.$defs.tool.properties.fingerprint.pattern,
    );

    const initialRanges = readBeltRepairRangeInterference(initialText, mode);
    assert.equal(initialRanges.ok, false);
    assert.equal(Object.hasOwn(initialRanges, "belt"), false);
    assert.deepEqual(initialRanges.unlocated, []);
    const initialProblems = problemByField(initialRanges);
    assert.deepEqual(sorted(initialProblems.keys()), [
      "items[0].package",
      "items[0].tools[0].fingerprint",
    ]);
    const initialPkgProblem = initialProblems.get("items[0].package");
    const initialFpProblem = initialProblems.get(
      "items[0].tools[0].fingerprint",
    );
    assertMatchesSlice(
      initialText,
      initialPkgProblem,
      JSON.stringify(BAD_PACKAGE),
      "initial package selection",
    );
    assertMatchesSlice(
      initialText,
      initialFpProblem,
      JSON.stringify(BAD_FINGERPRINT),
      "initial fingerprint selection",
    );

    const staleFingerprintRange = { ...initialFpProblem.selection };

    const step1 = session.submit(initialText);
    assert.equal(step1.ok, false);
    assert.equal(step1.status, "validation_errors");
    assert.equal(Object.hasOwn(step1, "belt"), false);
    assert.deepEqual(step1.syntaxProblems, []);
    assert.equal(step1.comparison, null);
    assert.deepEqual(
      sorted(step1.outstandingProblems.map((problem) => problem.field)),
      ["items[0].package", "items[0].tools[0].fingerprint"],
    );

    // Mutating returned objects must not corrupt the retained session snapshot.
    step1.outstandingProblems.length = 0;
    step1.lastReadable.text = "corrupted";
    initialFpProblem.selection.start = 0;

    // 2. Interrupt the repair by removing the closing "]" delimiter of tools[].
    const interruptedText = initialText.replace(
      `"${BAD_FINGERPRINT}"}]}`,
      `"${BAD_FINGERPRINT}"}}`,
    );
    assert.notEqual(interruptedText, initialText);
    assert.throws(() => JSON.parse(interruptedText), SyntaxError);

    const interruptedRanges = readBeltRepairRangeInterference(
      interruptedText,
      mode,
    );
    assert.equal(interruptedRanges.ok, false);
    assert.equal(Object.hasOwn(interruptedRanges, "belt"), false);
    assert.equal(interruptedRanges.groups.length, 1);
    assert.equal(interruptedRanges.groups[0].problems.length, 1);
    assert.equal(
      interruptedRanges.groups[0].problems[0].selection.kind,
      "line",
    );
    assert.equal(interruptedRanges.groups[0].problems[0].field, "$");

    const step2 = session.submit(interruptedText);
    assert.equal(step2.ok, false);
    assert.equal(step2.status, "unreadable");
    assert.equal(Object.hasOwn(step2, "belt"), false);
    assert.equal(step2.syntaxProblems.length, 1);
    assert.deepEqual(step2.comparison.resolved, []);
    assert.deepEqual(step2.comparison.newlyReported, []);
    assert.deepEqual(
      sorted(step2.comparison.remaining.map((problem) => problem.field)),
      ["items[0].package", "items[0].tools[0].fingerprint"],
    );
    assert.deepEqual(
      sorted(step2.outstandingProblems.map((problem) => problem.field)),
      ["items[0].package", "items[0].tools[0].fingerprint"],
    );
    assert.equal(step2.lastReadable.text, initialText);

    // 3. Restore syntax with only the server package version fixed.
    const partialText = makeBeltJson({
      pkg: GOOD_PACKAGE,
      fingerprint: BAD_FINGERPRINT,
    });
    const partialParsed = JSON.parse(partialText);

    assert.equal(validate(partialParsed), false);
    const partialAjv = patternErrorsByPath(validate);
    assert.deepEqual(sorted(partialAjv.keys()), [
      "/items/0/tools/0/fingerprint",
    ]);
    assert.equal(partialAjv.has("/items/0/package"), false);

    // Stale range offsets from step 1 cannot stand in for fresh validation.
    assert.notEqual(
      partialText.slice(staleFingerprintRange.start, staleFingerprintRange.end),
      JSON.stringify(BAD_FINGERPRINT),
      "stale fingerprint range must not match shifted revision text",
    );

    const partialRanges = readBeltRepairRangeInterference(partialText, mode);
    assert.equal(partialRanges.ok, false);
    assert.equal(Object.hasOwn(partialRanges, "belt"), false);
    const partialProblems = problemByField(partialRanges);
    assert.deepEqual(sorted(partialProblems.keys()), [
      "items[0].tools[0].fingerprint",
    ]);
    const partialFpProblem = partialProblems.get(
      "items[0].tools[0].fingerprint",
    );
    assertMatchesSlice(
      partialText,
      partialFpProblem,
      JSON.stringify(BAD_FINGERPRINT),
      "recomputed fingerprint selection",
    );
    assert.notEqual(
      partialFpProblem.selection.start,
      staleFingerprintRange.start,
      "fresh fingerprint offset must reflect the shorter package string",
    );

    const step3 = session.submit(partialText);
    assert.equal(step3.ok, false);
    assert.equal(step3.status, "validation_errors");
    assert.equal(Object.hasOwn(step3, "belt"), false);
    assert.deepEqual(step3.syntaxProblems, []);
    assert.deepEqual(
      sorted(step3.outstandingProblems.map((problem) => problem.field)),
      ["items[0].tools[0].fingerprint"],
    );
    // compareBeltCorrectionSession keys nested diagnostics by their enclosing
    // item context (excluding only the failing field), so changing sibling
    // package re-reports the still-failing fingerprint under the new context.
    assert.deepEqual(
      sorted(step3.comparison.resolved.map((problem) => problem.field)),
      ["items[0].package", "items[0].tools[0].fingerprint"],
    );
    assert.deepEqual(step3.comparison.remaining, []);
    assert.deepEqual(
      step3.comparison.newlyReported.map((problem) => problem.field),
      ["items[0].tools[0].fingerprint"],
    );
    assert.equal(step3.lastReadable.text, partialText);

    // 4. Repair the nested fingerprint so the final document passes everywhere.
    const finalText = makeBeltJson({
      pkg: GOOD_PACKAGE,
      fingerprint: GOOD_FINGERPRINT,
    });
    const finalParsed = JSON.parse(finalText);

    assert.equal(validate(finalParsed), true);
    assert.equal(validate.errors, null);

    const finalRanges = readBeltRepairRangeInterference(finalText, mode);
    assert.equal(finalRanges.ok, true);
    assert.equal(Object.hasOwn(finalRanges, "groups"), false);
    assert.equal(Object.hasOwn(finalRanges, "unlocated"), false);
    assert.equal(finalRanges.belt.items[0].package, GOOD_PACKAGE);
    assert.equal(
      finalRanges.belt.items[0].tools[0].fingerprint,
      GOOD_FINGERPRINT,
    );

    const step4 = session.submit(finalText);
    assert.equal(step4.ok, true);
    assert.equal(step4.status, "valid");
    assert.deepEqual(step4.syntaxProblems, []);
    assert.deepEqual(step4.outstandingProblems, []);
    assert.deepEqual(step4.comparison.remaining, []);
    assert.deepEqual(step4.comparison.newlyReported, []);
    assert.deepEqual(
      step4.comparison.resolved.map((problem) => problem.field),
      ["items[0].tools[0].fingerprint"],
    );
    assert.equal(step4.belt.items[0].package, GOOD_PACKAGE);
    assert.equal(step4.belt.items[0].tools[0].fingerprint, GOOD_FINGERPRINT);
  });
}

test("restoring syntax with only the fingerprint fixed keeps the server version error", () => {
  const { portable: validatePortable } = compileValidators();
  const session = createBeltCorrectionSyntaxSession("portable");

  const initialText = makeBeltJson({
    pkg: BAD_PACKAGE,
    fingerprint: BAD_FINGERPRINT,
    pretty: true,
    lineEnding: "\r\n",
  });
  const interruptedText = initialText.replace(
    `"package": "${BAD_PACKAGE}",`,
    `"package": "${BAD_PACKAGE}"`,
  );
  assert.throws(() => JSON.parse(interruptedText), SyntaxError);

  const partialText = makeBeltJson({
    pkg: BAD_PACKAGE,
    fingerprint: GOOD_FINGERPRINT,
    pretty: true,
    lineEnding: "\r\n",
  });
  const finalText = makeBeltJson({
    pkg: GOOD_PACKAGE,
    fingerprint: GOOD_FINGERPRINT,
    pretty: true,
    lineEnding: "\r\n",
  });

  assert.equal(session.submit(initialText).status, "validation_errors");
  const interrupted = session.submit(interruptedText);
  assert.equal(interrupted.status, "unreadable");
  assert.equal(interrupted.lastReadable.text, initialText);

  const partial = session.submit(partialText);
  assert.equal(partial.status, "validation_errors");
  assert.deepEqual(
    partial.outstandingProblems.map((problem) => problem.field),
    ["items[0].package"],
  );
  // Updating nested tools[0].fingerprint changes the enclosing item context
  // for items[0].package, so compareBeltCorrectionSession re-reports package.
  assert.deepEqual(
    sorted(partial.comparison.resolved.map((problem) => problem.field)),
    ["items[0].package", "items[0].tools[0].fingerprint"],
  );
  assert.deepEqual(partial.comparison.remaining, []);
  assert.deepEqual(
    partial.comparison.newlyReported.map((problem) => problem.field),
    ["items[0].package"],
  );

  assert.equal(validatePortable(JSON.parse(partialText)), false);
  assert.deepEqual(sorted(patternErrorsByPath(validatePortable).keys()), [
    "/items/0/package",
  ]);

  const partialRanges = readBeltRepairRangeInterference(
    partialText,
    "portable",
  );
  const partialProblems = problemByField(partialRanges);
  assert.deepEqual(sorted(partialProblems.keys()), ["items[0].package"]);
  assertMatchesSlice(
    partialText,
    partialProblems.get("items[0].package"),
    JSON.stringify(BAD_PACKAGE),
    "CRLF package selection",
  );

  assert.equal(validatePortable(JSON.parse(finalText)), true);
  assert.equal(validatePortable.errors, null);
  assert.equal(session.submit(finalText).ok, true);
});

test("overlapping nested flow diagnostics group together without mutating caller input", () => {
  const { portable: validatePortable } = compileValidators();
  const overlappingJson = JSON.stringify({
    format_version: 1,
    name: "overlap-json",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "site-tools",
        package: BAD_PACKAGE,
        tools: [{ name: "check_links", fingerprint: BAD_FINGERPRINT }],
      },
      {
        kind: "tool",
        server: "site-tools",
        package: BAD_PACKAGE,
        tools: [{ name: "check_images", fingerprint: GOOD_FINGERPRINT }],
      },
    ],
  });

  const result = readBeltRepairRangeInterference(overlappingJson, "portable");
  assert.equal(result.ok, false);
  assert.deepEqual(result.unlocated, []);
  const problems = result.groups.flatMap((group) => group.problems);
  const byField = new Map(problems.map((problem) => [problem.field, problem]));
  assert.deepEqual(sorted(byField.keys()), [
    "items[0].package",
    "items[0].tools[0].fingerprint",
    "items[1].package",
    "items[1].server",
  ]);
  for (const [field, expectedSlice] of [
    ["items[0].package", JSON.stringify(BAD_PACKAGE)],
    ["items[0].tools[0].fingerprint", JSON.stringify(BAD_FINGERPRINT)],
    ["items[1].server", JSON.stringify("site-tools")],
    ["items[1].package", JSON.stringify(BAD_PACKAGE)],
  ]) {
    assertMatchesSlice(
      overlappingJson,
      byField.get(field),
      expectedSlice,
      `overlap fixture ${field}`,
    );
  }

  // Strict Ajv still reports the exact failing instance paths on the parsed document.
  assert.equal(validatePortable(JSON.parse(overlappingJson)), false);
  assert.deepEqual(sorted(patternErrorsByPath(validatePortable).keys()), [
    "/items/0/package",
    "/items/0/tools/0/fingerprint",
    "/items/1/package",
  ]);

  // Verify groupBeltRepairRangeProblems clones and merges half-open intervals.
  const input = [
    {
      line: 1,
      field: "outer",
      message: "invalid",
      fix: "fix outer",
      selection: { start: 0, end: 20, kind: "line" },
    },
    {
      line: 1,
      field: "inner",
      message: "invalid",
      fix: "fix inner",
      selection: { start: 5, end: 12, kind: "value" },
    },
    {
      line: 1,
      field: "adjacent",
      message: "invalid",
      fix: "fix adjacent",
      selection: { start: 20, end: 25, kind: "value" },
    },
  ];
  const snapshot = structuredClone(input);
  const grouped = groupBeltRepairRangeProblems(input);
  assert.deepEqual(input, snapshot);
  assert.deepEqual(
    grouped.groups.map((group) => group.problems.map((p) => p.field)),
    [["outer", "inner"], ["adjacent"]],
  );
});
