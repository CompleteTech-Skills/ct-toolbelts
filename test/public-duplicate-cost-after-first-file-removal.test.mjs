import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { measurePublicListDuplicateByteCost } from "../packages/core/src/public-list-duplicate-byte-cost.ts";

const pin = {
  repo: "github.com/example-org/skills",
  path: "skills/site-check",
  commit: "a".repeat(40),
};
const newCommit = "b".repeat(40);

function belt(name, found_on, commit = pin.commit) {
  return {
    name: `${name}.yaml`,
    text: JSON.stringify({
      format_version: 1,
      name,
      version: "1.0.0",
      license: "CC-BY-4.0",
      description: "Check a café website.",
      items: [{ kind: "skill", name: "site-check", ...pin, commit, found_on }],
    }),
  };
}

function checkList(files, { previous, duplicate, variants, split = false }) {
  const built = buildBeltList(files);
  assert.equal(built.ok, true, JSON.stringify(built.problems));
  assert.deepEqual(
    built.list.belts.map((entry) => entry.file),
    files.map((file) => `belts/${file.name}`),
  );

  // Each belt has one skill. Keep the row's indentation, excluding the array delimiters.
  const rows = built.text.match(/^ {10}\{[^{}]*^ {10}\}/gm) ?? [];
  assert.deepEqual(
    rows.map((row) => JSON.parse(row)),
    files.map((file) => JSON.parse(file.text).items[0]),
  );
  const bytes = (file) => Buffer.byteLength(rows[files.indexOf(file)], "utf8");
  const identicalBytes = duplicate ? bytes(duplicate) : 0;
  const variantBytes = variants.reduce((sum, file) => sum + bytes(file), 0);
  const sharedCount = split ? files.length - 1 : files.length;
  const groups = [
    {
      ...pin,
      occurrenceCount: sharedCount,
      repeatedBytesBeyondFirst: identicalBytes + variantBytes,
      repeatedIdenticalRowBytes: identicalBytes,
      repeatedMetadataVariantBytes: variantBytes,
    },
  ];
  if (split) {
    groups.push({
      ...pin,
      commit: newCommit,
      occurrenceCount: 1,
      repeatedBytesBeyondFirst: 0,
      repeatedIdenticalRowBytes: 0,
      repeatedMetadataVariantBytes: 0,
    });
  }

  const report = measurePublicListDuplicateByteCost(built);
  assert.deepEqual(report, {
    totalFileBytes: Buffer.byteLength(built.text, "utf8"),
    skillEntryBytes: files.reduce((sum, file) => sum + bytes(file), 0),
    pinGroupCount: groups.length,
    repeatedPinOccurrenceCount: sharedCount - 1,
    repeatedPinBytesBeyondFirst: identicalBytes + variantBytes,
    repeatedIdenticalRowBytes: identicalBytes,
    repeatedMetadataVariantBytes: variantBytes,
    groups,
  });

  const shuffled = buildBeltList(files.toReversed());
  assert.deepEqual(shuffled, built);
  assert.deepEqual(measurePublicListDuplicateByteCost(shuffled), report);
  assert.equal(isListCurrent(built.text, shuffled.text), true);
  if (previous !== undefined) {
    assert.equal(isListCurrent(previous, built.text), false);
  }
  return built.text;
}

test("repeated pin bytes follow the first file through removal, rename and commit change", () => {
  const sites = ["skills.sh", "skillsdirectory"];
  const alpha = belt("alpha", ["skillsmp"]);
  const bravo = belt("bravo");
  const charlie = belt("charlie", sites);
  const delta = belt("delta");

  // Delta duplicates Bravo even when Bravo itself counts as a variant.
  const initial = checkList([alpha, bravo, charlie, delta], {
    duplicate: delta,
    variants: [bravo, charlie],
  });
  const removed = checkList([bravo, charlie, delta], {
    previous: initial,
    duplicate: delta,
    variants: [charlie],
  });

  const able = belt("able", sites);
  const renamed = checkList([able, bravo, delta], {
    previous: removed,
    duplicate: delta,
    variants: [bravo],
  });
  checkList([able, bravo, belt("delta", undefined, newCommit)], {
    previous: renamed,
    variants: [bravo],
    split: true,
  });
});
