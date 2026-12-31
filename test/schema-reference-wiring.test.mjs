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
const docs = await readFile(
  new URL("../docs/belt-format.md", import.meta.url),
  "utf8",
);

const extractExample = (text) =>
  [...text.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)]
    .map((match) => JSON.parse(match[1]))
    .find((value) => value.format_version === 1);

const documentedExample = extractExample(docs);
assert.ok(documentedExample, "format guide contains a JSON belt example");

const validationSnippet = docs.match(
  /```js belt-validation\r?\n([\s\S]*?)\r?\n```/,
)?.[1];
assert.ok(
  validationSnippet,
  "format guide contains the mandatory URL validation snippet",
);
const { validateBelt } = await import(
  `data:text/javascript,${encodeURIComponent(validationSnippet)}`
);

function compileValidators(candidate) {
  const ajv = new Ajv2020({ strict: true });
  addFormats(ajv);
  const localSchema = ajv.compile(candidate);
  const portableSchema = ajv.compile({
    $ref: `${candidate.$id}#/$defs/portableBelt`,
  });
  return {
    localSchema,
    portableSchema,
    local: (belt) => validateBelt(belt, localSchema),
    portable: (belt) => validateBelt(belt, portableSchema),
  };
}

const original = compileValidators(schema);

function collectRefs(node, pointer = "") {
  const refs = [];
  if (Array.isArray(node)) {
    node.forEach((item, index) => {
      refs.push(...collectRefs(item, `${pointer}/${index}`));
    });
    return refs;
  }
  if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      const nextPointer = `${pointer}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
      if (key === "$ref" && typeof value === "string") {
        refs.push({ pointer, target: value });
      } else {
        refs.push(...collectRefs(value, nextPointer));
      }
    }
  }
  return refs;
}

function makeSkill(overrides = {}) {
  return {
    kind: "skill",
    name: "site-review",
    repo: "github.com/example-org/skills",
    path: "skills/site-review",
    commit: "0123456789abcdef0123456789abcdef01234567",
    ...overrides,
  };
}

function makeTool(overrides = {}) {
  return {
    name: "check_links",
    fingerprint: `sha256:${"a".repeat(64)}`,
    ...overrides,
  };
}

function makeServer(overrides = {}) {
  return {
    kind: "tool",
    server: "site-tools",
    package: "npm:@example-org/site-tools@1.2.3",
    tools: [makeTool()],
    ...overrides,
  };
}

function makeBelt(items = [makeSkill(), makeServer()], overrides = {}) {
  return {
    format_version: 1,
    name: "wiring-check",
    version: "1.0.0",
    items,
    ...overrides,
  };
}

function makeLocalOnlyServer(overrides = {}) {
  const server = makeServer(overrides);
  delete server.package;
  delete server.url;
  return server;
}

function mutateSchema(tag, apply) {
  const copy = structuredClone(schema);
  copy.$id = `${schema.$id}?wiring=${encodeURIComponent(tag)}`;
  apply(copy);
  return compileValidators(copy);
}

function assertRefMutationCaught({
  name,
  apply,
  mode,
  example,
  originalExpected,
  mutatedExpected,
}) {
  assert.equal(
    original[mode](example),
    originalExpected,
    `${name}: original ${mode} validator disagrees with expected result`,
  );
  const mutated = mutateSchema(name, apply);
  assert.equal(
    mutated[mode](example),
    mutatedExpected,
    `${name}: mutated ${mode} validator did not flip result`,
  );
}

test("original local and portable validators agree with the format guide", () => {
  // Documented mixed belt passes in both modes.
  assert.equal(original.local(documentedExample), true);
  assert.equal(original.portable(documentedExample), true);

  // Saved local server without origin passes locally and fails in portable mode.
  const localOnly = makeBelt([makeSkill(), makeLocalOnlyServer()]);
  assert.equal(original.local(localOnly), true);
  assert.equal(original.portable(localOnly), false);

  // Format guide requires rejecting URLs that pass schema regex/format but fail WHATWG parsing.
  const badUrl = makeBelt([
    makeServer({
      package: undefined,
      url: "https://256.1.1.1/",
    }),
  ]);
  delete badUrl.items[0].package;
  assert.equal(original.localSchema(badUrl), true);
  assert.equal(original.portableSchema(badUrl), true);
  assert.equal(original.local(badUrl), false);
  assert.equal(original.portable(badUrl), false);
});

test("distinguishing examples separate shared names from tool names, skills from servers, and portable from local", () => {
  const toolLeadingPunct = makeBelt([
    makeServer({ tools: [makeTool({ name: "_private" })] }),
  ]);
  const toolLen65 = makeBelt([
    makeServer({ tools: [makeTool({ name: "t".repeat(65) })] }),
  ]);
  assert.equal(original.local(toolLeadingPunct), true);
  assert.equal(original.portable(toolLeadingPunct), true);
  assert.equal(original.local(toolLen65), true);
  assert.equal(original.portable(toolLen65), true);

  for (const invalidName of ["_private", "n".repeat(65)]) {
    const beltName = makeBelt(undefined, { name: invalidName });
    assert.equal(original.local(beltName), false);
    assert.equal(original.portable(beltName), false);

    const skillName = makeBelt([makeSkill({ name: invalidName })]);
    assert.equal(original.local(skillName), false);
    assert.equal(original.portable(skillName), false);

    const serverName = makeBelt([makeServer({ server: invalidName })]);
    assert.equal(original.local(serverName), false);
    assert.equal(original.portable(serverName), false);
  }

  const skillOnly = makeBelt([makeSkill()]);
  const serverOnly = makeBelt([makeServer()]);
  assert.equal(original.local(skillOnly), true);
  assert.equal(original.portable(skillOnly), true);
  assert.equal(original.local(serverOnly), true);
  assert.equal(original.portable(serverOnly), true);

  const localOnly = makeBelt([makeLocalOnlyServer()]);
  assert.equal(original.local(localOnly), true);
  assert.equal(original.portable(localOnly), false);
});

test("covers every $ref currently present in belt.schema.json", () => {
  const found = collectRefs(schema).sort((a, b) =>
    a.pointer.localeCompare(b.pointer),
  );
  const expected = [
    { pointer: "/$defs/portableBelt/allOf/0", target: "#" },
    {
      pointer: "/$defs/portableBelt/allOf/1/properties/items/items/anyOf/0",
      target: "#/$defs/skill",
    },
    { pointer: "/$defs/skill/properties/name", target: "#/$defs/name" },
    {
      pointer: "/$defs/toolServer/properties/server",
      target: "#/$defs/name",
    },
    {
      pointer: "/$defs/toolServer/properties/tools/items",
      target: "#/$defs/tool",
    },
    { pointer: "/properties/items/items/oneOf/0", target: "#/$defs/skill" },
    {
      pointer: "/properties/items/items/oneOf/1",
      target: "#/$defs/toolServer",
    },
    { pointer: "/properties/name", target: "#/$defs/name" },
  ].sort((a, b) => a.pointer.localeCompare(b.pointer));

  assert.deepEqual(found, expected);
});

test("catches redirecting or removing the shared name reference for belt, skill, and server", () => {
  const cases = [
    {
      name: "belt-name-redirected-to-tool-name",
      apply: (copy) => {
        copy.properties.name.$ref = "#/$defs/tool/properties/name";
      },
      example: makeBelt(undefined, { name: "_private" }),
    },
    {
      name: "belt-name-len65-redirected-to-tool-name",
      apply: (copy) => {
        copy.properties.name.$ref = "#/$defs/tool/properties/name";
      },
      example: makeBelt(undefined, { name: "b".repeat(65) }),
    },
    {
      name: "belt-name-ref-removed",
      apply: (copy) => {
        delete copy.properties.name.$ref;
      },
      example: makeBelt(undefined, { name: "_private" }),
    },
    {
      name: "skill-name-redirected-to-tool-name",
      apply: (copy) => {
        copy.$defs.skill.properties.name.$ref = "#/$defs/tool/properties/name";
      },
      example: makeBelt([makeSkill({ name: "_private" })]),
    },
    {
      name: "skill-name-len65-redirected-to-tool-name",
      apply: (copy) => {
        copy.$defs.skill.properties.name.$ref = "#/$defs/tool/properties/name";
      },
      example: makeBelt([makeSkill({ name: "s".repeat(65) })]),
    },
    {
      name: "skill-name-ref-removed",
      apply: (copy) => {
        delete copy.$defs.skill.properties.name.$ref;
      },
      example: makeBelt([makeSkill({ name: "_private" })]),
    },
    {
      name: "server-name-redirected-to-tool-name",
      apply: (copy) => {
        copy.$defs.toolServer.properties.server.$ref =
          "#/$defs/tool/properties/name";
      },
      example: makeBelt([makeServer({ server: "_private" })]),
    },
    {
      name: "server-name-len65-redirected-to-tool-name",
      apply: (copy) => {
        copy.$defs.toolServer.properties.server.$ref =
          "#/$defs/tool/properties/name";
      },
      example: makeBelt([makeServer({ server: "r".repeat(65) })]),
    },
    {
      name: "server-name-ref-removed",
      apply: (copy) => {
        delete copy.$defs.toolServer.properties.server.$ref;
      },
      example: makeBelt([makeServer({ server: "_private" })]),
    },
  ];

  for (const item of cases) {
    assertRefMutationCaught({
      ...item,
      mode: "local",
      originalExpected: false,
      mutatedExpected: true,
    });
    assertRefMutationCaught({
      ...item,
      mode: "portable",
      originalExpected: false,
      mutatedExpected: true,
    });
  }
});

test("catches redirecting or removing skill, server, and nested tool item references", () => {
  const skillOnly = makeBelt([makeSkill()]);
  const serverOnly = makeBelt([makeServer()]);
  const invalidToolBelt = makeBelt([
    makeServer({ tools: [{ name: "bad name" }] }),
  ]);

  const cases = [
    {
      name: "items-oneOf-0-redirected-to-toolServer",
      apply: (copy) => {
        copy.properties.items.items.oneOf[0].$ref = "#/$defs/toolServer";
      },
      example: skillOnly,
      originalExpected: true,
      mutatedExpected: false,
    },
    {
      name: "items-oneOf-0-removed",
      apply: (copy) => {
        copy.properties.items.items.oneOf.splice(0, 1);
      },
      example: skillOnly,
      originalExpected: true,
      mutatedExpected: false,
    },
    {
      name: "items-oneOf-1-redirected-to-skill",
      apply: (copy) => {
        copy.properties.items.items.oneOf[1].$ref = "#/$defs/skill";
      },
      example: serverOnly,
      originalExpected: true,
      mutatedExpected: false,
    },
    {
      name: "items-oneOf-1-removed",
      apply: (copy) => {
        copy.properties.items.items.oneOf.splice(1, 1);
      },
      example: serverOnly,
      originalExpected: true,
      mutatedExpected: false,
    },
    {
      name: "toolServer-tools-items-redirected-to-name",
      apply: (copy) => {
        copy.$defs.toolServer.properties.tools.items.$ref = "#/$defs/name";
      },
      example: serverOnly,
      originalExpected: true,
      mutatedExpected: false,
    },
    {
      name: "toolServer-tools-items-redirected-to-skill",
      apply: (copy) => {
        copy.$defs.toolServer.properties.tools.items.$ref = "#/$defs/skill";
      },
      example: serverOnly,
      originalExpected: true,
      mutatedExpected: false,
    },
    {
      name: "toolServer-tools-items-ref-removed",
      apply: (copy) => {
        delete copy.$defs.toolServer.properties.tools.items.$ref;
      },
      example: invalidToolBelt,
      originalExpected: false,
      mutatedExpected: true,
    },
  ];

  for (const item of cases) {
    assertRefMutationCaught({ ...item, mode: "local" });
    assertRefMutationCaught({ ...item, mode: "portable" });
  }
});

test("catches redirecting or removing portableBelt root and skill references", () => {
  const skillOnly = makeBelt([makeSkill()]);
  const localOnly = makeBelt([makeLocalOnlyServer()]);
  const missingFormatVersion = makeBelt([makeServer()]);
  delete missingFormatVersion.format_version;
  const unknownRootField = makeBelt([makeServer()], { code_mode: true });

  // Redirecting portableBelt.allOf[0] away from "#" breaks valid portable belts.
  assertRefMutationCaught({
    name: "portable-allOf-0-redirected-to-skill",
    apply: (copy) => {
      copy.$defs.portableBelt.allOf[0].$ref = "#/$defs/skill";
    },
    mode: "portable",
    example: documentedExample,
    originalExpected: true,
    mutatedExpected: false,
  });

  // Removing portableBelt.allOf[0] drops root belt requirements and additionalProperties: false.
  assertRefMutationCaught({
    name: "portable-allOf-0-removed-missing-format-version",
    apply: (copy) => {
      copy.$defs.portableBelt.allOf.splice(0, 1);
    },
    mode: "portable",
    example: missingFormatVersion,
    originalExpected: false,
    mutatedExpected: true,
  });
  assertRefMutationCaught({
    name: "portable-allOf-0-removed-unknown-field",
    apply: (copy) => {
      copy.$defs.portableBelt.allOf.splice(0, 1);
    },
    mode: "portable",
    example: unknownRootField,
    originalExpected: false,
    mutatedExpected: true,
  });

  // Redirecting portableBelt's skill allowance to toolServer rejects skills AND accepts origin-less local servers.
  assertRefMutationCaught({
    name: "portable-anyOf-0-redirected-to-toolServer-rejects-skill",
    apply: (copy) => {
      copy.$defs.portableBelt.allOf[1].properties.items.items.anyOf[0].$ref =
        "#/$defs/toolServer";
    },
    mode: "portable",
    example: skillOnly,
    originalExpected: true,
    mutatedExpected: false,
  });
  assertRefMutationCaught({
    name: "portable-anyOf-0-redirected-to-toolServer-accepts-local-server",
    apply: (copy) => {
      copy.$defs.portableBelt.allOf[1].properties.items.items.anyOf[0].$ref =
        "#/$defs/toolServer";
    },
    mode: "portable",
    example: localOnly,
    originalExpected: false,
    mutatedExpected: true,
  });

  // Removing portableBelt's skill allowance rejects valid skill-only portable belts.
  assertRefMutationCaught({
    name: "portable-anyOf-0-removed",
    apply: (copy) => {
      copy.$defs.portableBelt.allOf[1].properties.items.items.anyOf.splice(
        0,
        1,
      );
    },
    mode: "portable",
    example: skillOnly,
    originalExpected: true,
    mutatedExpected: false,
  });

  // Local validator stays unaffected when only portableBelt references change.
  const mutatedPortable = mutateSchema("portable-only-isolation", (copy) => {
    copy.$defs.portableBelt.allOf[1].properties.items.items.anyOf[0].$ref =
      "#/$defs/toolServer";
  });
  assert.equal(mutatedPortable.local(skillOnly), true);
  assert.equal(mutatedPortable.local(localOnly), true);
});
