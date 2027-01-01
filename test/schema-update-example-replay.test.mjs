import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);
const updateDoc = await readFile(
  new URL("../docs/belt-update-example.md", import.meta.url),
  "utf8",
);
const formatDoc = await readFile(
  new URL("../docs/belt-format.md", import.meta.url),
  "utf8",
);

const ajv = new Ajv2020({ strict: true });
addFormats(ajv);
const validateLocalSchema = ajv.compile(schema);
const validatePortableSchema = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const validationExample = formatDoc.match(
  /```js belt-validation\r?\n([\s\S]*?)\r?\n```/,
)?.[1];
assert.ok(
  validationExample,
  "docs/belt-format.md contains the mandatory validation step",
);
const { validateBelt } = await import(
  `data:text/javascript,${encodeURIComponent(validationExample)}`
);

function extractYamlBlocks(markdown) {
  return [...markdown.matchAll(/```yaml\r?\n([\s\S]*?)\r?\n```/g)].map(
    (match) => match[1],
  );
}

function extractSectionYaml(markdown, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const section = markdown.match(
    new RegExp(`## ${escaped}\\r?\\n([\\s\\S]*?)(?=\\r?\\n## |$)`),
  )?.[1];
  assert.ok(section, `found section ## ${heading}`);
  const blocks = extractYamlBlocks(section);
  assert.equal(blocks.length, 1, `section ## ${heading} has one YAML block`);
  return blocks[0];
}

const rawBlocks = extractYamlBlocks(updateDoc);
assert.equal(
  rawBlocks.length,
  2,
  "docs/belt-update-example.md contains exactly two YAML blocks",
);
const oldYaml = extractSectionYaml(updateDoc, "Old file");
const proposedYaml = extractSectionYaml(updateDoc, "Proposed file");
const oldBelt = parseYaml(oldYaml);
const proposedBelt = parseYaml(proposedYaml);

function assertBranchFailure(
  validator,
  belt,
  { instancePath, keyword, wrapperPaths = [], siblingMissing = [], label },
) {
  assert.equal(validator(belt), false, label);
  const errors = validator.errors ?? [];
  assert.ok(
    errors.some(
      (error) =>
        error.instancePath === instancePath && error.keyword === keyword,
    ),
    `${label}: expected ${keyword} at ${instancePath}, got ${JSON.stringify(errors)}`,
  );
  const allowedWrappers = new Set(wrapperPaths);
  const allowedMissing = new Set(siblingMissing);
  assert.ok(
    errors.every(
      (error) =>
        error.instancePath === instancePath ||
        (error.keyword === "allOf" && error.instancePath === "") ||
        (error.keyword === "oneOf" &&
          allowedWrappers.has(error.instancePath)) ||
        (error.keyword === "anyOf" &&
          allowedWrappers.has(error.instancePath)) ||
        (error.keyword === "required" &&
          allowedWrappers.has(error.instancePath) &&
          allowedMissing.has(error.params?.missingProperty)),
    ),
    `${label}: unexpected errors outside ${instancePath}: ${JSON.stringify(errors)}`,
  );
}

test("extracts both documented YAML revisions cleanly with LF and CRLF", () => {
  const crlf = updateDoc.replace(/\r?\n/g, "\r\n");
  const lf = updateDoc.replace(/\r?\n/g, "\n");
  assert.deepEqual(parseYaml(extractSectionYaml(crlf, "Old file")), oldBelt);
  assert.deepEqual(
    parseYaml(extractSectionYaml(crlf, "Proposed file")),
    proposedBelt,
  );
  assert.deepEqual(parseYaml(extractSectionYaml(lf, "Old file")), oldBelt);
  assert.deepEqual(
    parseYaml(extractSectionYaml(lf, "Proposed file")),
    proposedBelt,
  );
});

test("both documented revisions pass strict schemas, URL check, and reader", () => {
  for (const [label, yamlText, belt] of [
    ["old", oldYaml, oldBelt],
    ["proposed", proposedYaml, proposedBelt],
  ]) {
    assert.equal(validateLocalSchema(belt), true, `${label} local schema`);
    assert.equal(
      validatePortableSchema(belt),
      true,
      `${label} portable schema`,
    );
    assert.equal(
      validateBelt(belt, validateLocalSchema),
      true,
      `${label} local validateBelt`,
    );
    assert.equal(
      validateBelt(belt, validatePortableSchema),
      true,
      `${label} portable validateBelt`,
    );

    const localRead = readBelt(yamlText, "local");
    assert.equal(localRead.ok, true, `${label} local readBelt`);
    assert.deepEqual(localRead.belt, belt);

    const portableRead = readBelt(yamlText, "portable");
    assert.equal(portableRead.ok, true, `${label} portable readBelt`);
    assert.deepEqual(portableRead.belt, belt);
  }
});

