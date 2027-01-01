import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const VALID_COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const VALID_COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const INVALID_COMMIT = "0123456789abcdef";
const VALID_FP_A = `sha256:${"a".repeat(64)}`;
const VALID_FP_B = `sha256:${"b".repeat(64)}`;
const VALID_FP_C = `sha256:${"c".repeat(64)}`;
const INVALID_FP = "sha256:bad";

const EXPECTED_BELT = {
  format_version: 1,
  name: "key-spelling-belt",
  version: "1.0.0",
  description: "Verify field diagnostics across YAML key spellings.",
  items: [
    {
      kind: "skill",
      name: "first-skill",
      repo: "github.com/example-org/sample-skills",
      path: "skills/first-skill",
      commit: VALID_COMMIT_A,
      found_on: ["skills.sh"],
    },
    {
      kind: "skill",
      name: "second-skill",
      repo: "github.com/example-org/sample-skills",
      path: "skills/second-skill",
      commit: VALID_COMMIT_B,
    },
    {
      kind: "tool",
      server: "package-tools",
      package: "npm:@example-org/package-tools@1.2.3",
      tools: [
        {
          name: "check_links",
          fingerprint: VALID_FP_A,
        },
        {
          name: "check_headings",
          fingerprint: VALID_FP_B,
        },
      ],
    },
    {
      kind: "tool",
      server: "remote-tools",
      url: "https://mcp.example.org/remote-tools",
      tools: [
        {
          name: "check_links",
          fingerprint: VALID_FP_C,
        },
      ],
    },
  ],
};

function lineOf(text, needle) {
  const lines = text.split(/\r?\n/);
  const index = lines.findIndex((line) => line.includes(needle));
  assert.notEqual(index, -1, `could not find ${JSON.stringify(needle)}`);
  return index + 1;
}

function assertNoPartialBelt(result) {
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  assert.ok(Array.isArray(result.problems));
  assert.ok(result.problems.length > 0);
  return result.problems;
}

const PLAIN_YAML = [
  "format_version: 1",
  "name: key-spelling-belt",
  'version: "1.0.0"',
  "description: Verify field diagnostics across YAML key spellings.",
  "items:",
  "  - kind: skill",
  "    name: first-skill",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/first-skill",
  `    commit: ${VALID_COMMIT_A}`,
  "    found_on:",
  "      - skills.sh",
  "  - kind: skill",
  "    name: second-skill",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/second-skill",
  `    commit: ${VALID_COMMIT_B}`,
  "  - kind: tool",
  "    server: package-tools",
  "    package: npm:@example-org/package-tools@1.2.3",
  "    tools:",
  "      - name: check_links",
  `        fingerprint: ${VALID_FP_A}`,
  "      - name: check_headings",
  `        fingerprint: ${VALID_FP_B}`,
  "  - kind: tool",
  "    server: remote-tools",
  "    url: https://mcp.example.org/remote-tools",
  "    tools:",
  "      - name: check_links",
  `        fingerprint: ${VALID_FP_C}`,
  "",
].join("\n");

const EQUIVALENT_MIXED_YAML = [
  "format_version: 1",
  "'name': key-spelling-belt",
  '"ver\\u0073ion": "1.0.0"',
  "description: Verify field diagnostics across YAML key spellings.",
  '"it\\u0065ms":',
  "  - kind: skill",
  "    'name': first-skill",
  '    "re\\u0070o": github.com/example-org/sample-skills',
  "    'path': skills/first-skill",
  `    "com\\u006dit": ${VALID_COMMIT_A}`,
  "    found_on:",
  "      - skills.sh",
  '  - "\\u006bind": skill',
  '    "na\\u006de": second-skill',
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/second-skill",
  `    'commit': ${VALID_COMMIT_B}`,
  "  - 'kind': tool",
  '    "ser\\u0076er": package-tools',
  "    package: npm:@example-org/package-tools@1.2.3",
  "    'tools':",
  "      - name: check_links",
  `        "\\u0066ingerprint": ${VALID_FP_A}`,
  '      - "na\\u006de": check_headings',
  `        'fingerprint': ${VALID_FP_B}`,
  "  - kind: tool",
  "    'server': remote-tools",
  '    "\\u0075rl": https://mcp.example.org/remote-tools',
  '    "to\\u006fls":',
  "      - 'name': check_links",
  `        fingerprint: ${VALID_FP_C}`,
  "",
].join("\n");

