import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const contributingPath = path.join(repoRoot, "CONTRIBUTING.md");

const EXAMPLE_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const EXAMPLE_FINGERPRINT = `sha256:${"0".repeat(64)}`;
const SECOND_COMMIT = "fedcba9876543210fedcba9876543210fedcba98";
const SECOND_FINGERPRINT = `sha256:${"a".repeat(64)}`;

const SECOND_BELT_YAML = [
  "format_version: 1",
  "name: second-site-check",
  "version: 1.0.0",
  "description: Synthetic second belt that checks a website.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - check a website",
  "category: testing-and-quality",
  "items:",
  "  - kind: skill",
  "    name: link-audit",
  "    repo: github.com/example-org/second-skills",
  "    path: skills/link-audit",
  `    commit: ${SECOND_COMMIT}`,
  "  - kind: tool",
  "    server: remote-site-tools",
  "    url: https://mcp.example.test/site-check",
  "    tools:",
  "      - name: verify_headers",
  `        fingerprint: ${SECOND_FINGERPRINT}`,
  "",
].join("\n");

function normalizeLineEndings(text) {
  return text.replace(/\r\n/g, "\n");
}

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function readContributingExampleYaml() {
  const doc = normalizeLineEndings(await readFile(contributingPath, "utf8"));
  const sectionMatch = /## 2\. Write a belt\n([\s\S]*?)(?:\n## |\s*$)/.exec(
    doc,
  );
  assert.ok(
    sectionMatch,
    "CONTRIBUTING.md must contain section '## 2. Write a belt'",
  );

  const yamlBlocks = [
    ...sectionMatch[1].matchAll(/```yaml\n([\s\S]*?)\n```/g),
  ].map((match) => `${match[1]}\n`);
  assert.equal(
    yamlBlocks.length,
    1,
    "Expected exactly one fenced yaml example in section 2 of CONTRIBUTING.md",
  );
  return yamlBlocks[0];
}

test("CONTRIBUTING.md example belt round-trips through buildBeltList and searchable entries", async () => {
  const exampleYaml = await readContributingExampleYaml();
  const parsedExample = parseYaml(exampleYaml);
  assert.equal(typeof parsedExample?.name, "string");
  const fileName = `${parsedExample.name}.yaml`;

  const built = buildBeltList([{ name: fileName, text: exampleYaml }]);
  assert.equal(built.ok, true);
  assert.equal(built.list.list_version, 1);
  assert.equal(built.list.belts.length, 1);

  const listJson = JSON.parse(built.text);
  assert.deepEqual(listJson, built.list);

  const record = listJson.belts[0];
  assert.equal(record.file, `belts/${parsedExample.name}.yaml`);
  assert.equal(record.sha256, sha256(exampleYaml));

  const embedded = record.belt;
  assert.equal(embedded.format_version, 1);
  assert.equal(embedded.name, "sample-belt");
  assert.equal(embedded.version, "1.0.0");
  assert.equal(embedded.license, "CC-BY-4.0");
  assert.equal(embedded.category, "testing-and-quality");
  assert.deepEqual(embedded.tasks, ["check a website"]);
  assert.equal(embedded.items.length, 2);

  const skill = embedded.items[0];
  assert.deepEqual(skill, {
    kind: "skill",
    name: "site-check",
    repo: "github.com/example-org/sample-skills",
    path: "skills/site-check",
    commit: EXAMPLE_COMMIT,
  });

  const toolServer = embedded.items[1];
  assert.deepEqual(toolServer, {
    kind: "tool",
    server: "site-tools",
    package: "npm:@example-org/site-tools@1.2.3",
    tools: [
      {
        name: "check_links",
        fingerprint: EXAMPLE_FINGERPRINT,
      },
    ],
  });
  assert.equal("url" in toolServer, false);

  const entries = parsePublicBeltList(built.text);
  assert.equal(entries.length, 1);

  const entry = entries[0];
  assert.deepEqual(entry, {
    id: `belt:${JSON.stringify(["public-list", "belts/sample-belt.yaml"])}`,
    name: "sample-belt",
    version: "1.0.0",
    description: "Check a small website before release.",
    kind: { value: "belt", origin: "stated" },
    sources: { value: ["public-belt-list"], origin: "stated" },
    tasks: {
      value: [{ verb: "check", object: "a website" }],
      origin: "stated",
    },
    category: { value: "testing-and-quality", origin: "stated" },
    sourceCategories: ["testing-and-quality"],
    private: false,
    mayBeSaved: true,
  });

  const byTask = searchIndex(entries, {
    filters: { kind: "belt", task: "check a website" },
  });
  assert.deepEqual(
    byTask.hits.map((hit) => hit.id),
    [entry.id],
  );

  const byCategory = searchIndex(entries, {
    filters: { category: "testing-and-quality" },
  });
  assert.deepEqual(
    byCategory.hits.map((hit) => hit.id),
    [entry.id],
  );

  const byText = searchIndex(entries, { text: "small website" });
  assert.deepEqual(
    byText.hits.map((hit) => hit.id),
    [entry.id],
  );
});

