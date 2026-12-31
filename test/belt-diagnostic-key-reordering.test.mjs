import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { orderBeltProblemsBySourceLine } from "../packages/core/src/belt-diagnostic-source-order.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const INVALID_COMMIT = "0123456789abcdef";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const INVALID_FINGERPRINT = "sha256:bad";
const INVALID_PATH = "../outside";
const VALID_PATH = "skills/alpha";
const INVALID_TOOL_NAME = "bad name";
const VALID_TOOL_NAME = "run_detail";
const INVALID_SERVER_NAME = "bad server";
const SHARED_TOOL_NAME = "run_check";

const EXPECTED_BELT = {
  format_version: 1,
  name: "key-reordering-belt",
  version: "1.0.0",
  description: "Belt fixture with repeated leaf names and values.",
  items: [
    {
      kind: "skill",
      name: "alpha-skill",
      repo: "github.com/example-org/sample-skills",
      path: VALID_PATH,
      commit: VALID_COMMIT,
    },
    {
      kind: "tool",
      server: "alpha-tools",
      package: "npm:@example-org/alpha-tools@1.2.3",
      tools: [
        {
          name: SHARED_TOOL_NAME,
          fingerprint: VALID_FINGERPRINT,
        },
      ],
    },
    {
      kind: "skill",
      name: "beta-skill",
      repo: "github.com/example-org/sample-skills",
      path: "skills/beta",
      commit: VALID_COMMIT,
    },
    {
      kind: "tool",
      server: "beta-tools",
      url: "https://mcp.example.org/beta-tools",
      tools: [
        {
          name: SHARED_TOOL_NAME,
          fingerprint: VALID_FINGERPRINT,
        },
        {
          name: VALID_TOOL_NAME,
          fingerprint: VALID_FINGERPRINT,
        },
      ],
    },
  ],
};

function buildFixture(entries, eol = "\n") {
  const markers = new Map();
  const lines = entries.map((entry, index) => {
    const lineNumber = index + 1;
    if (typeof entry === "string") return entry;
    const [text, ...names] = entry;
    for (const name of names) {
      assert.equal(
        markers.has(name),
        false,
        `duplicate fixture marker ${JSON.stringify(name)}`,
      );
      markers.set(name, lineNumber);
    }
    return text;
  });
  return { text: `${lines.join(eol)}${eol}`, markers };
}

function assertFailureWithoutPartialBelt(result) {
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  assert.ok(Array.isArray(result.problems));
  return result.problems;
}

function assertOrderedGroups(result) {
  const groups = orderBeltProblemsBySourceLine(result);
  for (let i = 1; i < groups.length; i++) {
    assert.ok(
      groups[i - 1].line < groups[i].line,
      `expected strictly ascending source lines, saw ${groups[i - 1].line} then ${groups[i].line}`,
    );
  }
  return groups;
}

function extractByField(result) {
  const map = new Map();
  for (const problem of result.problems) {
    assert.equal(
      map.has(problem.field),
      false,
      `expected one problem per field, saw duplicate ${problem.field}`,
    );
    map.set(problem.field, problem);
  }
  return map;
}

function checkAgainstMarkers(result, markers, expectedFields) {
  assertFailureWithoutPartialBelt(result);
  const groups = assertOrderedGroups(result);
  const flattened = groups.flatMap(({ line, problems }) => {
    for (const problem of problems) {
      assert.equal(problem.line, line);
      assert.equal(problem.documentWide, false);
    }
    return problems;
  });
  assert.equal(flattened.length, expectedFields.length);

  const byField = extractByField(result);
  assert.deepEqual(new Set(byField.keys()), new Set(expectedFields));
  for (const field of expectedFields) {
    assert.equal(
      markers.has(field),
      true,
      `missing explicit fixture marker for ${field}`,
    );
    assert.equal(
      byField.get(field).line,
      markers.get(field),
      `wrong physical line for ${field}`,
    );
  }
  return { groups, byField };
}