const EQUIVALENT_ESCAPED_JSON = [
  "{",
  '  "format_version": 1,',
  '  "na\\u006de": "key-spelling-belt",',
  '  "version": "1.0.0",',
  '  "description": "Verify field diagnostics across YAML key spellings.",',
  '  "it\\u0065ms": [',
  "    {",
  '      "\\u006bind": "skill",',
  '      "name": "first-skill",',
  '      "re\\u0070o": "github.com/example-org/sample-skills",',
  '      "\\u0070ath": "skills/first-skill",',
  `      "com\\u006dit": "${VALID_COMMIT_A}",`,
  '      "found_on": ["skills.sh"]',
  "    },",
  "    {",
  '      "kind": "skill",',
  '      "na\\u006de": "second-skill",',
  '      "repo": "github.com/example-org/sample-skills",',
  '      "path": "skills/second-skill",',
  `      "commit": "${VALID_COMMIT_B}"`,
  "    },",
  "    {",
  '      "kind": "tool",',
  '      "ser\\u0076er": "package-tools",',
  '      "package": "npm:@example-org/package-tools@1.2.3",',
  '      "to\\u006fls": [',
  "        {",
  '          "name": "check_links",',
  `          "\\u0066ingerprint": "${VALID_FP_A}"`,
  "        },",
  "        {",
  '          "na\\u006de": "check_headings",',
  `          "fingerprint": "${VALID_FP_B}"`,
  "        }",
  "      ]",
  "    },",
  "    {",
  '      "kind": "tool",',
  '      "server": "remote-tools",',
  '      "\\u0075rl": "https://mcp.example.org/remote-tools",',
  '      "tools": [',
  "        {",
  '          "name": "check_links",',
  `          "fingerprint": "${VALID_FP_C}"`,
  "        }",
  "      ]",
  "    }",
  "  ]",
  "}",
  "",
].join("\n");

test("equivalent valid fixtures with plain, single-quoted, double-quoted, and escaped keys load identically", () => {
  for (const [label, text] of [
    ["plain YAML", PLAIN_YAML],
    ["mixed-key YAML", EQUIVALENT_MIXED_YAML],
    [
      "mixed-key YAML with CRLF",
      EQUIVALENT_MIXED_YAML.replaceAll("\n", "\r\n"),
    ],
    ["escaped-key JSON", EQUIVALENT_ESCAPED_JSON],
  ]) {
    const result = readBelt(text, "portable");
    assert.equal(result.ok, true, `${label} should load`);
    assert.deepEqual(result.belt, EXPECTED_BELT, `${label} belt mismatch`);
  }
});

test("locates wrong values under decoded escaped keys separately from similarly named keys in other rows", () => {
  const broken = [
    "format_version: 1",
    "name: key-spelling-belt",
    'version: "1.0.0"',
    "description: Verify field diagnostics across YAML key spellings.",
    "items:",
    "  - kind: skill",
    "    'name': first-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/first-skill",
    `    "com\\u006dit": ${INVALID_COMMIT}`,
    "    found_on:",
    "      - skills.sh",
    "  - kind: skill",
    "    name: second-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/second-skill",
    `    commit: ${VALID_COMMIT_B}`,
    '    "com\\u006dit_note": extra-info',
    "  - 'kind': tool",
    '    "ser\\u0076er": package-tools',
    "    package: npm:@example-org/package-tools@1.2.3",
    "    tools:",
    "      - name: check_links",
    `        "\\u0066ingerprint": ${INVALID_FP}`,
    "      - 'name': check_headings",
    `        'fingerprint': ${VALID_FP_B}`,
    "        'fingerprint_note': extra-info",
    "  - kind: tool",
    "    server: remote-tools",
    "    url: https://mcp.example.org/remote-tools",
    "    tools:",
    "      - name: check_links",
    `        fingerprint: ${VALID_FP_C}`,
    "",
  ].join("\n");

  const problems = assertNoPartialBelt(readBelt(broken, "portable"));
  assert.deepEqual(
    problems.map((problem) => problem.field),
    [
      "items[0].commit",
      "items[1].commit_note",
      "items[2].tools[0].fingerprint",
      "items[2].tools[1].fingerprint_note",
    ],
  );

  const commitProblem = problems[0];
  assert.equal(commitProblem.line, lineOf(broken, `"com\\u006dit":`));
  assert.match(commitProblem.message, /does not match the belt format/i);
  assert.match(commitProblem.fix, /40 or 64 lowercase hexadecimal/i);

  const commitNoteProblem = problems[1];
  assert.equal(commitNoteProblem.line, lineOf(broken, `"com\\u006dit_note":`));
  assert.match(commitNoteProblem.message, /unknown field/i);
  assert.match(commitNoteProblem.fix, /remove this field/i);

  const fingerprintProblem = problems[2];
  assert.equal(fingerprintProblem.line, lineOf(broken, `"\\u0066ingerprint":`));
  assert.match(fingerprintProblem.message, /does not match the belt format/i);
  assert.match(
    fingerprintProblem.fix,
    /sha256: followed by exactly 64 lowercase hexadecimal/i,
  );

  const fingerprintNoteProblem = problems[3];
  assert.equal(
    fingerprintNoteProblem.line,
    lineOf(broken, "'fingerprint_note':"),
  );
  assert.match(fingerprintNoteProblem.message, /unknown field/i);
  assert.match(fingerprintNoteProblem.fix, /remove this field/i);

  const repaired = broken
    .replace(
      `    "com\\u006dit": ${INVALID_COMMIT}`,
      `    "com\\u006dit": ${VALID_COMMIT_A}`,
    )
    .replace('    "com\\u006dit_note": extra-info\n', "")
    .replace(
      `        "\\u0066ingerprint": ${INVALID_FP}`,
      `        "\\u0066ingerprint": ${VALID_FP_A}`,
    )
    .replace("        'fingerprint_note': extra-info\n", "");

  const recovered = readBelt(repaired, "portable");
  assert.equal(recovered.ok, true);
  assert.deepEqual(recovered.belt, EXPECTED_BELT);
});

