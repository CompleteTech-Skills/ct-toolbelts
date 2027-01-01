import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

function compileValidators(options) {
  const ajv = new Ajv2020({ strict: true, ...options });
  addFormats(ajv);
  return {
    local: ajv.compile(schema),
    portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
  };
}

// Compile both root entry points once per validation mode.
const allErrorsValidators = compileValidators({ allErrors: true });
const shortCircuitValidators = compileValidators({ allErrors: false });

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const EXACT_PACKAGE = "npm:@example-org/site-tools@1.2.3";

function makeSkill() {
  return {
    kind: "skill",
    name: "site-review",
    repo: "github.com/example-org/skills",
    path: "skills/site-review",
    commit: VALID_COMMIT,
  };
}

function makeTool() {
  return {
    name: "check_links",
    fingerprint: VALID_FINGERPRINT,
  };
}

function makeBelt(items) {
  return {
    format_version: 1,
    name: "repair-array-minima",
    version: "1.0.0",
    items,
  };
}

function createSteps() {
  return [
    {
      name: "initial mixed belt",
      build: () =>
        makeBelt([
          makeSkill(),
          {
            kind: "tool",
            server: "site-tools",
            package: EXACT_PACKAGE,
            tools: [makeTool()],
          },
        ]),
      expected: {
        local: { valid: true },
        portable: { valid: true },
      },
    },
    {
      name: "remove last nested tool",
      build: () =>
        makeBelt([
          makeSkill(),
          {
            kind: "tool",
            server: "site-tools",
            package: EXACT_PACKAGE,
            tools: [],
          },
        ]),
      expected: {
        local: {
          valid: false,
          instancePath: "/items/1/tools",
          keyword: "minItems",
          limit: schema.$defs.toolServer.properties.tools.minItems,
        },
        portable: {
          valid: false,
          instancePath: "/items/1/tools",
          keyword: "minItems",
          limit: schema.$defs.toolServer.properties.tools.minItems,
        },
      },
    },
    {
      name: "remove empty tool server",
      build: () => makeBelt([makeSkill()]),
      expected: {
        local: { valid: true },
        portable: { valid: true },
      },
    },
    {
      name: "clear items",
      build: () => makeBelt([]),
      expected: {
        local: {
          valid: false,
          instancePath: "/items",
          keyword: "minItems",
          limit: schema.properties.items.minItems,
        },
        portable: {
          valid: false,
          instancePath: "/items",
          keyword: "minItems",
          limit: schema.properties.items.minItems,
        },
      },
    },
    {
      name: "restore addressless tool server",
      build: () =>
        makeBelt([
          {
            kind: "tool",
            server: "site-tools",
            tools: [makeTool()],
          },
        ]),
      expected: {
        local: { valid: true },
        portable: {
          valid: false,
          instancePath: "/items/0",
          keyword: "anyOf",
        },
      },
    },
    {
      name: "attach exact package",
      build: () =>
        makeBelt([
          {
            kind: "tool",
            server: "site-tools",
            package: EXACT_PACKAGE,
            tools: [makeTool()],
          },
        ]),
      expected: {
        local: { valid: true },
        portable: { valid: true },
      },
    },
  ];
}

function assertStepResult(validate, step, target, modeLabel, detailMode) {
  const belt = step.build();
  const valid = validate(belt);
  const errors = validate.errors ?? [];
  const context = `${modeLabel} (${detailMode}) at "${step.name}"`;

  assert.equal(
    valid,
    target.valid,
    `${context}: expected valid=${target.valid}, got ${valid} with errors ${JSON.stringify(errors)}`,
  );

  if (target.valid) {
    assert.equal(errors.length, 0, `${context}: expected no errors`);
    return;
  }

  assert.ok(errors.length > 0, `${context}: expected non-empty errors`);

  const matching = errors.find(
    (error) =>
      error.instancePath === target.instancePath &&
      error.keyword === target.keyword,
  );

  assert.ok(
    matching,
    `${context}: expected ${target.keyword} at ${target.instancePath}; got ${JSON.stringify(errors)}`,
  );

  if (target.limit !== undefined) {
    assert.equal(
      matching.params.limit,
      target.limit,
      `${context}: expected limit ${target.limit}; got ${JSON.stringify(matching)}`,
    );
  }
}

test("schema declares documented array minima for items and tools", () => {
  assert.equal(schema.properties.items.minItems, 1);
  assert.equal(schema.$defs.toolServer.properties.tools.minItems, 1);
});

test("forward edit sequence across array minima and origin repair", async (t) => {
  const steps = createSteps();
  for (const [detailMode, validators] of [
    ["allErrors", allErrorsValidators],
    ["shortCircuit", shortCircuitValidators],
  ]) {
    await t.test(detailMode, async (t) => {
      for (const root of ["local", "portable"]) {
        await t.test(root, () => {
          for (const step of steps) {
            assertStepResult(
              validators[root],
              step,
              step.expected[root],
              root,
              detailMode,
            );
          }
        });
      }
    });
  }
});

test("reverse edit sequence across array minima and origin repair", async (t) => {
  const steps = createSteps().reverse();
  for (const [detailMode, validators] of [
    ["allErrors", allErrorsValidators],
    ["shortCircuit", shortCircuitValidators],
  ]) {
    await t.test(detailMode, async (t) => {
      for (const root of ["local", "portable"]) {
        await t.test(root, () => {
          for (const step of steps) {
            assertStepResult(
              validators[root],
              step,
              step.expected[root],
              root,
              detailMode,
            );
          }
        });
      }
    });
  }
});
