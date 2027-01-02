import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse as parseYaml } from "yaml";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

const ajv = new Ajv2020({ strict: true });
addFormats(ajv);
const validators = {
  local: ajv.compile(schema),
  portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
};

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const SECOND_FINGERPRINT = `sha256:${"b".repeat(64)}`;

function valueKind(value) {
  return value === null ? "null" : typeof value;
}

function renderBaseBelt(overrides = {}) {
  const fields = {
    format_version: "1",
    name: "scalar-parity-belt",
    version: "1.0.0",
    tasks: ["check a website"],
    skillName: "site-check",
    skillCommit: VALID_COMMIT,
    serverName: "site-tools",
    toolName: "check_links",
    ...overrides,
  };
  const taskLines = fields.tasks.map((task) => `  - ${task}`).join("\n");
  return [
    `format_version: ${fields.format_version}`,
    `name: ${fields.name}`,
    `version: ${fields.version}`,
    "tasks:",
    taskLines,
    "items:",
    "  - kind: skill",
    `    name: ${fields.skillName}`,
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/site-check",
    `    commit: ${fields.skillCommit}`,
    "  - kind: tool",
    `    server: ${fields.serverName}`,
    "    package: npm:@example-org/site-tools@1.2.3",
    "    tools:",
    `      - name: ${fields.toolName}`,
    `        fingerprint: ${VALID_FINGERPRINT}`,
    "  - kind: tool",
    "    server: remote-tools",
    "    url: https://mcp.example.org/tools",
    "    tools:",
    "      - name: fetch_page",
    `        fingerprint: ${SECOND_FINGERPRINT}`,
    "",
  ].join("\n");
}

function assertIsolatedAjvError(errors, ajvPath, ajvKeyword, label) {
  assert.ok(Array.isArray(errors) && errors.length > 0, `${label}: Ajv errors`);
  assert.ok(
    errors.some(
      (error) => error.instancePath === ajvPath && error.keyword === ajvKeyword,
    ),
    `${label}: expected ${ajvKeyword} at ${ajvPath}, got ${JSON.stringify(
      errors.map(({ instancePath, keyword }) => ({ instancePath, keyword })),
    )}`,
  );
  assert.ok(
    errors.every(
      (error) =>
        error.instancePath === ajvPath ||
        (["required", "oneOf", "anyOf", "allOf"].includes(error.keyword) &&
          (error.instancePath === "" ||
            ajvPath.startsWith(`${error.instancePath}/`))),
    ),
    `${label}: unexpected unrelated Ajv errors ${JSON.stringify(
      errors.map(({ instancePath, keyword }) => ({ instancePath, keyword })),
    )}`,
  );
}

function assertScalarParity(
  yamlText,
  {
    expectedValid,
    expectedKind,
    expectedValue,
    select,
    ajvPath,
    ajvKeyword,
    readerField,
    expectedLine,
    label,
  },
) {
  const parsed = parseYaml(yamlText);
  const decoded = select(parsed);
  assert.equal(
    valueKind(decoded),
    expectedKind,
    `${label}: independent YAML decode type`,
  );
  if (expectedValue !== undefined) {
    assert.ok(
      Object.is(decoded, expectedValue),
      `${label}: independent YAML decode value expected ${String(expectedValue)}, got ${String(decoded)}`,
    );
  }

  for (const mode of ["local", "portable"]) {
    const validate = validators[mode];
    const ajvValid = validate(parsed);
    const read = readBelt(yamlText, mode);

    assert.equal(ajvValid, expectedValid, `${label} (${mode}): Ajv validity`);
    assert.equal(
      read.ok,
      expectedValid,
      `${label} (${mode}): readBelt validity`,
    );

    if (expectedValid) {
      assert.equal(
        validate.errors,
        null,
        `${label} (${mode}): expected no Ajv errors`,
      );
      assert.deepEqual(
        read.belt,
        parsed,
        `${label} (${mode}): readBelt decoded belt matches independent YAML parse`,
      );
    } else {
      assertIsolatedAjvError(
        validate.errors,
        ajvPath,
        ajvKeyword,
        `${label} (${mode})`,
      );
      assert.ok(
        read.problems.some((problem) => problem.field === readerField),
        `${label} (${mode}): expected readBelt problem at ${readerField}, got ${JSON.stringify(
          read.problems.map(({ field, line }) => ({ field, line })),
        )}`,
      );
      if (expectedLine !== undefined) {
        assert.ok(
          read.problems.some(
            (problem) =>
              problem.field === readerField && problem.line === expectedLine,
          ),
          `${label} (${mode}): expected readBelt problem at ${readerField} line ${expectedLine}, got ${JSON.stringify(
            read.problems.map(({ field, line }) => ({ field, line })),
          )}`,
        );
      }
    }
  }
}

