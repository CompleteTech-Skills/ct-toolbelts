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
const docs = await readFile(
  new URL("../docs/belt-format.md", import.meta.url),
  "utf8",
);
const extractExample = (text) =>
  [...text.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)]
    .map((match) => JSON.parse(match[1]))
    .find((value) => value.format_version === 1);
const example = extractExample(docs);
assert.ok(example, "reference page contains a complete JSON belt example");

const ajv = new Ajv2020({ strict: true });
addFormats(ajv);
const validateLocalSchema = ajv.compile(schema);
const validatePortableSchema = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});
const validationExample = docs.match(
  /```js belt-validation\r?\n([\s\S]*?)\r?\n```/,
)?.[1];
assert.ok(
  validationExample,
  "reference page contains the mandatory validation step",
);
const { validateBelt } = await import(
  `data:text/javascript,${encodeURIComponent(validationExample)}`
);
const validateLocal = (belt) => validateBelt(belt, validateLocalSchema);
const validatePortable = (belt) => validateBelt(belt, validatePortableSchema);

test("strict validation rejects unknown keywords on the skill path", () => {
  const invalid = structuredClone(schema);
  delete invalid.$id; // Do not register the same schema ID twice.
  const path = invalid.$defs.skill.properties.path;
  path.patttern = path.pattern;
  delete path.pattern;
  assert.throws(() => ajv.compile(invalid), /unknown keyword: "patttern"/);
});

const root = (belt) => belt;
const skill = (belt) => belt.items[0];
const server = (belt) => belt.items[1];
const remoteServer = (belt) => belt.items[2];
const tool = (belt) => server(belt).tools[0];

function checkBoth(belt, expected, message = "belt") {
  assert.equal(validateLocal(belt), expected, `local: ${message}`);
  assert.equal(validatePortable(belt), expected, `portable: ${message}`);
}

function checkField(select, key, valid, invalid) {
  for (const [values, expected] of [
    [valid, true],
    [invalid, false],
  ]) {
    for (const value of values) {
      const belt = structuredClone(example);
      select(belt)[key] = value;
      checkBoth(
        belt,
        expected,
        `${select.name}.${key}: ${JSON.stringify(value)}`,
      );
    }
  }
}

test("schema is valid JSON and the documented mixed example conforms", () => {
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  checkBoth(example, true);
});

test("requires full skill commits and rejects floating package versions", () => {
  const shortCommit = structuredClone(example);
  shortCommit.items[0].commit = "0123456789abcdef";
  checkBoth(shortCommit, false);

  const floating = structuredClone(example);
  floating.items[1].package = "npm:@example-org/site-tools@latest";
  checkBoth(floating, false);
});

test("rejects conflicting origins and unknown mode switches", () => {
  const conflict = structuredClone(example);
  conflict.items[1].url = "https://mcp.example.org/site-tools";
  checkBoth(conflict, false);

  const switchField = { ...structuredClone(example), decision_model: true };
  checkBoth(switchField, false);
  const codeMode = { ...structuredClone(example), code_mode: true };
  checkBoth(codeMode, false);
});

test("enforces inclusive name, description and item count limits", () => {
  const maxName = structuredClone(example);
  maxName.name = "a".repeat(64);
  checkBoth(maxName, true);
  maxName.name += "a";
  checkBoth(maxName, false);

  const maxDescription = structuredClone(example);
  maxDescription.description = "d".repeat(500);
  checkBoth(maxDescription, true);
  maxDescription.description += "d";
  checkBoth(maxDescription, false);

  const maxItems = structuredClone(example);
  maxItems.items = Array.from({ length: 50 }, (_, index) => ({
    kind: "skill",
    name: `s${index}`,
    repo: "github.com/org/repo",
    path: `skills/s${index}`,
    commit: "0123456789abcdef0123456789abcdef01234567",
  }));
  checkBoth(maxItems, true);
  maxItems.items.push({
    ...maxItems.items[0],
    name: "s50",
    path: "skills/s50",
  });
  checkBoth(maxItems, false);
});

test("permits an origin-less server as saved local data", () => {
  const local = structuredClone(example);
  delete local.items[1].package;
  assert.equal(validateLocal(local), true);
});

test("extracts the reference example with LF and CRLF line endings", () => {
  assert.deepEqual(extractExample(docs.replace(/\r?\n/g, "\r\n")), example);
  assert.deepEqual(extractExample(docs.replace(/\r?\n/g, "\n")), example);
});

