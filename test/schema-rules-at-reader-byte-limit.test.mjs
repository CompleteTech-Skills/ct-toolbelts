import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validators = {
  local: ajv.compile(schema),
  portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
};

const MAX_FILE_BYTES = 256 * 1024;
const MODES = ["local", "portable"];
const SUPPLEMENTARY = "\u{10400}"; // 1 code point, 2 UTF-16 code units, 4 UTF-8 bytes
const DECOMPOSED_E_ACUTE = "e\u0301"; // 2 code points, 3 UTF-8 bytes
const encoder = new TextEncoder();

const byteLength = (text) => encoder.encode(text).length;
const codePointLength = (value) => [...value].length;

function escapeNonAscii(jsonText) {
  return jsonText.replace(
    /[\u007f-\uffff]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

function makeMixedBelt() {
  return {
    format_version: 1,
    name: "byte-limit-belt",
    version: "1.0.0",
    description: `Mixed belt ${SUPPLEMENTARY} with ${DECOMPOSED_E_ACUTE} text.`,
    license: "CC-BY-4.0",
    tasks: ["short-task", `review ${SUPPLEMENTARY} ${DECOMPOSED_E_ACUTE}`],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/skills",
        path: "skills/site-check",
        commit: "0123456789abcdef0123456789abcdef01234567",
      },
      {
        kind: "tool",
        server: "site-tools",
        package: "npm:@example-org/site-tools@1.2.3",
        tools: [
          {
            name: "first_tool",
            fingerprint: `sha256:${"a".repeat(64)}`,
          },
          {
            name: "last_tool",
            fingerprint: `sha256:${"b".repeat(64)}`,
          },
        ],
      },
    ],
  };
}

function padToByteLength(jsonText, targetBytes) {
  const current = byteLength(jsonText);
  assert.ok(
    current <= targetBytes,
    `base JSON (${current} bytes) must fit within ${targetBytes} bytes`,
  );
  const gap = targetBytes - current;
  const padding = gap === 0 ? "" : " ".repeat(gap - 1) + "\n";
  const padded = jsonText + padding;
  assert.equal(byteLength(padded), targetBytes);
  return padded;
}

function makeSpellings(belt) {
  const literal = JSON.stringify(belt);
  const escaped = escapeNonAscii(literal);
  assert.notEqual(
    escaped,
    literal,
    "escaped spelling must differ from literal",
  );
  assert.ok(
    byteLength(literal) > literal.length,
    "literal spelling must contain multibyte UTF-8 characters",
  );
  assert.ok(escaped.includes("\\u"), "escaped spelling must use JSON escapes");
  assert.deepEqual(JSON.parse(escaped), JSON.parse(literal));
  assert.ok(byteLength(literal) < MAX_FILE_BYTES);
  assert.ok(byteLength(escaped) < MAX_FILE_BYTES);
  return [
    ["literal", literal],
    ["escaped", escaped],
  ];
}

function assertSizeRejection(text, mode, label) {
  const result = readBelt(text, mode);
  assert.equal(
    result.ok,
    false,
    `${label} (${mode}): must reject over 256 KiB`,
  );
  assert.equal(
    result.problems.length,
    1,
    `${label} (${mode}): expected only size error; got ${JSON.stringify(result.problems)}`,
  );
  assert.deepEqual(result.problems[0], {
    line: 1,
    field: "$",
    message: "Belt exceeds the maximum size.",
    fix: "Keep the file at or below 256 KiB.",
  });
}

function assertCleanShortSpelling(belt, label) {
  for (const [spelling, shortText] of makeSpellings(belt)) {
    const parsed = JSON.parse(shortText);
    for (const mode of MODES) {
      const validate = validators[mode];
      assert.equal(
        validate(parsed),
        true,
        `${label} restored (${mode}, ${spelling}): Ajv errors ${JSON.stringify(validate.errors)}`,
      );
      assert.equal(validate.errors, null);

      const result = readBelt(shortText, mode);
      assert.equal(
        result.ok,
        true,
        `${label} restored (${mode}, ${spelling}): readBelt problems ${JSON.stringify(result.ok ? null : result.problems)}`,
      );
      assert.deepEqual(result.belt, belt);
    }
  }
}