test("documented update changes only belt version and tool fingerprint while preserving pins", () => {
  assert.equal(oldBelt.format_version, 1);
  assert.equal(proposedBelt.format_version, 1);
  assert.equal(oldBelt.name, "sample-belt");
  assert.equal(proposedBelt.name, "sample-belt");
  assert.equal(oldBelt.license, "CC-BY-4.0");
  assert.equal(proposedBelt.license, "CC-BY-4.0");
  assert.equal(oldBelt.version, "1.2.0");
  assert.equal(proposedBelt.version, "1.3.0");

  assert.equal(oldBelt.items.length, 2);
  assert.equal(proposedBelt.items.length, 2);

  // Skill item and every pin survive unchanged.
  assert.deepEqual(proposedBelt.items[0], oldBelt.items[0]);
  assert.deepEqual(proposedBelt.items[0], {
    kind: "skill",
    name: "site-check",
    repo: "github.com/example-org/sample-skills",
    path: "skills/site-check",
    commit: "0123456789abcdef0123456789abcdef01234567",
  });

  // Tool server identity, package version pin, and tool name survive unchanged.
  assert.equal(proposedBelt.items[1].kind, "tool");
  assert.equal(proposedBelt.items[1].server, "site-tools");
  assert.equal(
    proposedBelt.items[1].package,
    "npm:@example-org/site-tools@1.2.3",
  );
  assert.equal(proposedBelt.items[1].package, oldBelt.items[1].package);
  assert.equal(proposedBelt.items[1].tools.length, 1);
  assert.equal(proposedBelt.items[1].tools[0].name, "check_links");
  assert.equal(
    oldBelt.items[1].tools[0].fingerprint,
    `sha256:${"a".repeat(64)}`,
  );
  assert.equal(
    proposedBelt.items[1].tools[0].fingerprint,
    `sha256:${"b".repeat(64)}`,
  );

  // Restoring only belt version and tool fingerprint yields the exact old revision.
  const reverted = structuredClone(proposedBelt);
  reverted.version = oldBelt.version;
  reverted.items[1].tools[0].fingerprint =
    oldBelt.items[1].tools[0].fingerprint;
  assert.deepEqual(reverted, oldBelt);
});

test("isolated invalid belt version substitutions fail at /version", () => {
  const cases = [
    ["1.3", "pattern"],
    ["01.3.0", "pattern"],
    [`1.3.0+${"a".repeat(59)}`, "maxLength"],
  ];

  for (const [badVersion, keyword] of cases) {
    const mutated = structuredClone(proposedBelt);
    mutated.version = badVersion;
    for (const [mode, validator] of [
      ["local", validateLocalSchema],
      ["portable", validatePortableSchema],
    ]) {
      assertBranchFailure(validator, mutated, {
        instancePath: "/version",
        keyword,
        label: `${mode} version=${badVersion}`,
      });
      const read = readBelt(stringifyYaml(mutated), mode);
      assert.equal(read.ok, false, `${mode} readBelt version=${badVersion}`);
      assert.ok(
        read.problems.some((problem) => problem.field === "version"),
        `${mode} readBelt reports version problem for ${badVersion}`,
      );
    }
  }
});

test("isolated invalid package version substitutions fail at /items/1/package", () => {
  const cases = [
    ["npm:@example-org/site-tools@latest", "pattern"],
    ["npm:@example-org/site-tools@^1.2.3", "pattern"],
    ["npm:@example-org/site-tools@01.2.3", "pattern"],
  ];

  for (const [badPackage, keyword] of cases) {
    const mutated = structuredClone(proposedBelt);
    mutated.items[1].package = badPackage;
    for (const [mode, validator] of [
      ["local", validateLocalSchema],
      ["portable", validatePortableSchema],
    ]) {
      assertBranchFailure(validator, mutated, {
        instancePath: "/items/1/package",
        keyword,
        wrapperPaths: ["/items/1"],
        siblingMissing: ["name"],
        label: `${mode} package=${badPackage}`,
      });
      const read = readBelt(stringifyYaml(mutated), mode);
      assert.equal(read.ok, false, `${mode} readBelt package=${badPackage}`);
      assert.ok(
        read.problems.some((problem) => problem.field === "items[1].package"),
        `${mode} readBelt reports items[1].package problem for ${badPackage}`,
      );
    }
  }
});