function makeCanonicalYaml(state, eol = "\n") {
  return buildFixture(
    [
      "format_version: 1",
      "name: key-reordering-belt",
      'version: "1.0.0"',
      "description: Belt fixture with repeated leaf names and values.",
      "items:",
      "  - kind: skill",
      "    name: alpha-skill",
      "    repo: github.com/example-org/sample-skills",
      [`    path: ${JSON.stringify(state.skill0Path)}`, "items[0].path"],
      `    commit: ${VALID_COMMIT}`,
      "  - kind: tool",
      "    server: alpha-tools",
      "    package: npm:@example-org/alpha-tools@1.2.3",
      "    tools:",
      `      - name: ${SHARED_TOOL_NAME}`,
      [
        `        fingerprint: ${JSON.stringify(state.server1Tool0Fp)}`,
        "items[1].tools[0].fingerprint",
      ],
      "  - kind: skill",
      "    name: beta-skill",
      "    repo: github.com/example-org/sample-skills",
      "    path: skills/beta",
      [`    commit: ${JSON.stringify(state.skill2Commit)}`, "items[2].commit"],
      "  - kind: tool",
      "    server: beta-tools",
      "    url: https://mcp.example.org/beta-tools",
      "    tools:",
      `      - name: ${SHARED_TOOL_NAME}`,
      [
        `        fingerprint: ${JSON.stringify(state.server3Tool0Fp)}`,
        "items[3].tools[0].fingerprint",
      ],
      [
        `      - name: ${JSON.stringify(state.server3Tool1Name)}`,
        "items[3].tools[1].name",
      ],
      `        fingerprint: ${VALID_FINGERPRINT}`,
    ],
    eol,
  );
}

function makeRearrangedYaml(state, eol = "\n") {
  return buildFixture(
    [
      "description: Belt fixture with repeated leaf names and values.",
      "items:",
      [`  - commit: ${VALID_COMMIT}`],
      "    name: alpha-skill",
      [`    path: ${JSON.stringify(state.skill0Path)}`, "items[0].path"],
      "    repo: github.com/example-org/sample-skills",
      "    kind: skill",
      "  - tools:",
      [
        `      - fingerprint: ${JSON.stringify(state.server1Tool0Fp)}`,
        "items[1].tools[0].fingerprint",
      ],
      `        name: ${SHARED_TOOL_NAME}`,
      "    package: npm:@example-org/alpha-tools@1.2.3",
      "    server: alpha-tools",
      "    kind: tool",
      [`  - commit: ${JSON.stringify(state.skill2Commit)}`, "items[2].commit"],
      "    path: skills/beta",
      "    kind: skill",
      "    repo: github.com/example-org/sample-skills",
      "    name: beta-skill",
      "  - tools:",
      [
        `      - fingerprint: ${JSON.stringify(state.server3Tool0Fp)}`,
        "items[3].tools[0].fingerprint",
      ],
      `        name: ${SHARED_TOOL_NAME}`,
      `      - fingerprint: ${VALID_FINGERPRINT}`,
      [
        `        name: ${JSON.stringify(state.server3Tool1Name)}`,
        "items[3].tools[1].name",
      ],
      "    url: https://mcp.example.org/beta-tools",
      "    server: beta-tools",
      "    kind: tool",
      'version: "1.0.0"',
      "name: key-reordering-belt",
      "format_version: 1",
    ],
    eol,
  );
}

