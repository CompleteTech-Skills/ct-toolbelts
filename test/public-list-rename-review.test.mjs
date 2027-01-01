import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { reviewPublicListRename } from "../packages/core/src/public-list-rename-review.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;

function yaml(
  name,
  { task = "review documentation", fingerprint = FINGERPRINT } = {},
) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    "description: Review public documentation.",
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${task}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: docs",
    "    package: npm:@example/docs@1.0.0",
    "    tools:",
    "      - name: check_docs",
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
}

function build(entries) {
  const result = buildBeltList(
    entries.map(([name, options]) => ({
      name: `${name}.yaml`,
      text: yaml(name, options),
    })),
  );
  assert.equal(
    result.ok,
    true,
    result.ok ? "" : JSON.stringify(result.problems),
  );
  return result;
}

test("reports an unambiguous rename with both file names and ignores line endings", async (t) => {
  const old = build([["alpha"]]);
  const fresh = build([["gamma"]]);
  const review = reviewPublicListRename(old.text, old.list, fresh);
  assert.equal(review.current, false);
  assert.deepEqual(review.possibleRenames, [
    {
      previousFile: "belts/alpha.yaml",
      file: "belts/gamma.yaml",
      previousName: "alpha",
      name: "gamma",
      ambiguous: false,
    },
  ]);

  const crlf = { ...fresh, text: fresh.text.replaceAll("\n", "\r\n") };
  assert.equal(isListCurrent(fresh.text, crlf.text), true);
  assert.equal(
    reviewPublicListRename(fresh.text, fresh.list, crlf).current,
    true,
  );
});

test("requires all structured data other than the belt name to match", () => {
  const old = build([["alpha"]]);
  const changedFingerprint = build([
    ["gamma", { fingerprint: `sha256:${"b".repeat(64)}` }],
  ]);
  const changedTask = build([["delta", { task: "publish release notes" }]]);
  assert.deepEqual(
    reviewPublicListRename(old.text, old.list, changedFingerprint)
      .possibleRenames,
    [],
  );
  assert.deepEqual(
    reviewPublicListRename(old.text, old.list, changedTask).possibleRenames,
    [],
  );
});

test("keeps several identical rename candidates explicit and deterministic", () => {
  const old = build([["alpha"], ["bravo"]]);
  const fresh = build([["charlie"], ["delta"]]);
  const review = reviewPublicListRename(old.text, old.list, fresh);
  assert.equal(review.possibleRenames.length, 4);
  assert.ok(review.possibleRenames.every((candidate) => candidate.ambiguous));
  assert.deepEqual(
    review.possibleRenames.map(({ previousFile, file }) => [
      previousFile,
      file,
    ]),
    [
      ["belts/alpha.yaml", "belts/charlie.yaml"],
      ["belts/alpha.yaml", "belts/delta.yaml"],
      ["belts/bravo.yaml", "belts/charlie.yaml"],
      ["belts/bravo.yaml", "belts/delta.yaml"],
    ],
  );
});

test("input order does not affect findings and failed builds surface problems", () => {
  const old = build([["alpha"], ["bravo"]]);
  const next = build([["delta"], ["charlie"]]);
  const reordered = build([["charlie"], ["delta"]]);
  const a = reviewPublicListRename(old.text, old.list, next);
  const b = reviewPublicListRename(old.text, old.list, reordered);
  assert.deepEqual(a, b);

  const failed = buildBeltList([{ name: "broken.yaml", text: "not: [valid" }]);
  assert.equal(failed.ok, false);
  assert.deepEqual(reviewPublicListRename(old.text, old.list, failed), {
    current: false,
    possibleRenames: [],
    problems: failed.problems,
  });
});