test("isolated invalid tool fingerprint substitutions fail at /items/1/tools/0/fingerprint", () => {
  const cases = [
    ["b".repeat(64), "pattern"],
    [`sha256:${"b".repeat(63)}`, "pattern"],
    [`sha256:${"B".repeat(64)}`, "pattern"],
  ];

  for (const [badFingerprint, keyword] of cases) {
    const mutated = structuredClone(proposedBelt);
    mutated.items[1].tools[0].fingerprint = badFingerprint;
    for (const [mode, validator] of [
      ["local", validateLocalSchema],
      ["portable", validatePortableSchema],
    ]) {
      assertBranchFailure(validator, mutated, {
        instancePath: "/items/1/tools/0/fingerprint",
        keyword,
        wrapperPaths: ["/items/1"],
        siblingMissing: ["name"],
        label: `${mode} fingerprint=${badFingerprint}`,
      });
      const read = readBelt(stringifyYaml(mutated), mode);
      assert.equal(
        read.ok,
        false,
        `${mode} readBelt fingerprint=${badFingerprint}`,
      );
      assert.ok(
        read.problems.some(
          (problem) => problem.field === "items[1].tools[0].fingerprint",
        ),
        `${mode} readBelt reports items[1].tools[0].fingerprint problem`,
      );
    }
  }
});

test("isolated invalid unchanged skill pin substitutions fail on /items/0", () => {
  const cases = [
    ["commit", "0123456789abcdef", "pattern", "items[0].commit"],
    [
      "commit",
      "0123456789abcdef0123456789abcdef01234567".toUpperCase(),
      "pattern",
      "items[0].commit",
    ],
    ["repo", "github.com/example-org/..", "pattern", "items[0].repo"],
    ["path", "skills/../site-check", "pattern", "items[0].path"],
  ];

  for (const [key, badValue, keyword, readerField] of cases) {
    const mutated = structuredClone(proposedBelt);
    mutated.items[0][key] = badValue;
    for (const [mode, validator] of [
      ["local", validateLocalSchema],
      ["portable", validatePortableSchema],
    ]) {
      assertBranchFailure(validator, mutated, {
        instancePath: `/items/0/${key}`,
        keyword,
        wrapperPaths: ["/items/0"],
        siblingMissing: ["server"],
        label: `${mode} skill.${key}=${badValue}`,
      });
      const read = readBelt(stringifyYaml(mutated), mode);
      assert.equal(read.ok, false, `${mode} readBelt skill.${key}=${badValue}`);
      assert.ok(
        read.problems.some((problem) => problem.field === readerField),
        `${mode} readBelt reports ${readerField} problem for ${badValue}`,
      );
    }
  }
});

test("local-only server variation passes local mode and fails portable mode at /items/1", () => {
  const localOnly = structuredClone(proposedBelt);
  delete localOnly.items[1].package;

  assert.equal(validateLocalSchema(localOnly), true);
  assert.equal(validateBelt(localOnly, validateLocalSchema), true);
  const localRead = readBelt(stringifyYaml(localOnly), "local");
  assert.equal(localRead.ok, true);
  assert.deepEqual(localRead.belt, localOnly);

  assert.equal(validatePortableSchema(localOnly), false);
  assert.equal(validateBelt(localOnly, validatePortableSchema), false);
  const portableErrors = validatePortableSchema.errors ?? [];
  assert.ok(
    portableErrors.some(
      (error) => error.instancePath === "/items/1" && error.keyword === "anyOf",
    ),
    `expected anyOf at /items/1, got ${JSON.stringify(portableErrors)}`,
  );
  assert.ok(
    portableErrors.some(
      (error) =>
        error.instancePath === "/items/1" &&
        error.keyword === "required" &&
        error.params?.missingProperty === "package",
    ),
    `expected missing package required error at /items/1, got ${JSON.stringify(portableErrors)}`,
  );
  assert.ok(
    portableErrors.some(
      (error) =>
        error.instancePath === "/items/1" &&
        error.keyword === "required" &&
        error.params?.missingProperty === "url",
    ),
    `expected missing url required error at /items/1, got ${JSON.stringify(portableErrors)}`,
  );

  const portableRead = readBelt(stringifyYaml(localOnly), "portable");
  assert.equal(portableRead.ok, false);
  assert.ok(
    portableRead.problems.some(
      (problem) =>
        problem.field === "items[1]" &&
        problem.message === "Portable tool servers require an origin.",
    ),
    `expected portable origin error, got ${JSON.stringify(portableRead.problems)}`,
  );
});

test("conflicting origin variation fails both modes at /items/1", () => {
  const conflicting = structuredClone(proposedBelt);
  conflicting.items[1].url = "https://mcp.example.org/site-tools";

  for (const [mode, validator] of [
    ["local", validateLocalSchema],
    ["portable", validatePortableSchema],
  ]) {
    assertBranchFailure(validator, conflicting, {
      instancePath: "/items/1",
      keyword: "not",
      wrapperPaths: ["/items/1"],
      siblingMissing: ["name"],
      label: `${mode} conflicting origin`,
    });
    const read = readBelt(stringifyYaml(conflicting), mode);
    assert.equal(read.ok, false, `${mode} readBelt conflicting origin`);
    assert.ok(
      read.problems.some(
        (problem) =>
          problem.field === "items[1]" &&
          problem.message === "Conflicting origins.",
      ),
      `${mode} readBelt reports conflicting origins`,
    );
  }
});
