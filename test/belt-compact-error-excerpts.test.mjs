import test from "node:test";
import assert from "node:assert/strict";
import { formatBeltErrorExcerpt } from "../packages/core/src/belt-error-excerpt.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;

function validSkill(overrides = {}) {
  return {
    kind: "skill",
    name: "sample-skill",
    repo: "github.com/example-org/sample-skills",
    path: "skills/sample",
    commit: VALID_COMMIT,
    ...overrides,
  };
}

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

test("default output is unchanged for long single-line JSON and flow YAML", () => {
  const belt = {
    format_version: 1,
    name: "long-default",
    version: "1.0.0",
    description: "x".repeat(200),
    items: [validSkill({ path: "../outside" })],
  };
  const json = JSON.stringify(belt);
  const result = readBelt(json, "portable");
  assert.equal(result.ok, false);
  if (result.ok) return;

  const defaultOutput = formatBeltErrorExcerpt(json, result.problems);
  assert.equal(sourceLineFrom(defaultOutput, 1), json);
  assert.equal(defaultOutput.includes("..."), false);

  const flowYaml = `{format_version: 1, name: "long-flow", version: "1.0.0", description: "${"y".repeat(200)}", items: [{kind: skill, name: "s", repo: "github.com/example/r", path: "../outside", commit: "${VALID_COMMIT}"}]}`;
  const yamlResult = readBelt(flowYaml, "portable");
  assert.equal(yamlResult.ok, false);
  if (yamlResult.ok) return;

  const yamlDefault = formatBeltErrorExcerpt(flowYaml, yamlResult.problems);
  assert.equal(sourceLineFrom(yamlDefault, 1), flowYaml);
  assert.equal(yamlDefault.includes("..."), false);
});

test("compact excerpt clips a single error on a long JSON line and preserves line and fix", () => {
  const belt = {
    format_version: 1,
    name: "compact-single",
    version: "1.0.0",
    description: "d".repeat(180),
    items: [validSkill({ path: "../outside" })],
  };
  const json = JSON.stringify(belt);
  assert.ok(json.length > 250);

  const result = readBelt(json, "portable");
  assert.equal(result.ok, false);
  if (result.ok) return;

  const output = formatBeltErrorExcerpt(json, result.problems, {
    compact: true,
    maxLineLength: 100,
    contextChars: 16,
  });
  const source = sourceLineFrom(output, 1);

  assert.match(output, /^- items\[0\]\.path \(line 1\):/m);
  assert.match(output, /Fix: Use a relative skill folder/);
  assert.ok(source.startsWith("..."), `expected leading ellipsis: ${source}`);
  assert.ok(source.endsWith("..."), `expected trailing ellipsis: ${source}`);
  assert.ok(source.includes('"path":"../outside"'));
  assert.ok(source.length < json.length / 2);
});

test("compact excerpt separates distant errors and combines nearby spans on one line", () => {
  const belt = {
    format_version: 1,
    name: "distant-errors",
    version: "bad",
    description: "m".repeat(220),
    items: [
      validSkill({ name: "first", path: "skills/first" }),
      validSkill({
        name: "second",
        repo: "github.com/example-org/other-skills",
        path: "../escape",
        commit: "bad-commit",
      }),
    ],
  };
  const json = JSON.stringify(belt);
  const result = readBelt(json, "portable");
  assert.equal(result.ok, false);
  if (result.ok) return;

  const output = formatBeltErrorExcerpt(json, result.problems, {
    compact: true,
    maxLineLength: 100,
    contextChars: 12,
  });
  const source = sourceLineFrom(output, 1);

  assert.ok(source.includes('"version":"bad"'));
  assert.ok(source.includes('"path":"../escape"'));
  assert.ok(source.includes('"commit":"bad-commit"'));
  // The middle filler between version and items[1] is clipped.
  assert.equal(source.includes("m".repeat(40)), false);
  // Distant spans are separated by an ellipsis; nearby path+commit are merged.
  const betweenPathAndCommit = source.slice(
    source.indexOf('"path":"../escape"'),
    source.indexOf('"commit":"bad-commit"'),
  );
  assert.equal(
    betweenPathAndCommit.includes("..."),
    false,
    `expected nearby path and commit spans to merge: ${source}`,
  );
  assert.ok(
    source.includes("..."),
    `expected clipping marker between distant spans: ${source}`,
  );
  for (const problem of result.problems) {
    assert.ok(output.includes(`- ${problem.field} (line ${problem.line}):`));
    assert.ok(output.includes(`  Fix: ${problem.fix}`));
  }
});