function makeCanonicalJson(state, eol = "\n") {
  return buildFixture(
    [
      "{",
      '  "format_version": 1,',
      '  "name": "key-reordering-belt",',
      '  "version": "1.0.0",',
      '  "description": "Belt fixture with repeated leaf names and values.",',
      '  "items": [',
      "    {",
      '      "kind": "skill",',
      '      "name": "alpha-skill",',
      '      "repo": "github.com/example-org/sample-skills",',
      [`      "path": ${JSON.stringify(state.skill0Path)},`, "items[0].path"],
      `      "commit": ${JSON.stringify(VALID_COMMIT)}`,
      "    },",
      "    {",
      '      "kind": "tool",',
      '      "server": "alpha-tools",',
      '      "package": "npm:@example-org/alpha-tools@1.2.3",',
      '      "tools": [',
      "        {",
      `          "name": ${JSON.stringify(SHARED_TOOL_NAME)},`,
      [
        `          "fingerprint": ${JSON.stringify(state.server1Tool0Fp)}`,
        "items[1].tools[0].fingerprint",
      ],
      "        }",
      "      ]",
      "    },",
      "    {",
      '      "kind": "skill",',
      '      "name": "beta-skill",',
      '      "repo": "github.com/example-org/sample-skills",',
      '      "path": "skills/beta",',
      [
        `      "commit": ${JSON.stringify(state.skill2Commit)}`,
        "items[2].commit",
      ],
      "    },",
      "    {",
      '      "kind": "tool",',
      '      "server": "beta-tools",',
      '      "url": "https://mcp.example.org/beta-tools",',
      '      "tools": [',
      "        {",
      `          "name": ${JSON.stringify(SHARED_TOOL_NAME)},`,
      [
        `          "fingerprint": ${JSON.stringify(state.server3Tool0Fp)}`,
        "items[3].tools[0].fingerprint",
      ],
      "        },",
      "        {",
      [
        `          "name": ${JSON.stringify(state.server3Tool1Name)},`,
        "items[3].tools[1].name",
      ],
      `          "fingerprint": ${JSON.stringify(VALID_FINGERPRINT)}`,
      "        }",
      "      ]",
      "    }",
      "  ]",
      "}",
    ],
    eol,
  );
}

function makeRearrangedJson(state, eol = "\n") {
  return buildFixture(
    [
      "{",
      '  "description": "Belt fixture with repeated leaf names and values.",',
      '  "items": [',
      "    {",
      `      "commit": ${JSON.stringify(VALID_COMMIT)},`,
      '      "name": "alpha-skill",',
      [`      "path": ${JSON.stringify(state.skill0Path)},`, "items[0].path"],
      '      "repo": "github.com/example-org/sample-skills",',
      '      "kind": "skill"',
      "    },",
      "    {",
      '      "tools": [',
      "        {",
      [
        `          "fingerprint": ${JSON.stringify(state.server1Tool0Fp)},`,
        "items[1].tools[0].fingerprint",
      ],
      `          "name": ${JSON.stringify(SHARED_TOOL_NAME)}`,
      "        }",
      "      ],",
      '      "package": "npm:@example-org/alpha-tools@1.2.3",',
      '      "server": "alpha-tools",',
      '      "kind": "tool"',
      "    },",
      "    {",
      [
        `      "commit": ${JSON.stringify(state.skill2Commit)},`,
        "items[2].commit",
      ],
      '      "path": "skills/beta",',
      '      "kind": "skill",',
      '      "repo": "github.com/example-org/sample-skills",',
      '      "name": "beta-skill"',
      "    },",
      "    {",
      '      "tools": [',
      "        {",
      [
        `          "fingerprint": ${JSON.stringify(state.server3Tool0Fp)},`,
        "items[3].tools[0].fingerprint",
      ],
      `          "name": ${JSON.stringify(SHARED_TOOL_NAME)}`,
      "        },",
      "        {",
      `          "fingerprint": ${JSON.stringify(VALID_FINGERPRINT)},`,
      [
        `          "name": ${JSON.stringify(state.server3Tool1Name)}`,
        "items[3].tools[1].name",
      ],
      "        }",
      "      ],",
      '      "url": "https://mcp.example.org/beta-tools",',
      '      "server": "beta-tools",',
      '      "kind": "tool"',
      "    }",
      "  ],",
      '  "version": "1.0.0",',
      '  "name": "key-reordering-belt",',
      '  "format_version": 1',
      "}",
    ],
    eol,
  );
}

