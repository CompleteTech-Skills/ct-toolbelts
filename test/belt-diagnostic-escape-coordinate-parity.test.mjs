import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { readBeltWithDiagnosticColumns } from "../packages/core/src/belt-diagnostic-column-locator.ts";
import { readBeltWithDiagnosticByteLocations } from "../packages/core/src/belt-diagnostic-byte-locations.ts";

const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const VALID_FINGERPRINT_2 = `sha256:${"b".repeat(64)}`;
const VALID_PACKAGE_1 = "npm:@example-org/alpha-tools@1.0.0";
const VALID_PACKAGE_2 = "npm:@example-org/beta-tools@2.0.0";

const LITERAL_LABEL = "🧰 café 日本語 🚀";
const ESCAPED_LABEL =
  "\\uD83E\\uDDF0 caf\\u00E9 \\u65E5\\u672C\\u8A9E \\uD83D\\uDE80";
const LITERAL_REPEAT = "check_links";
const ESCAPED_REPEAT = "check_\\u006Cinks";

const LITERAL_SURROGATES = "🧰🚀😀";
const ESCAPED_SURROGATES = "\\uD83E\\uDDF0\\uD83D\\uDE80\\uD83D\\uDE00";

/**
 * Assemble text from string chunks and `{ mark: name }` anchors, recording each
 * anchor's exact UTF-8 byte offset, 1-based line (CRLF/CR/LF aware, ignoring a
 * leading BOM), and 1-based Unicode code-point column independently of the
 * parser or diagnostic locators.
 */
function buildMarkedDocument(parts) {
  let text = "";
  const markers = new Map();

  for (const part of parts) {
    if (typeof part === "string") {
      text += part;
      continue;
    }
    const byteOffset = Buffer.byteLength(text, "utf8");
    let line = 1;
    let column = 1;
    let i = text.startsWith("\uFEFF") ? 1 : 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === "\r") {
        if (text[i + 1] === "\n") i++;
        line++;
        column = 1;
        i++;
        continue;
      }
      if (ch === "\n") {
        line++;
        column = 1;
        i++;
        continue;
      }
      const codePoint = text.codePointAt(i);
      i += codePoint > 0xffff ? 2 : 1;
      column++;
    }
    assert.equal(
      markers.has(part.mark),
      false,
      `duplicate marker name ${part.mark}`,
    );
    markers.set(part.mark, { byteOffset, line, column });
  }

  return { text, markers };
}

function assertByteLocationsMatchColumns(text, mode) {
  const columns = readBeltWithDiagnosticColumns(text, mode);
  const bytes = readBeltWithDiagnosticByteLocations(text, mode);

  assert.equal(bytes.ok, columns.ok);
  assert.equal(Object.hasOwn(bytes, "belt"), columns.ok);

  if (columns.ok) {
    assert.deepEqual(bytes.belt, columns.belt);
    return bytes;
  }

  assert.equal(bytes.problems.length, columns.problems.length);
  for (let i = 0; i < columns.problems.length; i++) {
    const colProblem = columns.problems[i];
    const byteProblem = bytes.problems[i];
    assert.equal(byteProblem.line, colProblem.line);
    assert.equal(byteProblem.field, colProblem.field);
    assert.equal(byteProblem.message, colProblem.message);
    assert.equal(byteProblem.fix, colProblem.fix);
    assert.equal(
      Object.hasOwn(byteProblem, "column"),
      Object.hasOwn(colProblem, "column"),
    );
    if (colProblem.column !== undefined) {
      assert.equal(byteProblem.column, colProblem.column);
    }
  }
  return bytes;
}

function stripOptionalBom(text) {
  return text.startsWith("\uFEFF") ? text.slice(1) : text;
}

function assertEquivalentJson(literalText, escapedText) {
  assert.deepEqual(
    JSON.parse(stripOptionalBom(literalText)),
    JSON.parse(stripOptionalBom(escapedText)),
  );
}

