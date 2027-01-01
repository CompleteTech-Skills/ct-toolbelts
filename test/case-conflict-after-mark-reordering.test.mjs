import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const skill = { repository: "example-org/skills", folder: "." };

// Q has no precomposed form with these marks. Dot below (class 220)
// sorts before acute or grave (class 230) in canonical order.
const upper = "Q\u0323\u0301";
const lower = "q\u0301\u0323";
const distinct = "q\u0323\u0300";

function objectId(type, body) {
  return createHash("sha1")
    .update(`${type} ${body.length}\0`)
    .update(body)
    .digest("hex");
}

function snapshot(lowerName, reverse) {
  const trees = {};
  const entries = [];

  function tree(...items) {
    const body = Buffer.concat(
      items.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  function file(path, text) {
    const bytes = Buffer.from(text);
    entries.push({ path, kind: "file", executable: false, bytes });
    return ["100644", path.split("/").at(-1), objectId("blob", bytes)];
  }

  // Keep Git's byte order fixed while varying the snapshot reader's order.
  const guide = file("SKILL.md", "# Combining marks\n");
  const first = tree(file(`refs/${upper}/alpha.txt`, "alpha\n"));
  const second = tree(file(`refs/${lowerName}/beta.txt`, "beta\n"));
  const refs = tree(["40000", upper, first], ["40000", lowerName, second]);
  const root = tree(guide, ["40000", "refs", refs]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const body = Buffer.from(
    `tree ${root}\nauthor ${author}\ncommitter ${author}\n\nCombining marks\n`,
  );
  return {
    ...skill,
    commit: objectId("commit", body),
    complete: true,
    git: { commit: body.toString("base64"), trees },
    entries: reverse ? entries.toReversed() : entries,
  };
}

test("parent names collide only after case folding and mark reordering", async (t) => {
  assert.notEqual(upper.toLowerCase(), lower);
  assert.notEqual(upper.normalize("NFD"), lower.normalize("NFD"));
  assert.equal(upper.toLowerCase().normalize("NFD"), lower.normalize("NFD"));
  assert.notEqual(lower.normalize("NFD"), distinct.normalize("NFD"));

  for (const reverse of [false, true]) {
    const order = reverse ? "lowercase first" : "uppercase first";
    await t.test(order, async (t) => {
      const cacheRoot = await realpath(await mkdtemp(join(tmpdir(), "marks-")));
      t.after(() => rm(cacheRoot, { recursive: true, force: true }));

      const conflict = snapshot(lower, reverse);
      const request = { ...skill, cacheRoot, commit: conflict.commit };
      const writeFile = t.mock.fn();
      await assert.rejects(
        cacheSkillFolder({
          ...request,
          readSnapshot: async () => conflict,
          writeFile,
        }),
        {
          message: `Duplicate portable snapshot path: refs/${reverse ? upper : lower}`,
        },
      );
      assert.equal(writeFile.mock.callCount(), 0);
      assert.deepEqual(await readdir(cacheRoot), []);

      const offline = t.mock.fn(async () => {
        throw new Error("Snapshot unavailable");
      });
      await assert.rejects(
        cacheSkillFolder({ ...request, readSnapshot: offline }),
        { message: "Snapshot unavailable" },
      );
      assert.equal(offline.mock.callCount(), 1);
      assert.deepEqual(await readdir(cacheRoot), []);

      // Retry with a grave accent on the lowercase q in the same cache.
      const corrected = snapshot(distinct, reverse);
      const retry = { ...request, commit: corrected.commit };
      const cached = await cacheSkillFolder({
        ...retry,
        readSnapshot: async () => corrected,
      });
      offline.mock.resetCalls();
      const reopened = await cacheSkillFolder({
        ...retry,
        readSnapshot: offline,
      });
      assert.equal(offline.mock.callCount(), 0);
      assert.deepEqual(reopened, cached);
      assert.deepEqual(
        reopened.files,
        corrected.entries.map(({ path }) => path).sort(),
      );
      assert.deepEqual((await readdir(join(reopened.path, "refs"))).sort(), [
        upper,
        distinct,
      ]);
      for (const { path, bytes } of corrected.entries) {
        assert.deepEqual(
          await readFile(join(reopened.path, ...path.split("/"))),
          bytes,
        );
      }
    });
  }
});
