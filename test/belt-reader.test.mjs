import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const docs = await readFile(
  new URL("../docs/belt-format.md", import.meta.url),
  "utf8",
);
const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);
const example = JSON.parse(docs.match(/```json\r?\n([\s\S]*?)\r?\n```/)?.[1]);
const validYaml = `format_version: 1\nname: launch-website\nversion: 1.0.0\nitems:\n  - kind: skill\n    name: site-review\n    repo: github.com/example-org/skills\n    path: skills/site-review\n    commit: "0123456789abcdef0123456789abcdef01234567"\n`;

test("reads the documented JSON and README YAML safely", () => {
  for (const text of [
    JSON.stringify(example),
    validYaml,
    `\uFEFF${validYaml.replaceAll("\n", "\r\n")}`,
  ]) {
    const result = readBelt(text, "local");
    assert.equal(result.ok, true);
    assert.deepEqual(result.belt, parseYaml(text));
  }
  const duplicateJson = readBelt(
    '{"format_version":1,"format_version":1}',
    "local",
  );
  assert.equal(duplicateJson.ok, false);
  assert.match(duplicateJson.problems[0].message, /Duplicate mapping key/);
});

test("accepts block lists, same-indent lists and multiline flow collections", () => {
  const text = `format_version: 1\nname: flow\nversion: "1.0.0"\ntasks: [one,\n  two]\nitems:\n- {kind: skill, name: x, repo: github.com/o/r, path: .,\n   commit: "0123456789abcdef0123456789abcdef01234567"}\n`;
  assert.equal(readBelt(text, "local").ok, true);
});

test("uses YAML core scalar resolution and asks for quotes when text resolves as a number", () => {
  const numeric = validYaml.replace("version: 1.0.0", "version: 1.0");
  const result = readBelt(numeric, "local");
  assert.equal(result.ok, false);
  assert.match(result.problems[0].fix, /quote/i);
  assert.equal(
    readBelt(
      validYaml.replace("format_version: 1", 'format_version: "1"'),
      "local",
    ).ok,
    false,
  );
});

test("loads validation patterns and limits from the schema and rejects invalid belt data", () => {
  assert.equal(schema.$defs.name.maxLength, 64);
  const result = readBelt(
    JSON.stringify({ ...example, trusted: true }),
    "local",
  );
  assert.equal(result.ok, false);
  assert.equal(result.problems[0].field, "trusted");
  const escaped = structuredClone(example);
  escaped.items[0].path = "../outside";
  assert.equal(readBelt(JSON.stringify(escaped), "local").ok, false);
});

test("enforces portable origins and URL parser validation", () => {
  const local = structuredClone(example);
  delete local.items[1].package;
  assert.equal(readBelt(JSON.stringify(local), "local").ok, true);
  assert.equal(readBelt(JSON.stringify(local), "portable").ok, false);
  const badUrl = structuredClone(example);
  badUrl.items[1] = { ...badUrl.items[1], url: "https://256.1.1.1/" };
  delete badUrl.items[1].package;
  assert.equal(readBelt(JSON.stringify(badUrl), "portable").ok, false);
});

test("rejects duplicate identities, unknown kinds, unknown fields and dangerous keys", () => {
  const dup = structuredClone(example);
  dup.items.push({ ...dup.items[0], name: "another" });
  assert.equal(readBelt(JSON.stringify(dup), "local").ok, false);
  const kind = structuredClone(example);
  kind.items[0].kind = "mystery";
  assert.equal(readBelt(JSON.stringify(kind), "local").ok, false);
  for (const text of [
    '{"__proto__":{},"format_version":1}',
    'format_version: 1\nname: x\nversion: "1.0.0"\nitems: []\ntrusted: yes',
  ]) {
    assert.equal(readBelt(text, "local").ok, false);
  }
});

test("reports source lines and refuses unsupported or hostile syntax", () => {
  const result = readBelt(
    'format_version: 1\nname: x\nversion: "1.0.0"\nitems: []\ntrusted: true\n',
    "local",
  );
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.line === 5));
  for (const text of [
    "a: &x one",
    "a: *x",
    "a: !tag x",
    "<<: {a: b}",
    "%YAML 1.2",
    "---\na: b",
    "...",
    "a: |\n  text",
    "a: one\n  continued",
    "a:\t1",
    "a: 1\na: 2",
    "? [a, b]\n: c",
  ]) {
    const bad = readBelt(text, "local");
    assert.equal(bad.ok, false, text);
    assert.ok(bad.problems.length > 0);
    assert.ok(bad.problems.every((p) => p.fix && !p.message.includes("one")));
  }
  assert.equal(readBelt("x".repeat(256 * 1024 + 1), "local").ok, false);
  const tooDeep = readBelt(`a: ${"[".repeat(14)}0${"]".repeat(14)}`, "local");
  assert.equal(tooDeep.ok, false);
  assert.match(tooDeep.problems[0].message, /nesting depth/);
});