test("accepts exact repo limits and refuses malformed GitHub repositories", () => {
  const accepted = [
    "github.com/a/x",
    "github.com/a-b/x.y",
    "github.com/a/.github",
    "github.com/a/x..y",
    `github.com/${"a".repeat(39)}/x`,
    `github.com/a/${"x".repeat(187)}`,
  ];
  const refused = [
    ["github.com/a/.", "pattern"],
    ["github.com/a/..", "pattern"],
    ["github.com/./x", "pattern"],
    ["github.com/../x", "pattern"],
    ["github.com/-/x", "pattern"],
    ["github.com/-a/x", "pattern"],
    ["github.com/a-/x", "pattern"],
    ["github.com/a/x/", "pattern"],
    ["github.com/a//x", "pattern"],
    ["github.com/a/x/y", "pattern"],
    ["https://github.com/a/x", "pattern"],
    ["github.com/a", "pattern"],
    ["github.com/a/x\n", "pattern"],
    [`github.com/${"a".repeat(40)}/x`, "pattern"],
    [`github.com/a/${"x".repeat(188)}`, "maxLength"],
    ["../..", "pattern"],
    ["./..", "pattern"],
    ["../x", "pattern"],
    ["a/.", "pattern"],
    ["-/x", "pattern"],
    ["github.com/skills", "pattern"],
  ];

  for (const [value, expectedKeyword] of refused) {
    for (const [mode, validate] of [
      ["local", validateLocalSchema],
      ["portable", validatePortableSchema],
    ]) {
      const belt = structuredClone(example);
      skill(belt).repo = value;
      assert.equal(validate(belt), false, `${mode}: ${JSON.stringify(value)}`);
      const repoErrors = validate.errors.filter(
        (error) => error.instancePath === "/items/0/repo",
      );
      assert.ok(repoErrors.length > 0, `${mode}: repo error for ${value}`);
      assert.ok(
        repoErrors.some((error) => error.keyword === expectedKeyword),
        `${mode}: expected ${expectedKeyword} error for ${value}, got ${JSON.stringify(repoErrors)}`,
      );
      assert.ok(
        validate.errors.every(
          (error) =>
            error.instancePath === "/items/0/repo" ||
            (error.keyword === "oneOf" && error.instancePath === "/items/0") ||
            (error.keyword === "required" &&
              error.instancePath === "/items/0" &&
              error.params.missingProperty === "server") ||
            (error.keyword === "allOf" && error.instancePath === ""),
        ),
        `${mode}: only repo validation failed for ${value}: ${JSON.stringify(validate.errors)}`,
      );
    }
  }

  for (const value of accepted) {
    const belt = structuredClone(example);
    skill(belt).repo = value;
    checkBoth(belt, true, `repo: ${value}`);
  }
});

test("repo tests catch removal of the dot-segment guard", () => {
  const withoutDotSegmentGuard = structuredClone(schema);
  delete withoutDotSegmentGuard.$id; // Do not register the same schema ID twice.
  const repoPattern =
    withoutDotSegmentGuard.$defs.skill.properties.repo.pattern;
  const dotSegmentGuard = "(?!\\.{1,2}(?![\\s\\S]))";
  assert.ok(repoPattern.includes(dotSegmentGuard));
  withoutDotSegmentGuard.$defs.skill.properties.repo.pattern =
    repoPattern.replace(dotSegmentGuard, "");

  const validateWithoutGuard = ajv.compile(withoutDotSegmentGuard);
  const belt = structuredClone(example);
  skill(belt).repo = "github.com/a/..";
  assert.equal(validateWithoutGuard(belt), true);
});

test("requires canonical skill folder paths in local and portable belts", () => {
  const valid = [
    ".",
    "site-review",
    "skills/site-review",
    "skills/.hidden/v1.2_alpha",
    "skills/...",
    "a".repeat(240),
  ];
  const invalid = [
    "",
    "/skills/site-review",
    "skills/site-review/",
    "skills//site-review",
    "./skills/site-review",
    "skills/./site-review",
    "skills/site-review/.",
    "..",
    "../skills/site-review",
    "skills/../site-review",
    "skills/site-review/..",
    "skills\\site-review",
    "skills/site\0review",
    "skills/site-review\n",
    "a".repeat(241),
  ];
  checkField(skill, "path", valid, invalid);
});

test("only MCP tool names allow initial punctuation and up to 128 characters", () => {
  checkField(
    tool,
    "name",
    [".", "_private", "-v2", "A.b_9-", "x".repeat(65), "x".repeat(128)],
    ["", "x".repeat(129), "a b", "a/b", "é", "name\n"],
  );
  for (const [select, key] of [
    [root, "name"],
    [skill, "name"],
    [server, "server"],
  ]) {
    checkField(
      select,
      key,
      ["1", "A.b_9-", "x".repeat(64)],
      ["", "_private", ".name", "-v2", "a b", "x".repeat(65)],
    );
  }
});