test("numeric-looking names pair quoted strings (accepted) with plain numbers (rejected)", () => {
  const targets = [
    {
      label: "belt name",
      override: (raw) => ({ name: raw }),
      select: (belt) => belt.name,
      ajvPath: "/name",
      readerField: "name",
    },
    {
      label: "skill name",
      override: (raw) => ({ skillName: raw }),
      select: (belt) => belt.items[0].name,
      ajvPath: "/items/0/name",
      readerField: "items[0].name",
    },
    {
      label: "server name",
      override: (raw) => ({ serverName: raw }),
      select: (belt) => belt.items[1].server,
      ajvPath: "/items/1/server",
      readerField: "items[1].server",
    },
  ];

  const spellings = [
    { quoted: '"123"', plain: "123", expectedText: "123", expectedNumber: 123 },
    { quoted: "'42'", plain: "42", expectedText: "42", expectedNumber: 42 },
    { quoted: '"1.5"', plain: "1.5", expectedText: "1.5", expectedNumber: 1.5 },
    {
      quoted: '"0x1a"',
      plain: "0x1a",
      expectedText: "0x1a",
      expectedNumber: 26,
    },
  ];

  for (const target of targets) {
    for (const spelling of spellings) {
      assertScalarParity(renderBaseBelt(target.override(spelling.quoted)), {
        expectedValid: true,
        expectedKind: "string",
        expectedValue: spelling.expectedText,
        select: target.select,
        ajvPath: target.ajvPath,
        ajvKeyword: "type",
        readerField: target.readerField,
        label: `${target.label} quoted ${spelling.quoted}`,
      });
      assertScalarParity(renderBaseBelt(target.override(spelling.plain)), {
        expectedValid: false,
        expectedKind: "number",
        expectedValue: spelling.expectedNumber,
        select: target.select,
        ajvPath: target.ajvPath,
        ajvKeyword: "type",
        readerField: target.readerField,
        label: `${target.label} plain ${spelling.plain}`,
      });
    }
  }
});

test("boolean-looking tool names pair quoted strings (accepted) with plain booleans (rejected)", () => {
  const spellings = [
    {
      quoted: '"true"',
      plain: "true",
      expectedText: "true",
      expectedBool: true,
    },
    {
      quoted: "'false'",
      plain: "false",
      expectedText: "false",
      expectedBool: false,
    },
    {
      quoted: '"True"',
      plain: "True",
      expectedText: "True",
      expectedBool: true,
    },
    {
      quoted: '"FALSE"',
      plain: "FALSE",
      expectedText: "FALSE",
      expectedBool: false,
    },
  ];

  for (const spelling of spellings) {
    assertScalarParity(renderBaseBelt({ toolName: spelling.quoted }), {
      expectedValid: true,
      expectedKind: "string",
      expectedValue: spelling.expectedText,
      select: (belt) => belt.items[1].tools[0].name,
      ajvPath: "/items/1/tools/0/name",
      ajvKeyword: "type",
      readerField: "items[1].tools[0].name",
      label: `tool name quoted ${spelling.quoted}`,
    });
    assertScalarParity(renderBaseBelt({ toolName: spelling.plain }), {
      expectedValid: false,
      expectedKind: "boolean",
      expectedValue: spelling.expectedBool,
      select: (belt) => belt.items[1].tools[0].name,
      ajvPath: "/items/1/tools/0/name",
      ajvKeyword: "type",
      readerField: "items[1].tools[0].name",
      label: `tool name plain ${spelling.plain}`,
    });
  }
});