const INITIAL_STATE = {
  skill0Path: INVALID_PATH,
  server1Tool0Fp: INVALID_FINGERPRINT,
  skill2Commit: INVALID_COMMIT,
  server3Tool0Fp: INVALID_FINGERPRINT,
  server3Tool1Name: INVALID_TOOL_NAME,
};

const ALL_ERROR_FIELDS = [
  "items[0].path",
  "items[1].tools[0].fingerprint",
  "items[2].commit",
  "items[3].tools[0].fingerprint",
  "items[3].tools[1].name",
];

test("tracks exact physical lines and matching fixes across key-reordered YAML and JSON", () => {
  const canonicalYaml = makeCanonicalYaml(INITIAL_STATE);
  const rearrangedYaml = makeRearrangedYaml(INITIAL_STATE);
  const canonicalJson = makeCanonicalJson(INITIAL_STATE);
  const rearrangedJson = makeRearrangedJson(INITIAL_STATE);
  const rearrangedYamlCrlf = makeRearrangedYaml(INITIAL_STATE, "\r\n");

  const rCanonicalYaml = readBelt(canonicalYaml.text, "portable");
  const rRearrangedYaml = readBelt(rearrangedYaml.text, "portable");
  const rCanonicalJson = readBelt(canonicalJson.text, "portable");
  const rRearrangedJson = readBelt(rearrangedJson.text, "portable");
  const rRearrangedYamlCrlf = readBelt(rearrangedYamlCrlf.text, "portable");

  const cYaml = checkAgainstMarkers(
    rCanonicalYaml,
    canonicalYaml.markers,
    ALL_ERROR_FIELDS,
  );
  const reYaml = checkAgainstMarkers(
    rRearrangedYaml,
    rearrangedYaml.markers,
    ALL_ERROR_FIELDS,
  );
  const cJson = checkAgainstMarkers(
    rCanonicalJson,
    canonicalJson.markers,
    ALL_ERROR_FIELDS,
  );
  const reJson = checkAgainstMarkers(
    rRearrangedJson,
    rearrangedJson.markers,
    ALL_ERROR_FIELDS,
  );
  const reYamlCrlf = checkAgainstMarkers(
    rRearrangedYamlCrlf,
    rearrangedYamlCrlf.markers,
    ALL_ERROR_FIELDS,
  );

  // Confirm key reordering shifted physical lines for every mistaken field.
  for (const field of ALL_ERROR_FIELDS) {
    assert.notEqual(
      cYaml.byField.get(field).line,
      reYaml.byField.get(field).line,
      `expected YAML key reorder to move ${field}`,
    );
    assert.notEqual(
      cJson.byField.get(field).line,
      reJson.byField.get(field).line,
      `expected JSON key reorder to move ${field}`,
    );
  }

  // Confirm fixes and messages follow each field across all variants and CRLF.
  for (const field of ALL_ERROR_FIELDS) {
    const baseline = cYaml.byField.get(field);
    for (const candidate of [
      reYaml.byField.get(field),
      cJson.byField.get(field),
      reJson.byField.get(field),
      reYamlCrlf.byField.get(field),
    ]) {
      assert.equal(candidate.message, baseline.message, field);
      assert.equal(candidate.fix, baseline.fix, field);
    }
  }
});

