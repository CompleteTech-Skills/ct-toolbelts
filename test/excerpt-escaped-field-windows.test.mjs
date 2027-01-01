import test from "node:test";
import assert from "node:assert/strict";
import { formatBeltErrorExcerpt } from "../packages/core/src/belt-error-excerpt.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const VALID_COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const VALID_COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const VALID_FP_A = `sha256:${"a".repeat(64)}`;
const VALID_FP_B = `sha256:${"b".repeat(64)}`;

function sourceLineFrom(output, lineNumber) {
  const match = output.match(new RegExp(`^>\\s+${lineNumber} \\| (.*)$`, "m"));
  assert.ok(match, `expected marked source line ${lineNumber} in:\n${output}`);
  return match[1];
}

function hasLoneSurrogate(text) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function buildSkillJson(commitKey, badCommitValue) {
  const description =
    'decoy "commit":"bad-decoy" and "\\u0063ommit":"bad-escaped-decoy" items[1].commit } ] , 🧭😀𐐷 ' +
    "x".repeat(120);
  return (
    `{"format_version":1,"name":"escaped-commit-window","version":"1.0.0",` +
    `"description":${JSON.stringify(description)},` +
    `"items":[` +
    `{"kind":"skill","name":"first","repo":"github.com/example-org/one","path":"skills/one","commit":"${VALID_COMMIT_A}"},` +
    `{"kind":"skill","name":"second","repo":"github.com/example-org/two","path":"skills/two","${commitKey}":"${badCommitValue}"},` +
    `{"kind":"skill","name":"third","repo":"github.com/example-org/three","path":"skills/three","commit":"${VALID_COMMIT_B}"}` +
    `]}`
  );
}

test("compares literal and escaped commit keys on long single-line JSON with decoys and astral characters", () => {
  const variants = [
    { label: "literal", key: "commit", value: "bad-commit" },
    { label: "partial-escape", key: "\\u0063ommit", value: "bad-commit" },
    {
      label: "full-escape",
      key: "\\u0063\\u006F\\u006D\\u006D\\u0069\\u0074",
      value: "bad-commit",
    },
  ];

  let baselineProblems;
  for (const variant of variants) {
    const json = buildSkillJson(variant.key, variant.value);
    const result = readBelt(json, "portable");
    assert.equal(result.ok, false, `${variant.label} should fail validation`);
    assert.equal(Object.hasOwn(result, "belt"), false);

    if (baselineProblems === undefined) {
      baselineProblems = result.problems;
    } else {
      assert.deepEqual(
        result.problems,
        baselineProblems,
        `${variant.label} should report identical problem line, field, message, and fix`,
      );
    }

    assert.equal(result.problems.length, 1);
    const problem = result.problems[0];
    assert.equal(problem.line, 1);
    assert.equal(problem.field, "items[1].commit");
    assert.match(problem.fix, /40 or 64 lowercase hexadecimal/);

    const compact = formatBeltErrorExcerpt(json, result.problems, {
      compact: true,
      maxLineLength: 100,
      contextChars: 14,
    });
    const source = sourceLineFrom(compact, 1);
    const expectedToken = `"${variant.key}":"${variant.value}"`;

    assert.ok(
      compact.includes(
        `- ${problem.field} (line ${problem.line}): ${problem.message}`,
      ),
      `${variant.label}: missing diagnostic header in:\n${compact}`,
    );
    assert.ok(
      compact.includes(`  Fix: ${problem.fix}`),
      `${variant.label}: missing fix in:\n${compact}`,
    );
    assert.ok(
      source.includes(expectedToken),
      `${variant.label}: expected ${expectedToken} in:\n${source}`,
    );
    assert.equal(source.includes("bad-decoy"), false);
    assert.equal(source.includes("bad-escaped-decoy"), false);
    assert.equal(source.includes(VALID_COMMIT_A), false);
    assert.equal(source.includes(VALID_COMMIT_B), false);
    assert.ok(source.startsWith("..."));
    assert.ok(source.length < json.length / 2);
    assert.equal(hasLoneSurrogate(source), false);

    // Default (non-compact) excerpt keeps the full original line.
    const full = formatBeltErrorExcerpt(json, result.problems);
    assert.equal(sourceLineFrom(full, 1), json);
  }
});

test("keeps astral characters intact across context sizes when escaped key follows supplementary code points", () => {
  const json = buildSkillJson("\\u0063ommit", "bad-commit-🧭");
  const result = readBelt(json, "portable");
  assert.equal(result.ok, false);
  if (result.ok) return;

  for (const contextChars of [0, 1, 2, 5, 11, 18]) {
    const output = formatBeltErrorExcerpt(json, result.problems, {
      compact: true,
      maxLineLength: 90,
      contextChars,
    });
    const source = sourceLineFrom(output, 1);
    assert.equal(
      hasLoneSurrogate(source),
      false,
      `lone surrogate at contextChars=${contextChars}: ${source}`,
    );
    assert.ok(source.includes('"\\u0063ommit":"bad-commit-🧭"'));
    assert.equal(source.includes("bad-decoy"), false);
  }
});

