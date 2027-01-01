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

function compileValidators(schemaCopy) {
  const ajv = new Ajv2020({ strict: true });
  addFormats(ajv);
  return {
    local: ajv.compile(schemaCopy),
    portable: ajv.compile({
      $ref: `${schemaCopy.$id}#/$defs/portableBelt`,
    }),
  };
}

function makeBelt({ useUrl = false } = {}) {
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
  if (useUrl) {
    toolServer.url = "https://mcp.example.org/tools";
  } else {
    toolServer.package = "npm:site-tools@1.2.3";
  }
  return {
    format_version: 1,
    name: "pattern-substitution",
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

const FIELDS = {
  version: {
    instancePath: "/version",
    readPattern: (root) => root.properties.version.pattern,
    writePattern: (root, pattern) => {
      root.properties.version.pattern = pattern;
    },
    setValue: (belt, value) => {
      belt.version = value;
    },
  },
  skillName: {
    instancePath: "/items/0/name",
    readPattern: (root) => root.$defs.name.pattern,
    writePattern: (root, pattern) => {
      // Replace only skill.name with a dereferenced copy so other $ref callers keep their rule.
      root.$defs.skill.properties.name = {
        ...structuredClone(root.$defs.name),
        pattern,
      };
    },
    setValue: (belt, value) => {
      belt.items[0].name = value;
    },
  },
  skillRepo: {
    instancePath: "/items/0/repo",
    readPattern: (root) => root.$defs.skill.properties.repo.pattern,
    writePattern: (root, pattern) => {
      root.$defs.skill.properties.repo.pattern = pattern;
    },
    setValue: (belt, value) => {
      belt.items[0].repo = value;
    },
  },
  skillPath: {
    instancePath: "/items/0/path",
    readPattern: (root) => root.$defs.skill.properties.path.pattern,
    writePattern: (root, pattern) => {
      root.$defs.skill.properties.path.pattern = pattern;
    },
    setValue: (belt, value) => {
      belt.items[0].path = value;
    },
  },
  skillCommit: {
    instancePath: "/items/0/commit",
    readPattern: (root) => root.$defs.skill.properties.commit.pattern,
    writePattern: (root, pattern) => {
      root.$defs.skill.properties.commit.pattern = pattern;
    },
    setValue: (belt, value) => {
      belt.items[0].commit = value;
    },
  },
  skillFoundOn: {
    instancePath: "/items/0/found_on/0",
    readPattern: (root) => root.$defs.skill.properties.found_on.items.pattern,
    writePattern: (root, pattern) => {
      root.$defs.skill.properties.found_on.items.pattern = pattern;
    },
    setValue: (belt, value) => {
      belt.items[0].found_on[0] = value;
    },
  },
  package: {
    instancePath: "/items/1/package",
    readPattern: (root) => root.$defs.toolServer.properties.package.pattern,
    writePattern: (root, pattern) => {
      root.$defs.toolServer.properties.package.pattern = pattern;
    },
    setValue: (belt, value) => {
      belt.items[1].package = value;
    },
  },
  url: {
    instancePath: "/items/1/url",
    useUrl: true,
    readPattern: (root) => root.$defs.toolServer.properties.url.pattern,
    writePattern: (root, pattern) => {
      root.$defs.toolServer.properties.url.pattern = pattern;
    },
    setValue: (belt, value) => {
      belt.items[1].url = value;
    },
  },
  toolName: {
    instancePath: "/items/1/tools/0/name",
    readPattern: (root) => root.$defs.tool.properties.name.pattern,
    writePattern: (root, pattern) => {
      root.$defs.tool.properties.name.pattern = pattern;
    },
    setValue: (belt, value) => {
      belt.items[1].tools[0].name = value;
    },
  },
  toolFingerprint: {
    instancePath: "/items/1/tools/0/fingerprint",
    readPattern: (root) => root.$defs.tool.properties.fingerprint.pattern,
    writePattern: (root, pattern) => {
      root.$defs.tool.properties.fingerprint.pattern = pattern;
    },
    setValue: (belt, value) => {
      belt.items[1].tools[0].fingerprint = value;
    },
  },
};

function assertIsolatedError(errors, instancePath, expectedKeyword, label) {
  assert.ok(Array.isArray(errors) && errors.length > 0, `${label}: errors`);
  assert.ok(
    errors.some(
      (error) =>
        error.instancePath === instancePath &&
        error.keyword === expectedKeyword,
    ),
    `${label}: expected ${expectedKeyword} at ${instancePath}; got ${JSON.stringify(errors)}`,
  );
  assert.ok(
    errors.every(
      (error) =>
        error.instancePath === instancePath ||
        (["required", "oneOf", "allOf"].includes(error.keyword) &&
          instancePath.startsWith(`${error.instancePath}/`)),
    ),
    `${label}: unexpected extra errors outside ${instancePath}; got ${JSON.stringify(errors)}`,
  );
}

const original = compileValidators(schema);
const modes = ["local", "portable"];

function replacePattern(targetKey, sourceKey) {
  const copy = structuredClone(schema);
  const sourcePattern = FIELDS[sourceKey].readPattern(schema);
  assert.notEqual(
    FIELDS[targetKey].readPattern(schema),
    sourcePattern,
    `${targetKey} and ${sourceKey} must have distinct patterns`,
  );
  FIELDS[targetKey].writePattern(copy, sourcePattern);
  return compileValidators(copy);
}

function verifySubstitution({
  target,
  source,
  value,
  originalValid,
  mutatedValid,
  originalKeyword = "pattern",
  mutatedKeyword = "pattern",
}) {
  const targetField = FIELDS[target];
  const sourceField = FIELDS[source];
  const useUrl = Boolean(targetField.useUrl);

  const targetRegex = new RegExp(targetField.readPattern(schema));
  const sourceRegex = new RegExp(sourceField.readPattern(schema));
  assert.equal(
    targetRegex.test(value),
    originalValid,
    `${target} pattern on ${JSON.stringify(value)}`,
  );

  const mutated = replacePattern(target, source);
  const controlBelt = makeBelt({ useUrl });
  const testBelt = makeBelt({ useUrl });
  targetField.setValue(testBelt, value);

  for (const mode of modes) {
    assert.equal(
      original[mode](controlBelt),
      true,
      `${mode}: positive control valid before ${target} <- ${source}`,
    );
    assert.equal(
      original[mode](testBelt),
      originalValid,
      `${mode}: original outcome for ${target} <- ${source} with ${JSON.stringify(value)}`,
    );
    if (!originalValid) {
      assertIsolatedError(
        original[mode].errors,
        targetField.instancePath,
        originalKeyword,
        `${mode}: original ${target} <- ${source}`,
      );
    }

    assert.equal(
      mutated[mode](testBelt),
      mutatedValid,
      `${mode}: mutated outcome for ${target} <- ${source} with ${JSON.stringify(value)}`,
    );
    if (!mutatedValid) {
      assertIsolatedError(
        mutated[mode].errors,
        targetField.instancePath,
        mutatedKeyword,
        `${mode}: mutated ${target} <- ${source}`,
      );
      if (mutatedKeyword !== "pattern") {
        assert.equal(
          mutated[mode].errors.some(
            (error) =>
              error.instancePath === targetField.instancePath &&
              error.keyword === "pattern",
          ),
          false,
          `${mode}: mutated ${target} <- ${source} must not report pattern error when ${mutatedKeyword} rejects`,
        );
      }
    } else {
      assert.equal(
        sourceRegex.test(value),
        true,
        `${source} pattern must accept ${JSON.stringify(value)} when mutated ${target} accepts it`,
      );
    }
  }
}

const substitutionCases = [
  // skill.name <-> skill.path (skill.name language is a strict subset of skill.path)
  {
    name: "skill.name with skill.path pattern accepts a slash path",
    target: "skillName",
    source: "skillPath",
    value: "skills/site-check",
    originalValid: false,
    mutatedValid: true,
  },
  {
    name: "skill.path with skill.name pattern rejects a slash path",
    target: "skillPath",
    source: "skillName",
    value: "skills/site-check",
    originalValid: true,
    mutatedValid: false,
  },

  // skill.name <-> skill.repo (disjoint languages)
  {
    name: "skill.name with skill.repo pattern rejects a valid skill name",
    target: "skillName",
    source: "skillRepo",
    value: "site-check",
    originalValid: true,
    mutatedValid: false,
  },
  {
    name: "skill.name with skill.repo pattern accepts a GitHub repo path",
    target: "skillName",
    source: "skillRepo",
    value: "github.com/example-org/skills",
    originalValid: false,
    mutatedValid: true,
  },
  {
    name: "skill.repo with skill.name pattern rejects a valid GitHub repo path",
    target: "skillRepo",
    source: "skillName",
    value: "github.com/example-org/skills",
    originalValid: true,
    mutatedValid: false,
  },
  {
    name: "skill.repo with skill.name pattern accepts a plain skill name",
    target: "skillRepo",
    source: "skillName",
    value: "site-check",
    originalValid: false,
    mutatedValid: true,
  },

  // tool.name <-> toolServer.package (disjoint languages)
  {
    name: "tool.name with package pattern rejects a valid tool name",
    target: "toolName",
    source: "package",
    value: "check_page",
    originalValid: true,
    mutatedValid: false,
  },
  {
    name: "tool.name with package pattern accepts an npm package coordinate",
    target: "toolName",
    source: "package",
    value: "npm:site-tools@1.2.3",
    originalValid: false,
    mutatedValid: true,
  },
  {
    name: "package with tool.name pattern rejects a valid npm package coordinate",
    target: "package",
    source: "toolName",
    value: "npm:site-tools@1.2.3",
    originalValid: true,
    mutatedValid: false,
  },
  {
    name: "package with tool.name pattern accepts a plain tool name",
    target: "package",
    source: "toolName",
    value: "check_page",
    originalValid: false,
    mutatedValid: true,
  },

  // belt.version <-> skill.commit (disjoint languages)
  {
    name: "version with commit pattern rejects a valid SemVer version",
    target: "version",
    source: "skillCommit",
    value: "1.2.3",
    originalValid: true,
    mutatedValid: false,
  },
  {
    name: "version with commit pattern accepts a 40-char commit ID",
    target: "version",
    source: "skillCommit",
    value: "a".repeat(40),
    originalValid: false,
    mutatedValid: true,
  },
  {
    name: "commit with version pattern rejects a valid 40-char commit ID",
    target: "skillCommit",
    source: "version",
    value: "a".repeat(40),
    originalValid: true,
    mutatedValid: false,
  },
  {
    name: "commit with version pattern accepts a SemVer version",
    target: "skillCommit",
    source: "version",
    value: "1.2.3",
    originalValid: false,
    mutatedValid: true,
  },

  // skill.commit <-> tool.fingerprint (disjoint languages)
  {
    name: "commit with fingerprint pattern rejects a 40-char commit ID",
    target: "skillCommit",
    source: "toolFingerprint",
    value: "a".repeat(40),
    originalValid: true,
    mutatedValid: false,
  },
  {
    name: "commit with fingerprint pattern accepts a sha256 fingerprint",
    target: "skillCommit",
    source: "toolFingerprint",
    value: `sha256:${"b".repeat(64)}`,
    originalValid: false,
    mutatedValid: true,
  },
  {
    name: "fingerprint with commit pattern rejects a sha256 fingerprint",
    target: "toolFingerprint",
    source: "skillCommit",
    value: `sha256:${"b".repeat(64)}`,
    originalValid: true,
    mutatedValid: false,
  },
  {
    name: "fingerprint with commit pattern accepts a 40-char commit ID",
    target: "toolFingerprint",
    source: "skillCommit",
    value: "a".repeat(40),
    originalValid: false,
    mutatedValid: true,
  },

  // skill.found_on[] <-> tool.name (found_on language is a strict subset of tool.name)
  {
    name: "found_on with tool.name pattern accepts uppercase and underscore",
    target: "skillFoundOn",
    source: "toolName",
    value: "Check_Page",
    originalValid: false,
    mutatedValid: true,
  },
  {
    name: "tool.name with found_on pattern rejects uppercase and underscore",
    target: "toolName",
    source: "skillFoundOn",
    value: "Check_Page",
    originalValid: true,
    mutatedValid: false,
  },

  // skill.name <-> tool.name (leading punctuation and independent maxLength)
  {
    name: "skill.name with tool.name pattern accepts leading underscore within maxLength",
    target: "skillName",
    source: "toolName",
    value: "_check",
    originalValid: false,
    mutatedValid: true,
  },
  {
    name: "tool.name with skill.name pattern rejects leading underscore",
    target: "toolName",
    source: "skillName",
    value: "_check",
    originalValid: true,
    mutatedValid: false,
  },

  // skill.repo <-> skill.path (skill.repo language is a strict subset of skill.path)
  {
    name: "skill.repo with skill.path pattern accepts a relative skill path",
    target: "skillRepo",
    source: "skillPath",
    value: "skills/site-check",
    originalValid: false,
    mutatedValid: true,
  },
  {
    name: "skill.path with skill.repo pattern rejects a relative skill path",
    target: "skillPath",
    source: "skillRepo",
    value: "skills/site-check",
    originalValid: true,
    mutatedValid: false,
  },

  // toolServer.url <-> skill.repo (disjoint languages; url keeps independent format: "uri")
  {
    name: "url with skill.repo pattern rejects a valid HTTPS URL",
    target: "url",
    source: "skillRepo",
    value: "https://mcp.example.org/tools",
    originalValid: true,
    mutatedValid: false,
  },
  {
    name: "skill.repo with url pattern rejects a valid GitHub repo path",
    target: "skillRepo",
    source: "url",
    value: "github.com/example-org/skills",
    originalValid: true,
    mutatedValid: false,
  },
  {
    name: "skill.repo with url pattern accepts an HTTPS URL",
    target: "skillRepo",
    source: "url",
    value: "https://mcp.example.org/tools",
    originalValid: false,
    mutatedValid: true,
  },
];

for (const entry of substitutionCases) {
  test(entry.name, () => {
    verifySubstitution(entry);
  });
}

test("replacing url pattern with skill.repo still enforces independent uri format", () => {
  verifySubstitution({
    target: "url",
    source: "skillRepo",
    value: "github.com/example-org/skills",
    originalValid: false,
    mutatedValid: false,
    originalKeyword: "pattern",
    mutatedKeyword: "format",
  });
});

test("replacing skill.name pattern with tool.name still enforces independent maxLength 64", () => {
  const overLength = "a".repeat(65);
  assert.equal(
    new RegExp(FIELDS.skillName.readPattern(schema)).test(overLength),
    true,
    "skill.name pattern alone allows 65 characters; maxLength rejects it",
  );
  assert.equal(
    new RegExp(FIELDS.toolName.readPattern(schema)).test(overLength),
    true,
    "tool.name pattern allows 65 characters",
  );

  const mutated = replacePattern("skillName", "toolName");
  const belt = makeBelt();
  FIELDS.skillName.setValue(belt, overLength);

  for (const mode of modes) {
    assert.equal(original[mode](belt), false, `${mode}: original maxLength`);
    assertIsolatedError(
      original[mode].errors,
      FIELDS.skillName.instancePath,
      "maxLength",
      `${mode}: original over-length skill.name`,
    );
    assert.equal(mutated[mode](belt), false, `${mode}: mutated maxLength`);
    assertIsolatedError(
      mutated[mode].errors,
      FIELDS.skillName.instancePath,
      "maxLength",
      `${mode}: mutated over-length skill.name`,
    );
  }
});

test("replacing skill.name pattern leaves belt.name and toolServer.server unchanged", () => {
  const mutated = replacePattern("skillName", "skillRepo");
  const belt = makeBelt();
  belt.items[0].name = "github.com/example-org/skills";

  for (const mode of modes) {
    assert.equal(mutated[mode](belt), true, `${mode}: skill.name uses copy`);
    const badBeltName = makeBelt();
    badBeltName.items[0].name = "github.com/example-org/skills";
    badBeltName.name = "github.com/example-org/skills";
    assert.equal(
      mutated[mode](badBeltName),
      false,
      `${mode}: belt.name keeps original pattern`,
    );
    assertIsolatedError(
      mutated[mode].errors,
      "/name",
      "pattern",
      `${mode}: belt.name`,
    );
    const badServer = makeBelt();
    badServer.items[0].name = "github.com/example-org/skills";
    badServer.items[1].server = "github.com/example-org/skills";
    assert.equal(
      mutated[mode](badServer),
      false,
      `${mode}: toolServer.server keeps original pattern`,
    );
    assertIsolatedError(
      mutated[mode].errors,
      "/items/1/server",
      "pattern",
      `${mode}: toolServer.server`,
    );
  }
});
