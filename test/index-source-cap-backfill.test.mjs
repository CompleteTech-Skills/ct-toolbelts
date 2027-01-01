import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const SHARED_ID = "skill:source-cap-backfill";
const SCOPE_EARLY = "scope:early";
const SCOPE_MIDDLE = "scope:middle";
const SCOPE_LATE = "scope:late";
const SCOPE_PRIVATE = "scope:private";

const labels = (start, count, prefix = "source") =>
  Array.from({ length: count }, (_, index) => `${prefix}-${start + index}`);

function entry(sources, isPrivate = false) {
  return {
    id: SHARED_ID,
    name: "Source cap backfill fixture",
    kind: { value: "skill", origin: "stated" },
    sources: { value: sources, origin: "stated" },
    private: isPrivate,
    mayBeSaved: true,
    version: "1.0.0",
  };
}

async function withFolder(run) {
  const folder = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "index-source-cap-backfill-")),
  );
  try {
    await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

function assertLabels(index, expected, label) {
  const actual = index.get(SHARED_ID);
  assert.ok(actual, `${label}: combined entry exists`);
  assert.deepEqual(
    actual.sources.value,
    expected,
    `${label}: source projection`,
  );
  assert.equal(actual.private, true, `${label}: privacy is sticky`);
  assert.deepEqual(
    index.shareable(),
    [],
    `${label}: private entry is not shareable`,
  );
}

test("source labels backfill past the cap after scope removal and atomic replacement", async () => {
  await withFolder(async (folder) => {
    const livePath = path.join(folder, "local-index.json");
    const independentPath = path.join(folder, "independent-index.json");
    let index = await openLocalIndex(nodeIndexFile(livePath));

    const early = labels(0, 12);
    const middle = labels(8, 12);
    const late = labels(16, 8);
    const privateTail = ["private-source-beyond-cap"];
    await index.replaceScopes([
      { scope: SCOPE_EARLY, entries: [entry(early)] },
      { scope: SCOPE_MIDDLE, entries: [entry(middle)] },
      { scope: SCOPE_LATE, entries: [entry(late)] },
      { scope: SCOPE_PRIVATE, entries: [entry(privateTail, true)] },
    ]);

    assertLabels(
      index,
      [...labels(0, 24), ...privateTail].slice(0, 20),
      "initial merge",
    );
    assert.equal(
      new Set([...early, ...middle, ...late, ...privateTail]).size,
      25,
    );
    assert.equal(
      index.get(SHARED_ID).sources.value.includes(privateTail[0]),
      false,
    );
    assert.equal(
      JSON.parse(await nodeIndexFile(livePath).read()).version,
      1,
      "the on-disk index format remains version 1",
    );

    let independent = await openLocalIndex(nodeIndexFile(independentPath));
    await independent.replaceScopes([
      { scope: SCOPE_MIDDLE, entries: [entry(middle)] },
      { scope: SCOPE_LATE, entries: [entry(late)] },
      { scope: SCOPE_PRIVATE, entries: [entry(privateTail, true)] },
    ]);
    assert.deepEqual(
      index.getOutsideScope(SCOPE_EARLY, SHARED_ID),
      independent.get(SHARED_ID),
      "outside-scope projection excludes the still-contributing early scope",
    );

    await index.replaceScope(SCOPE_EARLY, []);
    index = await openLocalIndex(nodeIndexFile(livePath));
    const afterRemovalLabels = [...labels(8, 16), ...privateTail];
    assertLabels(
      index,
      afterRemovalLabels,
      "after removing the earliest scope",
    );
    assert.deepEqual(
      index.get(SHARED_ID).sources.value.slice(-5),
      [...labels(20, 4), ...privateTail],
      "labels hidden by the cap become visible after removal",
    );

    const replacedMiddle = labels(30, 12, "replacement");
    const replacedLate = labels(38, 12, "replacement");
    const replacedPrivateTail = ["replacement-private-beyond-cap"];
    await index.replaceScopes([
      { scope: SCOPE_MIDDLE, entries: [entry(replacedMiddle)] },
      { scope: SCOPE_LATE, entries: [entry(replacedLate)] },
      { scope: SCOPE_PRIVATE, entries: [entry(replacedPrivateTail, true)] },
    ]);

    index = await openLocalIndex(nodeIndexFile(livePath));
    assertLabels(
      index,
      [...labels(30, 20, "replacement"), ...replacedPrivateTail].slice(0, 20),
      "after atomic replacement and fresh reader",
    );
    assert.equal(
      index.get(SHARED_ID).sources.value.includes(replacedPrivateTail[0]),
      false,
      "private source remains beyond the displayed source cap",
    );

    independent = await openLocalIndex(nodeIndexFile(independentPath));
    await independent.replaceScopes([
      { scope: SCOPE_MIDDLE, entries: [] },
      { scope: SCOPE_LATE, entries: [entry(replacedLate)] },
      { scope: SCOPE_PRIVATE, entries: [entry(replacedPrivateTail, true)] },
    ]);
    assert.deepEqual(
      index.getOutsideScope(SCOPE_MIDDLE, SHARED_ID),
      independent.get(SHARED_ID),
      "reopened outside-scope projection excludes the still-contributing replaced middle scope",
    );
  });
});
