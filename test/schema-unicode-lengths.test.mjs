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

const MAX_FILE_BYTES = 256 * 1024;
const MODES = ["local", "portable"];
const SUPPLEMENTARY = "\u{10400}"; // 1 code point, 2 UTF-16 code units, 4 UTF-8 bytes
const DECOMPOSED_E_ACUTE = "e\u0301"; // 2 code points (NFC would be 1)
const COMBINING_ACUTE = "\u0301";

const codePointLength = (value) => [...value].length;

function escapeNonAscii(jsonText) {
  return jsonText.replace(
    /[\u007f-\uffff]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

function makeBaseBelt() {
  return {
    format_version: 1,
    name: "unicode-lengths",
    version: "1.0.0",
    description: "Valid base description.",
    license: "CC-BY-4.0",
    tasks: ["check a site"],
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
            name: "check_page",
            fingerprint:
              "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          },
        ],
      },
    ],
  };
}

function makeMixedValue(max) {
  const prefix = `belt-${SUPPLEMENTARY}-${DECOMPOSED_E_ACUTE}-`;
  const suffix = `-${DECOMPOSED_E_ACUTE}-${SUPPLEMENTARY}`;
  const remaining = max - codePointLength(prefix) - codePointLength(suffix);
  assert.ok(remaining >= 2, `need room for mixed ASCII filler (max=${max})`);
  const pairs = Math.floor(remaining / 4);
  const filler =
    `${SUPPLEMENTARY}a`.repeat(pairs) + "x".repeat(remaining - pairs * 2);
  return `${prefix}${filler}${suffix}`;
}

const fields = [
  {
    name: "description",
    max: 500,
    instancePath: "/description",
    readerField: "description",
    set(belt, value) {
      belt.description = value;
    },
    get(belt) {
      return belt.description;
    },
  },
  {
    name: "license",
    max: 128,
    instancePath: "/license",
    readerField: "license",
    set(belt, value) {
      belt.license = value;
    },
    get(belt) {
      return belt.license;
    },
  },
  {
    name: "category",
    max: 64,
    instancePath: "/category",
    readerField: "category",
    set(belt, value) {
      belt.category = value;
    },
    get(belt) {
      return belt.category;
    },
  },
  {
    name: "tasks[1]",
    max: 120,
    instancePath: "/tasks/1",
    readerField: "tasks[1]",
    set(belt, value) {
      belt.tasks = ["short-task", value];
    },
    get(belt) {
      return belt.tasks[1];
    },
  },
];

function makeCases(max) {
  return [
    {
      label: "supplementary",
      exact: SUPPLEMENTARY.repeat(max),
      overflow: SUPPLEMENTARY.repeat(max + 1),
      assertShape(value) {
        assert.equal(codePointLength(value), max);
        assert.equal(value.length, max * 2);
      },
    },
    {
      label: "decomposed accents",
      exact: DECOMPOSED_E_ACUTE.repeat(max / 2),
      overflow: DECOMPOSED_E_ACUTE.repeat(max / 2) + COMBINING_ACUTE,
      assertShape(value) {
        assert.equal(codePointLength(value), max);
        assert.equal(value.length, max);
        assert.ok(value.includes(DECOMPOSED_E_ACUTE));
        assert.ok(!value.includes("\u00e9"));
        assert.notEqual(value, value.normalize("NFC"));
      },
    },
    {
      label: "mixed ASCII",
      exact: makeMixedValue(max),
      overflow: makeMixedValue(max) + SUPPLEMENTARY,
      assertShape(value) {
        assert.equal(codePointLength(value), max);
        assert.ok(value.length > max);
        assert.ok(value.includes(SUPPLEMENTARY));
        assert.ok(value.includes(DECOMPOSED_E_ACUTE));
        assert.ok(!value.includes("\u00e9"));
      },
    },
  ];
}