test("rejects wrong value under escaped decoded key in flow mapping without affecting similarly named key", () => {
  const broken = [
    "format_version: 1",
    "name: key-spelling-belt",
    'version: "1.0.0"',
    "description: Verify field diagnostics across YAML key spellings.",
    "items:",
    `  - { kind: skill, name: first-skill, repo: github.com/example-org/sample-skills, path: skills/first-skill, "com\\u006dit": ${VALID_COMMIT_A}, found_on: [skills.sh] }`,
    `  - { kind: skill, name: second-skill, repo: github.com/example-org/sample-skills, path: skills/second-skill, commit: ${VALID_COMMIT_B}, 'commit_hint': note }`,
    "  - kind: tool",
    "    server: package-tools",
    "    package: npm:@example-org/package-tools@1.2.3",
    "    tools:",
    `      - { name: check_links, "\\u0066ingerprint": ${INVALID_FP} }`,
    `      - { name: check_headings, fingerprint: ${VALID_FP_B} }`,
    "  - kind: tool",
    "    server: remote-tools",
    "    url: https://mcp.example.org/remote-tools",
    "    tools:",
    `      - { name: check_links, fingerprint: ${VALID_FP_C} }`,
    "",
  ].join("\n");

  const problems = assertNoPartialBelt(readBelt(broken, "portable"));
  assert.deepEqual(
    problems.map((problem) => problem.field),
    ["items[1].commit_hint", "items[2].tools[0].fingerprint"],
  );
  assert.equal(problems[0].line, lineOf(broken, "'commit_hint':"));
  assert.match(problems[0].message, /unknown field/i);
  assert.match(problems[0].fix, /remove this field/i);

  assert.equal(problems[1].line, lineOf(broken, `"\\u0066ingerprint":`));
  assert.match(problems[1].message, /does not match the belt format/i);
  assert.match(
    problems[1].fix,
    /sha256: followed by exactly 64 lowercase hexadecimal/i,
  );

  const repaired = broken
    .replace(", 'commit_hint': note", "")
    .replace(INVALID_FP, VALID_FP_A);
  const recovered = readBelt(repaired, "portable");
  assert.equal(recovered.ok, true);
  assert.deepEqual(recovered.belt, EXPECTED_BELT);
});

