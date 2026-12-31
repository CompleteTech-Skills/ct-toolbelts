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

function compileValidators(targetSchema) {
  const ajv = new Ajv2020({ strict: true });
  addFormats(ajv);
  return {
    local: ajv.compile(targetSchema),
    portable: ajv.compile({ $ref: `${targetSchema.$id}#/$defs/portableBelt` }),
  };
}

const ARRAY_KEYWORDS = new Set(["minItems", "maxItems", "uniqueItems"]);

function discoverArrayRules(root) {
  const found = [];

  function visit(node, pointer) {
    if (!node || typeof node !== "object") return;
    for (const key of Object.keys(node)) {
      if (ARRAY_KEYWORDS.has(key)) {
        found.push({ pointer, keyword: key, value: node[key] });
      }
    }
    if (node.properties) {
      for (const [key, child] of Object.entries(node.properties)) {
        visit(child, `${pointer}/properties/${key}`);
      }
    }
    if (node.$defs) {
      for (const [key, child] of Object.entries(node.$defs)) {
        visit(child, `${pointer}/$defs/${key}`);
      }
    }
  }

  visit(root, "");
  return found;
}

function makeSkill(index = 0) {
  return {
    kind: "skill",
    name: `skill-${index}`,
    repo: "github.com/example-org/skills",
    path: `skills/skill-${index}`,
    commit: "0123456789abcdef0123456789abcdef01234567",
    found_on: ["skills.sh"],
  };
}

function makeTool(index = 0) {
  return {
    name: `tool_${index}`,
    fingerprint: `sha256:${"a".repeat(64)}`,
  };
}

function makeToolServer(index = 0, tools = [makeTool(0)]) {
  return {
    kind: "tool",
    server: `server-${index}`,
    package: "npm:@example-org/site-tools@1.2.3",
    tools,
  };
}

function makeBaseBelt() {
  return {
    format_version: 1,
    name: "array-witness",
    version: "1.0.0",
    tasks: ["check a website"],
    items: [makeSkill(0), makeToolServer(0, [makeTool(0)])],
  };
}

function reverseKeys(value) {
  return Object.fromEntries(Object.entries(value).reverse());
}

function withRuleRemoved(sourceSchema, selectNode, keyword) {
  const copy = structuredClone(sourceSchema);
  const node = selectNode(copy);
  assert.ok(
    Object.hasOwn(node, keyword),
    `expected schema node to define ${keyword}`,
  );
  delete node[keyword];
  return copy;
}

function assertOnlyTargetError(errors, instancePath, keyword, expectedLimit) {
  assert.ok(
    Array.isArray(errors) && errors.length > 0,
    `expected Ajv errors for ${keyword} at ${instancePath}`,
  );
  const target = errors.find(
    (error) => error.instancePath === instancePath && error.keyword === keyword,
  );
  assert.ok(
    target,
    `expected ${keyword} error at ${instancePath}; got ${JSON.stringify(errors)}`,
  );
  if (expectedLimit !== undefined) {
    assert.equal(
      target.params.limit,
      expectedLimit,
      `expected ${keyword} limit ${expectedLimit}; got ${JSON.stringify(target)}`,
    );
  }
  assert.ok(
    errors.every(
      (error) =>
        error === target ||
        (["oneOf", "required", "allOf"].includes(error.keyword) &&
          instancePath.startsWith(`${error.instancePath}/`)),
    ),
    `expected only ${keyword} at ${instancePath} (plus enclosing combinators); got ${JSON.stringify(errors)}`,
  );
}