function assertDiagnosticParity(literalResult, escapedResult) {
  assert.equal(literalResult.ok, escapedResult.ok);
  assert.equal(Object.hasOwn(literalResult, "belt"), literalResult.ok);
  assert.equal(Object.hasOwn(escapedResult, "belt"), escapedResult.ok);

  if (literalResult.ok) {
    assert.deepEqual(literalResult.belt, escapedResult.belt);
    return;
  }

  assert.equal(literalResult.problems.length, escapedResult.problems.length);
  for (let i = 0; i < literalResult.problems.length; i++) {
    const left = literalResult.problems[i];
    const right = escapedResult.problems[i];
    assert.equal(left.line, right.line, `line mismatch at problem ${i}`);
    assert.equal(left.field, right.field, `field mismatch at problem ${i}`);
    assert.equal(
      left.message,
      right.message,
      `message mismatch at problem ${i}`,
    );
    assert.equal(left.fix, right.fix, `fix mismatch at problem ${i}`);
  }
}

function assertProblemMatchesMarker(text, problem, marker, expectedToken) {
  assert.ok(problem, `missing diagnostic for token ${expectedToken}`);
  assert.ok(marker, `missing marker for token ${expectedToken}`);
  assert.equal(problem.line, marker.line);
  assert.equal(problem.column, marker.column);
  assert.equal(problem.byteOffset, marker.byteOffset);
  const rawBytes = Buffer.from(text, "utf8");
  const slice = rawBytes.subarray(problem.byteOffset).toString("utf8");
  assert.equal(
    slice.startsWith(expectedToken),
    true,
    `expected offset ${problem.byteOffset} to start with ${JSON.stringify(expectedToken)}, got ${JSON.stringify(slice.slice(0, expectedToken.length + 12))}`,
  );
}

function buildMultiErrorJson({
  labelText,
  repeatToolName,
  secondServer = labelText,
  includeSecondOrigin = false,
  secondToolName = "bad tool",
  secondFingerprint = "not-a-sha256",
  includeExtraField = true,
  thirdKind = "prompt",
  includeThirdItem = true,
  trailingNewline = false,
}) {
  const parts = [
    "\uFEFF{\r\n",
    `  "format_version": 1,\r`,
    `  "name": "escape-parity-belt",\n`,
    `  "version": "1.0.0",\r\n`,
    `  "description": "${labelText}",\r`,
    `  "items": [\n`,
    `    {"kind": "tool", "server": "valid-sibling", "package": "${VALID_PACKAGE_1}", "tools": [{"name": "check_links", "fingerprint": "${VALID_FINGERPRINT}"}]},\r\n`,
    `    `,
    { mark: "items[1]" },
    `{"kind": "tool", `,
    { mark: "items[1].server" },
    `"server": "${secondServer}", `,
  ];

  if (includeSecondOrigin) {
    parts.push(`"package": "${VALID_PACKAGE_2}", `);
  }
  if (includeExtraField) {
    parts.push({ mark: "items[1].extra_field" }, `"extra_field": true, `);
  }

  parts.push(
    `"tools": [{"name": "${repeatToolName}", "fingerprint": "${VALID_FINGERPRINT_2}"}, `,
    `{`,
    { mark: "items[1].tools[1].name" },
    `"name": "${secondToolName}", `,
    { mark: "items[1].tools[1].fingerprint" },
    `"fingerprint": "${secondFingerprint}"}]}`,
  );

  if (includeThirdItem) {
    parts.push(
      `,\r`,
      `    {`,
      { mark: "items[2].kind" },
      `"kind": "${thirdKind}", "name": "bad-item"}\n`,
    );
  } else {
    parts.push(`\n`);
  }

  parts.push(`  ]}`);
  if (trailingNewline) parts.push("\r\n");

  return buildMarkedDocument(parts);
}