test("rejects repeated decoded keys written differently inside the same mapping", () => {
  const cases = [
    {
      label: "root plain and escaped key",
      text: PLAIN_YAML.replace(
        "name: key-spelling-belt",
        'name: key-spelling-belt\n"na\\u006de": duplicate-name',
      ),
      field: "name",
      needle: '"na\\u006de": duplicate-name',
    },
    {
      label: "skill inline first key and escaped duplicate",
      text: PLAIN_YAML.replace(
        "  - kind: skill",
        '  - kind: skill\n    "\\u006bind": skill',
      ),
      field: "items[0].kind",
      needle: '"\\u006bind": skill',
    },
    {
      label: "skill single-quoted and escaped commit",
      text: PLAIN_YAML.replace(
        `    commit: ${VALID_COMMIT_A}`,
        `    'commit': ${VALID_COMMIT_A}\n    "com\\u006dit": ${VALID_COMMIT_B}`,
      ),
      field: "items[0].commit",
      needle: '"com\\u006dit":',
    },
    {
      label: "nested tool plain and escaped fingerprint",
      text: PLAIN_YAML.replace(
        `        fingerprint: ${VALID_FP_A}`,
        `        fingerprint: ${VALID_FP_A}\n        "\\u0066ingerprint": ${VALID_FP_B}`,
      ),
      field: "items[2].tools[0].fingerprint",
      needle: '"\\u0066ingerprint":',
    },
    {
      label: "flow mapping plain and escaped key",
      text: PLAIN_YAML.replace(
        `      - name: check_links\n        fingerprint: ${VALID_FP_A}`,
        `      - { name: check_links, "na\\u006de": other_links, fingerprint: ${VALID_FP_A} }`,
      ),
      field: "items[2].tools[0].name",
      needle: '"na\\u006de": other_links',
    },
    {
      label: "JSON plain and escaped key",
      text: EQUIVALENT_ESCAPED_JSON.replace(
        `      "com\\u006dit": "${VALID_COMMIT_A}",`,
        `      "commit": "${VALID_COMMIT_A}",\n      "com\\u006dit": "${VALID_COMMIT_B}",`,
      ),
      field: "items[0].commit",
      needle: '"com\\u006dit":',
    },
  ];

  for (const item of cases) {
    const problems = assertNoPartialBelt(readBelt(item.text, "portable"));
    assert.equal(problems.length, 1, `${item.label}: expected one problem`);
    assert.equal(problems[0].field, item.field, `${item.label}: field`);
    assert.equal(
      problems[0].line,
      lineOf(item.text, item.needle),
      `${item.label}: line`,
    );
    assert.match(problems[0].message, /duplicate mapping key/i);
    assert.match(problems[0].fix, /keep only one value/i);
  }
});

test("distinguishes identical keys in separate mappings and recovers the original belt after repair", () => {
  // Identical decoded keys across separate skills, servers, and tools are valid
  // even when written with different spellings.
  const separateOk = readBelt(EQUIVALENT_MIXED_YAML, "portable");
  assert.equal(separateOk.ok, true);
  assert.deepEqual(separateOk.belt, EXPECTED_BELT);

  // A similarly named key in the same mapping is an unknown field, not a duplicate key.
  const similarSameRow = PLAIN_YAML.replace(
    "    name: first-skill",
    "    name: first-skill\n    'name_alias': other-skill",
  );
  const similarProblems = assertNoPartialBelt(
    readBelt(similarSameRow, "portable"),
  );
  assert.equal(similarProblems.length, 1);
  assert.equal(similarProblems[0].field, "items[0].name_alias");
  assert.equal(
    similarProblems[0].line,
    lineOf(similarSameRow, "'name_alias':"),
  );
  assert.match(similarProblems[0].message, /unknown field/i);
  assert.doesNotMatch(similarProblems[0].message, /duplicate/i);

  // Introduce a duplicate decoded key on top of the valid mixed-key YAML, verify rejection,
  // then repair it and recover the exact typed belt.
  const withDuplicate = EQUIVALENT_MIXED_YAML.replace(
    `        "\\u0066ingerprint": ${VALID_FP_A}`,
    `        "\\u0066ingerprint": ${VALID_FP_A}\n        'fingerprint': ${VALID_FP_B}`,
  );
  const duplicateProblems = assertNoPartialBelt(
    readBelt(withDuplicate, "portable"),
  );
  assert.equal(duplicateProblems.length, 1);
  assert.equal(duplicateProblems[0].field, "items[2].tools[0].fingerprint");
  assert.equal(
    duplicateProblems[0].line,
    lineOf(withDuplicate, `'fingerprint': ${VALID_FP_B}`),
  );
  assert.match(duplicateProblems[0].message, /duplicate mapping key/i);

  const repaired = withDuplicate.replace(
    `        'fingerprint': ${VALID_FP_B}\n`,
    "",
  );
  const recovered = readBelt(repaired, "portable");
  assert.equal(recovered.ok, true);
  assert.deepEqual(recovered.belt, EXPECTED_BELT);
});