test("groups multiple independent mistakes sharing one physical line before and after key reordering", () => {
  const sharedFields = [
    "items[0].tools[0].fingerprint",
    "items[0].tools[1].name",
    "items[0].server",
  ];

  const yamlBefore = buildFixture([
    "format_version: 1",
    "name: shared-line-belt",
    'version: "1.0.0"',
    "items:",
    [
      `  - { kind: tool, server: ${JSON.stringify(INVALID_SERVER_NAME)}, package: npm:@example-org/alpha-tools@1.2.3, tools: [{ name: ${JSON.stringify(SHARED_TOOL_NAME)}, fingerprint: ${JSON.stringify(INVALID_FINGERPRINT)} }, { name: ${JSON.stringify(INVALID_TOOL_NAME)}, fingerprint: ${JSON.stringify(VALID_FINGERPRINT)} }] }`,
      ...sharedFields,
    ],
  ]);

  const yamlAfter = buildFixture([
    "items:",
    [
      `  - { tools: [{ fingerprint: ${JSON.stringify(INVALID_FINGERPRINT)}, name: ${JSON.stringify(SHARED_TOOL_NAME)} }, { fingerprint: ${JSON.stringify(VALID_FINGERPRINT)}, name: ${JSON.stringify(INVALID_TOOL_NAME)} }], package: npm:@example-org/alpha-tools@1.2.3, server: ${JSON.stringify(INVALID_SERVER_NAME)}, kind: tool }`,
      ...sharedFields,
    ],
    'version: "1.0.0"',
    "name: shared-line-belt",
    "format_version: 1",
  ]);

  const jsonBefore = buildFixture([
    "{",
    '  "format_version": 1,',
    '  "name": "shared-line-belt",',
    '  "version": "1.0.0",',
    '  "items": [',
    [
      `    { "kind": "tool", "server": ${JSON.stringify(INVALID_SERVER_NAME)}, "package": "npm:@example-org/alpha-tools@1.2.3", "tools": [{ "name": ${JSON.stringify(SHARED_TOOL_NAME)}, "fingerprint": ${JSON.stringify(INVALID_FINGERPRINT)} }, { "name": ${JSON.stringify(INVALID_TOOL_NAME)}, "fingerprint": ${JSON.stringify(VALID_FINGERPRINT)} }] }`,
      ...sharedFields,
    ],
    "  ]",
    "}",
  ]);

  const jsonAfter = buildFixture([
    "{",
    '  "items": [',
    [
      `    { "tools": [{ "fingerprint": ${JSON.stringify(INVALID_FINGERPRINT)}, "name": ${JSON.stringify(SHARED_TOOL_NAME)} }, { "fingerprint": ${JSON.stringify(VALID_FINGERPRINT)}, "name": ${JSON.stringify(INVALID_TOOL_NAME)} }], "package": "npm:@example-org/alpha-tools@1.2.3", "server": ${JSON.stringify(INVALID_SERVER_NAME)}, "kind": "tool" }`,
      ...sharedFields,
    ],
    "  ],",
    '  "version": "1.0.0",',
    '  "name": "shared-line-belt",',
    '  "format_version": 1',
    "}",
  ]);

  const results = [yamlBefore, yamlAfter, jsonBefore, jsonAfter].map(
    (fixture) => {
      const result = readBelt(fixture.text, "portable");
      const checked = checkAgainstMarkers(
        result,
        fixture.markers,
        sharedFields,
      );
      assert.equal(checked.groups.length, 1);
      assert.deepEqual(
        checked.groups[0].problems.map(({ field }) => field),
        result.problems.map(({ field }) => field),
      );
      return checked.byField;
    },
  );

  for (const field of sharedFields) {
    const baseline = results[0].get(field);
    for (const map of results.slice(1)) {
      assert.equal(map.get(field).message, baseline.message, field);
      assert.equal(map.get(field).fix, baseline.fix, field);
    }
  }
});

