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

const ajv = new Ajv2020({ strict: true });
addFormats(ajv);
const validators = {
  local: ajv.compile(schema),
  portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
};

const LINE_ENDINGS = [
  { label: "LF", suffix: "\n", escaped: "\\n" },
  { label: "CR", suffix: "\r", escaped: "\\r" },
  { label: "CRLF", suffix: "\r\n", escaped: "\\r\\n" },
  { label: "LS", suffix: "\u2028", escaped: "\\u2028" },
  { label: "PS", suffix: "\u2029", escaped: "\\u2029" },
];

const OUTER_NEWLINES = [
  { label: "LF", suffix: "\n" },
  { label: "CR", suffix: "\r" },
  { label: "CRLF", suffix: "\r\n" },
];

function discoverPatternFields(root) {
  const fields = [];

  function visit(node, path, refStack = new Set()) {
    if (node.pattern !== undefined) {
      fields.push({ path, pattern: node.pattern });
    }

    if (node.$ref?.startsWith("#/$defs/")) {
      const name = node.$ref.slice("#/$defs/".length);
      if (!refStack.has(name)) {
        visit(root.$defs[name], path, new Set(refStack).add(name));
      }
    }

    for (const [key, child] of Object.entries(node.properties ?? {})) {
      visit(child, `${path}/${key}`, refStack);
    }
    if (node.items && typeof node.items === "object") {
      visit(node.items, `${path}/*`, refStack);
    }
    for (const child of [
      ...(node.oneOf ?? []),
      ...(node.anyOf ?? []),
      ...(node.allOf ?? []),
    ]) {
      visit(child, path, refStack);
    }
  }

  visit(root, "");
  return fields;
}

const PATTERN_CASES = [
  {
    schemaPath: "/name",
    instancePath: "/name",
    readerField: "name",
    value: "line-ending-matrix",
    set: (belt, value) => {
      belt.name = value;
    },
    get: (belt) => belt.name,
  },
  {
    schemaPath: "/version",
    instancePath: "/version",
    readerField: "version",
    value: "1.2.3",
    set: (belt, value) => {
      belt.version = value;
    },
    get: (belt) => belt.version,
  },
  {
    schemaPath: "/items/*/name",
    instancePath: "/items/0/name",
    readerField: "items[0].name",
    value: "site-check",
    set: (belt, value) => {
      belt.items[0].name = value;
    },
    get: (belt) => belt.items[0].name,
  },
  {
    schemaPath: "/items/*/repo",
    instancePath: "/items/0/repo",
    readerField: "items[0].repo",
    value: "github.com/example-org/skills",
    set: (belt, value) => {
      belt.items[0].repo = value;
    },
    get: (belt) => belt.items[0].repo,
  },
  {
    schemaPath: "/items/*/path",
    instancePath: "/items/0/path",
    readerField: "items[0].path",
    value: "skills/site-check",
    set: (belt, value) => {
      belt.items[0].path = value;
    },
    get: (belt) => belt.items[0].path,
  },
  {
    schemaPath: "/items/*/commit",
    instancePath: "/items/0/commit",
    readerField: "items[0].commit",
    value: "a".repeat(40),
    set: (belt, value) => {
      belt.items[0].commit = value;
    },
    get: (belt) => belt.items[0].commit,
  },
  {
    schemaPath: "/items/*/found_on/*",
    instancePath: "/items/0/found_on/0",
    readerField: "items[0].found_on[0]",
    value: "skills.sh",
    set: (belt, value) => {
      belt.items[0].found_on[0] = value;
    },
    get: (belt) => belt.items[0].found_on[0],
  },
  {
    schemaPath: "/items/*/server",
    instancePath: "/items/1/server",
    readerField: "items[1].server",
    value: "site-tools",
    set: (belt, value) => {
      belt.items[1].server = value;
    },
    get: (belt) => belt.items[1].server,
  },
  {
    schemaPath: "/items/*/package",
    instancePath: "/items/1/package",
    readerField: "items[1].package",
    value: "npm:@example-org/site-tools@1.2.3",
    set: (belt, value) => {
      belt.items[1].package = value;
    },
    get: (belt) => belt.items[1].package,
  },
  {
    schemaPath: "/items/*/url",
    instancePath: "/items/1/url",
    readerField: "items[1].url",
    useUrlOrigin: true,
    value: "https://mcp.example.org/tools",
    set: (belt, value) => {
      delete belt.items[1].package;
      belt.items[1].url = value;
    },
    get: (belt) => belt.items[1].url,
  },
  {
    schemaPath: "/items/*/tools/*/name",
    instancePath: "/items/1/tools/0/name",
    readerField: "items[1].tools[0].name",
    value: "check_page",
    set: (belt, value) => {
      belt.items[1].tools[0].name = value;
    },
    get: (belt) => belt.items[1].tools[0].name,
  },
  {
    schemaPath: "/items/*/tools/*/fingerprint",
    instancePath: "/items/1/tools/0/fingerprint",
    readerField: "items[1].tools[0].fingerprint",
    value: `sha256:${"b".repeat(64)}`,
    set: (belt, value) => {
      belt.items[1].tools[0].fingerprint = value;
    },
    get: (belt) => belt.items[1].tools[0].fingerprint,
  },
];