test("valid mixed belt passes at exactly 256 KiB and fails only for size at one byte over", () => {
  const belt = makeMixedBelt();
  for (const [spelling, baseText] of makeSpellings(belt)) {
    const atLimit = padToByteLength(baseText, MAX_FILE_BYTES);
    const overLimit = padToByteLength(baseText, MAX_FILE_BYTES + 1);

    for (const mode of MODES) {
      const validate = validators[mode];
      assert.equal(
        validate(JSON.parse(atLimit)),
        true,
        `at limit (${mode}, ${spelling}): ${JSON.stringify(validate.errors)}`,
      );
      const okResult = readBelt(atLimit, mode);
      assert.equal(
        okResult.ok,
        true,
        `at limit reader (${mode}, ${spelling}): ${JSON.stringify(okResult.ok ? null : okResult.problems)}`,
      );
      assert.deepEqual(okResult.belt, belt);

      assert.equal(
        validate(JSON.parse(overLimit)),
        true,
        `over limit (${mode}, ${spelling}): decoded value should still validate`,
      );
      assertSizeRejection(overLimit, mode, `valid ${spelling}`);
    }
  }
});

test("last-tool fingerprint violation is reported at 256 KiB and masked by size above it", () => {
  const belt = makeMixedBelt();
  belt.items[1].tools[1].fingerprint = `sha256:${"B".repeat(64)}`;

  for (const [spelling, baseText] of makeSpellings(belt)) {
    const atLimit = padToByteLength(baseText, MAX_FILE_BYTES);
    const overLimit = padToByteLength(baseText, MAX_FILE_BYTES + 1);

    for (const mode of MODES) {
      const validate = validators[mode];
      assert.equal(
        validate(JSON.parse(atLimit)),
        false,
        `at limit (${mode}, ${spelling}): Ajv should reject bad fingerprint`,
      );
      const atLimitErrors = structuredClone(validate.errors);
      assert.ok(
        atLimitErrors.some(
          (error) =>
            error.instancePath === "/items/1/tools/1/fingerprint" &&
            error.keyword === "pattern",
        ),
        `at limit (${mode}, ${spelling}): missing fingerprint pattern error; got ${JSON.stringify(atLimitErrors)}`,
      );

      const readerAtLimit = readBelt(atLimit, mode);
      assert.equal(readerAtLimit.ok, false);
      assert.ok(
        readerAtLimit.problems.some(
          (problem) => problem.field === "items[1].tools[1].fingerprint",
        ),
        `at limit reader (${mode}, ${spelling}): expected items[1].tools[1].fingerprint; got ${JSON.stringify(readerAtLimit.problems)}`,
      );
      assert.ok(
        readerAtLimit.problems.every(
          (problem) => problem.message !== "Belt exceeds the maximum size.",
        ),
      );

      assert.equal(validate(JSON.parse(overLimit)), false);
      assert.deepEqual(validate.errors, atLimitErrors);
      assertSizeRejection(overLimit, mode, `fingerprint ${spelling}`);
    }
  }

  const restored = makeMixedBelt();
  assertCleanShortSpelling(restored, "fingerprint");
});