function serializeForms(belt) {
  const literal = JSON.stringify(belt);
  const escaped = escapeNonAscii(literal);
  assert.notEqual(escaped, literal, "escaped form should differ from literal");
  assert.ok(escaped.includes("\\u"), "escaped form should contain \\u escapes");
  assert.deepEqual(JSON.parse(escaped), JSON.parse(literal));

  const encoder = new TextEncoder();
  for (const [spelling, jsonText] of [
    ["literal", literal],
    ["escaped", escaped],
  ]) {
    assert.ok(
      encoder.encode(jsonText).length < MAX_FILE_BYTES,
      `${spelling} JSON must stay below the 256 KiB ceiling`,
    );
  }
  return [
    ["literal", literal],
    ["escaped", escaped],
  ];
}

function assertAccepted(field, expectedValue, jsonText, spelling) {
  const doc = JSON.parse(jsonText);
  for (const mode of MODES) {
    const validate = validators[mode];
    assert.equal(
      validate(doc),
      true,
      `${field.name} (${mode}, ${spelling}): Ajv should accept exact max; got ${JSON.stringify(validate.errors)}`,
    );
    const result = readBelt(jsonText, mode);
    assert.equal(
      result.ok,
      true,
      `${field.name} (${mode}, ${spelling}): readBelt should accept exact max; got ${JSON.stringify(result.ok ? null : result.problems)}`,
    );
    assert.strictEqual(
      field.get(result.belt),
      expectedValue,
      `${field.name} (${mode}, ${spelling}): accepted string must keep original spelling`,
    );
  }
}

function assertRejected(field, jsonText, spelling) {
  const doc = JSON.parse(jsonText);
  for (const mode of MODES) {
    const validate = validators[mode];
    assert.equal(
      validate(doc),
      false,
      `${field.name} (${mode}, ${spelling}): Ajv should reject max + 1 code points`,
    );
    assert.equal(
      validate.errors.length,
      1,
      `${field.name} (${mode}, ${spelling}): Ajv should report only the target field error; got ${JSON.stringify(validate.errors)}`,
    );
    assert.equal(validate.errors[0].instancePath, field.instancePath);
    assert.equal(validate.errors[0].keyword, "maxLength");
    assert.equal(validate.errors[0].params.limit, field.max);

    const result = readBelt(jsonText, mode);
    assert.equal(
      result.ok,
      false,
      `${field.name} (${mode}, ${spelling}): readBelt should reject max + 1 code points`,
    );
    assert.equal(
      result.problems.length,
      1,
      `${field.name} (${mode}, ${spelling}): readBelt should report only the target field problem; got ${JSON.stringify(result.problems)}`,
    );
    assert.equal(result.problems[0].field, field.readerField);
    assert.match(
      result.problems[0].fix,
      new RegExp(`Use 1 to ${field.max} Unicode code points\\.`),
    );
  }
}

test("schema maxima match checked-in belt.schema.json", () => {
  assert.equal(schema.properties.description.maxLength, 500);
  assert.equal(schema.properties.license.maxLength, 128);
  assert.equal(schema.properties.category.maxLength, 64);
  assert.equal(schema.properties.tasks.items.maxLength, 120);
});

for (const field of fields) {
  for (const variant of makeCases(field.max)) {
    test(`${field.name} enforces ${field.max} Unicode code points with ${variant.label}`, () => {
      variant.assertShape(variant.exact);
      assert.equal(codePointLength(variant.overflow), field.max + 1);

      const exactBelt = makeBaseBelt();
      field.set(exactBelt, variant.exact);
      for (const [spelling, jsonText] of serializeForms(exactBelt)) {
        assertAccepted(field, variant.exact, jsonText, spelling);
      }

      const overflowBelt = makeBaseBelt();
      field.set(overflowBelt, variant.overflow);
      for (const [spelling, jsonText] of serializeForms(overflowBelt)) {
        assertRejected(field, jsonText, spelling);
      }
    });
  }
}

test("single supplementary character satisfies minLength: 1 across all four fields", () => {
  for (const field of fields) {
    const belt = makeBaseBelt();
    field.set(belt, SUPPLEMENTARY);
    for (const [spelling, jsonText] of serializeForms(belt)) {
      assertAccepted(field, SUPPLEMENTARY, jsonText, spelling);
    }
  }
});