test("compact excerpt supports long single-line flow YAML root and block-key collections", () => {
  const flowRoot = `{format_version: 1, name: "flow-root", version: "1.0.0", description: "${"a".repeat(160)}", items: [{kind: skill, name: "s", repo: "github.com/example/r", path: "../bad", commit: "${VALID_COMMIT}"}]}`;
  const rootProblems = [
    {
      line: 1,
      field: "items[0].path",
      message: "Text does not match the belt format or its limits.",
      fix: "Use a relative skill folder.",
    },
  ];
  const rootExcerpt = formatBeltErrorExcerpt(flowRoot, rootProblems, {
    compact: true,
    maxLineLength: 90,
    contextChars: 14,
  });
  const rootSource = sourceLineFrom(rootExcerpt, 1);
  assert.ok(rootSource.includes('path: "../bad"'));
  assert.ok(rootSource.includes("..."));
  assert.ok(rootSource.length < flowRoot.length);

  const blockWithFlow = [
    "format_version: 1",
    "name: block-flow",
    'version: "1.0.0"',
    `items: [{kind: tool, server: "srv", package: "npm:@org/pkg@1.0.0", tools: [{name: "one", fingerprint: "${VALID_FINGERPRINT}"}, {name: "two", fingerprint: "bad-fp"}]}]`,
  ].join("\n");
  const blockResult = readBelt(blockWithFlow, "portable");
  assert.equal(blockResult.ok, false);
  if (blockResult.ok) return;

  const blockExcerpt = formatBeltErrorExcerpt(
    blockWithFlow,
    blockResult.problems,
    {
      compact: true,
      maxLineLength: 90,
      contextChars: 14,
    },
  );
  const blockSource = sourceLineFrom(blockExcerpt, 4);
  assert.match(blockExcerpt, /items\[0\]\.tools\[1\]\.fingerprint \(line 4\)/);
  assert.ok(blockSource.includes('fingerprint: "bad-fp"'));
  assert.ok(blockSource.startsWith("..."));
  assert.ok(blockSource.length < blockWithFlow.split("\n")[3].length);
});

test("compact excerpt handles escaped strings and escaped JSON keys", () => {
  const escapedDesc = 'quote \\"path\\":\\"../fake\\" and brace } ] , \\\\ end';
  const json =
    `{"format_version":1,"name":"escaped","version":"1.0.0",` +
    `"description":"${escapedDesc} ${"z".repeat(80)}",` +
    `"items":[{"kind":"skill","name":"s","repo":"github.com/example/r",` +
    `"\\u0070ath":"../real","commit":"${VALID_COMMIT}"}]}`;
  const result = readBelt(json, "portable");
  assert.equal(result.ok, false);
  if (result.ok) return;

  const output = formatBeltErrorExcerpt(json, result.problems, {
    compact: true,
    maxLineLength: 90,
    contextChars: 12,
  });
  const source = sourceLineFrom(output, 1);

  assert.ok(source.includes('"\\u0070ath":"../real"'));
  assert.equal(source.includes("../fake"), false);

  const singleQuotedFlow = [
    "format_version: 1",
    "name: single-quoted",
    'version: "1.0.0"',
    `items: [{kind: skill, name: 'it''s: ok', repo: 'github.com/example/r', path: 'skills/ok', commit: '${VALID_COMMIT}'}, {kind: skill, name: 'other', repo: 'github.com/example/r2', path: '../bad', commit: '${VALID_COMMIT}'}]`,
  ].join("\n");
  const yamlResult = readBelt(singleQuotedFlow, "portable");
  assert.equal(yamlResult.ok, false);
  if (yamlResult.ok) return;

  const yamlOutput = formatBeltErrorExcerpt(
    singleQuotedFlow,
    yamlResult.problems,
    {
      compact: true,
      maxLineLength: 90,
      contextChars: 12,
    },
  );
  const yamlSource = sourceLineFrom(yamlOutput, 4);
  assert.ok(yamlSource.includes("path: '../bad'"));
  assert.ok(yamlSource.includes("..."));
});

test("compact excerpt never splits supplementary Unicode characters", () => {
  const emojiFiller = "🧭😀𐐷".repeat(40);
  const json = JSON.stringify({
    format_version: 1,
    name: "unicode-belt",
    version: "1.0.0",
    description: emojiFiller,
    items: [validSkill({ path: "../🧭-bad" })],
  });

  const result = readBelt(json, "portable");
  assert.equal(result.ok, false);
  if (result.ok) return;

  for (const contextChars of [1, 2, 3, 5, 11, 17]) {
    const output = formatBeltErrorExcerpt(json, result.problems, {
      compact: true,
      maxLineLength: 80,
      contextChars,
    });
    const source = sourceLineFrom(output, 1);
    assert.equal(
      hasLoneSurrogate(source),
      false,
      `split surrogate with contextChars=${contextChars}: ${source}`,
    );
    assert.ok(source.includes('"path":"../🧭-bad"'));
  }
});

