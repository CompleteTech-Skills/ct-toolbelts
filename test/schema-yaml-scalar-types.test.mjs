import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse as parseYaml } from "yaml";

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

const VALID_SHA1 = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;

function baseYaml(overrides = {}) {
  const fields = {
    format_version: "1",
    name: "scalar-boundary",
    version: "1.0.0",
    tasks: '["check site"]',
    skillName: "site-review",
    commit: VALID_SHA1,
    foundOn: '["skills.sh"]',
    serverName: "site-tools",
    toolName: "check_links",
    ...overrides,
  };
  return [
    `format_version: ${fields.format_version}`,
    `name: ${fields.name}`,
    `version: ${fields.version}`,
    `tasks: ${fields.tasks}`,
    "items:",
    "  - kind: skill",
    `    name: ${fields.skillName}`,
    "    repo: github.com/example-org/skills",
    "    path: skills/site-review",
    `    commit: ${fields.commit}`,
    `    found_on: ${fields.foundOn}`,
    "  - kind: tool",
    `    server: ${fields.serverName}`,
    "    package: npm:@example-org/site-tools@1.2.3",
    "    tools:",
    `      - name: ${fields.toolName}`,
    `        fingerprint: ${FINGERPRINT}`,
  ].join("\n");
}

function baseJson(overrides = {}) {
  return {
    format_version: 1,
    name: "scalar-boundary",
    version: "1.0.0",
    tasks: ["check site"],
    items: [
      {
        kind: "skill",
        name: "site-review",
        repo: "github.com/example-org/skills",
        path: "skills/site-review",
        commit: VALID_SHA1,
        found_on: ["skills.sh"],
      },
      {
        kind: "tool",
        server: "site-tools",
        package: "npm:@example-org/site-tools@1.2.3",
        tools: [
          {
            name: "check_links",
            fingerprint: FINGERPRINT,
          },
        ],
      },
    ],
    ...overrides,
  };
}

function assertValidOnBoth(value, label) {
  for (const [mode, validate] of Object.entries(validators)) {
    assert.equal(
      validate(value),
      true,
      `${mode} expected valid (${label}), got ${JSON.stringify(validate.errors)}`,
    );
  }
}

function assertErrorAtPath(
  value,
  instancePath,
  expectedKeyword,
  expectedParam,
  label,
) {
  for (const [mode, validate] of Object.entries(validators)) {
    assert.equal(validate(value), false, `${mode} expected invalid (${label})`);
    const errorsAtPath = (validate.errors ?? []).filter(
      (error) => error.instancePath === instancePath,
    );
    assert.ok(
      errorsAtPath.length > 0,
      `${mode} (${label}): expected error at ${instancePath}, got ${JSON.stringify(validate.errors)}`,
    );
    const matching = errorsAtPath.find(
      (error) => error.keyword === expectedKeyword,
    );
    assert.ok(
      matching,
      `${mode} (${label}): expected ${expectedKeyword} error at ${instancePath}, got ${JSON.stringify(errorsAtPath)}`,
    );
    for (const [key, expected] of Object.entries(expectedParam)) {
      assert.equal(
        matching.params[key],
        expected,
        `${mode} (${label}): unexpected params.${key} at ${instancePath}`,
      );
    }
  }
}

