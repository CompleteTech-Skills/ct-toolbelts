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
const example = [...docs.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)]
  .map((match) => JSON.parse(match[1]))
  .find((value) => value.format_version === 1);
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

const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
const mixed = readme
  .match(/```yaml\r?\n([\s\S]*?)\r?\n```/)[1]
  .replace("<full commit id>", "a".repeat(40))
  .replaceAll("<hash of the tool's definition>", "b".repeat(64));

test("preserves flow scalars and rejects missing separators and entries", () => {
  for (const tasks of [
    "[site review, quality checks]",
    '["one, two", three]',
    "[one, two,]",
  ]) {
    const text = mixed.replace("items:", `tasks: ${tasks}\nitems:`);
    const result = readBelt(text, "portable");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.belt, parseYaml(text));
  }
  for (const tasks of [
    "[one,,two]",
    "[,one]",
    "[one[two]",
    "[one{two]",
    '["one" "two"]',
    "[one, ,two]",
  ]) {
    assert.equal(
      readBelt(mixed.replace("items:", `tasks: ${tasks}\nitems:`), "local").ok,
      false,
      tasks,
    );
  }
});

test("enforces uniqueness and own schema properties", () => {
  for (const text of [
    mixed.replace("items:", "tasks: [build, build]\nitems:"),
    mixed.replace("skills.sh, skillsmp", "skills.sh, skills.sh"),
    JSON.stringify({ ...example, constructor: "draft" }),
  ]) {
    const result = readBelt(text, "local");
    assert.equal(result.ok, false);
    assert.ok(
      result.problems.some((p) => /Duplicate|Unknown/.test(p.message)),
      JSON.stringify(result),
    );
  }
  const reordered = structuredClone(example.items[0]);
  const dup = {
    ...example,
    items: [reordered, Object.fromEntries(Object.entries(reordered).reverse())],
  };
  assert.ok(
    readBelt(JSON.stringify(dup), "local").problems.some(
      (p) => p.message === "Duplicate entry.",
    ),
  );
});

test("reports exact nested YAML and JSON lines including later duplicates", () => {
  const bad = mixed.replace("path: skills/example-skill", "path: bad path");
  const result = readBelt(bad, "local");
  assert.ok(
    result.problems.some(
      (p) =>
        p.field === "items[0].path" &&
        p.line === bad.split("\n").findIndex((x) => x.includes("path:")) + 1,
    ),
  );
  const version = mixed.replace("version: 1.0.0", "version: 1.0");
  assert.ok(
    readBelt(version, "local").problems.some(
      (p) => p.field === "version" && p.line === 3,
    ),
  );
  const json = JSON.stringify(
    { ...example, items: [{ ...example.items[0], path: "bad path" }] },
    null,
    2,
  );
  assert.ok(
    readBelt(json, "local").problems.some(
      (p) =>
        p.field === "items[0].path" &&
        p.line === json.split("\n").findIndex((x) => x.includes('"path"')) + 1,
    ),
  );
  const dup = mixed.replace(
    "  - kind: tool",
    '  - kind: skill\n    name: other\n    repo: github.com/example-org/skills\n    path: skills/example-skill\n    commit: "' +
      "a".repeat(40) +
      '"\n  - kind: tool',
  );
  const line = dup.split("\n").findIndex((x) => x.includes("name: other"));
  assert.ok(
    readBelt(dup, "local").problems.some(
      (p) => p.field === "items[1]" && p.line === line,
    ),
  );
});

test("resolves YAML core numbers and leaves underscore strings alone", () => {
  for (const value of [
    "012",
    "1_000",
    "0x12",
    "0o12",
    "0b10",
    "-0x10",
    "1.2",
    "1e3",
    "12_0.0",
  ]) {
    const text = mixed.replace("items:", `category: ${value}\nitems:`);
    const expected = parseYaml(text).category;
    const result = readBelt(text, "local");
    if (typeof expected === "string") {
      assert.equal(result.ok, true, value);
      assert.equal(result.belt.category, expected);
    } else
      assert.ok(
        result.problems.some((p) => p.field === "category"),
        value,
      );
  }
});

test("handles quotes, comments and indicator characters as text", () => {
  for (const description of [
    "It's ready # note",
    '"Review *all* pages"',
    '"Use &anchor and !tag"',
    "Review *all* pages",
  ]) {
    const text = mixed.replace(
      "description: Build, test and deploy a marketing site",
      `description: ${description}`,
    );
    const result = readBelt(text, "portable");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.belt, parseYaml(text));
  }
});

