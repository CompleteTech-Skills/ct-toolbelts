import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";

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
  text.match(/```json\r?\n([\s\S]*?)\r?\n```/)?.[1];
const exampleText = extractExample(docs);
assert.ok(exampleText, "reference page contains a JSON example");
const example = JSON.parse(exampleText);

// Until #212 supplies the package manifest, keep the dependency-free checks
// and run the same cases with externally installed Ajv when requested.
const validators = new Map();
if (process.env.BELT_SCHEMA_STRICT === "1") {
  const require = createRequire(import.meta.url);
  const Ajv2020 = require("ajv/dist/2020");
  const ajv = new Ajv2020({ strict: true });
  require("ajv-formats")(ajv);
  validators.set(schema, ajv.compile(schema));
  validators.set(
    schema.$defs.portableBelt,
    ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
  );
  test("strict validation rejects unknown keywords on the skill path", () => {
    const invalid = structuredClone(schema);
    delete invalid.$id; // Do not register the same schema ID twice.
    const path = invalid.$defs.skill.properties.path;
    path.patttern = path.pattern;
    delete path.pattern;
    assert.throws(() => ajv.compile(invalid), /unknown keyword: "patttern"/);
  });
}

function matches(value, rule) {
  const result = smokeCheck(value, rule);
  if (validators.size) {
    const validate = validators.get(rule);
    assert.equal(validate(value), result, JSON.stringify(validate.errors));
  }
  return result;
}

function smokeCheck(value, rule, root = schema) {
  if (rule.$ref) {
    const target =
      rule.$ref === "#"
        ? root
        : rule.$ref
            .slice(2)
            .split("/")
            .reduce((v, key) => v[key], root);
    return smokeCheck(value, target, root);
  }
  if (
    rule.required &&
    (value === null ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      rule.required.some((key) => !Object.hasOwn(value, key)))
  )
    return false;
  if (rule.type === "object") {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return false;
    if (
      rule.additionalProperties === false &&
      Object.keys(value).some(
        (key) => !Object.hasOwn(rule.properties ?? {}, key),
      )
    )
      return false;
    if (
      Object.entries(value).some(
        ([key, child]) =>
          rule.properties?.[key] &&
          !smokeCheck(child, rule.properties[key], root),
      )
    )
      return false;
  }
  if (rule.type === "array") {
    if (!Array.isArray(value)) return false;
    if (rule.minItems !== undefined && value.length < rule.minItems)
      return false;
    if (rule.maxItems !== undefined && value.length > rule.maxItems)
      return false;
    if (
      rule.uniqueItems &&
      value.some((entry, i) =>
        value.slice(0, i).some((other) => isDeepStrictEqual(entry, other)),
      )
    )
      return false;
    if (
      rule.items &&
      !value.every((entry) => smokeCheck(entry, rule.items, root))
    )
      return false;
  }
  if (rule.type === "string") {
    if (typeof value !== "string") return false;
    const length = Array.from(value).length;
    if (rule.minLength !== undefined && length < rule.minLength) return false;
    if (rule.maxLength !== undefined && length > rule.maxLength) return false;
    if (rule.pattern && !new RegExp(rule.pattern).test(value)) return false;
  }
  if (rule.type === "integer" && !Number.isInteger(value)) return false;
  if (rule.const !== undefined && value !== rule.const) return false;
  if (rule.enum && !rule.enum.includes(value)) return false;
  if (
    rule.allOf &&
    !rule.allOf.every((candidate) => smokeCheck(value, candidate, root))
  )
    return false;
  if (
    rule.oneOf &&
    rule.oneOf.filter((candidate) => smokeCheck(value, candidate, root))
      .length !== 1
  )
    return false;
  if (
    rule.anyOf &&
    !rule.anyOf.some((candidate) => smokeCheck(value, candidate, root))
  )
    return false;
  if (rule.not && smokeCheck(value, rule.not, root)) return false;
  return true;
}

const root = (belt) => belt;
const skill = (belt) => belt.items[0];
const server = (belt) => belt.items[1];
const remoteServer = (belt) => belt.items[2];
const tool = (belt) => server(belt).tools[0];

function checkBoth(belt, expected, message) {
  for (const rule of [schema, schema.$defs.portableBelt]) {
    assert.equal(matches(belt, rule), expected, message);
  }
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
  assert.equal(matches(shortCommit, schema), false);

  const floating = structuredClone(example);
  floating.items[1].package = "npm:@example-org/site-tools@latest";
  assert.equal(matches(floating, schema), false);
});

test("rejects conflicting origins and unknown mode switches", () => {
  const conflict = structuredClone(example);
  conflict.items[1].url = "https://mcp.example.org/site-tools";
  assert.equal(matches(conflict, schema), false);

  const switchField = { ...structuredClone(example), decision_model: true };
  assert.equal(matches(switchField, schema), false);
  const codeMode = { ...structuredClone(example), code_mode: true };
  assert.equal(matches(codeMode, schema), false);
});