test("reorders server and tools order in source-line groups when moving tools before server", () => {
  const fields = ["items[0].server", "items[0].tools[0].fingerprint"];

  const beforeYaml = buildFixture([
    "format_version: 1",
    "name: server-vs-tools",
    'version: "1.0.0"',
    "items:",
    "  - kind: tool",
    [`    server: ${JSON.stringify(INVALID_SERVER_NAME)}`, "items[0].server"],
    "    package: npm:@example-org/alpha-tools@1.2.3",
    "    tools:",
    `      - name: ${SHARED_TOOL_NAME}`,
    [
      `        fingerprint: ${JSON.stringify(INVALID_FINGERPRINT)}`,
      "items[0].tools[0].fingerprint",
    ],
  ]);

  const afterYaml = buildFixture([
    "format_version: 1",
    "name: server-vs-tools",
    'version: "1.0.0"',
    "items:",
    "  - tools:",
    [
      `      - fingerprint: ${JSON.stringify(INVALID_FINGERPRINT)}`,
      "items[0].tools[0].fingerprint",
    ],
    `        name: ${SHARED_TOOL_NAME}`,
    "    package: npm:@example-org/alpha-tools@1.2.3",
    [`    server: ${JSON.stringify(INVALID_SERVER_NAME)}`, "items[0].server"],
    "    kind: tool",
  ]);

  const beforeChecked = checkAgainstMarkers(
    readBelt(beforeYaml.text, "portable"),
    beforeYaml.markers,
    fields,
  );
  const afterChecked = checkAgainstMarkers(
    readBelt(afterYaml.text, "portable"),
    afterYaml.markers,
    fields,
  );

  assert.deepEqual(
    beforeChecked.groups.flatMap(({ problems }) =>
      problems.map(({ field }) => field),
    ),
    ["items[0].server", "items[0].tools[0].fingerprint"],
  );
  assert.deepEqual(
    afterChecked.groups.flatMap(({ problems }) =>
      problems.map(({ field }) => field),
    ),
    ["items[0].tools[0].fingerprint", "items[0].server"],
  );
  for (const field of fields) {
    assert.equal(
      afterChecked.byField.get(field).fix,
      beforeChecked.byField.get(field).fix,
    );
  }
});

test("partial repairs never expose a belt and the final repair yields equivalent YAML and JSON values", () => {
  const repairSteps = [
    { key: "skill0Path", value: VALID_PATH, field: "items[0].path" },
    {
      key: "server1Tool0Fp",
      value: VALID_FINGERPRINT,
      field: "items[1].tools[0].fingerprint",
    },
    { key: "skill2Commit", value: VALID_COMMIT, field: "items[2].commit" },
    {
      key: "server3Tool0Fp",
      value: VALID_FINGERPRINT,
      field: "items[3].tools[0].fingerprint",
    },
    {
      key: "server3Tool1Name",
      value: VALID_TOOL_NAME,
      field: "items[3].tools[1].name",
    },
  ];

  const state = { ...INITIAL_STATE };
  let remaining = [...ALL_ERROR_FIELDS];

  for (let i = 0; i < repairSteps.length - 1; i++) {
    const step = repairSteps[i];
    state[step.key] = step.value;
    remaining = remaining.filter((field) => field !== step.field);

    const yamlFixture = makeRearrangedYaml(state);
    const jsonFixture = makeRearrangedJson(state);

    const yamlResult = readBelt(yamlFixture.text, "portable");
    const jsonResult = readBelt(jsonFixture.text, "portable");

    const yamlChecked = checkAgainstMarkers(
      yamlResult,
      yamlFixture.markers,
      remaining,
    );
    const jsonChecked = checkAgainstMarkers(
      jsonResult,
      jsonFixture.markers,
      remaining,
    );

    for (const field of remaining) {
      assert.equal(
        yamlChecked.byField.get(field).message,
        jsonChecked.byField.get(field).message,
        field,
      );
      assert.equal(
        yamlChecked.byField.get(field).fix,
        jsonChecked.byField.get(field).fix,
        field,
      );
    }
  }

  const last = repairSteps[repairSteps.length - 1];
  state[last.key] = last.value;

  const finalYaml = readBelt(makeRearrangedYaml(state).text, "portable");
  const finalJson = readBelt(makeRearrangedJson(state).text, "portable");
  const canonicalYaml = readBelt(makeCanonicalYaml(state).text, "portable");

  assert.equal(finalYaml.ok, true);
  assert.equal(finalJson.ok, true);
  assert.equal(canonicalYaml.ok, true);
  assert.deepEqual(finalYaml.belt, finalJson.belt);
  assert.deepEqual(finalYaml.belt, canonicalYaml.belt);
  assert.deepEqual(finalYaml.belt, EXPECTED_BELT);
});