test("scans spaced flow quotes and doubled apostrophes without treating text as syntax", () => {
  for (const tasks of [
    '[a, "b [c"]',
    '[ "a [b" ]',
    '[a, "[[[[[[[[[[[[[[["]',
    "['it''s [a']",
    "['it''s ]a',\n  b]",
    '[a, "b]c",\n  d]',
  ]) {
    const text = mixed.replace("items:", `tasks: ${tasks}\nitems:`);
    const result = readBelt(text, "local");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.belt, parseYaml(text));
  }
  const quotedKey = mixed.replace("items:", "'it''s: x': bad\nitems:");
  const result = readBelt(quotedKey, "local");
  assert.equal(result.ok, false);
  assert.ok(
    result.problems.some((problem) => /Unknown field/.test(problem.message)),
  );
  assert.ok(
    result.problems.every(
      (problem) => !/Malformed quoted scalar/.test(problem.message),
    ),
  );
});

test("rejects inconsistent list mapping indentation", () => {
  const text = mixed.replace(
    "    name: example-skill",
    "      name: example-skill",
  );
  assert.equal(readBelt(text, "local").ok, false);
});

test("accepts multiline flow values in item and nested tool mappings", () => {
  const text = mixed
    .replace(
      "found_on: [skills.sh, skillsmp]",
      "found_on: [skills.sh,\n      skillsmp]",
    )
    .replace(
      "      - name: create_page\n        fingerprint: sha256:" +
        "b".repeat(64),
      "      - {name: create_page,\n         fingerprint: sha256:" +
        "b".repeat(64) +
        "}",
    );
  const result = readBelt(text, "portable");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.belt, parseYaml(text));
});

test("accepts multiline flow collections whose closing delimiter is on its own line", () => {
  const tasks = mixed.replace(
    "items:",
    "tasks: [website development,\n  quality checks\n]\nitems:",
  );
  const taskResult = readBelt(tasks, "portable");
  assert.equal(taskResult.ok, true, JSON.stringify(taskResult));
  assert.deepEqual(taskResult.belt, parseYaml(tasks));

  const foundOn = mixed.replace(
    "found_on: [skills.sh, skillsmp]",
    "found_on: [skills.sh,\n      skillsmp\n    ]",
  );
  const foundOnResult = readBelt(foundOn, "portable");
  assert.equal(foundOnResult.ok, true, JSON.stringify(foundOnResult));
  assert.deepEqual(foundOnResult.belt, parseYaml(foundOn));

  const tool = mixed.replace(
    "      - name: create_page\n        fingerprint: sha256:" + "b".repeat(64),
    "      - {name: create_page,\n         fingerprint: sha256:" +
      "b".repeat(64) +
      "\n        }",
  );
  const toolResult = readBelt(tool, "portable");
  assert.equal(toolResult.ok, true, JSON.stringify(toolResult));
  assert.deepEqual(toolResult.belt, parseYaml(tool));
});

test("counts Unicode code points at schema boundaries", () => {
  for (const n of [33, 64, 65]) {
    const data = { ...example, category: "😀".repeat(n) };
    assert.equal(readBelt(JSON.stringify(data), "local").ok, n <= 64);
  }
  assert.equal(
    readBelt(
      JSON.stringify({ ...example, description: "😀".repeat(500) }),
      "local",
    ).ok,
    true,
  );
});

test("validates local and portable origins separately for README example", () => {
  assert.equal(readBelt(mixed, "portable").ok, true);
  const local = mixed.replace(
    "    package: npm:@example-org/mcp-server@1.4.2\n",
    "",
  );
  assert.equal(readBelt(local, "local").ok, true);
  assert.equal(readBelt(local, "portable").ok, false);
});

test("reports later multiline flow entries on their original source lines", () => {
  const text = mixed.replace(
    "found_on: [skills.sh, skillsmp]",
    "found_on: [skills.sh, # comment\n\n      skills.sh]",
  );
  const result = readBelt(text, "local");
  const line =
    text.split("\n").findIndex((row) => row.includes("skills.sh]")) + 1;
  assert.ok(
    result.problems.some(
      (p) => p.field === "items[0].found_on[1]" && p.line === line,
    ),
    JSON.stringify(result),
  );
});

test("preserves plain flow labels, rejects nested block sequences and respects YAML whitespace", () => {
  const labels = mixed.replace(
    "items:",
    "tasks: [website development, quality checks]\nitems:",
  );
  assert.deepEqual(readBelt(labels, "local").belt.tasks, [
    "website development",
    "quality checks",
  ]);
  const nested = mixed.replace("items:", "tasks:\n  - - build\nitems:");
  const rejected = readBelt(nested, "local");
  assert.equal(rejected.ok, false);
  assert.match(rejected.problems[0].message, /Nested sequence/);
  const bareNested = mixed.replace("items:", "tasks:\n  - -\nitems:");
  const bareRejected = readBelt(bareNested, "local");
  assert.equal(bareRejected.ok, false);
  assert.match(bareRejected.problems[0].message, /Nested sequence/);
  const quotedDash = mixed.replace("items:", 'tasks: ["- build"]\nitems:');
  assert.equal(readBelt(quotedDash, "local").ok, true);
  const nbspName = mixed.replace(
    "name: launch-website",
    "name: launch-website\u00a0",
  );
  assert.equal(readBelt(nbspName, "local").ok, false);
});