const EXTRA_VARIANTS = [
  {
    label: "sha256 commit pin",
    schemaPath: "/items/*/commit",
    instancePath: "/items/0/commit",
    readerField: "items[0].commit",
    value: "c".repeat(64),
    set: (belt, value) => {
      belt.items[0].commit = value;
    },
    get: (belt) => belt.items[0].commit,
  },
  {
    label: "oci package version",
    schemaPath: "/items/*/package",
    instancePath: "/items/1/package",
    readerField: "items[1].package",
    value: "oci:ghcr.io/example-org/site-tools@1.2.3",
    set: (belt, value) => {
      belt.items[1].package = value;
    },
    get: (belt) => belt.items[1].package,
  },
];

function makeBelt({ useUrlOrigin = false } = {}) {
  const toolServer = {
    kind: "tool",
    server: "site-tools",
    tools: [
      {
        name: "check_page",
        fingerprint: `sha256:${"b".repeat(64)}`,
      },
    ],
  };
  if (useUrlOrigin) {
    toolServer.url = "https://mcp.example.org/tools";
  } else {
    toolServer.package = "npm:@example-org/site-tools@1.2.3";
  }
  return {
    format_version: 1,
    name: "line-ending-matrix",
    version: "1.2.3",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/skills",
        path: "skills/site-check",
        commit: "a".repeat(40),
        found_on: ["skills.sh"],
      },
      toolServer,
    ],
  };
}

