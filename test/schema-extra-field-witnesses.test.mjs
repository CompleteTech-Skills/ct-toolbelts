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

function compileValidators(targetSchema = schema) {
  const ajv = new Ajv2020({ strict: true });
  addFormats(ajv);
  return {
    local: ajv.compile(targetSchema),
    portable: ajv.compile({
      $ref: `${targetSchema.$id}#/$defs/portableBelt`,
    }),
  };
}

const validators = compileValidators();

function encodePointerSegment(segment) {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

function discoverClosedObjects(root) {
  const found = [];

  function visit(node, pointer) {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;

    if (node.additionalProperties === false) {
      found.push(pointer);
    }

    for (const [key, value] of Object.entries(node)) {
      if (value === null || typeof value !== "object") continue;
      const escapedKey = encodePointerSegment(key);
      if (Array.isArray(value)) {
        value.forEach((item, index) => {
          visit(item, `${pointer}/${escapedKey}/${index}`);
        });
      } else {
        visit(value, `${pointer}/${escapedKey}`);
      }
    }
  }

  visit(root, "");
  return found.sort();
}

function makeSkill(index = 0, options = {}) {
  const skill = {
    kind: "skill",
    name: `skill-${index}`,
    repo: "github.com/example-org/skills",
    path: `skills/skill-${index}`,
    commit: `${index.toString(16).padStart(2, "0")}`.repeat(20),
  };
  if (options.foundOn) {
    skill.found_on = options.foundOn;
  }
  return skill;
}

function makeTool(index = 0) {
  return {
    name: `tool_${index}`,
    fingerprint: `sha256:${`${index.toString(16).padStart(2, "0")}`.repeat(32)}`,
  };
}

function makeToolServer(index = 0, origin = "npm", tools = [makeTool(0)]) {
  const server = {
    kind: "tool",
    server: `server-${index}`,
    tools,
  };
  if (origin === "npm") {
    server.package = `npm:@example-org/server-${index}@1.2.3`;
  } else if (origin === "oci") {
    server.package = `oci:ghcr.io/example-org/server-${index}@1.2.3`;
  } else if (origin === "url") {
    server.url = `https://mcp.example.org/server-${index}`;
  } else if (origin !== "addressless") {
    throw new Error(`Unknown server origin: ${origin}`);
  }
  return server;
}

function makeMinimalBelt(items = [makeSkill(0)]) {
  return {
    format_version: 1,
    name: "extra-field-minimal",
    version: "1.0.0",
    items,
  };
}

function makeOptionalBelt(items) {
  return {
    format_version: 1,
    name: "extra-field-full",
    version: "1.2.3",
    description: "Belt witness with optional fields populated.",
    license: "CC-BY-4.0",
    tasks: ["check a website", "verify schema rules"],
    category: "testing-and-quality",
    items,
  };
}

function makeMixedItems(includeAddressless = false) {
  const items = [
    makeSkill(0),
    makeSkill(1, { foundOn: ["skills.sh", "agentskill.sh"] }),
    makeToolServer(0, "npm", [makeTool(0), makeTool(1)]),
    makeToolServer(1, "url", [makeTool(2), makeTool(3), makeTool(4)]),
    makeToolServer(2, "oci", [makeTool(5), makeTool(6)]),
  ];
  if (includeAddressless) {
    items.push(makeToolServer(3, "addressless", [makeTool(7), makeTool(8)]));
  }
  return items;
}

function isAncestorPath(ancestor, target) {
  if (ancestor === "") return target !== "";
  return target.startsWith(`${ancestor}/`);
}

function assertExtraFieldRejected(mode, belt, instancePath, extraField, label) {
  const validate = validators[mode];
  const valid = validate(belt);
  assert.equal(valid, false, `${mode} (${label}): expected rejection`);

  const errors = validate.errors ?? [];
  const target = errors.find(
    (error) =>
      error.keyword === "additionalProperties" &&
      error.instancePath === instancePath &&
      error.params?.additionalProperty === extraField,
  );
  assert.ok(
    target,
    `${mode} (${label}): expected additionalProperties error for "${extraField}" at "${instancePath || "/"}"; got ${JSON.stringify(errors)}`,
  );

  const unexpected = errors.filter((error) => {
    if (error === target) return false;
    if (
      ["oneOf", "anyOf", "allOf", "required"].includes(error.keyword) &&
      (error.instancePath === instancePath ||
        isAncestorPath(error.instancePath, instancePath))
    ) {
      return false;
    }
    return true;
  });

  assert.deepEqual(
    unexpected,
    [],
    `${mode} (${label}): unexpected extra errors alongside ${extraField} at "${instancePath || "/"}": ${JSON.stringify(unexpected)}`,
  );
}

function verifyWitnessCoverage(targetSchema, witnessMap) {
  const discovered = discoverClosedObjects(targetSchema);
  const witnessed = Object.keys(witnessMap).sort();
  const missing = discovered.filter((pointer) => !witnessed.includes(pointer));
  const extra = witnessed.filter((pointer) => !discovered.includes(pointer));

  if (missing.length > 0 || extra.length > 0) {
    const parts = [];
    if (missing.length > 0) {
      parts.push(`missing witness for closed object(s): ${missing.join(", ")}`);
    }
    if (extra.length > 0) {
      parts.push(`stale witness for non-closed object(s): ${extra.join(", ")}`);
    }
    throw new assert.AssertionError({
      message: parts.join("; "),
      actual: witnessed,
      expected: discovered,
    });
  }
}

const CLOSED_OBJECT_WITNESSES = {
  "": {
    label: "belt root",
    misspelledField: "versoin",
    examples: [
      {
        name: "minimal root with single skill",
        modes: ["local", "portable"],
        instancePath: "",
        build: () => makeMinimalBelt([makeSkill(0)]),
        select: (belt) => belt,
      },
      {
        name: "root with optional fields, multiple skills, mixed server origins and later tools",
        modes: ["local", "portable"],
        instancePath: "",
        build: () => makeOptionalBelt(makeMixedItems(false)),
        select: (belt) => belt,
      },
    ],
  },
  "/$defs/skill": {
    label: "skill entry",
    misspelledField: "comit",
    examples: [
      {
        name: "minimal parent with minimal skill",
        modes: ["local", "portable"],
        instancePath: "/items/0",
        build: () => makeMinimalBelt([makeSkill(0)]),
        select: (belt) => belt.items[0],
      },
      {
        name: "optional fields with multiple skills and later skill",
        modes: ["local", "portable"],
        instancePath: "/items/1",
        build: () => makeOptionalBelt(makeMixedItems(false)),
        select: (belt) => belt.items[1],
      },
    ],
  },
  "/$defs/toolServer": {
    label: "tool server entry",
    misspelledField: "servr",
    examples: [
      {
        name: "minimal parent with addressless server (local only)",
        modes: ["local"],
        instancePath: "/items/0",
        build: () =>
          makeMinimalBelt([makeToolServer(0, "addressless", [makeTool(0)])]),
        select: (belt) => belt.items[0],
      },
      {
        name: "minimal parent with npm package server",
        modes: ["local", "portable"],
        instancePath: "/items/0",
        build: () => makeMinimalBelt([makeToolServer(0, "npm", [makeTool(0)])]),
        select: (belt) => belt.items[0],
      },
      {
        name: "optional fields with mixed origins targeting url server",
        modes: ["local", "portable"],
        instancePath: "/items/3",
        build: () => makeOptionalBelt(makeMixedItems(false)),
        select: (belt) => belt.items[3],
      },
      {
        name: "optional fields with mixed origins targeting oci server",
        modes: ["local", "portable"],
        instancePath: "/items/4",
        build: () => makeOptionalBelt(makeMixedItems(false)),
        select: (belt) => belt.items[4],
      },
    ],
  },
  "/$defs/tool": {
    label: "tool entry",
    misspelledField: "fingerprnt",
    examples: [
      {
        name: "minimal parent with single tool",
        modes: ["local", "portable"],
        instancePath: "/items/0/tools/0",
        build: () => makeMinimalBelt([makeToolServer(0, "npm", [makeTool(0)])]),
        select: (belt) => belt.items[0].tools[0],
      },
      {
        name: "optional fields with mixed origins targeting later tool on url server",
        modes: ["local", "portable"],
        instancePath: "/items/3/tools/2",
        build: () => makeOptionalBelt(makeMixedItems(false)),
        select: (belt) => belt.items[3].tools[2],
      },
    ],
  },
};

test("every closed object in belt.schema.json has an extra-field witness", () => {
  assert.deepEqual(discoverClosedObjects(schema), [
    "",
    "/$defs/skill",
    "/$defs/tool",
    "/$defs/toolServer",
  ]);
  verifyWitnessCoverage(schema, CLOSED_OBJECT_WITNESSES);
});

test("coverage check fails clearly when a new closed object lacks a witness", () => {
  const extendedSchema = structuredClone(schema);
  extendedSchema.$defs.futureNote = {
    type: "object",
    additionalProperties: false,
    properties: {
      text: { type: "string" },
    },
  };
  assert.throws(
    () => verifyWitnessCoverage(extendedSchema, CLOSED_OBJECT_WITNESSES),
    /missing witness for closed object\(s\): \/\$defs\/futureNote/,
  );
});

for (const [pointer, spec] of Object.entries(CLOSED_OBJECT_WITNESSES)) {
  test(`${spec.label} (${pointer || "/"}) rejects misspelled extra field and accepts after removal`, async (t) => {
    for (const example of spec.examples) {
      for (const mode of example.modes) {
        await t.test(`${mode}: ${example.name}`, () => {
          const belt = example.build();
          assert.equal(
            validators[mode](belt),
            true,
            `${mode}: baseline must be valid; got ${JSON.stringify(validators[mode].errors)}`,
          );

          const target = example.select(belt);
          target[spec.misspelledField] = "unexpected";

          assertExtraFieldRejected(
            mode,
            belt,
            example.instancePath,
            spec.misspelledField,
            example.name,
          );

          delete target[spec.misspelledField];
          assert.equal(
            validators[mode](belt),
            true,
            `${mode}: removing "${spec.misspelledField}" must restore acceptance; got ${JSON.stringify(validators[mode].errors)}`,
          );
        });
      }
    }
  });
}

test("addressless tool server in a mixed belt is accepted only by local root", () => {
  const belt = makeOptionalBelt(makeMixedItems(true));
  assert.equal(
    validators.local(belt),
    true,
    `local: mixed belt with addressless server must pass; got ${JSON.stringify(validators.local.errors)}`,
  );
  assert.equal(
    validators.portable(belt),
    false,
    "portable: mixed belt with addressless server must fail",
  );
  assert.ok(
    validators.portable.errors?.some(
      (error) => error.keyword === "anyOf" && error.instancePath === "/items/5",
    ),
    `expected portable origin error at /items/5; got ${JSON.stringify(validators.portable.errors)}`,
  );

  // Adding a misspelled field on the local-only addressless server fails local validation
  // at its exact index and recovers once removed.
  belt.items[5].servr = "unexpected";
  assertExtraFieldRejected(
    "local",
    belt,
    "/items/5",
    "servr",
    "addressless server in mixed belt",
  );
  delete belt.items[5].servr;
  assert.equal(
    validators.local(belt),
    true,
    `local: removing extra field on addressless server must restore acceptance; got ${JSON.stringify(validators.local.errors)}`,
  );
});