test("enforces inclusive name, description and item count limits", () => {
  const maxName = structuredClone(example);
  maxName.name = "a".repeat(64);
  assert.equal(matches(maxName, schema), true);
  maxName.name += "a";
  assert.equal(matches(maxName, schema), false);

  const maxDescription = structuredClone(example);
  maxDescription.description = "d".repeat(500);
  assert.equal(matches(maxDescription, schema), true);
  maxDescription.description += "d";
  assert.equal(matches(maxDescription, schema), false);

  const maxItems = structuredClone(example);
  maxItems.items = Array.from({ length: 50 }, (_, index) => ({
    kind: "skill",
    name: `s${index}`,
    repo: "org/repo",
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
  assert.equal(matches(local, schema), true);
});

test("extracts the reference example with LF and CRLF line endings", () => {
  assert.deepEqual(
    JSON.parse(extractExample(docs.replace(/\r?\n/g, "\r\n"))),
    example,
  );
  assert.deepEqual(
    JSON.parse(extractExample(docs.replace(/\r?\n/g, "\n"))),
    example,
  );
});

test("accepts qualified repositories and rejects dot segments", () => {
  checkField(
    skill,
    "repo",
    [
      "github.com/example-org/skills",
      "example-org/skills",
      "a/" + "b".repeat(198),
    ],
    [
      "../..",
      "example-org/..",
      "./org/repo",
      "host/./repo",
      "host/org/..",
      "a/" + "b".repeat(199),
      "a",
      "a//b",
      "a/b/c/d",
    ],
  );
});

test("requires canonical skill folder paths in local and portable belts", () => {
  const valid = [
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
    ".",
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
    "oci:localhost:5000/org/site-tools@1.4.2-rc.1+build.3",
    "npm:site-tools@1.2.3--",
    "npm:@example-org/site-tools@1.2.3-alpha.1+build",
  ];
  const invalid = [
    "oci:@example-org/site-tools@1.4.2",
    "npm:site-tools@01.02.03",
    "npm:site-tools@1.2.3-..",
    "npm:site-tools@1.2.3-01",
    "oci:org//tools@1.2.3",
    "oci:org/tools@latest",
    "npm:site-tools@1.2.3+..",
  ];
  checkField(server, "package", valid, invalid);
  checkField(
    root,
    "version",
    ["1.2.3"],
    ["01.2.3", "1.2.3-..", "1.2.3-01", "1.2.3+.."],
  );
});

test("distinguishes portable belts from saved local belts", () => {
  const portable = schema.$defs.portableBelt;
  assert.equal(matches(example, portable), true);
  const local = structuredClone(example);
  delete local.items[1].package;
  assert.equal(matches(local, schema), true);
  assert.equal(matches(local, portable), false);
  local.items[1].url = "https://mcp.example.org/tools";
  assert.equal(matches(local, portable), true);
  local.items[1].package = "npm:tools@1.2.3";
  assert.equal(matches(local, portable), false);
});

test("the actual README mixed belt validates after replacing placeholders", async () => {
  const readme = await readFile(
    new URL("../README.md", import.meta.url),
    "utf8",
  );
  const yaml = readme.match(/```yaml\r?\n([\s\S]*?)\r?\n```/)?.[1];
  assert.ok(yaml);
  // Parse the simple mapping/list subset used by this example; reject other syntax.
  const lines = yaml
    .replace("<full commit id>", "a".repeat(40))
    .replaceAll("<hash of the tool's definition>", "b".repeat(64))
    .split(/\r?\n/)
    .map((line) => ({
      indent: line.match(/^ */)[0].length,
      text: line.trim(),
    }));
  function scalar(value) {
    if (/^\[[^\]]*\]$/.test(value))
      return value
        .slice(1, -1)
        .split(",")
        .map((v) => v.trim());
    if (/^(?:0|[1-9][0-9]*)$/.test(value)) return Number(value);
    assert.match(value, /^[^\[\]{}]+$/);
    return value;
  }
  function parse(index, indent) {
    const list = lines[index].text.startsWith("- ");
    const out = list ? [] : {};
    while (index < lines.length && lines[index].indent === indent) {
      let text = lines[index].text;
      if (list) {
        assert.ok(text.startsWith("- "));
        text = text.slice(2);
      }
      const entry = text.match(/^([a-z_]+):(?: (.*))?$/);
      assert.ok(entry, text);
      const obj = list ? {} : out;
      const [, key, value] = entry;
      index++;
      if (value !== undefined) obj[key] = scalar(value);
      else {
        assert.ok(index < lines.length && lines[index].indent > indent);
        [obj[key], index] = parse(index, lines[index].indent);
      }
      if (list) {
        if (index < lines.length && lines[index].indent > indent) {
          const [rest, next] = parse(index, lines[index].indent);
          Object.assign(obj, rest);
          index = next;
        }
        out.push(obj);
      }
    }
    return [out, index];
  }
  const [belt, end] = parse(0, 0);
  assert.equal(end, lines.length);
  assert.equal(matches(belt, schema), true);
  assert.equal(matches(belt, schema.$defs.portableBelt), true);
});

test("validates HTTPS server URLs in local and portable belts", () => {
  const valid = [
    "https://mcp.example.org/tools?x=one%20two#section",
    "https://localhost:8080/",
    "https://[::1]:443/tools",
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