function escapeJsonStringLiteral(value) {
  return JSON.stringify(value)
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function toQuotedYaml(belt, eol = "\n") {
  const q = (value) => escapeJsonStringLiteral(value);
  const skill = belt.items[0];
  const server = belt.items[1];
  const lines = [
    `format_version: ${belt.format_version}`,
    `name: ${q(belt.name)}`,
    `version: ${q(belt.version)}`,
    "items:",
    "  - kind: skill",
    `    name: ${q(skill.name)}`,
    `    repo: ${q(skill.repo)}`,
    `    path: ${q(skill.path)}`,
    `    commit: ${q(skill.commit)}`,
    "    found_on:",
    `      - ${q(skill.found_on[0])}`,
    "  - kind: tool",
    `    server: ${q(server.server)}`,
  ];
  if (Object.hasOwn(server, "package")) {
    lines.push(`    package: ${q(server.package)}`);
  }
  if (Object.hasOwn(server, "url")) {
    lines.push(`    url: ${q(server.url)}`);
  }
  lines.push(
    "    tools:",
    `      - name: ${q(server.tools[0].name)}`,
    `        fingerprint: ${q(server.tools[0].fingerprint)}`,
  );
  return lines.join(eol);
}

function assertIsolatedPatternError(errors, instancePath, context) {
  assert.ok(Array.isArray(errors) && errors.length > 0, `${context}: errors`);
  assert.ok(
    errors.some(
      (error) =>
        error.instancePath === instancePath && error.keyword === "pattern",
    ),
    `${context}: expected pattern error at ${instancePath}; got ${JSON.stringify(errors)}`,
  );
  assert.ok(
    errors.every(
      (error) =>
        error.instancePath === instancePath ||
        (["required", "oneOf", "anyOf", "allOf"].includes(error.keyword) &&
          instancePath.startsWith(`${error.instancePath}/`)),
    ),
    `${context}: unexpected unrelated error for ${instancePath}; got ${JSON.stringify(errors)}`,
  );
}

test("table covers every patterned field in belt.schema.json", () => {
  const discovered = discoverPatternFields(schema);
  assert.deepEqual(
    discovered.map(({ path }) => path).sort(),
    PATTERN_CASES.map(({ schemaPath }) => schemaPath).sort(),
  );
});

test("Ajv rejects final LF, CR, CRLF, LS and PS on every patterned field", () => {
  const discovered = discoverPatternFields(schema);
  const allCases = [...PATTERN_CASES, ...EXTRA_VARIANTS];

  for (const entry of allCases) {
    const field = discovered.find(({ path }) => path === entry.schemaPath);
    assert.ok(field, `pattern exists for ${entry.schemaPath}`);
    assert.equal(
      new RegExp(field.pattern).test(entry.value),
      true,
      `${entry.schemaPath} valid control matches pattern`,
    );

    const control = makeBelt({ useUrlOrigin: entry.useUrlOrigin });
    entry.set(control, entry.value);
    for (const [mode, validate] of Object.entries(validators)) {
      assert.equal(
        validate(control),
        true,
        `${mode}: control valid for ${entry.schemaPath}; got ${JSON.stringify(validate.errors)}`,
      );
    }

    for (const ending of LINE_ENDINGS) {
      const candidate = entry.value + ending.suffix;
      assert.equal(
        new RegExp(field.pattern).test(candidate),
        false,
        `${entry.schemaPath} + ${ending.label} must fail raw pattern`,
      );

      const belt = makeBelt({ useUrlOrigin: entry.useUrlOrigin });
      entry.set(belt, candidate);

      for (const [mode, validate] of Object.entries(validators)) {
        assert.equal(
          validate(belt),
          false,
          `${mode}: ${entry.schemaPath} + ${ending.label}`,
        );
        assertIsolatedPatternError(
          validate.errors,
          entry.instancePath,
          `${mode}: ${entry.schemaPath} + ${ending.label}`,
        );
      }
    }
  }
});

test("local-only belt control accepts valid origins and rejects trailing separators", () => {
  const localOnly = makeBelt();
  delete localOnly.items[1].package;
  assert.equal(
    validators.local(localOnly),
    true,
    JSON.stringify(validators.local.errors),
  );
  assert.equal(validators.portable(localOnly), false);

  for (const ending of LINE_ENDINGS) {
    const bad = makeBelt();
    delete bad.items[1].package;
    bad.items[1].server = `site-tools${ending.suffix}`;
    assert.equal(validators.local(bad), false, `local + ${ending.label}`);
    assertIsolatedPatternError(
      validators.local.errors,
      "/items/1/server",
      `local-only server + ${ending.label}`,
    );
  }
});

test("escaped separators inside JSON strings fail while final newlines outside JSON pass", () => {
  for (const outer of OUTER_NEWLINES) {
    for (const useUrlOrigin of [false, true]) {
      const control = makeBelt({ useUrlOrigin });
      const raw =
        JSON.stringify(control, null, 2)
          .replaceAll("\u2028", "\\u2028")
          .replaceAll("\u2029", "\\u2029") + outer.suffix;
      const parsed = JSON.parse(raw);
      assert.deepEqual(parsed, control);
      for (const [mode, validate] of Object.entries(validators)) {
        assert.equal(
          validate(parsed),
          true,
          `${mode}: outer ${outer.label} JSON`,
        );
        const read = readBelt(raw, mode);
        assert.equal(
          read.ok,
          true,
          `${mode}: readBelt outer ${outer.label} JSON; got ${JSON.stringify(read)}`,
        );
      }
    }
  }

  for (const entry of [...PATTERN_CASES, ...EXTRA_VARIANTS]) {
    for (const ending of LINE_ENDINGS) {
      const belt = makeBelt({ useUrlOrigin: entry.useUrlOrigin });
      entry.set(belt, entry.value + ending.suffix);
      const rawJson = JSON.stringify(belt, null, 2)
        .replaceAll("\u2028", "\\u2028")
        .replaceAll("\u2029", "\\u2029");
      assert.ok(
        rawJson.includes(ending.escaped),
        `JSON encodes ${ending.label} as ${ending.escaped}`,
      );
      const parsed = JSON.parse(rawJson);
      assert.equal(entry.get(parsed), entry.value + ending.suffix);

      for (const [mode, validate] of Object.entries(validators)) {
        assert.equal(
          validate(parsed),
          false,
          `${mode} JSON: ${entry.schemaPath} + ${ending.label}`,
        );
        assertIsolatedPatternError(
          validate.errors,
          entry.instancePath,
          `${mode} JSON: ${entry.schemaPath} + ${ending.label}`,
        );

        const read = readBelt(rawJson, mode);
        assert.equal(
          read.ok,
          false,
          `${mode} readBelt JSON: ${entry.schemaPath} + ${ending.label}`,
        );
        assert.ok(
          read.problems.some((problem) => problem.field === entry.readerField),
          `${mode} readBelt JSON: expected problem for ${entry.readerField}; got ${JSON.stringify(read.problems)}`,
        );
      }
    }
  }
});

test("equivalent quoted YAML controls pass with outer newlines and fail with decoded trailing separators", () => {
  for (const outer of OUTER_NEWLINES) {
    for (const useUrlOrigin of [false, true]) {
      const control = makeBelt({ useUrlOrigin });
      const yamlText = toQuotedYaml(control, "\n") + outer.suffix;
      for (const mode of ["local", "portable"]) {
        const read = readBelt(yamlText, mode);
        assert.equal(
          read.ok,
          true,
          `${mode} YAML control + outer ${outer.label}; got ${JSON.stringify(read)}`,
        );
        assert.deepEqual(read.belt, control);
      }
    }
  }

  for (const entry of [...PATTERN_CASES, ...EXTRA_VARIANTS]) {
    for (const ending of LINE_ENDINGS) {
      const belt = makeBelt({ useUrlOrigin: entry.useUrlOrigin });
      entry.set(belt, entry.value + ending.suffix);
      const yamlText = toQuotedYaml(belt, "\n") + "\n";
      assert.ok(
        yamlText.includes(ending.escaped),
        `YAML quotes ${ending.label} as ${ending.escaped}`,
      );

      for (const mode of ["local", "portable"]) {
        const read = readBelt(yamlText, mode);
        assert.equal(
          read.ok,
          false,
          `${mode} YAML: ${entry.schemaPath} + ${ending.label}`,
        );
        assert.ok(
          read.problems.some((problem) => problem.field === entry.readerField),
          `${mode} YAML: expected problem for ${entry.readerField}; got ${JSON.stringify(read.problems)}`,
        );
      }
    }
  }
});