test("overlong decoded task is reported at 256 KiB and masked by size above it", () => {
  const belt = makeMixedBelt();
  belt.tasks[1] =
    SUPPLEMENTARY.repeat(60) + DECOMPOSED_E_ACUTE.repeat(30) + SUPPLEMENTARY;
  assert.equal(codePointLength(belt.tasks[1]), 121);

  for (const [spelling, baseText] of makeSpellings(belt)) {
    const atLimit = padToByteLength(baseText, MAX_FILE_BYTES);
    const overLimit = padToByteLength(baseText, MAX_FILE_BYTES + 1);

    for (const mode of MODES) {
      const validate = validators[mode];
      assert.equal(
        validate(JSON.parse(atLimit)),
        false,
        `at limit (${mode}, ${spelling}): Ajv should reject 121-code-point task`,
      );
      const atLimitErrors = structuredClone(validate.errors);
      assert.ok(
        atLimitErrors.some(
          (error) =>
            error.instancePath === "/tasks/1" &&
            error.keyword === "maxLength" &&
            error.params.limit === 120,
        ),
        `at limit (${mode}, ${spelling}): missing task maxLength error; got ${JSON.stringify(atLimitErrors)}`,
      );

      const readerAtLimit = readBelt(atLimit, mode);
      assert.equal(readerAtLimit.ok, false);
      assert.ok(
        readerAtLimit.problems.some(
          (problem) =>
            problem.field === "tasks[1]" &&
            problem.fix.includes("Use 1 to 120 Unicode code points."),
        ),
        `at limit reader (${mode}, ${spelling}): expected tasks[1] limit diagnostic; got ${JSON.stringify(readerAtLimit.problems)}`,
      );

      assert.equal(validate(JSON.parse(overLimit)), false);
      assert.deepEqual(validate.errors, atLimitErrors);
      assertSizeRejection(overLimit, mode, `task ${spelling}`);
    }
  }

  const restored = makeMixedBelt();
  assertCleanShortSpelling(restored, "task");
});

test("originless server distinguishes local from portable at 256 KiB and fails for size above it", () => {
  const belt = makeMixedBelt();
  delete belt.items[1].package;

  for (const [spelling, baseText] of makeSpellings(belt)) {
    const atLimit = padToByteLength(baseText, MAX_FILE_BYTES);
    const overLimit = padToByteLength(baseText, MAX_FILE_BYTES + 1);

    // Local mode accepts an originless server at 256 KiB.
    assert.equal(
      validators.local(JSON.parse(atLimit)),
      true,
      `local at limit (${spelling}): ${JSON.stringify(validators.local.errors)}`,
    );
    const localAtLimit = readBelt(atLimit, "local");
    assert.equal(
      localAtLimit.ok,
      true,
      `local reader at limit (${spelling}): ${JSON.stringify(localAtLimit.ok ? null : localAtLimit.problems)}`,
    );

    // Portable mode rejects an originless server at 256 KiB.
    assert.equal(validators.portable(JSON.parse(atLimit)), false);
    const portableErrors = structuredClone(validators.portable.errors);
    assert.ok(
      portableErrors.some((error) => error.instancePath === "/items/1"),
      `portable at limit (${spelling}): expected /items/1 error; got ${JSON.stringify(portableErrors)}`,
    );
    const portableAtLimit = readBelt(atLimit, "portable");
    assert.equal(portableAtLimit.ok, false);
    assert.ok(
      portableAtLimit.problems.some((problem) => problem.field === "items[1]"),
      `portable reader at limit (${spelling}): expected items[1] problem; got ${JSON.stringify(portableAtLimit.problems)}`,
    );
    assert.ok(
      portableAtLimit.problems.every(
        (problem) => problem.message !== "Belt exceeds the maximum size.",
      ),
    );

    // Above 256 KiB, decoded schema results are unchanged while readBelt rejects both modes for size.
    assert.equal(validators.local(JSON.parse(overLimit)), true);
    assertSizeRejection(overLimit, "local", `originless ${spelling}`);

    assert.equal(validators.portable(JSON.parse(overLimit)), false);
    assert.deepEqual(validators.portable.errors, portableErrors);
    assertSizeRejection(overLimit, "portable", `originless ${spelling}`);
  }

  const restored = makeMixedBelt();
  assertCleanShortSpelling(restored, "originless");
});