test("compares literal and escaped nested fingerprint fields with repeated tool entries", () => {
  const description =
    'decoy "fingerprint":"sha256:bad-decoy" tools[1].fingerprint 🚀𐐷 ' +
    "d".repeat(120);
  const makeJson = (fpKey) =>
    `{"format_version":1,"name":"escaped-fingerprint","version":"1.0.0",` +
    `"description":${JSON.stringify(description)},` +
    `"items":[{"kind":"tool","server":"tools-srv","package":"npm:@example-org/tools@1.0.0","tools":[` +
    `{"name":"first_tool","fingerprint":"${VALID_FP_A}"},` +
    `{"name":"second_tool","${fpKey}":"sha256:not-hex"},` +
    `{"name":"third_tool","fingerprint":"${VALID_FP_B}"}` +
    `]}]}`;

  const literalJson = makeJson("fingerprint");
  const escapedJson = makeJson("\\u0066ingerprint");

  const literalResult = readBelt(literalJson, "portable");
  const escapedResult = readBelt(escapedJson, "portable");
  assert.equal(literalResult.ok, false);
  assert.equal(escapedResult.ok, false);
  if (literalResult.ok || escapedResult.ok) return;

  assert.deepEqual(escapedResult.problems, literalResult.problems);
  assert.equal(
    escapedResult.problems[0].field,
    "items[0].tools[1].fingerprint",
  );

  const escapedCompact = formatBeltErrorExcerpt(
    escapedJson,
    escapedResult.problems,
    { compact: true, maxLineLength: 90, contextChars: 12 },
  );
  const source = sourceLineFrom(escapedCompact, 1);
  assert.ok(source.includes('"\\u0066ingerprint":"sha256:not-hex"'));
  assert.equal(source.includes("bad-decoy"), false);
  assert.equal(source.includes(VALID_FP_A), false);
  assert.equal(source.includes(VALID_FP_B), false);
  assert.equal(hasLoneSurrogate(source), false);
});

test("preserves full-line fallback and flags ambiguity for duplicate literal/escaped keys and malformed lines", () => {
  const description = "decoy commit 🧭 " + "z".repeat(120);
  const dupJson =
    `{"format_version":1,"name":"dup-escaped-key","version":"1.0.0",` +
    `"description":${JSON.stringify(description)},` +
    `"items":[` +
    `{"kind":"skill","name":"first","repo":"github.com/example-org/one","path":"skills/one","commit":"${VALID_COMMIT_A}","\\u0063ommit":"bad-commit"}` +
    `]}`;

  const dupResult = readBelt(dupJson, "portable");
  assert.equal(dupResult.ok, false);
  if (dupResult.ok) return;

  assert.equal(dupResult.problems[0].field, "items[0].commit");
  assert.equal(dupResult.problems[0].message, "Duplicate mapping key.");

  // Full-line fallback stays intact by default.
  const fullFallback = formatBeltErrorExcerpt(dupJson, dupResult.problems);
  assert.equal(sourceLineFrom(fullFallback, 1), dupJson);

  // Compact mode refuses to guess between duplicate literal and escaped keys.
  const compactDup = formatBeltErrorExcerpt(dupJson, dupResult.problems, {
    compact: true,
    maxLineLength: 90,
    contextChars: 12,
  });
  const dupSource = sourceLineFrom(compactDup, 1);
  assert.match(dupSource, /location ambiguous for items\[0\]\.commit/);
  assert.equal(dupSource.includes("bad-commit"), false);
  assert.equal(dupSource.includes(VALID_COMMIT_A), false);

  // Malformed long JSON keeps full-line fallback in default mode and flags ambiguity in compact mode.
  const broken =
    `{"format_version":1,"name":"broken","version":"1.0.0",` +
    `"description":"🧭 ${"b".repeat(120)}",` +
    `"items":[{"kind":"skill","name":"s","\\u0063ommit":"bad-commit"`;
  const brokenProblems = [
    {
      line: 1,
      field: "items[0].commit",
      message: "Malformed flow collection.",
      fix: "Close every collection.",
    },
  ];
  assert.equal(
    sourceLineFrom(formatBeltErrorExcerpt(broken, brokenProblems), 1),
    broken,
  );
  assert.match(
    sourceLineFrom(
      formatBeltErrorExcerpt(broken, brokenProblems, {
        compact: true,
        maxLineLength: 80,
      }),
      1,
    ),
    /location ambiguous for items\[0\]\.commit/,
  );
});

test("keeps valid literal and escaped JSON belts unchanged", () => {
  const literalJson = buildSkillJson("commit", VALID_COMMIT_B);
  const escapedJson = buildSkillJson("\\u0063ommit", VALID_COMMIT_B);

  const literalResult = readBelt(literalJson, "portable");
  const escapedResult = readBelt(escapedJson, "portable");

  assert.equal(literalResult.ok, true);
  assert.equal(escapedResult.ok, true);
  if (!literalResult.ok || !escapedResult.ok) return;

  assert.deepEqual(escapedResult.belt, literalResult.belt);
  assert.equal(escapedResult.belt.items[1].commit, VALID_COMMIT_B);
});
