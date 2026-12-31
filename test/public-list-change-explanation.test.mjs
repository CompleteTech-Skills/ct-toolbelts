import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { explainPublicListChanges } from "../packages/core/src/public-list-change-explanation.ts";

function belt(
  name,
  {
    version = "1.0.0",
    description,
    commit = "a".repeat(40),
    task = "check sites",
  } = {},
) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    ...(description ? [`description: ${description}`] : []),
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${task}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example/site-check",
    "    path: skills/site-check",
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

function snapshot(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.text;
}

function toolBelt({
  packageName = "npm:@example/tools@1.0.0",
  toolOrder = ["one", "two"],
} = {}) {
  const tools = {
    one: "1".repeat(64),
    two: "2".repeat(64),
  };
  return [
    "format_version: 1",
    "name: tools",
    "version: 1.0.0",
    "license: CC-BY-4.0",
    "tasks:",
    "  - check tools",
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: example-tools",
    `    package: ${packageName}`,
    "    tools:",
    ...toolOrder.flatMap((name) => [
      `      - name: ${name}`,
      `        fingerprint: sha256:${tools[name]}`,
    ]),
    "",
  ].join("\n");
}

function skillOrderBelt(names) {
  return [
    "format_version: 1",
    "name: skills",
    "version: 1.0.0",
    "license: CC-BY-4.0",
    "tasks:",
    "  - check skills",
    "category: testing-and-quality",
    "items:",
    ...names.flatMap((name) => [
      "  - kind: skill",
      `    name: ${name}`,
      `    repo: github.com/example/${name}`,
      `    path: skills/${name}`,
      `    commit: "${String(name === "first" ? 1 : 2).repeat(40)}"`,
    ]),
    "",
  ].join("\n");
}

test("explains mixed file and belt changes deterministically", () => {
  const previous = snapshot([
    { name: "alpha.yaml", text: belt("alpha") },
    { name: "bravo.yaml", text: belt("bravo") },
    { name: "charlie.yaml", text: belt("charlie") },
  ]);
  const currentFiles = [
    { name: "delta.yaml", text: belt("delta") },
    // A new pin at the same belt version is still an item edit.
    { name: "alpha.yaml", text: belt("alpha", { commit: "b".repeat(40) }) },
    // Comment-only source changes leave the parsed belt untouched.
    { name: "charlie.yaml", text: `# editorial note\n${belt("charlie")}` },
  ];

  const result = explainPublicListChanges(previous, currentFiles);
  assert.equal(result.status, "changed");
  assert.deepEqual(
    result.added.map((entry) => entry.file),
    ["belts/delta.yaml"],
  );
  assert.deepEqual(
    result.removed.map((entry) => entry.file),
    ["belts/bravo.yaml"],
  );
  assert.deepEqual(
    result.changed.map((entry) => entry.file),
    ["belts/alpha.yaml", "belts/charlie.yaml"],
  );
  const alpha = result.changed.find(
    (entry) => entry.file === "belts/alpha.yaml",
  );
  assert.equal(alpha?.sourceDigestChanged, true);
  assert.equal(alpha?.beltChange, "items");
  assert.equal(alpha?.sameVersion, true);
  assert.equal(alpha?.pinChanged, true);
  const charlie = result.changed.find(
    (entry) => entry.file === "belts/charlie.yaml",
  );
  assert.equal(charlie?.sourceDigestChanged, true);
  assert.equal(charlie?.beltChange, "text-only");
});

test("input ordering does not affect explanation ordering", () => {
  const previous = snapshot([
    { name: "a.yaml", text: belt("a") },
    { name: "b.yaml", text: belt("b") },
  ]);
  const files = [
    { name: "z.yaml", text: belt("z") },
    { name: "b.yaml", text: belt("b", { description: "Updated metadata." }) },
    { name: "a.yaml", text: belt("a") },
  ];
  assert.deepEqual(
    explainPublicListChanges(previous, files),
    explainPublicListChanges(previous, [...files].reverse()),
  );
  const result = explainPublicListChanges(previous, files);
  assert.equal(result.status, "changed");
  assert.equal(result.changed[0]?.beltChange, "metadata");
});

