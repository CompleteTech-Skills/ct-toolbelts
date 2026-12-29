import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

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

function matches(value, rule, root = schema) {
  if (rule.$ref) {
    const target =
      rule.$ref === "#"
        ? root
        : rule.$ref
            .slice(2)
            .split("/")
            .reduce((v, key) => v[key], root);
    return matches(value, target, root);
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
          rule.properties?.[key] && !matches(child, rule.properties[key], root),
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
      new Set(value.map((entry) => JSON.stringify(entry))).size !== value.length
    )
      return false;
    if (rule.items && !value.every((entry) => matches(entry, rule.items, root)))
      return false;
  }
  if (rule.type === "string") {
    if (typeof value !== "string") return false;
    if (rule.minLength !== undefined && value.length < rule.minLength)
      return false;
    if (rule.maxLength !== undefined && value.length > rule.maxLength)
      return false;
    if (rule.pattern && !new RegExp(rule.pattern).test(value)) return false;
  }
  if (rule.type === "integer" && !Number.isInteger(value)) return false;
  if (rule.const !== undefined && value !== rule.const) return false;
  if (rule.enum && !rule.enum.includes(value)) return false;
  if (
    rule.allOf &&
    !rule.allOf.every((candidate) => matches(value, candidate, root))
  )
    return false;
  if (
    rule.oneOf &&
    rule.oneOf.filter((candidate) => matches(value, candidate, root)).length !==
      1
  )
    return false;
  if (
    rule.anyOf &&
    !rule.anyOf.some((candidate) => matches(value, candidate, root))
  )
    return false;
  if (rule.not && matches(value, rule.not, root)) return false;
  return true;
}

test("schema is valid JSON and the documented mixed example conforms", () => {
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(matches(example, schema), true);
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
  assert.equal(matches(maxItems, schema), true);
  maxItems.items.push(structuredClone(maxItems.items[0]));
  assert.equal(matches(maxItems, schema), false);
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
  for (const repo of ["github.com/example-org/skills", "example-org/skills"]) {
    const belt = structuredClone(example);
    belt.items[0].repo = repo;
    assert.equal(matches(belt, schema), true, repo);
  }
  for (const repo of [
    "../..",
    "example-org/..",
    "./org/repo",
    "host/./repo",
    "host/org/..",
  ]) {
    const belt = structuredClone(example);
    belt.items[0].repo = repo;
    assert.equal(matches(belt, schema), false, repo);
  }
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
  for (const [paths, expected] of [
    [valid, true],
    [invalid, false],
  ]) {
    for (const path of paths) {
      const belt = structuredClone(example);
      belt.items[0].path = path;
      for (const rule of [schema, schema.$defs.portableBelt]) {
        assert.equal(matches(belt, rule), expected, JSON.stringify(path));
      }
    }
  }
});

test("requires lowercase fingerprint hex", () => {
  const belt = structuredClone(example);
  belt.items[1].tools[0].fingerprint = `sha256:${"A".repeat(64)}`;
  assert.equal(matches(belt, schema), false);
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
  for (const [values, expected] of [
    [valid, true],
    [invalid, false],
  ]) {
    for (const origin of values) {
      const belt = structuredClone(example);
      belt.items[1].package = origin;
      assert.equal(matches(belt, schema), expected, origin);
    }
  }
  for (const version of ["01.2.3", "1.2.3-..", "1.2.3-01", "1.2.3+.."]) {
    assert.equal(matches({ ...example, version }, schema), false, version);
  }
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

test("validates HTTPS server URLs in local and portable belts without format assertions", () => {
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
  for (const [values, expected] of [
    [valid, true],
    [invalid, false],
  ]) {
    for (const url of values) {
      const belt = structuredClone(example);
      belt.items[2].url = url;
      for (const rule of [schema, schema.$defs.portableBelt]) {
        assert.equal(matches(belt, rule), expected, url);
      }
    }
  }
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
  for (const [values, expected] of [
    [valid, true],
    [invalid, false],
  ]) {
    for (const origin of values) {
      const belt = structuredClone(example);
      belt.items[1].package = origin;
      for (const rule of [schema, schema.$defs.portableBelt]) {
        assert.equal(matches(belt, rule), expected, origin);
      }
    }
  }
});