test("literal multibyte and escaped surrogate pair JSON documents match diagnostics and exact UTF-8 byte offsets", () => {
  const literal = buildMultiErrorJson({
    labelText: LITERAL_LABEL,
    repeatToolName: LITERAL_REPEAT,
  });
  const escaped = buildMultiErrorJson({
    labelText: ESCAPED_LABEL,
    repeatToolName: ESCAPED_REPEAT,
  });

  // Verify semantic equivalence after stripping leading UTF-8 BOM.
  assertEquivalentJson(literal.text, escaped.text);
  assert.equal(literal.text.startsWith("\uFEFF"), true);
  assert.equal(escaped.text.startsWith("\uFEFF"), true);

  for (const mode of ["local", "portable"]) {
    const litResult = assertByteLocationsMatchColumns(literal.text, mode);
    const escResult = assertByteLocationsMatchColumns(escaped.text, mode);

    assert.equal(litResult.ok, false);
    assert.equal(escResult.ok, false);
    assert.equal(Object.hasOwn(litResult, "belt"), false);
    assert.equal(Object.hasOwn(escResult, "belt"), false);

    assertDiagnosticParity(litResult, escResult);

    const litByField = new Map(litResult.problems.map((p) => [p.field, p]));
    const escByField = new Map(escResult.problems.map((p) => [p.field, p]));

    // Repeated tool name on the valid sibling must not pull offsets backwards.
    for (const [field, token] of [
      ["items[1].server", '"server":'],
      ["items[1].extra_field", '"extra_field":'],
      ["items[1].tools[1].name", '"name":'],
      ["items[1].tools[1].fingerprint", '"fingerprint":'],
      ["items[2].kind", '"kind":'],
    ]) {
      assertProblemMatchesMarker(
        literal.text,
        litByField.get(field),
        literal.markers.get(field),
        token,
      );
      assertProblemMatchesMarker(
        escaped.text,
        escByField.get(field),
        escaped.markers.get(field),
        token,
      );
    }

    // Escaped surrogate pairs occupy more ASCII bytes and code points on the
    // same line than the equivalent literal multibyte characters.
    assert.ok(
      escByField.get("items[1].tools[1].name").byteOffset >
        litByField.get("items[1].tools[1].name").byteOffset,
    );
    assert.ok(
      escByField.get("items[1].tools[1].name").column >
        litByField.get("items[1].tools[1].name").column,
    );
    assert.ok(
      escByField.get("items[1].tools[1].fingerprint").byteOffset >
        litByField.get("items[1].tools[1].fingerprint").byteOffset,
    );

    if (mode === "portable") {
      assert.equal(litByField.has("items[1]"), true);
      assertProblemMatchesMarker(
        literal.text,
        litByField.get("items[1]"),
        literal.markers.get("items[1]"),
        "{",
      );
      assertProblemMatchesMarker(
        escaped.text,
        escByField.get("items[1]"),
        escaped.markers.get("items[1]"),
        "{",
      );
    } else {
      assert.equal(litByField.has("items[1]"), false);
      assert.equal(escByField.has("items[1]"), false);
    }
  }
});

test("omits byteOffset and column on ambiguous duplicate keys and missing required fields", () => {
  const makeDuplicate = (labelText, secondNameKey) =>
    "\uFEFF{\r\n" +
    `  "format_version": 1,\r` +
    `  "name": "ambiguous-escape-parity",\n` +
    `  "version": "1.0.0",\r\n` +
    `  "items": [{"kind": "tool", "server": "${labelText}", "package": "${VALID_PACKAGE_1}", "tools": [{"name": "first", ${secondNameKey}: "second", "fingerprint": "bad"}]}]}`;

  const literalDup = makeDuplicate(LITERAL_LABEL, '"name"');
  const escapedDup = makeDuplicate(ESCAPED_LABEL, '"n\\u0061me"');

  for (const mode of ["local", "portable"]) {
    const litResult = assertByteLocationsMatchColumns(literalDup, mode);
    const escResult = assertByteLocationsMatchColumns(escapedDup, mode);

    assert.equal(litResult.ok, false);
    assert.equal(escResult.ok, false);
    assert.equal(Object.hasOwn(litResult, "belt"), false);
    assert.equal(Object.hasOwn(escResult, "belt"), false);

    assertDiagnosticParity(litResult, escResult);

    assert.equal(litResult.problems.length, 1);
    assert.equal(litResult.problems[0].field, "items[0].tools[0].name");
    assert.equal(litResult.problems[0].message, "Duplicate mapping key.");
    assert.equal(Object.hasOwn(litResult.problems[0], "column"), false);
    assert.equal(Object.hasOwn(litResult.problems[0], "byteOffset"), false);
    assert.equal(Object.hasOwn(escResult.problems[0], "column"), false);
    assert.equal(Object.hasOwn(escResult.problems[0], "byteOffset"), false);
  }

  const makeMissing = (labelText) =>
    "\uFEFF{\r\n" +
    `  "format_version": 1,\n` +
    `  "name": "missing-field-parity",\r` +
    `  "version": "1.0.0",\r\n` +
    `  "items": [{"kind": "tool", "server": "${labelText}", "package": "${VALID_PACKAGE_1}", "tools": [{"name": "ok_tool"}]}]}`;

  const literalMissing = makeMissing(LITERAL_LABEL);
  const escapedMissing = makeMissing(ESCAPED_LABEL);
  assertEquivalentJson(literalMissing, escapedMissing);

  for (const mode of ["local", "portable"]) {
    const litResult = assertByteLocationsMatchColumns(literalMissing, mode);
    const escResult = assertByteLocationsMatchColumns(escapedMissing, mode);

    assert.equal(litResult.ok, false);
    assert.equal(escResult.ok, false);
    assert.equal(Object.hasOwn(litResult, "belt"), false);
    assert.equal(Object.hasOwn(escResult, "belt"), false);

    assertDiagnosticParity(litResult, escResult);

    const litMissing = litResult.problems.find(
      (p) => p.field === "items[0].tools[0].fingerprint",
    );
    const escMissing = escResult.problems.find(
      (p) => p.field === "items[0].tools[0].fingerprint",
    );
    assert.ok(litMissing);
    assert.ok(escMissing);
    assert.equal(Object.hasOwn(litMissing, "column"), false);
    assert.equal(Object.hasOwn(litMissing, "byteOffset"), false);
    assert.equal(Object.hasOwn(escMissing, "column"), false);
    assert.equal(Object.hasOwn(escMissing, "byteOffset"), false);
  }
});