test("null-like task text pairs quoted strings (accepted) with plain null (rejected)", () => {
  const spellings = [
    { quoted: '"null"', plain: "null", expectedText: "null" },
    { quoted: "'Null'", plain: "Null", expectedText: "Null" },
    { quoted: '"NULL"', plain: "NULL", expectedText: "NULL" },
    { quoted: '"~"', plain: "~", expectedText: "~" },
  ];

  for (const spelling of spellings) {
    assertScalarParity(renderBaseBelt({ tasks: [spelling.quoted] }), {
      expectedValid: true,
      expectedKind: "string",
      expectedValue: spelling.expectedText,
      select: (belt) => belt.tasks[0],
      ajvPath: "/tasks/0",
      ajvKeyword: "type",
      readerField: "tasks[0]",
      label: `task quoted ${spelling.quoted}`,
    });
    assertScalarParity(renderBaseBelt({ tasks: [spelling.plain] }), {
      expectedValid: false,
      expectedKind: "null",
      expectedValue: null,
      select: (belt) => belt.tasks[0],
      ajvPath: "/tasks/0",
      ajvKeyword: "type",
      readerField: "tasks[0]",
      label: `task plain ${spelling.plain}`,
    });
  }
});

test("digits-only commits pair quoted strings (accepted) with plain numbers (rejected)", () => {
  const commits = [
    "0".repeat(40),
    "1234567890".repeat(4),
    "1234567890".repeat(6) + "1234",
  ];

  for (const commit of commits) {
    assertScalarParity(renderBaseBelt({ skillCommit: `"${commit}"` }), {
      expectedValid: true,
      expectedKind: "string",
      expectedValue: commit,
      select: (belt) => belt.items[0].commit,
      ajvPath: "/items/0/commit",
      ajvKeyword: "type",
      readerField: "items[0].commit",
      label: `commit quoted (${commit.length} digits)`,
    });
    assertScalarParity(renderBaseBelt({ skillCommit: commit }), {
      expectedValid: false,
      expectedKind: "number",
      expectedValue: Number(commit),
      select: (belt) => belt.items[0].commit,
      ajvPath: "/items/0/commit",
      ajvKeyword: "type",
      readerField: "items[0].commit",
      label: `commit plain (${commit.length} digits)`,
    });
  }
});

test("format_version pairs plain integer 1 (accepted) with quoted string spellings (rejected)", () => {
  assertScalarParity(renderBaseBelt({ format_version: "1" }), {
    expectedValid: true,
    expectedKind: "number",
    expectedValue: 1,
    select: (belt) => belt.format_version,
    ajvPath: "/format_version",
    ajvKeyword: "const",
    readerField: "format_version",
    label: "format_version plain 1",
  });

  for (const quoted of ['"1"', "'1'"]) {
    assertScalarParity(renderBaseBelt({ format_version: quoted }), {
      expectedValid: false,
      expectedKind: "string",
      expectedValue: "1",
      select: (belt) => belt.format_version,
      ajvPath: "/format_version",
      ajvKeyword: "const",
      readerField: "format_version",
      label: `format_version quoted ${quoted}`,
    });
  }
});

