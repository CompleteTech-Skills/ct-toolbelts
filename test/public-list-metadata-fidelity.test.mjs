import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const FILE_NAME = "release-audit.yaml";
const LIST_FILE_PATH = `belts/${FILE_NAME}`;

const FP_CHECK_LINKS = `sha256:${"1".repeat(64)}`;
const FP_CHECK_HEADERS = `sha256:${"2".repeat(64)}`;
const FP_FETCH_MANIFEST = `sha256:${"3".repeat(64)}`;
const FP_COMPARE_SNAPSHOT = `sha256:${"4".repeat(64)}`;

const EXPECTED_BELT = {
  format_version: 1,
  name: "release-audit",
  version: "2.1.0-rc.1+build.42",
  description: "Audit a static site release before publishing.",
  license: "CC-BY-4.0",
  tasks: [
    "audit static pages",
    "verify accessibility rules",
    "generate release notes",
  ],
  category: "testing-and-quality",
  items: [
    {
      kind: "skill",
      name: "site-audit",
      repo: "github.com/example-org/audit-skills",
      path: "skills/site-audit",
      commit: "0123456789abcdef0123456789abcdef01234567",
      found_on: ["registry.example", "catalog.example", "skills.example"],
    },
    {
      kind: "tool",
      server: "package-audit-tools",
      package: "npm:@example-org/audit-tools@1.2.3",
      tools: [
        { name: "check_links", fingerprint: FP_CHECK_LINKS },
        { name: "check_headers", fingerprint: FP_CHECK_HEADERS },
      ],
    },
    {
      kind: "tool",
      server: "remote-audit-tools",
      url: "https://tools.example.test/mcp/audit",
      tools: [
        { name: "fetch_manifest", fingerprint: FP_FETCH_MANIFEST },
        { name: "compare_snapshot", fingerprint: FP_COMPARE_SNAPSHOT },
      ],
    },
  ],
};

// Keys are intentionally ordered differently from orderedBelt() in YAML and JSON
// to verify field preservation independent of input key order.
const FULL_BELT_YAML = [
  "items:",
  "  - found_on:",
  "      - registry.example",
  "      - catalog.example",
  "      - skills.example",
  "    commit: 0123456789abcdef0123456789abcdef01234567",
  "    path: skills/site-audit",
  "    repo: github.com/example-org/audit-skills",
  "    name: site-audit",
  "    kind: skill",
  "  - tools:",
  `      - fingerprint: ${FP_CHECK_LINKS}`,
  "        name: check_links",
  `      - fingerprint: ${FP_CHECK_HEADERS}`,
  "        name: check_headers",
  "    package: npm:@example-org/audit-tools@1.2.3",
  "    server: package-audit-tools",
  "    kind: tool",
  "  - tools:",
  `      - fingerprint: ${FP_FETCH_MANIFEST}`,
  "        name: fetch_manifest",
  `      - fingerprint: ${FP_COMPARE_SNAPSHOT}`,
  "        name: compare_snapshot",
  "    url: https://tools.example.test/mcp/audit",
  "    server: remote-audit-tools",
  "    kind: tool",
  "category: testing-and-quality",
  "tasks:",
  "  - audit static pages",
  "  - verify accessibility rules",
  "  - generate release notes",
  "license: CC-BY-4.0",
  "description: Audit a static site release before publishing.",
  "version: 2.1.0-rc.1+build.42",
  "name: release-audit",
  "format_version: 1",
  "",
].join("\n");

const FULL_BELT_JSON = `${JSON.stringify(
  {
    name: EXPECTED_BELT.name,
    version: EXPECTED_BELT.version,
    format_version: EXPECTED_BELT.format_version,
    license: EXPECTED_BELT.license,
    description: EXPECTED_BELT.description,
    category: EXPECTED_BELT.category,
    tasks: EXPECTED_BELT.tasks,
    items: EXPECTED_BELT.items.map((item) => {
      if (item.kind === "skill") {
        return {
          name: item.name,
          kind: item.kind,
          found_on: item.found_on,
          commit: item.commit,
          path: item.path,
          repo: item.repo,
        };
      }
      if (item.package !== undefined) {
        return {
          tools: item.tools.map((tool) => ({
            fingerprint: tool.fingerprint,
            name: tool.name,
          })),
          package: item.package,
          server: item.server,
          kind: item.kind,
        };
      }
      return {
        tools: item.tools.map((tool) => ({
          fingerprint: tool.fingerprint,
          name: tool.name,
        })),
        url: item.url,
        server: item.server,
        kind: item.kind,
      };
    }),
  },
  null,
  2,
)}\n`;

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