test("repairing one error at a time never yields a partial belt in local or portable mode", () => {
  const steps = [
    { label: "initial invalid document", patch: {} },
    { label: "remove invalid third item", patch: { includeThirdItem: false } },
    {
      label: "fix invalid tool name",
      patch: { includeThirdItem: false, secondToolName: "fixed_tool" },
    },
    {
      label: "fix invalid tool fingerprint",
      patch: {
        includeThirdItem: false,
        secondToolName: "fixed_tool",
        secondFingerprint: VALID_FINGERPRINT_2,
      },
    },
    {
      label: "remove unknown extra field",
      patch: {
        includeThirdItem: false,
        secondToolName: "fixed_tool",
        secondFingerprint: VALID_FINGERPRINT_2,
        includeExtraField: false,
      },
    },
    {
      label: "fix invalid server name",
      patch: {
        includeThirdItem: false,
        secondToolName: "fixed_tool",
        secondFingerprint: VALID_FINGERPRINT_2,
        includeExtraField: false,
        secondServer: "beta-tools",
      },
    },
    {
      label: "add portable package origin",
      patch: {
        includeThirdItem: false,
        secondToolName: "fixed_tool",
        secondFingerprint: VALID_FINGERPRINT_2,
        includeExtraField: false,
        secondServer: "beta-tools",
        includeSecondOrigin: true,
      },
    },
  ];

  let prevLocalCount = Infinity;
  let prevPortableCount = Infinity;

  for (const step of steps) {
    const literal = buildMultiErrorJson({
      labelText: LITERAL_LABEL,
      repeatToolName: LITERAL_REPEAT,
      ...step.patch,
    });
    const escaped = buildMultiErrorJson({
      labelText: ESCAPED_LABEL,
      repeatToolName: ESCAPED_REPEAT,
      ...step.patch,
    });
    assertEquivalentJson(literal.text, escaped.text);

    const litLocal = assertByteLocationsMatchColumns(literal.text, "local");
    const escLocal = assertByteLocationsMatchColumns(escaped.text, "local");
    assertDiagnosticParity(litLocal, escLocal);

    const litPortable = assertByteLocationsMatchColumns(
      literal.text,
      "portable",
    );
    const escPortable = assertByteLocationsMatchColumns(
      escaped.text,
      "portable",
    );
    assertDiagnosticParity(litPortable, escPortable);

    const localCount = litLocal.ok ? 0 : litLocal.problems.length;
    const portableCount = litPortable.ok ? 0 : litPortable.problems.length;

    assert.ok(
      localCount <= prevLocalCount,
      `local error count grew at step: ${step.label}`,
    );
    assert.ok(
      portableCount <= prevPortableCount,
      `portable error count grew at step: ${step.label}`,
    );
    prevLocalCount = localCount;
    prevPortableCount = portableCount;

    if (!litLocal.ok) {
      assert.equal(Object.hasOwn(litLocal, "belt"), false);
      assert.equal(Object.hasOwn(escLocal, "belt"), false);
    }
    if (!litPortable.ok) {
      assert.equal(Object.hasOwn(litPortable, "belt"), false);
      assert.equal(Object.hasOwn(escPortable, "belt"), false);
    }

    if (step.label === "fix invalid server name") {
      // At this stage local passes completely while portable still fails
      // without returning a partial belt.
      assert.equal(litLocal.ok, true);
      assert.equal(escLocal.ok, true);
      assert.equal(litPortable.ok, false);
      assert.equal(escPortable.ok, false);
      assert.equal(litPortable.problems.length, 1);
      assert.equal(litPortable.problems[0].field, "items[1]");
      assertProblemMatchesMarker(
        literal.text,
        litPortable.problems[0],
        literal.markers.get("items[1]"),
        "{",
      );
      assertProblemMatchesMarker(
        escaped.text,
        escPortable.problems[0],
        escaped.markers.get("items[1]"),
        "{",
      );
    }

    if (step.label === "add portable package origin") {
      assert.equal(litLocal.ok, true);
      assert.equal(escLocal.ok, true);
      assert.equal(litPortable.ok, true);
      assert.equal(escPortable.ok, true);
      assert.deepEqual(litLocal.belt, escPortable.belt);
    }
  }
});