test("numeric-looking names require quoting in YAML to remain valid strings", async (t) => {
  const cases = [
    {
      label: "root name decimal-like",
      yamlField: "name",
      plain: "1.2",
      quoted: '"1.2"',
      expectedString: "1.2",
      expectedPlain: 1.2,
      select: (belt) => belt.name,
      json: (val) => baseJson({ name: val }),
      instancePath: "/name",
    },
    {
      label: "root name leading zeroes",
      yamlField: "name",
      plain: "007",
      quoted: '"007"',
      expectedString: "007",
      expectedPlain: 7,
      select: (belt) => belt.name,
      json: (val) => baseJson({ name: val }),
      instancePath: "/name",
    },
    {
      label: "skill name integer-like",
      yamlField: "skillName",
      plain: "42",
      quoted: "'42'",
      expectedString: "42",
      expectedPlain: 42,
      select: (belt) => belt.items[0].name,
      json: (val) => {
        const belt = baseJson();
        belt.items[0].name = val;
        return belt;
      },
      instancePath: "/items/0/name",
    },
    {
      label: "tool server leading zeroes",
      yamlField: "serverName",
      plain: "0123",
      quoted: '"0123"',
      expectedString: "0123",
      expectedPlain: 123,
      select: (belt) => belt.items[1].server,
      json: (val) => {
        const belt = baseJson();
        belt.items[1].server = val;
        return belt;
      },
      instancePath: "/items/1/server",
    },
    {
      label: "tool name integer-like",
      yamlField: "toolName",
      plain: "9001",
      quoted: '"9001"',
      expectedString: "9001",
      expectedPlain: 9001,
      select: (belt) => belt.items[1].tools[0].name,
      json: (val) => {
        const belt = baseJson();
        belt.items[1].tools[0].name = val;
        return belt;
      },
      instancePath: "/items/1/tools/0/name",
    },
  ];

  for (const item of cases) {
    await t.test(item.label, () => {
      const plainBelt = parseYaml(baseYaml({ [item.yamlField]: item.plain }));
      const plainValue = item.select(plainBelt);
      assert.equal(typeof plainValue, "number");
      assert.equal(plainValue, item.expectedPlain);
      assert.deepStrictEqual(plainBelt, item.json(item.expectedPlain));
      assertErrorAtPath(
        plainBelt,
        item.instancePath,
        "type",
        { type: "string" },
        `${item.label} plain`,
      );
      assertErrorAtPath(
        item.json(item.expectedPlain),
        item.instancePath,
        "type",
        { type: "string" },
        `${item.label} equivalent JSON`,
      );

      const quotedBelt = parseYaml(baseYaml({ [item.yamlField]: item.quoted }));
      const quotedValue = item.select(quotedBelt);
      assert.equal(typeof quotedValue, "string");
      assert.equal(quotedValue, item.expectedString);
      assert.deepStrictEqual(quotedBelt, item.json(item.expectedString));
      assertValidOnBoth(quotedBelt, `${item.label} quoted`);
      assertValidOnBoth(
        item.json(item.expectedString),
        `${item.label} quoted equivalent JSON`,
      );
    });
  }
});

test("boolean-like task text requires quoting in YAML to remain valid strings", async (t) => {
  for (const token of ["true", "false"]) {
    const expectedPlain = token === "true";
    for (const quoted of [`"${token}"`, `'${token}'`]) {
      await t.test(`${token} vs ${quoted}`, () => {
        const plainBelt = parseYaml(baseYaml({ tasks: `\n  - ${token}` }));
        const plainValue = plainBelt.tasks[0];
        assert.equal(typeof plainValue, "boolean");
        assert.equal(plainValue, expectedPlain);
        assert.deepStrictEqual(plainBelt, baseJson({ tasks: [expectedPlain] }));
        assertErrorAtPath(
          plainBelt,
          "/tasks/0",
          "type",
          { type: "string" },
          `task ${token} plain`,
        );

        const quotedBelt = parseYaml(baseYaml({ tasks: `\n  - ${quoted}` }));
        const quotedValue = quotedBelt.tasks[0];
        assert.equal(typeof quotedValue, "string");
        assert.equal(quotedValue, token);
        assert.deepStrictEqual(quotedBelt, baseJson({ tasks: [token] }));
        assertValidOnBoth(quotedBelt, `task ${quoted} quoted`);
      });
    }
  }
});