test("mixed list reports exact path when one scalar changes late in the document", () => {
  const digitsCommit = "0123456789".repeat(4);

  function renderMixedBelt({
    lateServer = '"2027"',
    lateToolName = '"true"',
    lateCommit = `"${digitsCommit}"`,
  } = {}) {
    return [
      "format_version: 1",
      "name: mixed-scalar-parity",
      "version: 1.0.0",
      "tasks:",
      '  - "null"',
      "  - review release notes",
      "items:",
      "  - kind: skill",
      "    name: first-skill",
      "    repo: github.com/example-org/sample-skills",
      "    path: skills/first-skill",
      `    commit: ${VALID_COMMIT}`,
      "  - kind: tool",
      "    server: package-server",
      "    package: npm:@example-org/site-tools@1.2.3",
      "    tools:",
      "      - name: check_links",
      `        fingerprint: ${VALID_FINGERPRINT}`,
      "  - kind: tool",
      "    server: url-server",
      "    url: https://mcp.example.org/tools",
      "    tools:",
      "      - name: fetch_page",
      `        fingerprint: ${SECOND_FINGERPRINT}`,
      "  - kind: skill",
      "    name: late-skill",
      "    repo: github.com/example-org/late-skills",
      "    path: skills/late-skill",
      `    commit: ${lateCommit}`,
      "  - kind: tool",
      `    server: ${lateServer}`,
      "    package: oci:ghcr.io/example-org/late-tools@1.0.0",
      "    tools:",
      "      - name: stable_tool",
      `        fingerprint: ${VALID_FINGERPRINT}`,
      `      - name: ${lateToolName}`,
      `        fingerprint: ${SECOND_FINGERPRINT}`,
      "",
    ].join("\n");
  }

  const lineOf = (text, needle) => {
    const idx = text
      .split("\n")
      .findIndex((line) => line.trim() === needle.trim());
    assert.notEqual(idx, -1, `missing line: ${needle}`);
    return idx + 1;
  };

  const control = renderMixedBelt();
  assertScalarParity(control, {
    expectedValid: true,
    expectedKind: "string",
    expectedValue: "true",
    select: (belt) => belt.items[4].tools[1].name,
    label: "mixed control",
  });

  const lateCases = [
    {
      label: "late tool name plain boolean",
      yaml: renderMixedBelt({ lateToolName: "true" }),
      needle: "- name: true",
      select: (belt) => belt.items[4].tools[1].name,
      expectedKind: "boolean",
      expectedValue: true,
      ajvPath: "/items/4/tools/1/name",
      readerField: "items[4].tools[1].name",
    },
    {
      label: "late skill commit plain digits",
      yaml: renderMixedBelt({ lateCommit: digitsCommit }),
      needle: `commit: ${digitsCommit}`,
      select: (belt) => belt.items[3].commit,
      expectedKind: "number",
      expectedValue: Number(digitsCommit),
      ajvPath: "/items/3/commit",
      readerField: "items[3].commit",
    },
    {
      label: "late server name plain number",
      yaml: renderMixedBelt({ lateServer: "2027" }),
      needle: "server: 2027",
      select: (belt) => belt.items[4].server,
      expectedKind: "number",
      expectedValue: 2027,
      ajvPath: "/items/4/server",
      readerField: "items[4].server",
    },
  ];

  for (const entry of lateCases) {
    assertScalarParity(entry.yaml, {
      expectedValid: false,
      expectedKind: entry.expectedKind,
      expectedValue: entry.expectedValue,
      select: entry.select,
      ajvPath: entry.ajvPath,
      ajvKeyword: "type",
      readerField: entry.readerField,
      expectedLine: lineOf(entry.yaml, entry.needle),
      label: entry.label,
    });
  }
});

test("CRLF line endings preserve scalar type parity for accepted and rejected spellings", () => {
  const toCrlf = (text) => text.replace(/\n/g, "\r\n");

  assertScalarParity(toCrlf(renderBaseBelt({ toolName: '"false"' })), {
    expectedValid: true,
    expectedKind: "string",
    expectedValue: "false",
    select: (belt) => belt.items[1].tools[0].name,
    label: "CRLF quoted boolean tool name",
  });

  assertScalarParity(toCrlf(renderBaseBelt({ toolName: "false" })), {
    expectedValid: false,
    expectedKind: "boolean",
    expectedValue: false,
    select: (belt) => belt.items[1].tools[0].name,
    ajvPath: "/items/1/tools/0/name",
    ajvKeyword: "type",
    readerField: "items[1].tools[0].name",
    label: "CRLF plain boolean tool name",
  });

  assertScalarParity(toCrlf(renderBaseBelt({ format_version: '"1"' })), {
    expectedValid: false,
    expectedKind: "string",
    expectedValue: "1",
    select: (belt) => belt.format_version,
    ajvPath: "/format_version",
    ajvKeyword: "const",
    readerField: "format_version",
    label: "CRLF quoted format_version",
  });
});