test("single-line JSON without trailing newline preserves exact offsets after surrogate pairs", () => {
  const buildSingleLine = (surrogates) =>
    buildMarkedDocument([
      `\uFEFF{"format_version":1,"name":"single-line","version":"1.0.0","items":[`,
      `{"kind":"tool","server":"valid-s","package":"${VALID_PACKAGE_1}","tools":[{"name":"same_name","fingerprint":"${VALID_FINGERPRINT}"}]},`,
      `{"kind":"tool","server":"${surrogates}","package":"${VALID_PACKAGE_2}","tools":[{"name":"same_name","fingerprint":"${VALID_FINGERPRINT_2}"},{`,
      { mark: "items[1].tools[1].name" },
      `"name":"bad tool",`,
      { mark: "items[1].tools[1].fingerprint" },
      `"fingerprint":"nope",`,
      { mark: "items[1].tools[1].extra" },
      `"extra":1}]}]}`,
    ]);

  const literal = buildSingleLine(LITERAL_SURROGATES);
  const escaped = buildSingleLine(ESCAPED_SURROGATES);

  assert.equal(literal.text.endsWith("\n"), false);
  assert.equal(escaped.text.endsWith("\n"), false);
  assertEquivalentJson(literal.text, escaped.text);

  const litResult = assertByteLocationsMatchColumns(literal.text, "portable");
  const escResult = assertByteLocationsMatchColumns(escaped.text, "portable");
  assert.equal(litResult.ok, false);
  assert.equal(escResult.ok, false);
  assertDiagnosticParity(litResult, escResult);

  const litByField = new Map(litResult.problems.map((p) => [p.field, p]));
  const escByField = new Map(escResult.problems.map((p) => [p.field, p]));

  for (const [field, token] of [
    ["items[1].tools[1].name", '"name":'],
    ["items[1].tools[1].fingerprint", '"fingerprint":'],
    ["items[1].tools[1].extra", '"extra":'],
  ]) {
    assertProblemMatchesMarker(
      literal.text,
      litByField.get(field),
      literal.markers.get(field),
      token,
    );
    assertProblemMatchesMarker(
      escaped.text,
      escByField.get(field),
      escaped.markers.get(field),
      token,
    );
  }

  // Three 4-byte emoji (12 UTF-8 bytes, 3 code points) vs three escaped
  // surrogate pairs (36 ASCII bytes, 36 code points) => exact delta of 24 bytes
  // and 33 code points.
  assert.equal(
    escByField.get("items[1].tools[1].name").byteOffset -
      litByField.get("items[1].tools[1].name").byteOffset,
    24,
  );
  assert.equal(
    escByField.get("items[1].tools[1].name").column -
      litByField.get("items[1].tools[1].name").column,
    33,
  );
});
