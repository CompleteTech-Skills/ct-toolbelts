import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compareCachedSkillFolderRevisionSequence,
  compareCachedSkillFolderRevisionSequenceDetailed,
} from "../packages/core/src/folder-offline-intermediate-changes.ts";
import { compareCachedSkillFolderRevisionsDetailed } from "../packages/core/src/folder-offline-revision-diff.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/empty-dirs-pin-history";
const folder = "skills/history-demo";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function buildPin(files, emptyDirs, parent, timestamp) {
  const trees = {};
  const saveTree = (entries) => {
    const sorted = [...entries].sort(
      ([leftMode, leftName], [rightMode, rightName]) => {
        const left = Buffer.from(leftName + (leftMode === "40000" ? "/" : ""));
        const right = Buffer.from(
          rightName + (rightMode === "40000" ? "/" : ""),
        );
        return Buffer.compare(left, right);
      },
    );
    const bytes = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", bytes);
    trees[id] = bytes.toString("base64");
    return id;
  };
  const emptyTree = saveTree([]);
  const root = new Map();
  const ensureDir = (dirPath) => {
    let entries = root;
    for (const part of dirPath.split("/")) {
      if (!entries.has(part)) entries.set(part, new Map());
      const next = entries.get(part);
      assert.ok(next instanceof Map, `conflict at ${dirPath}`);
      entries = next;
    }
    return entries;
  };
  for (const dir of emptyDirs) ensureDir(dir);
  for (const [path, contents] of Object.entries(files)) {
    const parts = path.split("/");
    const parentDir =
      parts.length > 1 ? ensureDir(parts.slice(0, -1).join("/")) : root;
    parentDir.set(parts.at(-1), Buffer.from(contents));
  }
  const makeTree = (entries) => {
    const children = [...entries].map(([name, value]) => {
      if (value instanceof Map) {
        const id = value.size === 0 ? emptyTree : makeTree(value);
        return ["40000", name, id];
      }
      return ["100644", name, objectId("blob", value)];
    });
    return saveTree(children);
  };
  const skillTree = makeTree(root);
  const skillsTree = saveTree([["40000", "history-demo", skillTree]]);
  const rootTree = saveTree([["40000", "skills", skillsTree]]);
  const parentLine = parent ? `parent ${parent}\n` : "";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\n${parentLine}author Fixture <fixture@example.invalid> ${timestamp} +0000\ncommitter Fixture <fixture@example.invalid> ${timestamp} +0000\n\npin history fixture ${timestamp}\n`,
  );
  const commit = objectId("commit", commitBytes);
  return {
    identity: { repository, folder, commit },
    snapshot: {
      repository,
      folder,
      commit,
      complete: true,
      git: { commit: commitBytes.toString("base64"), trees },
      entries: Object.entries(files).map(([path, contents]) => ({
        path,
        kind: "file",
        executable: false,
        bytes: Buffer.from(contents),
      })),
    },
  };
}

async function seedPin(cacheRoot, pin) {
  await cacheSkillFolder({
    ...pin.identity,
    cacheRoot,
    readSnapshot: async (identity) => {
      assert.deepEqual(identity, pin.identity);
      return pin.snapshot;
    },
  });
}

async function assertStepsMatchDirect(sequence, cacheRoot) {
  for (const step of sequence.steps) {
    if (step.diff === null) continue;
    const direct = await compareCachedSkillFolderRevisionsDetailed({
      from: step.from,
      to: step.to,
      cacheRoot,
    });
    assert.deepEqual(step.diff, direct);
  }
  if (sequence.identities.length >= 1 && sequence.netChanges !== null) {
    const directNet = await compareCachedSkillFolderRevisionsDetailed({
      from: sequence.identities[0],
      to: sequence.identities.at(-1),
      cacheRoot,
    });
    assert.deepEqual(sequence.netChanges, directNet);
  }
}

test("preserves empty directory changes through pin history while keeping legacy sequence compatible", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "empty-dirs-pin-history-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const baseFiles = {
    "SKILL.md": Buffer.from("synthetic skill fixture\n"),
  };

  // Pin 0: cycle/slot empty, old-name/leaf empty, nested siblings a & b empty
  const pin0 = buildPin(
    baseFiles,
    ["cycle/slot", "old-name/leaf", "nested/sibling-a", "nested/sibling-b"],
    undefined,
    1700000400,
  );
  // Pin 1: cycle/slot populated with a file, old-name/leaf renamed to new-name/leaf,
  // nested/sibling-a removed while nested/sibling-b stays empty, transient/dir added
  const pin1 = buildPin(
    {
      ...baseFiles,
      "cycle/slot/item.txt": Buffer.from("populated\n"),
    },
    ["new-name/leaf", "nested/sibling-b", "transient/dir"],
    pin0.identity.commit,
    1700000401,
  );
  // Pin 2: cycle/slot emptied again (returns unchanged vs pin0), transient/dir removed,
  // new-name/leaf stays renamed, nested/sibling-a stays removed, nested/sibling-c added
  const pin2 = buildPin(
    baseFiles,
    ["cycle/slot", "new-name/leaf", "nested/sibling-b", "nested/sibling-c"],
    pin1.identity.commit,
    1700000402,
  );
  const missingPin = buildPin(
    baseFiles,
    ["uncached/empty"],
    undefined,
    1700000499,
  );

  await seedPin(cacheRoot, pin0);
  await seedPin(cacheRoot, pin1);
  await seedPin(cacheRoot, pin2);

  const identities = [pin0.identity, pin1.identity, pin2.identity];

  await t.test(
    "legacy sequence report stays unchanged without emptyDirectories",
    async () => {
      const legacy = await compareCachedSkillFolderRevisionSequence({
        identities,
        cacheRoot,
      });
      assert.equal(legacy.complete, true);
      assert.equal("emptyDirectories" in legacy, false);
      assert.equal("emptyDirectories" in legacy.netChanges, false);
      for (const step of legacy.steps) {
        assert.equal("emptyDirectories" in step.diff, false);
      }
      assert.deepEqual(
        legacy.intermediateOnly.map((entry) => ({
          path: entry.path,
          changes: entry.changes.map((c) => [c.step, c.types]),
        })),
        [
          {
            path: "cycle/slot/item.txt",
            changes: [
              [1, ["added"]],
              [2, ["removed"]],
            ],
          },
        ],
      );
    },
  );

  await t.test(
    "detailed sequence tracks empty to populated to empty, rename, and nested siblings",
    async () => {
      const detailed = await compareCachedSkillFolderRevisionSequenceDetailed({
        identities,
        cacheRoot,
      });
      assert.equal(detailed.complete, true);
      assert.equal(detailed.endpointGap, null);
      assert.deepEqual(detailed.gaps, []);
      await assertStepsMatchDirect(detailed, cacheRoot);

      assert.deepEqual(detailed.steps[0].diff.emptyDirectories, {
        added: ["new-name/leaf", "transient/dir"],
        removed: ["cycle/slot", "nested/sibling-a", "old-name/leaf"],
      });
      assert.deepEqual(detailed.steps[1].diff.emptyDirectories, {
        added: ["cycle/slot", "nested/sibling-c"],
        removed: ["transient/dir"],
      });
      assert.deepEqual(detailed.netChanges.emptyDirectories, {
        added: ["nested/sibling-c", "new-name/leaf"],
        removed: ["nested/sibling-a", "old-name/leaf"],
      });

      assert.deepEqual(
        detailed.intermediateOnly.map((entry) => ({
          path: entry.path,
          changes: entry.changes.map((c) => [c.step, c.types]),
        })),
        [
          {
            path: "cycle/slot/item.txt",
            changes: [
              [1, ["added"]],
              [2, ["removed"]],
            ],
          },
        ],
      );

      assert.deepEqual(detailed.emptyDirectories.intermediateOnly, [
        {
          path: "cycle/slot",
          changes: [
            {
              step: 1,
              from: pin0.identity,
              to: pin1.identity,
              types: ["removed"],
            },
            {
              step: 2,
              from: pin1.identity,
              to: pin2.identity,
              types: ["added"],
            },
          ],
        },
        {
          path: "transient/dir",
          changes: [
            {
              step: 1,
              from: pin0.identity,
              to: pin1.identity,
              types: ["added"],
            },
            {
              step: 2,
              from: pin1.identity,
              to: pin2.identity,
              types: ["removed"],
            },
          ],
        },
      ]);
    },
  );

  await t.test(
    "missing middle pin records gaps while preserving direct endpoint empty directory diff",
    async () => {
      const withGap = await compareCachedSkillFolderRevisionSequenceDetailed({
        identities: [pin0.identity, missingPin.identity, pin2.identity],
        cacheRoot,
      });
      assert.equal(withGap.complete, false);
      assert.equal(withGap.endpointGap, null);
      assert.deepEqual(withGap.gaps, [
        {
          step: 1,
          from: pin0.identity,
          to: missingPin.identity,
          missing: [missingPin.identity],
        },
        {
          step: 2,
          from: missingPin.identity,
          to: pin2.identity,
          missing: [missingPin.identity],
        },
      ]);
      assert.equal(withGap.steps[0].diff, null);
      assert.equal(withGap.steps[1].diff, null);
      await assertStepsMatchDirect(withGap, cacheRoot);
      assert.deepEqual(withGap.netChanges.emptyDirectories, {
        added: ["nested/sibling-c", "new-name/leaf"],
        removed: ["nested/sibling-a", "old-name/leaf"],
      });
      assert.deepEqual(withGap.intermediateOnly, []);
      assert.deepEqual(withGap.emptyDirectories.intermediateOnly, []);
    },
  );

  await t.test("single pin handles both cached and missing cases", async () => {
    const cachedSingle = await compareCachedSkillFolderRevisionSequenceDetailed(
      {
        identities: [pin0.identity],
        cacheRoot,
      },
    );
    assert.equal(cachedSingle.complete, true);
    assert.equal(cachedSingle.endpointGap, null);
    assert.deepEqual(cachedSingle.gaps, []);
    await assertStepsMatchDirect(cachedSingle, cacheRoot);
    assert.deepEqual(cachedSingle.netChanges.emptyDirectories, {
      added: [],
      removed: [],
    });
    assert.deepEqual(cachedSingle.emptyDirectories.intermediateOnly, []);

    const missingSingle =
      await compareCachedSkillFolderRevisionSequenceDetailed({
        identities: [missingPin.identity],
        cacheRoot,
      });
    assert.equal(missingSingle.complete, false);
    assert.equal(missingSingle.netChanges, null);
    assert.deepEqual(missingSingle.gaps, [
      {
        step: 1,
        from: missingPin.identity,
        to: missingPin.identity,
        missing: [missingPin.identity],
      },
    ]);
    assert.deepEqual(missingSingle.endpointGap, {
      complete: false,
      identities: { from: missingPin.identity, to: missingPin.identity },
      missing: [missingPin.identity, missingPin.identity],
    });
    assert.equal(missingSingle.steps[0].diff, null);
    assert.deepEqual(missingSingle.emptyDirectories.intermediateOnly, []);
  });
});
