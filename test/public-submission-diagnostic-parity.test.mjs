import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import {
  PUBLIC_BELT_LICENSE,
  checkPublicBelt,
  checkPublicBeltForSubmission,
} from "../packages/core/src/public-belt-file.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const BAD_FINGERPRINT = `sha256:${"z".repeat(16)}`;

function formatListProblem(fileName, problem) {
  return {
    file: `belts/${fileName}`,
    message: `line ${problem.line} (${problem.field}): ${problem.message}${problem.fix ? ` ${problem.fix}` : ""}`,
  };
}

function makeSkillItem(name, path = `skills/${name}`) {
  return [
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: ${path}`,
    `    commit: ${VALID_COMMIT}`,
  ];
}

function makeToolItem({
  server,
  packageName,
  url,
  tools = [{ name: "inspect", fingerprint: VALID_FINGERPRINT }],
}) {
  const lines = ["  - kind: tool", `    server: ${server}`];
  if (packageName !== undefined) lines.push(`    package: ${packageName}`);
  if (url !== undefined) lines.push(`    url: ${url}`);
  lines.push("    tools:");
  for (const tool of tools) {
    lines.push(`      - name: ${tool.name}`);
    lines.push(`        fingerprint: ${tool.fingerprint}`);
  }
  return lines;
}

function makeBeltYaml({
  name,
  version = "1.0.0",
  description = "Synthetic test belt.",
  license = PUBLIC_BELT_LICENSE,
  category = "testing-and-quality",
  tasks = ["verify belt diagnostics"],
  items,
}) {
  const lines = ["format_version: 1", `name: ${name}`, `version: "${version}"`];
  if (description !== undefined) lines.push(`description: ${description}`);
  if (license !== undefined) lines.push(`license: ${license}`);
  if (category !== undefined) lines.push(`category: ${category}`);
  if (tasks !== undefined) {
    lines.push("tasks:");
    for (const task of tasks) lines.push(`  - ${task}`);
  }
  lines.push("items:");
  for (const item of items) lines.push(...item);
  return `${lines.join("\n")}\n`;
}

function makeValidMixedBelt(
  name = "alpha-mixed",
  category = "testing-and-quality",
) {
  return makeBeltYaml({
    name,
    category,
    items: [
      makeSkillItem("site-check"),
      makeToolItem({
        server: "site-tools",
        packageName: "npm:@example-org/site-tools@1.2.3",
        tools: [{ name: "check_links", fingerprint: VALID_FINGERPRINT }],
      }),
    ],
  });
}

function lineNumberOf(text, prefix) {
  const index = text.split("\n").findIndex((line) => line.startsWith(prefix));
  assert.ok(
    index >= 0,
    `expected line starting with ${JSON.stringify(prefix)}`,
  );
  return index + 1;
}

function assertPortableParity(fileName, text) {
  const single = checkPublicBelt(fileName, text);
  const submission = checkPublicBeltForSubmission(fileName, text);
  const collection = buildBeltList([{ name: fileName, text }]);

  assert.equal(single.ok, false);
  assert.equal(submission.ok, false);
  assert.equal(collection.ok, false);
  assert.deepEqual(submission, single);
  assert.deepEqual(
    collection.problems,
    single.problems.map((problem) => formatListProblem(fileName, problem)),
  );
  return single.problems;
}

test("valid mixed belt passes single-file, submission, and collection checks", () => {
  const fileName = "alpha-mixed.yaml";
  const text = makeValidMixedBelt();

  const portable = readBelt(text, "portable");
  const single = checkPublicBelt(fileName, text);
  const submission = checkPublicBeltForSubmission(fileName, text);
  const collection = buildBeltList([{ name: fileName, text }]);

  assert.equal(portable.ok, true);
  assert.deepEqual(single, portable);
  assert.deepEqual(submission, single);
  assert.equal(collection.ok, true);
  assert.equal(collection.list.list_version, 1);
  assert.equal(collection.list.belts.length, 1);
  assert.equal(collection.list.belts[0].file, `belts/${fileName}`);
  assert.equal(
    collection.list.belts[0].sha256,
    createHash("sha256").update(text, "utf8").digest("hex"),
  );
  assert.deepEqual(collection.list.belts[0].belt, single.belt);
});

test("filename mismatch reports the same file and name line in all checks", () => {
  const fileName = "expected-name.yaml";
  const text = makeValidMixedBelt("different-name");
  const nameLine = lineNumberOf(text, "name:");

  const problems = assertPortableParity(fileName, text);
  assert.deepEqual(
    problems.map((problem) => ({ field: problem.field, line: problem.line })),
    [{ field: "name", line: nameLine }],
  );
});

test("wrong licence reports the same file and license line in all checks", () => {
  const fileName = "wrong-license.yaml";
  const text = makeBeltYaml({
    name: "wrong-license",
    license: "MIT",
    items: [
      makeToolItem({
        server: "docs-tools",
        url: "https://example.org/mcp",
      }),
    ],
  });
  const licenseLine = lineNumberOf(text, "license:");

  const problems = assertPortableParity(fileName, text);
  assert.deepEqual(
    problems.map((problem) => ({ field: problem.field, line: problem.line })),
    [{ field: "license", line: licenseLine }],
  );
  assert.match(problems[0].message, /CC-BY-4\.0/);
});

test("unknown category fails only submission checks while single-file and collection accept it", () => {
  const fileName = "unknown-category.yaml";
  const unknownCategory = "web-development";
  assert.ok(!CATEGORIES.includes(unknownCategory));

  const text = makeValidMixedBelt("unknown-category", unknownCategory);
  const categoryLine = lineNumberOf(text, "category:");

  const portable = readBelt(text, "portable");
  const single = checkPublicBelt(fileName, text);
  const submission = checkPublicBeltForSubmission(fileName, text);
  const collection = buildBeltList([{ name: fileName, text }]);

  assert.equal(portable.ok, true);
  assert.equal(single.ok, true);
  assert.equal(collection.ok, true);
  assert.equal(collection.list.belts[0].belt.category, unknownCategory);

  assert.equal(submission.ok, false);
  assert.deepEqual(
    submission.problems.map((problem) => ({
      field: problem.field,
      line: problem.line,
    })),
    [{ field: "category", line: categoryLine }],
  );
  assert.match(submission.problems[0].message, /supported category/);
});

test("unknown category alongside wrong licence stays submission-only while license fails all checks", () => {
  const fileName = "license-and-category.yaml";
  const text = makeBeltYaml({
    name: "license-and-category",
    license: "Apache-2.0",
    category: "not-a-category",
    items: [
      makeToolItem({
        server: "site-tools",
        url: "https://example.org/mcp",
      }),
    ],
  });
  const licenseLine = lineNumberOf(text, "license:");
  const categoryLine = lineNumberOf(text, "category:");

  const single = checkPublicBelt(fileName, text);
  const submission = checkPublicBeltForSubmission(fileName, text);
  const collection = buildBeltList([{ name: fileName, text }]);

  assert.equal(single.ok, false);
  assert.equal(submission.ok, false);
  assert.equal(collection.ok, false);

  assert.deepEqual(
    single.problems.map((problem) => ({
      field: problem.field,
      line: problem.line,
    })),
    [{ field: "license", line: licenseLine }],
  );
  assert.deepEqual(
    collection.problems,
    single.problems.map((problem) => formatListProblem(fileName, problem)),
  );
  assert.deepEqual(
    submission.problems.map((problem) => ({
      field: problem.field,
      line: problem.line,
    })),
    [
      { field: "license", line: licenseLine },
      { field: "category", line: categoryLine },
    ],
  );
});

test("local server without an address fails portable, submission, and collection checks identically", () => {
  const fileName = "no-origin.yaml";
  const text = makeBeltYaml({
    name: "no-origin",
    items: [
      makeSkillItem("first-skill"),
      makeToolItem({
        server: "local-only",
      }),
    ],
  });
  const itemLine = lineNumberOf(text, "  - kind: tool");

  assert.equal(readBelt(text, "local").ok, true);
  const problems = assertPortableParity(fileName, text);
  assert.deepEqual(
    problems.map((problem) => ({ field: problem.field, line: problem.line })),
    [{ field: "items[1]", line: itemLine }],
  );
  assert.match(problems[0].message, /require an origin/);
});

test("invalid tool fingerprint reports the same file and field location in all checks", () => {
  const fileName = "bad-fingerprint.yaml";
  const text = makeBeltYaml({
    name: "bad-fingerprint",
    items: [
      makeToolItem({
        server: "check-tools",
        packageName: "npm:@example-org/check-tools@1.0.0",
        tools: [
          { name: "ok_tool", fingerprint: VALID_FINGERPRINT },
          { name: "bad_tool", fingerprint: BAD_FINGERPRINT },
        ],
      }),
    ],
  });
  const fingerprintLine = lineNumberOf(
    text,
    `        fingerprint: ${BAD_FINGERPRINT}`,
  );

  const problems = assertPortableParity(fileName, text);
  assert.deepEqual(
    problems.map((problem) => ({ field: problem.field, line: problem.line })),
    [{ field: "items[0].tools[1].fingerprint", line: fingerprintLine }],
  );
  assert.match(problems[0].fix, /sha256:/);
});

test("multiple files with the same error at different item positions stay attributable in collection output", () => {
  const missingOriginAtZero = {
    name: "origin-pos-0.yaml",
    text: makeBeltYaml({
      name: "origin-pos-0",
      items: [
        makeToolItem({ server: "unaddressed-zero" }),
        makeSkillItem("trailing-skill"),
      ],
    }),
  };
  const missingOriginAtTwo = {
    name: "origin-pos-2.yaml",
    text: makeBeltYaml({
      name: "origin-pos-2",
      items: [
        makeSkillItem("first-skill"),
        makeToolItem({
          server: "addressed-one",
          url: "https://example.org/mcp",
        }),
        makeToolItem({ server: "unaddressed-two" }),
      ],
    }),
  };
  const badFingerprintAtZeroZero = {
    name: "fp-pos-0-0.yaml",
    text: makeBeltYaml({
      name: "fp-pos-0-0",
      items: [
        makeToolItem({
          server: "alpha-tools",
          packageName: "npm:@example-org/alpha-tools@1.0.0",
          tools: [{ name: "broken_first", fingerprint: BAD_FINGERPRINT }],
        }),
      ],
    }),
  };
  const badFingerprintAtOneOne = {
    name: "fp-pos-1-1.yaml",
    text: makeBeltYaml({
      name: "fp-pos-1-1",
      items: [
        makeSkillItem("prep-skill"),
        makeToolItem({
          server: "beta-tools",
          url: "https://example.org/beta",
          tools: [
            { name: "healthy_first", fingerprint: VALID_FINGERPRINT },
            { name: "broken_second", fingerprint: BAD_FINGERPRINT },
          ],
        }),
      ],
    }),
  };
  const validBelt = {
    name: "zz-valid-mixed.yaml",
    text: makeValidMixedBelt("zz-valid-mixed"),
  };

  // Intentionally pass files unsorted to confirm deterministic code-unit attribution.
  const collection = buildBeltList([
    validBelt,
    missingOriginAtTwo,
    badFingerprintAtOneOne,
    missingOriginAtZero,
    badFingerprintAtZeroZero,
  ]);
  assert.equal(collection.ok, false);

  const expectedOrdered = [
    badFingerprintAtZeroZero,
    badFingerprintAtOneOne,
    missingOriginAtZero,
    missingOriginAtTwo,
  ].flatMap((entry) => {
    const single = checkPublicBelt(entry.name, entry.text);
    const submission = checkPublicBeltForSubmission(entry.name, entry.text);
    assert.equal(single.ok, false);
    assert.deepEqual(submission, single);
    return single.problems.map((problem) =>
      formatListProblem(entry.name, problem),
    );
  });

  assert.deepEqual(collection.problems, expectedOrdered);

  const byFile = new Map(
    collection.problems.map((problem) => [problem.file, problem.message]),
  );
  assert.equal(byFile.has("belts/zz-valid-mixed.yaml"), false);
  assert.match(
    byFile.get("belts/fp-pos-0-0.yaml"),
    /\(items\[0\]\.tools\[0\]\.fingerprint\)/,
  );
  assert.match(
    byFile.get("belts/fp-pos-1-1.yaml"),
    /\(items\[1\]\.tools\[1\]\.fingerprint\)/,
  );
  assert.match(byFile.get("belts/origin-pos-0.yaml"), /\(items\[0\]\)/);
  assert.match(byFile.get("belts/origin-pos-2.yaml"), /\(items\[2\]\)/);

  assert.notEqual(
    lineNumberOf(missingOriginAtZero.text, "  - kind: tool"),
    lineNumberOf(missingOriginAtTwo.text, "    server: unaddressed-two") - 1,
  );
  assert.notEqual(
    lineNumberOf(
      badFingerprintAtZeroZero.text,
      `        fingerprint: ${BAD_FINGERPRINT}`,
    ),
    lineNumberOf(
      badFingerprintAtOneOne.text,
      `        fingerprint: ${BAD_FINGERPRINT}`,
    ),
  );
});

test("CRLF line endings preserve diagnostic parity across single-file, submission, and collection checks", () => {
  const fileName = "crlf-no-origin.yaml";
  const lfText = makeBeltYaml({
    name: "crlf-no-origin",
    items: [makeToolItem({ server: "local-only" })],
  });
  const crlfText = lfText.replace(/\n/g, "\r\n");

  const lfProblems = assertPortableParity(fileName, lfText);
  const crlfProblems = assertPortableParity(fileName, crlfText);
  assert.deepEqual(crlfProblems, lfProblems);
});