test("compact excerpt disambiguates repeated field names by full path and flags duplicate keys", () => {
  const json = JSON.stringify({
    format_version: 1,
    name: "repeated-names",
    version: "1.0.0",
    description: "p".repeat(120),
    items: [
      validSkill({ name: "first-ok", path: "skills/first" }),
      validSkill({
        name: 123,
        repo: "github.com/example-org/second-skills",
        path: "skills/second",
      }),
    ],
  });

  const result = readBelt(json, "portable");
  assert.equal(result.ok, false);
  if (result.ok) return;

  const output = formatBeltErrorExcerpt(json, result.problems, {
    compact: true,
    maxLineLength: 90,
    contextChars: 12,
  });
  const source = sourceLineFrom(output, 1);
  assert.ok(source.includes('"name":123'));
  assert.equal(source.includes('"name":"repeated-names"'), false);
  assert.equal(source.includes('"name":"first-ok"'), false);

  // Duplicate keys on the same object make location ambiguous.
  const duplicateLine =
    `{"format_version":1,"name":"first","name":"second","version":"1.0.0",` +
    `"description":"${"d".repeat(120)}","items":[]}`;
  const duplicateProblems = [
    {
      line: 1,
      field: "name",
      message: "Duplicate mapping key.",
      fix: "Keep only one value for this key.",
    },
  ];
  const dupOutput = formatBeltErrorExcerpt(duplicateLine, duplicateProblems, {
    compact: true,
    maxLineLength: 80,
    contextChars: 12,
  });
  const dupSource = sourceLineFrom(dupOutput, 1);
  assert.match(dupSource, /location ambiguous for name/);
  assert.equal(dupSource.includes('"first"'), false);
  assert.equal(dupSource.includes('"second"'), false);
  assert.match(dupOutput, /- name \(line 1\): Duplicate mapping key\./);
});

test("compact excerpt handles unavailable, missing, and mixed ambiguous locations", () => {
  const json = JSON.stringify({
    format_version: 1,
    name: "missing-field",
    description: "x".repeat(140),
    items: [validSkill({ path: "../outside" })],
  });
  const problems = [
    {
      line: 1,
      field: "version",
      message: "Required field is missing.",
      fix: "Add this required field with a valid value.",
    },
    {
      line: 1,
      field: "items[0].path",
      message: "Text does not match the belt format or its limits.",
      fix: "Use a relative skill folder.",
    },
    {
      line: 0,
      field: "external",
      message: "Unavailable line.",
      fix: "Inspect the source manually.",
    },
    {
      line: 99,
      field: "out_of_range",
      message: "Line past end of file.",
      fix: "Inspect the source manually.",
    },
  ];

  const output = formatBeltErrorExcerpt(json, problems, {
    compact: true,
    maxLineLength: 90,
    contextChars: 12,
  });
  const source = sourceLineFrom(output, 1);
  assert.ok(source.includes('"path":"../outside"'));
  assert.match(output, /Note: location ambiguous for version/);
  assert.match(output, /- external \(line 0\): Unavailable line\./);
  assert.match(output, /- out_of_range \(line 99\): Line past end of file\./);

  // Unparseable long line should not guess a column.
  const broken = `{"format_version": 1, "name": "broken", ${"b".repeat(140)}`;
  const brokenOutput = formatBeltErrorExcerpt(
    broken,
    [
      {
        line: 1,
        field: "name",
        message: "Malformed flow collection.",
        fix: "Close every collection.",
      },
    ],
    { compact: true, maxLineLength: 80 },
  );
  assert.match(sourceLineFrom(brokenOutput, 1), /location ambiguous for name/);
});

test("compact excerpt bounds very long single field values and leaves short lines intact", () => {
  const shortLine = JSON.stringify({
    format_version: 1,
    name: "short",
    version: "bad",
    items: [],
  });
  const shortOutput = formatBeltErrorExcerpt(
    shortLine,
    [
      {
        line: 1,
        field: "version",
        message: "Invalid version.",
        fix: "Use SemVer.",
      },
    ],
    { compact: true, maxLineLength: 200 },
  );
  assert.equal(sourceLineFrom(shortOutput, 1), shortLine);

  const hugeValue = JSON.stringify({
    format_version: 1,
    name: "huge-desc",
    version: "1.0.0",
    description: "w".repeat(400),
    items: [],
  });
  const hugeOutput = formatBeltErrorExcerpt(
    hugeValue,
    [
      {
        line: 1,
        field: "description",
        message: "Too long.",
        fix: "Shorten description.",
      },
    ],
    { compact: true, maxLineLength: 90, contextChars: 10 },
  );
  const hugeSource = sourceLineFrom(hugeOutput, 1);
  assert.ok(hugeSource.includes('"description":'));
  assert.ok(hugeSource.startsWith("..."));
  assert.ok(hugeSource.endsWith("..."));
  assert.ok(
    hugeSource.length <= 100,
    `expected bounded excerpt length, got ${hugeSource.length}: ${hugeSource}`,
  );
});