test("null-like source IDs require quoting in YAML to remain valid strings", async (t) => {
  await t.test("null vs quoted null", () => {
    const plainBelt = parseYaml(baseYaml({ foundOn: "\n      - null" }));
    const plainValue = plainBelt.items[0].found_on[0];
    assert.equal(plainValue, null);
    const plainJson = baseJson();
    plainJson.items[0].found_on = [null];
    assert.deepStrictEqual(plainBelt, plainJson);
    assertErrorAtPath(
      plainBelt,
      "/items/0/found_on/0",
      "type",
      { type: "string" },
      "found_on plain null",
    );

    for (const quoted of ['"null"', "'null'"]) {
      const quotedBelt = parseYaml(
        baseYaml({ foundOn: `\n      - ${quoted}` }),
      );
      const quotedValue = quotedBelt.items[0].found_on[0];
      assert.equal(typeof quotedValue, "string");
      assert.equal(quotedValue, "null");
      const quotedJson = baseJson();
      quotedJson.items[0].found_on = ["null"];
      assert.deepStrictEqual(quotedBelt, quotedJson);
      assertValidOnBoth(quotedBelt, `found_on ${quoted}`);
    }
  });
});

test("digit-only commit IDs with and without leading zeroes require quoting", async (t) => {
  const cases = [
    {
      label: "40-digit SHA-1 without leading zeroes",
      digits: "1234567890".repeat(4),
    },
    {
      label: "40-digit SHA-1 with leading zeroes",
      digits: "0000123456".repeat(4),
    },
    {
      label: "64-digit SHA-256 with leading zeroes",
      digits: "0001234567890123".repeat(4),
    },
  ];

  for (const item of cases) {
    await t.test(item.label, () => {
      const expectedNumber = Number(item.digits);
      const plainBelt = parseYaml(baseYaml({ commit: item.digits }));
      const plainValue = plainBelt.items[0].commit;
      assert.equal(typeof plainValue, "number");
      assert.equal(plainValue, expectedNumber);
      assert.notEqual(String(plainValue), item.digits);

      const plainJson = baseJson();
      plainJson.items[0].commit = expectedNumber;
      assert.deepStrictEqual(plainBelt, plainJson);
      assertErrorAtPath(
        plainBelt,
        "/items/0/commit",
        "type",
        { type: "string" },
        `${item.label} plain`,
      );

      for (const quoted of [`"${item.digits}"`, `'${item.digits}'`]) {
        const quotedBelt = parseYaml(baseYaml({ commit: quoted }));
        const quotedValue = quotedBelt.items[0].commit;
        assert.equal(typeof quotedValue, "string");
        assert.equal(quotedValue, item.digits);
        assert.equal(quotedValue.length, item.digits.length);

        const quotedJson = baseJson();
        quotedJson.items[0].commit = item.digits;
        assert.deepStrictEqual(quotedBelt, quotedJson);
        assertValidOnBoth(quotedBelt, `${item.label} ${quoted}`);
      }
    });
  }
});

test("format_version requires the number 1 and rejects quoted string forms", async (t) => {
  await t.test("plain 1 is accepted as a number", () => {
    const plainBelt = parseYaml(baseYaml({ format_version: "1" }));
    assert.equal(typeof plainBelt.format_version, "number");
    assert.equal(plainBelt.format_version, 1);
    assert.deepStrictEqual(plainBelt, baseJson({ format_version: 1 }));
    assertValidOnBoth(plainBelt, "format_version plain 1");
  });

  for (const quoted of ['"1"', "'1'"]) {
    await t.test(`quoted ${quoted} is rejected as a string`, () => {
      const quotedBelt = parseYaml(baseYaml({ format_version: quoted }));
      assert.equal(typeof quotedBelt.format_version, "string");
      assert.equal(quotedBelt.format_version, "1");
      assert.deepStrictEqual(quotedBelt, baseJson({ format_version: "1" }));
      assertErrorAtPath(
        quotedBelt,
        "/format_version",
        "const",
        { allowedValue: 1 },
        `format_version ${quoted}`,
      );
      assertErrorAtPath(
        baseJson({ format_version: "1" }),
        "/format_version",
        "const",
        { allowedValue: 1 },
        `format_version equivalent JSON ${quoted}`,
      );
    });
  }
});