const RULE_SPECS = [
  {
    name: "items.minItems",
    pointer: "/properties/items",
    keyword: "minItems",
    value: 1,
    instancePath: "/items",
    selectNode: (s) => s.properties.items,
    validBoundary() {
      const belt = makeBaseBelt();
      belt.items = [makeSkill(0)];
      return belt;
    },
    witnesses: [
      {
        label: "empty items array",
        build() {
          const belt = makeBaseBelt();
          belt.items = [];
          return belt;
        },
      },
    ],
  },
  {
    name: "items.maxItems",
    pointer: "/properties/items",
    keyword: "maxItems",
    value: 50,
    instancePath: "/items",
    selectNode: (s) => s.properties.items,
    validBoundary() {
      const belt = makeBaseBelt();
      belt.items = [
        ...Array.from({ length: 49 }, (_, i) => makeSkill(i)),
        makeToolServer(0, [makeTool(0)]),
      ];
      return belt;
    },
    witnesses: [
      {
        label: "51 distinct items",
        build() {
          const belt = makeBaseBelt();
          belt.items = [
            ...Array.from({ length: 50 }, (_, i) => makeSkill(i)),
            makeToolServer(0, [makeTool(0)]),
          ];
          return belt;
        },
      },
    ],
  },
  {
    name: "items.uniqueItems",
    pointer: "/properties/items",
    keyword: "uniqueItems",
    value: true,
    instancePath: "/items",
    selectNode: (s) => s.properties.items,
    validBoundary() {
      return makeBaseBelt();
    },
    witnesses: [
      {
        label: "exact duplicate skill entry",
        build() {
          const belt = makeBaseBelt();
          belt.items.push(structuredClone(belt.items[0]));
          return belt;
        },
      },
      {
        label: "duplicate skill entry with reordered keys",
        build() {
          const belt = makeBaseBelt();
          belt.items.push(reverseKeys(belt.items[0]));
          return belt;
        },
      },
      {
        label: "duplicate tool server entry with reordered keys",
        build() {
          const belt = makeBaseBelt();
          const reorderedServer = reverseKeys(belt.items[1]);
          reorderedServer.tools = belt.items[1].tools.map((entry) =>
            reverseKeys(entry),
          );
          belt.items.push(reorderedServer);
          return belt;
        },
      },
    ],
  },
  {
    name: "tools.minItems",
    pointer: "/$defs/toolServer/properties/tools",
    keyword: "minItems",
    value: 1,
    instancePath: "/items/1/tools",
    selectNode: (s) => s.$defs.toolServer.properties.tools,
    validBoundary() {
      return makeBaseBelt();
    },
    witnesses: [
      {
        label: "empty tools array",
        build() {
          const belt = makeBaseBelt();
          belt.items[1].tools = [];
          return belt;
        },
      },
    ],
  },
  {
    name: "tools.maxItems",
    pointer: "/$defs/toolServer/properties/tools",
    keyword: "maxItems",
    value: 50,
    instancePath: "/items/1/tools",
    selectNode: (s) => s.$defs.toolServer.properties.tools,
    validBoundary() {
      const belt = makeBaseBelt();
      belt.items[1].tools = Array.from({ length: 50 }, (_, i) => makeTool(i));
      return belt;
    },
    witnesses: [
      {
        label: "51 distinct tools",
        build() {
          const belt = makeBaseBelt();
          belt.items[1].tools = Array.from({ length: 51 }, (_, i) =>
            makeTool(i),
          );
          return belt;
        },
      },
    ],
  },
  {
    name: "tools.uniqueItems",
    pointer: "/$defs/toolServer/properties/tools",
    keyword: "uniqueItems",
    value: true,
    instancePath: "/items/1/tools",
    selectNode: (s) => s.$defs.toolServer.properties.tools,
    validBoundary() {
      const belt = makeBaseBelt();
      belt.items[1].tools = [makeTool(0), makeTool(1)];
      return belt;
    },
    witnesses: [
      {
        label: "exact duplicate tool entry",
        build() {
          const belt = makeBaseBelt();
          belt.items[1].tools.push(structuredClone(belt.items[1].tools[0]));
          return belt;
        },
      },
      {
        label: "duplicate tool entry with reordered keys",
        build() {
          const belt = makeBaseBelt();
          belt.items[1].tools.push(reverseKeys(belt.items[1].tools[0]));
          return belt;
        },
      },
    ],
  },
  {
    name: "tasks.maxItems",
    pointer: "/properties/tasks",
    keyword: "maxItems",
    value: 20,
    instancePath: "/tasks",
    selectNode: (s) => s.properties.tasks,
    validBoundary() {
      const belt = makeBaseBelt();
      belt.tasks = Array.from({ length: 20 }, (_, i) => `task-${i}`);
      return belt;
    },
    witnesses: [
      {
        label: "21 distinct tasks",
        build() {
          const belt = makeBaseBelt();
          belt.tasks = Array.from({ length: 21 }, (_, i) => `task-${i}`);
          return belt;
        },
      },
    ],
  },
  {
    name: "tasks.uniqueItems",
    pointer: "/properties/tasks",
    keyword: "uniqueItems",
    value: true,
    instancePath: "/tasks",
    selectNode: (s) => s.properties.tasks,
    validBoundary() {
      const belt = makeBaseBelt();
      belt.tasks = ["task-0", "task-1"];
      return belt;
    },
    witnesses: [
      {
        label: "duplicate task label",
        build() {
          const belt = makeBaseBelt();
          belt.tasks = ["check a website", "check a website"];
          return belt;
        },
      },
    ],
  },
  {
    name: "found_on.maxItems",
    pointer: "/$defs/skill/properties/found_on",
    keyword: "maxItems",
    value: 5,
    instancePath: "/items/0/found_on",
    selectNode: (s) => s.$defs.skill.properties.found_on,
    validBoundary() {
      const belt = makeBaseBelt();
      belt.items[0].found_on = [
        "skills.sh",
        "skillsmp",
        "skillsdirectory",
        "lobehub",
        "agentskill.sh",
      ];
      return belt;
    },
    witnesses: [
      {
        label: "6 distinct discovery sources",
        build() {
          const belt = makeBaseBelt();
          belt.items[0].found_on = [
            "skills.sh",
            "skillsmp",
            "skillsdirectory",
            "lobehub",
            "agentskill.sh",
            "new-site.example",
          ];
          return belt;
        },
      },
    ],
  },
  {
    name: "found_on.uniqueItems",
    pointer: "/$defs/skill/properties/found_on",
    keyword: "uniqueItems",
    value: true,
    instancePath: "/items/0/found_on",
    selectNode: (s) => s.$defs.skill.properties.found_on,
    validBoundary() {
      const belt = makeBaseBelt();
      belt.items[0].found_on = ["skills.sh", "skillsmp"];
      return belt;
    },
    witnesses: [
      {
        label: "duplicate discovery source",
        build() {
          const belt = makeBaseBelt();
          belt.items[0].found_on = ["skills.sh", "skills.sh"];
          return belt;
        },
      },
    ],
  },
];