test("requires full lowercase hex commit IDs and sha256 fingerprints", () => {
  const sha1 = "a9".repeat(20);
  const sha256 = "b0".repeat(32);
  checkField(
    skill,
    "commit",
    [sha1, sha256],
    [
      "main",
      sha1.toUpperCase(),
      sha256.toUpperCase(),
      "A" + sha1.slice(1),
      sha1.slice(1),
      sha1 + "0",
      sha256.slice(1),
      sha256 + "0",
      "g".repeat(40),
      sha1 + "\n",
    ],
  );
  checkField(
    tool,
    "fingerprint",
    [`sha256:${sha256}`],
    [
      sha256,
      `SHA256:${sha256}`,
      `sha256:${"A".repeat(64)}`,
      `sha256:B${sha256.slice(1)}`,
      `sha256:${sha256.slice(1)}`,
      `sha256:${sha256}0`,
      `sha256:${"g".repeat(64)}`,
      `sha256:${sha256}\n`,
    ],
  );
});

test("found_on accepts new source IDs but retains syntax, count and uniqueness limits", () => {
  const known = [
    "skills.sh",
    "skillsmp",
    "skillsdirectory",
    "lobehub",
    "agentskill.sh",
  ];
  checkField(
    skill,
    "found_on",
    [[], known, ["new-site.example", "7", "a".repeat(64)]],
    [
      [...known, "new-site.example"],
      ["new-site.example", "new-site.example"],
      [""],
      ["a".repeat(65)],
      [".site"],
      ["-site"],
      ["A"],
      ["a_b"],
      ["a b"],
      ["https://example.org"],
      ["site\n"],
      [1],
    ],
  );
});

test("rejects identical skills, servers and tools regardless of property order", () => {
  const belt = structuredClone(example);
  remoteServer(belt).tools.push(structuredClone(tool(belt)));
  checkBoth(belt, true, "a different server can list the same tool");
  for (const [list, entry] of [
    [belt.items, skill(belt)],
    [belt.items, server(belt)],
    [server(belt).tools, tool(belt)],
  ]) {
    list.push(structuredClone(entry));
    checkBoth(belt, false);
    list.pop();
    list.push(Object.fromEntries(Object.entries(entry).reverse()));
    checkBoth(belt, false);
    list.pop();
  }
});

test("checks metadata, version, origin and array boundaries", () => {
  checkField(root, "format_version", [1], [0, 2, "1"]);
  checkField(
    root,
    "version",
    ["0.1.0-rc.1+build", "1.2.3+" + "a".repeat(58)],
    ["1.2", "1.2.3+" + "a".repeat(59)],
  );
  for (const [key, max] of [
    ["license", 128],
    ["category", 64],
    ["description", 500],
  ]) {
    checkField(root, key, ["x", "x".repeat(max)], ["", "x".repeat(max + 1)]);
  }
  const tasks = Array.from({ length: 20 }, (_, i) => `task${i}`);
  checkField(
    root,
    "tasks",
    [[], tasks, ["a".repeat(120)]],
    [[""], ["a".repeat(121)], ["a", "a"], [...tasks, "extra"]],
  );
  checkField(
    root,
    "category",
    ["\u{10400}".repeat(64)],
    ["\u{10400}".repeat(65)],
  );
  const tools = Array.from({ length: 50 }, (_, i) => ({
    ...tool(example),
    name: `t${i}`,
  }));
  checkField(server, "tools", [tools], [[], [...tools, tool(example)]]);
  checkField(root, "items", [[skill(example)], [server(example)]], [[]]);
  const pkg = "npm:" + "a".repeat(246) + "@1.2.3";
  checkField(server, "package", [pkg], [pkg.replace("npm:", "npm:b")]);
  const url = "https://example.org/".padEnd(2048, "x");
  checkField(remoteServer, "url", [url], [url + "x"]);
});

test("rejects missing required and unknown fields at every level", () => {
  for (const [select, keys] of [
    [root, ["format_version", "name", "version", "items"]],
    [skill, ["kind", "name", "repo", "path", "commit"]],
    [server, ["kind", "server", "tools"]],
    [tool, ["name", "fingerprint"]],
  ]) {
    for (const key of keys) {
      const belt = structuredClone(example);
      delete select(belt)[key];
      checkBoth(belt, false, `missing ${select.name}.${key}`);
    }
    checkField(select, "unknown", [], [true]);
  }
  checkField(skill, "kind", ["skill"], ["tool", "other"]);
  checkField(server, "kind", ["tool"], ["skill", "other"]);
});