test("preserves full portable belt metadata from YAML and JSON sources", () => {
  const fromYaml = buildBeltList([{ name: FILE_NAME, text: FULL_BELT_YAML }]);
  const fromJson = buildBeltList([{ name: FILE_NAME, text: FULL_BELT_JSON }]);

  assert.equal(fromYaml.ok, true);
  assert.equal(fromJson.ok, true);

  const parsedYaml = JSON.parse(fromYaml.text);
  const parsedJson = JSON.parse(fromJson.text);

  assert.equal(parsedYaml.list_version, 1);
  assert.equal(parsedJson.list_version, 1);
  assert.equal(parsedYaml.belts.length, 1);
  assert.equal(parsedJson.belts.length, 1);

  assert.equal(parsedYaml.belts[0].file, LIST_FILE_PATH);
  assert.equal(parsedJson.belts[0].file, LIST_FILE_PATH);

  assert.deepEqual(parsedYaml.belts[0].belt, EXPECTED_BELT);
  assert.deepEqual(parsedJson.belts[0].belt, EXPECTED_BELT);

  // Confirm ordered tasks, multiple found_on sources, separate server origins,
  // and tool fingerprints are preserved verbatim.
  const embedded = parsedYaml.belts[0].belt;
  assert.deepEqual(embedded.tasks, [
    "audit static pages",
    "verify accessibility rules",
    "generate release notes",
  ]);
  assert.deepEqual(embedded.items[0].found_on, [
    "registry.example",
    "catalog.example",
    "skills.example",
  ]);
  assert.equal(embedded.items[1].package, "npm:@example-org/audit-tools@1.2.3");
  assert.equal("url" in embedded.items[1], false);
  assert.equal(embedded.items[2].url, "https://tools.example.test/mcp/audit");
  assert.equal("package" in embedded.items[2], false);
  assert.deepEqual(embedded.items[1].tools, [
    { name: "check_links", fingerprint: FP_CHECK_LINKS },
    { name: "check_headers", fingerprint: FP_CHECK_HEADERS },
  ]);
  assert.deepEqual(embedded.items[2].tools, [
    { name: "fetch_manifest", fingerprint: FP_FETCH_MANIFEST },
    { name: "compare_snapshot", fingerprint: FP_COMPARE_SNAPSHOT },
  ]);
});

test("serializes unchanged inputs stably and assigns distinct digests to different source texts", () => {
  const firstYaml = buildBeltList([{ name: FILE_NAME, text: FULL_BELT_YAML }]);
  const secondYaml = buildBeltList([{ name: FILE_NAME, text: FULL_BELT_YAML }]);
  const firstJson = buildBeltList([{ name: FILE_NAME, text: FULL_BELT_JSON }]);
  const secondJson = buildBeltList([{ name: FILE_NAME, text: FULL_BELT_JSON }]);

  assert.equal(firstYaml.ok, true);
  assert.equal(secondYaml.ok, true);
  assert.equal(firstJson.ok, true);
  assert.equal(secondJson.ok, true);

  assert.equal(firstYaml.text, secondYaml.text);
  assert.equal(firstJson.text, secondJson.text);

  const yamlDigest = JSON.parse(firstYaml.text).belts[0].sha256;
  const jsonDigest = JSON.parse(firstJson.text).belts[0].sha256;
  assert.equal(yamlDigest, sha256(FULL_BELT_YAML));
  assert.equal(jsonDigest, sha256(FULL_BELT_JSON));
  assert.notEqual(yamlDigest, jsonDigest);

  // CRLF line endings normalize to the same source digest as LF.
  const crlfYaml = FULL_BELT_YAML.replaceAll("\n", "\r\n");
  const fromCrlf = buildBeltList([{ name: FILE_NAME, text: crlfYaml }]);
  assert.equal(fromCrlf.ok, true);
  assert.equal(fromCrlf.text, firstYaml.text);

  // Genuinely different source text yields a separate digest.
  const updatedYaml = FULL_BELT_YAML.replace(
    "Audit a static site release before publishing.",
    "Audit a static site release after staging checks.",
  );
  const fromUpdated = buildBeltList([{ name: FILE_NAME, text: updatedYaml }]);
  assert.equal(fromUpdated.ok, true);
  const updatedDigest = JSON.parse(fromUpdated.text).belts[0].sha256;
  assert.equal(updatedDigest, sha256(updatedYaml));
  assert.notEqual(updatedDigest, yamlDigest);
  assert.notEqual(updatedDigest, jsonDigest);
});

test("parsePublicBeltList preserves searchable stated fields for both YAML and JSON builds", () => {
  const fromYaml = buildBeltList([{ name: FILE_NAME, text: FULL_BELT_YAML }]);
  const fromJson = buildBeltList([{ name: FILE_NAME, text: FULL_BELT_JSON }]);
  assert.equal(fromYaml.ok, true);
  assert.equal(fromJson.ok, true);

  const yamlEntries = parsePublicBeltList(fromYaml.text);
  const jsonEntries = parsePublicBeltList(fromJson.text);
  assert.deepEqual(yamlEntries, jsonEntries);
  assert.equal(yamlEntries.length, 1);

  const entry = yamlEntries[0];
  assert.deepEqual(entry, {
    id: `belt:${JSON.stringify(["public-list", LIST_FILE_PATH])}`,
    name: "release-audit",
    version: "2.1.0-rc.1+build.42",
    description: "Audit a static site release before publishing.",
    kind: { value: "belt", origin: "stated" },
    sources: { value: ["public-belt-list"], origin: "stated" },
    tasks: {
      value: [
        { verb: "audit", object: "static pages" },
        { verb: "verify", object: "accessibility rules" },
        { verb: "generate", object: "release notes" },
      ],
      origin: "stated",
    },
    category: { value: "testing-and-quality", origin: "stated" },
    sourceCategories: ["testing-and-quality"],
    private: false,
    mayBeSaved: true,
  });

  const byTask = searchIndex(yamlEntries, {
    filters: { kind: "belt", task: "verify accessibility" },
  });
  assert.deepEqual(
    byTask.hits.map((hit) => hit.id),
    [entry.id],
  );

  const byCategory = searchIndex(yamlEntries, {
    filters: { category: "testing-and-quality" },
  });
  assert.deepEqual(
    byCategory.hits.map((hit) => hit.id),
    [entry.id],
  );

  const byDescription = searchIndex(yamlEntries, {
    text: "static site release",
  });
  assert.deepEqual(
    byDescription.hits.map((hit) => hit.id),
    [entry.id],
  );
});