test("witness table covers every minItems, maxItems and uniqueItems rule in belt.schema.json", () => {
  const discovered = discoverArrayRules(schema);
  const expected = RULE_SPECS.map(({ pointer, keyword, value }) => ({
    pointer,
    keyword,
    value,
  }));
  const byKey = (a, b) =>
    `${a.pointer}:${a.keyword}`.localeCompare(`${b.pointer}:${b.keyword}`);
  assert.deepEqual([...discovered].sort(byKey), [...expected].sort(byKey));
});

for (const spec of RULE_SPECS) {
  test(`${spec.name} is independently effective in local and portable validation`, () => {
    const original = compileValidators(schema);
    const relaxedSchema = withRuleRemoved(
      schema,
      spec.selectNode,
      spec.keyword,
    );
    const relaxed = compileValidators(relaxedSchema);

    const validBelt = spec.validBoundary();
    for (const mode of ["local", "portable"]) {
      assert.equal(
        original[mode](validBelt),
        true,
        `${spec.name} (${mode}): valid boundary rejected: ${JSON.stringify(original[mode].errors)}`,
      );
      assert.equal(
        relaxed[mode](validBelt),
        true,
        `${spec.name} (${mode}): relaxed schema rejected valid boundary: ${JSON.stringify(relaxed[mode].errors)}`,
      );
    }

    const expectedLimit =
      spec.keyword === "uniqueItems" ? undefined : spec.value;
    for (const witness of spec.witnesses) {
      const belt = witness.build();
      for (const mode of ["local", "portable"]) {
        assert.equal(
          original[mode](belt),
          false,
          `${spec.name} (${mode}, ${witness.label}): original schema must reject`,
        );
        assertOnlyTargetError(
          original[mode].errors,
          spec.instancePath,
          spec.keyword,
          expectedLimit,
        );
        assert.equal(
          relaxed[mode](belt),
          true,
          `${spec.name} (${mode}, ${witness.label}): relaxed schema must accept; got ${JSON.stringify(relaxed[mode].errors)}`,
        );
      }
    }
  });
}

test("tasks and found_on have no minItems rule and accept empty arrays", () => {
  const validators = compileValidators(schema);
  const belt = makeBaseBelt();
  belt.tasks = [];
  belt.items[0].found_on = [];
  for (const mode of ["local", "portable"]) {
    assert.equal(
      validators[mode](belt),
      true,
      `${mode}: empty tasks and found_on must be valid; got ${JSON.stringify(validators[mode].errors)}`,
    );
  }
});

test("parser-only identity duplicates stay distinct from schema uniqueItems checks", () => {
  const validators = compileValidators(schema);

  const duplicateSkillLocation = makeBaseBelt();
  duplicateSkillLocation.items.push({
    ...makeSkill(0),
    commit: "fedcba9876543210fedcba9876543210fedcba98",
  });

  const duplicateServerName = makeBaseBelt();
  duplicateServerName.items.push({
    ...makeToolServer(0, [makeTool(1)]),
    package: "oci:ghcr.io/example-org/site-tools@1.2.3",
  });

  const duplicateToolName = makeBaseBelt();
  duplicateToolName.items[1].tools.push({
    name: "tool_0",
    fingerprint: `sha256:${"b".repeat(64)}`,
  });

  const cases = [
    ["same skill repo and path with different commit", duplicateSkillLocation],
    ["same server name with different origin", duplicateServerName],
    [
      "same tool name on one server with different fingerprint",
      duplicateToolName,
    ],
  ];

  for (const [label, belt] of cases) {
    for (const mode of ["local", "portable"]) {
      assert.equal(
        validators[mode](belt),
        true,
        `${mode}: schema uniqueItems should allow ${label}; got ${JSON.stringify(validators[mode].errors)}`,
      );
      const parsed = readBelt(JSON.stringify(belt), mode);
      assert.equal(parsed.ok, false, `${mode}: parser should reject ${label}`);
    }
  }
});