test("does not start quotes inside plain flow or block scalars", () => {
  const flow = mixed.replace("items:", 'tasks: [review "draft]\nitems:');
  const result = readBelt(flow, "local");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.belt.tasks, ['review "draft']);
  const block = mixed.replace(
    "Build, test and deploy a marketing site",
    'Build, "draft # note"',
  );
  assert.equal(readBelt(block, "local").belt.description, 'Build, "draft');
});

test("keeps literal root keys from overwriting nested field locations", () => {
  const yaml = mixed
    .replace("path: skills/example-skill", "path: bad path")
    .replace("items:", '"items[0].path": typo\nitems:')
    .concat('\n"items[0]": {path: typo}\n');
  const yamlPathLine =
    yaml.split("\n").findIndex((row) => row.includes("path: bad path")) + 1;
  const yamlResult = readBelt(yaml, "local");
  assert.ok(
    yamlResult.problems.some(
      (p) => p.field === "items[0].path" && p.line === yamlPathLine,
    ),
  );
  assert.ok(yamlResult.problems.some((p) => p.field === '"items[0].path"'));
  const json = JSON.stringify(
    {
      ...example,
      items: [{ ...example.items[0], path: "bad path" }],
      "items[0].path": "typo",
      "items[0]": { path: "typo" },
    },
    null,
    2,
  );
  const jsonPathLine =
    json.split("\n").findIndex((row) => row.includes('"path"')) + 1;
  const jsonResult = readBelt(json, "local");
  assert.ok(
    jsonResult.problems.some(
      (p) => p.field === "items[0].path" && p.line === jsonPathLine,
    ),
  );
  assert.ok(jsonResult.problems.some((p) => p.field === '"items[0].path"'));
});

test("rejects YAML pairs disguised as plain strings and unseparated flow keys", () => {
  for (const text of [
    mixed.replace("items:", "tasks: [build: site]\nitems:"),
    mixed.replace("Build, test and deploy a marketing site", "Plan: launch"),
    mixed.replace(
      /items:[\s\S]*/,
      `items: [{kind:skill, name:x, repo:github.com/o/r, path:., commit:${"a".repeat(40)}}]\n`,
    ),
  ])
    assert.equal(readBelt(text, "local").ok, false);
  const jsonKeys = mixed.replace(
    "items:",
    'tasks: [{"label":"value"}]\nitems:',
  );
  assert.ok(
    readBelt(jsonKeys, "local").problems.some(
      (p) => p.field === "tasks[0]" && /Expected text/.test(p.message),
    ),
  );
});

test("honors comments in plain scalars and validates single quote closure", () => {
  const description = "description: Build, test and deploy a marketing site";
  for (const value of ['Use "draft # internal"', "'It''s ready'"]) {
    const text = mixed.replace(description, `description: ${value}`);
    const result = readBelt(text, "portable");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.belt, parseYaml(text));
  }
  assert.equal(
    readBelt(mixed.replace(description, "description: 'It's ready'"), "local")
      .ok,
    false,
  );
});

test("accepts brackets in plain block scalars, including IPv6 URLs", () => {
  const text = mixed
    .replace(
      "description: Build, test and deploy a marketing site",
      "description: Use [brackets] here",
    )
    .replace(
      "https://mcp.example.org/team-preview",
      "https://[2001:db8::1]:8443/mcp",
    );
  const result = readBelt(text, "portable");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.belt, parseYaml(text));
});

test("rejects multiline flow scalars instead of changing their values", () => {
  for (const tasks of ["[a\n\n  b]", "['one\n  two']", '["one\n  two"]']) {
    const result = readBelt(
      mixed.replace("items:", `tasks: ${tasks}\nitems:`),
      "local",
    );
    assert.equal(result.ok, false);
    assert.match(result.problems[0].message, /Multiline scalars/);
  }
});

test("accepts same-indent sequences in later item fields and resumes mappings", () => {
  const text = mixed
    .replace(
      "    found_on: [skills.sh, skillsmp]",
      "    found_on:\n    - skills.sh\n    - skillsmp",
    )
    .replaceAll("      - name:", "    - name:")
    .replaceAll("        fingerprint:", "      fingerprint:");
  const result = readBelt(text, "portable");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.belt, parseYaml(text));
  const reordered = text
    .replace("    path: skills/example-skill\n", "")
    .replace(
      "    - skillsmp\n",
      "    - skillsmp\n    path: skills/example-skill\n",
    );
  const resumed = readBelt(reordered, "portable");
  assert.equal(resumed.ok, true, JSON.stringify(resumed));
  assert.deepEqual(resumed.belt, parseYaml(reordered));
});