test("checks npm and OCI origins and strict SemVer", () => {
  const valid = [
    "oci:example-org/site-tools@1.4.2",
    "oci:ghcr.io/example-org/site-tools@1.4.2",
    "oci:localhost:5000/org/site-tools@1.4.2-rc.1",
    "oci:org/tools@1.2.3-" + "a".repeat(122),
    "npm:site-tools@1.2.3--",
    "npm:@example-org/site-tools@1.2.3-alpha.1+build",
  ];
  const invalid = [
    "oci:localhost:5000/org/site-tools@1.4.2-rc.1+build.3",
    "oci:org/tools@1.2.3-" + "a".repeat(123),
    "oci:@example-org/site-tools@1.4.2",
    "npm:site-tools@01.02.03",
    "npm:site-tools@1.2.3-..",
    "npm:site-tools@1.2.3-01",
    "oci:org//tools@1.2.3",
    "oci:org/tools@latest",
    "npm:site-tools@1.2.3+..",
  ];
  checkField(server, "package", valid, invalid);
  // OCI distribution tags use [\w][\w.-]{0,127}; map the final @ to :.
  const tagGrammar = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
  for (const origin of valid.filter((value) => value.startsWith("oci:"))) {
    const at = origin.lastIndexOf("@");
    const reference = `${origin.slice(4, at)}:${origin.slice(at + 1)}`;
    assert.match(reference.slice(reference.lastIndexOf(":") + 1), tagGrammar);
  }
  assert.doesNotMatch("1.4.2-rc.1+build.3", tagGrammar);
  checkField(
    root,
    "version",
    ["1.2.3"],
    ["01.2.3", "1.2.3-..", "1.2.3-01", "1.2.3+.."],
  );
});

test("distinguishes portable belts from saved local belts", () => {
  assert.equal(validatePortable(example), true);
  const local = structuredClone(example);
  delete local.items[1].package;
  assert.equal(validateLocal(local), true);
  assert.equal(validatePortable(local), false);
  local.items[1].url = "https://mcp.example.org/tools";
  assert.equal(validatePortable(local), true);
  local.items[1].package = "npm:tools@1.2.3";
  assert.equal(validatePortable(local), false);
});

test("the actual README mixed belt validates after replacing placeholders", async () => {
  const readme = await readFile(
    new URL("../README.md", import.meta.url),
    "utf8",
  );
  const section = readme.split("### A Belt File")[1]?.split(/\r?\n### /)[0];
  assert.ok(section, "README contains the belt file section");
  const template = section.match(/```yaml\r?\n([\s\S]*?)\r?\n```/)?.[1];
  assert.ok(template, "README contains a YAML belt example");

  const commit = "a".repeat(40);
  const hashes = ["b".repeat(64), "c".repeat(64)];
  const belt = parseYaml(
    template
      .replace("<full commit id>", commit)
      .replace("<hash of the tool's definition>", hashes[0])
      .replace("<hash of the tool's definition>", hashes[1]),
  );
  assert.equal(skill(belt).commit, commit);
  assert.deepEqual(
    server(belt).tools.map((tool) => tool.fingerprint),
    hashes.map((hash) => `sha256:${hash}`),
  );
  checkBoth(belt, true);
});

test("validates HTTPS server URLs in local and portable belts", () => {
  const valid = [
    "https://mcp.example.org/tools?x=one%20two#section",
    "https://localhost:8080/",
    "https://[::1]:443/tools",
    "https://192.168.1.1/",
    "https://127.1/",
    "https://example.123abc/",
  ];
  const invalid = [
    "http://mcp.example.org",
    "https:///",
    "https://user:secret@mcp.example.org/tools",
    "https://user%40example.org@mcp.example.org/",
    "https://mcp.example.org/a b",
    "https://mcp.example.org/<bad>",
    "https://mcp.example.org/%zz",
    "https://mcp.example.org/\n",
    "https://-bad.example.org/",
    "https://mcp.example.org:abc/",
    "https://mcp.example.org:65536/",
    "https://[:::]/",
    "https://999.999.999.999/",
    "https://256.1.1.1/",
    "https://1.2.3.256/",
    "https://example.123/",
    "https://0x100000000/",
  ];
  checkField(remoteServer, "url", valid, invalid);
});

test("rejects invalid npm scope and package names in both validation modes", () => {
  const valid = ["npm:2tools@1.4.2", "npm:@scope_1/valid.name@1.4.2"];
  const invalid = [
    "npm:@../..@1.4.2",
    "npm:..@1.4.2",
    "npm:.@1.4.2",
    "npm:_private@1.4.2",
    "npm:@_scope/name@1.4.2",
    "npm:@.scope/name@1.4.2",
    "npm:@scope/_name@1.4.2",
  ];
  checkField(server, "package", valid, invalid);
});