test("second synthetic belt with the same task stays discoverable alongside the example", async () => {
  const exampleYaml = await readContributingExampleYaml();
  const parsedExample = parseYaml(exampleYaml);
  const exampleFile = `${parsedExample.name}.yaml`;

  const built = buildBeltList([
    { name: "second-site-check.yaml", text: SECOND_BELT_YAML },
    { name: exampleFile, text: exampleYaml },
  ]);
  const reversed = buildBeltList([
    { name: exampleFile, text: exampleYaml },
    { name: "second-site-check.yaml", text: SECOND_BELT_YAML },
  ]);
  assert.equal(built.ok, true);
  assert.equal(reversed.ok, true);
  assert.equal(built.text, reversed.text);
  assert.deepEqual(
    built.list.belts.map((item) => item.file),
    ["belts/sample-belt.yaml", "belts/second-site-check.yaml"],
  );

  const [sampleBelt, secondBelt] = built.list.belts.map((item) => item.belt);
  assert.equal(sampleBelt.items[0].path, "skills/site-check");
  assert.equal(sampleBelt.items[0].commit, EXAMPLE_COMMIT);
  assert.equal(
    sampleBelt.items[1].package,
    "npm:@example-org/site-tools@1.2.3",
  );
  assert.equal("url" in sampleBelt.items[1], false);
  assert.deepEqual(sampleBelt.items[1].tools, [
    { name: "check_links", fingerprint: EXAMPLE_FINGERPRINT },
  ]);

  assert.equal(secondBelt.items[0].path, "skills/link-audit");
  assert.equal(secondBelt.items[0].commit, SECOND_COMMIT);
  assert.equal(secondBelt.items[1].url, "https://mcp.example.test/site-check");
  assert.equal("package" in secondBelt.items[1], false);
  assert.deepEqual(secondBelt.items[1].tools, [
    { name: "verify_headers", fingerprint: SECOND_FINGERPRINT },
  ]);

  const entries = parsePublicBeltList(built.text);
  assert.equal(entries.length, 2);

  const expectedIds = [
    `belt:${JSON.stringify(["public-list", "belts/sample-belt.yaml"])}`,
    `belt:${JSON.stringify(["public-list", "belts/second-site-check.yaml"])}`,
  ];

  const byTask = searchIndex(entries, {
    filters: { kind: "belt", task: "check a website" },
  });
  assert.deepEqual(byTask.hits.map((hit) => hit.id).sort(), expectedIds);

  const byCategory = searchIndex(entries, {
    filters: { category: "testing-and-quality" },
  });
  assert.deepEqual(byCategory.hits.map((hit) => hit.id).sort(), expectedIds);
});

test("invalid edit to one example prevents producing a partial list", async () => {
  const exampleYaml = await readContributingExampleYaml();

  const cases = [
    {
      label: "abbreviated commit",
      fileName: "sample-belt.yaml",
      text: exampleYaml.replace(EXAMPLE_COMMIT, EXAMPLE_COMMIT.slice(0, 12)),
      expectFile: "belts/sample-belt.yaml",
      expectPattern: /line \d+/,
    },
    {
      label: "floating package version",
      fileName: "sample-belt.yaml",
      text: exampleYaml.replace(
        "npm:@example-org/site-tools@1.2.3",
        "npm:@example-org/site-tools@latest",
      ),
      expectFile: "belts/sample-belt.yaml",
      expectPattern: /line \d+/,
    },
    {
      label: "missing server origin",
      fileName: "sample-belt.yaml",
      text: exampleYaml.replace(
        "    package: npm:@example-org/site-tools@1.2.3\n",
        "",
      ),
      expectFile: "belts/sample-belt.yaml",
      expectPattern: /line \d+/,
    },
    {
      label: "file name mismatch",
      fileName: "renamed-belt.yaml",
      text: exampleYaml,
      expectFile: "belts/renamed-belt.yaml",
      expectPattern: /does not match file name/i,
    },
  ];

  for (const invalidCase of cases) {
    const result = buildBeltList([
      { name: "second-site-check.yaml", text: SECOND_BELT_YAML },
      { name: invalidCase.fileName, text: invalidCase.text },
    ]);
    assert.equal(
      result.ok,
      false,
      `Expected ${invalidCase.label} to reject the whole list`,
    );
    assert.equal("list" in result, false);
    assert.equal("text" in result, false);
    assert.ok(result.problems.length > 0);
    assert.ok(
      result.problems.some(
        (problem) =>
          problem.file === invalidCase.expectFile &&
          invalidCase.expectPattern.test(problem.message),
      ),
      `Expected a diagnostic for ${invalidCase.label}: ${JSON.stringify(result.problems)}`,
    );
  }
});