test("locates invalid and missing kind discriminators", () => {
  const text = mixed.replace(
    "  - kind: skill\n    name: example-skill",
    "  - name: example-skill\n    kind: other",
  );
  const result = readBelt(text, "local");
  assert.ok(
    result.problems.some(
      (p) =>
        p.field === "items[0].kind" &&
        p.line ===
          text.split("\n").findIndex((x) => x.includes("kind: other")) + 1,
    ),
  );
  const absent = text.replace("    kind: other\n", "");
  assert.ok(
    readBelt(absent, "local").problems.some(
      (p) => p.field === "items[0]" && p.message.includes("kind"),
    ),
  );
});

test("locates invalid quoted flow elements", () => {
  const text = mixed.replace("items:", 'tasks: [a,\n  "bad\\q"]\nitems:');
  const result = readBelt(text, "local");
  assert.ok(
    result.problems.some(
      (p) =>
        p.field === "tasks[1]" &&
        p.line === text.split("\n").findIndex((x) => x.includes('"bad')) + 1,
    ),
    JSON.stringify(result),
  );
});

test("skips malformed tools while checking later identities", () => {
  const data = structuredClone(example);
  const tool = data.items[1].tools[0];
  data.items[1].tools = [null, tool, { ...tool }];
  const result = readBelt(JSON.stringify(data), "local");
  assert.ok(
    result.problems.some(
      (p) => p.field === "items[1].tools[0]" && /mapping/.test(p.message),
    ),
  );
  assert.ok(
    result.problems.some(
      (p) => p.field === "items[1].tools[2].name" && /repeated/.test(p.message),
    ),
  );
  assert.ok(
    !result.problems.some((p) => /could not be parsed/.test(p.message)),
  );
});

// Use ASCII fixtures so padding reaches the byte limit exactly.
function rejectAtSizeLimit(text) {
  const input = text.padEnd(256 * 1024, " ");
  assert.equal(Buffer.byteLength(input), 256 * 1024);
  const start = performance.now();
  const result = readBelt(input, "local");
  const elapsed = performance.now() - start;
  assert.equal(result.ok, false);
  assert.ok(
    elapsed < 5000,
    `Expected rejection within 5 seconds, took ${elapsed} ms`,
  );
  return result.problems;
}

test("rejects a 256 KiB multiline flow list promptly and locates its last entry", () => {
  const problems = rejectAtSizeLimit(`tasks: [\n${"a,\n".repeat(87000)}a]`);
  assert.ok(
    problems.some((p) => p.field === "tasks" && /List length/.test(p.message)),
  );
  assert.ok(
    problems.some(
      (p) =>
        p.field === "tasks[87000]" &&
        p.line === 87002 &&
        /Duplicate/.test(p.message),
    ),
  );
});

test("rejects a 256 KiB JSON mapping promptly and locates the repeated key", () => {
  const entries = Array.from({ length: 20000 }, (_, i) => `"k${i}":0,\n`).join(
    "",
  );
  const [problem] = rejectAtSizeLimit(`{\n${entries}"k0":1}`);
  assert.match(problem.message, /Duplicate mapping key/);
  assert.equal(problem.field, "k0");
  assert.equal(problem.line, 20002);
});

test("locates unknown JSON fields on their key line even when the value follows later", () => {
  const result = readBelt('{\r\n  "extra":\r\n  true\r\n}', "local");
  assert.ok(result.problems.some((p) => p.field === "extra" && p.line === 2));
});

test("checks long YAML scalars with many commas or internal spaces promptly", () => {
  const commas = rejectAtSizeLimit(`description: a${",".repeat(250000)}b`);
  assert.ok(
    commas.some((p) => p.field === "description" && /limits/.test(p.message)),
  );
  const spaces = rejectAtSizeLimit(`tasks: [a${" ".repeat(110000)}b]`);
  assert.ok(
    spaces.some((p) => p.field === "tasks[0]" && /limits/.test(p.message)),
  );
});

test("distinguishes commas in block text from multiline flow separators when stripping comments", () => {
  for (const field of [
    'description: Use [brackets], "draft # comment',
    'tasks: [one,\n  two, "three # four"]',
  ]) {
    const text = validYaml.replace("items:", `${field}\nitems:`);
    const expected = parseYaml(text);
    const result = readBelt(text, "local");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.belt, expected);
  }
});
