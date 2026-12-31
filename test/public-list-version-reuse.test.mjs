import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { reviewPublicListVersionReuse } from "../packages/core/src/public-list-version-reuse.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_A = `sha256:${"1".repeat(64)}`;
const FP_B = `sha256:${"2".repeat(64)}`;

function build(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true);
  return result.list;
}

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

function skillBeltYaml({
  name,
  version = "1.0.0",
  description = `Synthetic ${name} belt.`,
  license = "CC-BY-4.0",
  tasks = ["check links"],
  category = "testing-and-quality",
  commit = COMMIT_A,
  path = `skills/${name}`,
  foundOn,
  comment,
  quoteCommit = false,
} = {}) {
  const lines = [];
  if (comment !== undefined) lines.push(`# ${comment}`);
  lines.push(
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    `license: ${license}`,
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    `category: ${category}`,
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/sample-skills",
    `    path: ${path}`,
    `    commit: ${quoteCommit ? `"${commit}"` : commit}`,
  );
  if (foundOn !== undefined) {
    lines.push("    found_on:", ...foundOn.map((entry) => `      - ${entry}`));
  }
  lines.push("");
  return lines.join("\n");
}

function toolBeltYaml({
  name,
  version = "1.0.0",
  description = `Synthetic ${name} tool belt.`,
  license = "CC-BY-4.0",
  tasks = ["inspect packages"],
  category = "software-development",
  server = `${name}-server`,
  pkg = `npm:@example-org/${name}-tools@1.2.3`,
  url,
  tools = [{ name: "scan_item", fingerprint: FP_A }],
} = {}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    `license: ${license}`,
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    `category: ${category}`,
    "items:",
    "  - kind: tool",
    `    server: ${server}`,
  ];
  if (pkg !== undefined) lines.push(`    package: ${pkg}`);
  if (url !== undefined) lines.push(`    url: ${url}`);
  lines.push("    tools:");
  for (const tool of tools) {
    lines.push(
      `      - name: ${tool.name}`,
      `        fingerprint: ${tool.fingerprint}`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

test("simultaneous edits across several belts are classified in stable order", async (t) => {
  const previousFiles = [
    { name: "echo.yaml", text: skillBeltYaml({ name: "echo" }) },
    { name: "delta.yaml", text: skillBeltYaml({ name: "delta" }) },
    { name: "charlie.yaml", text: skillBeltYaml({ name: "charlie" }) },
    { name: "bravo.yaml", text: toolBeltYaml({ name: "bravo" }) },
    { name: "alpha.yaml", text: skillBeltYaml({ name: "alpha" }) },
  ];
  const nextFiles = [
    { name: "echo.yaml", text: skillBeltYaml({ name: "echo" }) },
    {
      name: "delta.yaml",
      text: skillBeltYaml({ name: "delta", comment: "reviewer note only" }),
    },
    {
      name: "charlie.yaml",
      text: skillBeltYaml({
        name: "charlie",
        description: "Updated discovery description.",
        tasks: ["verify site links"],
        category: "documents-and-files",
      }),
    },
    {
      name: "bravo.yaml",
      text: toolBeltYaml({
        name: "bravo",
        tools: [{ name: "scan_item", fingerprint: FP_B }],
      }),
    },
    {
      name: "alpha.yaml",
      text: skillBeltYaml({ name: "alpha", commit: COMMIT_B }),
    },
  ];

  const previous = deepFreeze(build(previousFiles));
  const next = deepFreeze(build(nextFiles));
  const review = reviewPublicListVersionReuse(previous, next);

  assert.deepEqual(
    review.reusedVersions.map((item) => ({
      file: item.file,
      name: item.name,
      version: item.version,
      changedGroups: item.changedGroups,
    })),
    [
      {
        file: "belts/alpha.yaml",
        name: "alpha",
        version: "1.0.0",
        changedGroups: ["member_pins"],
      },
      {
        file: "belts/bravo.yaml",
        name: "bravo",
        version: "1.0.0",
        changedGroups: ["tool_definitions"],
      },
      {
        file: "belts/charlie.yaml",
        name: "charlie",
        version: "1.0.0",
        changedGroups: ["discovery_metadata"],
      },
    ],
  );
  assert.deepEqual(
    review.sourceOnlyChanges.map((item) => ({
      file: item.file,
      name: item.name,
      version: item.version,
    })),
    [{ file: "belts/delta.yaml", name: "delta", version: "1.0.0" }],
  );

  for (const entry of [...review.reusedVersions, ...review.sourceOnlyChanges]) {
    assert.equal(entry.previousFile, entry.file);
    assert.notEqual(entry.previousSha256, entry.nextSha256);
  }

  await t.test("reverse input file order yields identical review", () => {
    const reversedReview = reviewPublicListVersionReuse(
      build([...previousFiles].reverse()),
      build([...nextFiles].reverse()),
    );
    assert.deepEqual(reversedReview, review);
  });
});

test("formatting-only edits are separated from content reuse", async (t) => {
  const baseline = [
    { name: "alpha.yaml", text: skillBeltYaml({ name: "alpha" }) },
  ];
  const previous = build(baseline);

  await t.test("comment-only edit is source-only", () => {
    const next = build([
      {
        name: "alpha.yaml",
        text: skillBeltYaml({ name: "alpha", comment: "harmless comment" }),
      },
    ]);
    const review = reviewPublicListVersionReuse(previous, next);
    assert.deepEqual(review.reusedVersions, []);
    assert.equal(review.sourceOnlyChanges.length, 1);
    assert.equal(review.sourceOnlyChanges[0].file, "belts/alpha.yaml");
  });

  await t.test("YAML quoting edit is source-only", () => {
    const next = build([
      {
        name: "alpha.yaml",
        text: skillBeltYaml({ name: "alpha", quoteCommit: true }),
      },
    ]);
    const review = reviewPublicListVersionReuse(previous, next);
    assert.deepEqual(review.reusedVersions, []);
    assert.equal(review.sourceOnlyChanges.length, 1);
  });

  await t.test("CRLF-only line ending conversion produces no findings", () => {
    const next = build([
      {
        name: "alpha.yaml",
        text: baseline[0].text.replaceAll("\n", "\r\n"),
      },
    ]);
    const review = reviewPublicListVersionReuse(previous, next);
    assert.deepEqual(review, { reusedVersions: [], sourceOnlyChanges: [] });
  });
});

test("normal version bump is not flagged as version reuse", () => {
  const previous = build([
    { name: "alpha.yaml", text: skillBeltYaml({ name: "alpha" }) },
  ]);
  const next = build([
    {
      name: "alpha.yaml",
      text: skillBeltYaml({
        name: "alpha",
        version: "1.1.0",
        commit: COMMIT_B,
        description: "Updated for 1.1.0.",
      }),
    },
  ]);

  const review = reviewPublicListVersionReuse(previous, next);
  assert.deepEqual(review, { reusedVersions: [], sourceOnlyChanges: [] });
});

test("removal and reappearance across snapshots", () => {
  const alphaV1 = {
    name: "alpha.yaml",
    text: skillBeltYaml({ name: "alpha", commit: COMMIT_A }),
  };
  const bravo = {
    name: "bravo.yaml",
    text: skillBeltYaml({ name: "bravo" }),
  };
  const alphaReappearedSame = {
    name: "alpha.yaml",
    text: skillBeltYaml({ name: "alpha", commit: COMMIT_A }),
  };
  const alphaReappearedChanged = {
    name: "alpha.yaml",
    text: skillBeltYaml({ name: "alpha", commit: COMMIT_B }),
  };

  const list1 = build([alphaV1, bravo]);
  const list2Removed = build([bravo]);
  const list3Same = build([alphaReappearedSame, bravo]);
  const list3Changed = build([alphaReappearedChanged, bravo]);

  assert.deepEqual(reviewPublicListVersionReuse(list1, list2Removed), {
    reusedVersions: [],
    sourceOnlyChanges: [],
  });
  assert.deepEqual(reviewPublicListVersionReuse(list2Removed, list3Same), {
    reusedVersions: [],
    sourceOnlyChanges: [],
  });
  assert.deepEqual(reviewPublicListVersionReuse(list1, list3Same), {
    reusedVersions: [],
    sourceOnlyChanges: [],
  });

  const directReview = reviewPublicListVersionReuse(list1, list3Changed);
  assert.deepEqual(
    directReview.reusedVersions.map((item) => ({
      file: item.file,
      version: item.version,
      changedGroups: item.changedGroups,
    })),
    [
      {
        file: "belts/alpha.yaml",
        version: "1.0.0",
        changedGroups: ["member_pins"],
      },
    ],
  );
  assert.deepEqual(directReview.sourceOnlyChanges, []);
});

test("changed tool fingerprint under an unchanged package flags only tool_definitions", async (t) => {
  const pkg = "npm:@example-org/pinned-tools@1.2.3";
  const previous = build([
    {
      name: "tools.yaml",
      text: toolBeltYaml({
        name: "tools",
        pkg,
        tools: [{ name: "check_links", fingerprint: FP_A }],
      }),
    },
  ]);

  await t.test("fingerprint edit alone", () => {
    const next = build([
      {
        name: "tools.yaml",
        text: toolBeltYaml({
          name: "tools",
          pkg,
          tools: [{ name: "check_links", fingerprint: FP_B }],
        }),
      },
    ]);
    const review = reviewPublicListVersionReuse(previous, next);
    assert.deepEqual(review.sourceOnlyChanges, []);
    assert.equal(review.reusedVersions.length, 1);
    assert.deepEqual(review.reusedVersions[0].changedGroups, [
      "tool_definitions",
    ]);
  });

  await t.test("package edit alone flags member_pins only", () => {
    const next = build([
      {
        name: "tools.yaml",
        text: toolBeltYaml({
          name: "tools",
          pkg: "npm:@example-org/pinned-tools@1.2.4",
          tools: [{ name: "check_links", fingerprint: FP_A }],
        }),
      },
    ]);
    const review = reviewPublicListVersionReuse(previous, next);
    assert.equal(review.reusedVersions.length, 1);
    assert.deepEqual(review.reusedVersions[0].changedGroups, ["member_pins"]);
  });

  await t.test("tool order change flags tool_definitions", () => {
    const orderedPrev = build([
      {
        name: "tools.yaml",
        text: toolBeltYaml({
          name: "tools",
          pkg,
          tools: [
            { name: "first_tool", fingerprint: FP_A },
            { name: "second_tool", fingerprint: FP_B },
          ],
        }),
      },
    ]);
    const orderedNext = build([
      {
        name: "tools.yaml",
        text: toolBeltYaml({
          name: "tools",
          pkg,
          tools: [
            { name: "second_tool", fingerprint: FP_B },
            { name: "first_tool", fingerprint: FP_A },
          ],
        }),
      },
    ]);
    const review = reviewPublicListVersionReuse(orderedPrev, orderedNext);
    assert.equal(review.reusedVersions.length, 1);
    assert.deepEqual(review.reusedVersions[0].changedGroups, [
      "tool_definitions",
    ]);
  });
});

test("license, found_on, and multi-group edits report sorted groups", () => {
  const previous = build([
    {
      name: "alpha.yaml",
      text: skillBeltYaml({
        name: "alpha",
        license: "CC-BY-4.0",
        foundOn: ["claude"],
      }),
    },
  ]);
  const next = structuredClone(previous);
  next.belts[0].belt.license = "MIT";
  next.belts[0].belt.description = "Changed description.";
  next.belts[0].belt.items[0].found_on = ["codex"];
  next.belts[0].belt.items[0].commit = COMMIT_B;

  const review = reviewPublicListVersionReuse(previous, next);
  assert.equal(review.reusedVersions.length, 1);
  assert.deepEqual(review.reusedVersions[0].changedGroups, [
    "discovery_metadata",
    "license",
    "member_pins",
  ]);
});

test("rejects invalid public list inputs", () => {
  const valid = build([
    { name: "alpha.yaml", text: skillBeltYaml({ name: "alpha" }) },
  ]);

  assert.throws(
    () => reviewPublicListVersionReuse({ list_version: 2, belts: [] }, valid),
    TypeError,
  );
  assert.throws(
    () => reviewPublicListVersionReuse(valid, { list_version: 1 }),
    TypeError,
  );
  assert.throws(
    () =>
      reviewPublicListVersionReuse(
        { list_version: 1, belts: [...valid.belts, ...valid.belts] },
        valid,
      ),
    TypeError,
  );
});