test("CRLF normalization produces no change", () => {
  const text = belt("alpha");
  const previous = snapshot([{ name: "alpha.yaml", text }]);
  const result = explainPublicListChanges(previous, [
    { name: "alpha.yaml", text: text.replaceAll("\n", "\r\n") },
  ]);
  assert.deepEqual(result, {
    status: "unchanged",
    added: [],
    removed: [],
    changed: [],
  });
});

test("malformed and unsupported previous snapshots are reported separately from empty", () => {
  const empty = snapshot([]);
  assert.equal(explainPublicListChanges(empty, []).status, "unchanged");
  const malformed = explainPublicListChanges("{not json", []);
  assert.equal(malformed.status, "invalid");
  if (malformed.status === "invalid")
    assert.match(malformed.message, /JSON|public/i);
  const unsupported = explainPublicListChanges(
    JSON.stringify({ list_version: 2, belts: [] }),
    [],
  );
  assert.equal(unsupported.status, "invalid");
  if (unsupported.status === "invalid")
    assert.match(unsupported.message, /unsupported/i);
});

test("invalid fresh source input is not described as an empty list", () => {
  const result = explainPublicListChanges(snapshot([]), [
    { name: "broken.yaml", text: "format_version: 2\n" },
  ]);
  assert.equal(result.status, "invalid");
});

test("package changes are reported as pin changes even when tool fingerprints stay fixed", () => {
  const previous = snapshot([{ name: "tools.yaml", text: toolBelt() }]);
  const result = explainPublicListChanges(previous, [
    {
      name: "tools.yaml",
      text: toolBelt({ packageName: "npm:@example/tools@2.0.0" }),
    },
  ]);
  assert.equal(result.status, "changed");
  assert.equal(result.changed[0]?.pinChanged, true);
});

test("tool ordering does not count as a pin change", () => {
  const previous = snapshot([{ name: "tools.yaml", text: toolBelt() }]);
  const result = explainPublicListChanges(previous, [
    { name: "tools.yaml", text: toolBelt({ toolOrder: ["two", "one"] }) },
  ]);
  assert.equal(result.status, "changed");
  assert.equal(result.changed[0]?.beltChange, "items");
  assert.equal(result.changed[0]?.pinChanged, false);
});

test("belt item ordering does not count as a pin change", () => {
  const previous = snapshot([
    { name: "skills.yaml", text: skillOrderBelt(["first", "second"]) },
  ]);
  const result = explainPublicListChanges(previous, [
    { name: "skills.yaml", text: skillOrderBelt(["second", "first"]) },
  ]);
  assert.equal(result.status, "changed");
  assert.equal(result.changed[0]?.beltChange, "items");
  assert.equal(result.changed[0]?.pinChanged, false);
});

test("snapshot object key ordering does not count as a belt change", () => {
  const canonical = JSON.parse(
    snapshot([{ name: "alpha.yaml", text: belt("alpha") }]),
  );
  const entry = canonical.belts[0];
  canonical.belts[0] = {
    belt: Object.fromEntries(
      Object.entries(entry.belt)
        .reverse()
        .map(([key, value]) => [
          key,
          key === "items"
            ? value.map((item) =>
                Object.fromEntries(Object.entries(item).reverse()),
              )
            : value,
        ]),
    ),
    sha256: entry.sha256,
    file: entry.file,
  };
  const result = explainPublicListChanges(JSON.stringify(canonical), [
    { name: "alpha.yaml", text: belt("alpha") },
  ]);
  assert.deepEqual(result, {
    status: "unchanged",
    added: [],
    removed: [],
    changed: [],
  });
});
