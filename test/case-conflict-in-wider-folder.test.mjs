import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/wider-folder-case-conflict";
const narrowFolder = "skills/catalog/references";
const wideFolder = "skills/catalog";

function buildSnapshot(folder, commitLabel, files) {
  const trees = {};
  const objectId = (type, bytes) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");
  const root = new Map();

  for (const { path, bytes } of files) {
    let directory = root;
    const segments = path.split("/");
    for (const segment of segments.slice(0, -1)) {
      if (!directory.has(segment)) directory.set(segment, new Map());
      directory = directory.get(segment);
    }
    directory.set(segments.at(-1), {
      mode: "100644",
      id: objectId("blob", bytes),
    });
  }

  const makeTree = (items) => {
    const body = Buffer.concat(
      [...items]
        .sort(([leftName, left], [rightName, right]) => {
          const leftKey = `${leftName}${left instanceof Map ? "/" : ""}`;
          const rightKey = `${rightName}${right instanceof Map ? "/" : ""}`;
          return Buffer.compare(Buffer.from(leftKey), Buffer.from(rightKey));
        })
        .flatMap(([name, value]) => {
          const mode = value instanceof Map ? "40000" : value.mode;
          const id = value instanceof Map ? encodeTree(value) : value.id;
          return [Buffer.from(`${mode} ${name}\0`), Buffer.from(id, "hex")];
        }),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const encodeTree = (directory) => makeTree([...directory]);
  const rootTree = encodeTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${commitLabel}\n`,
  );
  const commit = objectId("commit", commitBytes);
  const prefix = `${folder}/`;
  const entries = files
    .filter(({ path }) => path.startsWith(prefix))
    .map(({ path, bytes }) => ({
      path: path.slice(prefix.length),
      kind: "file",
      executable: false,
      bytes,
    }));

  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries,
  };
}

async function cacheRoot(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "case-depth-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function request(root, snapshot, readSnapshot) {
  return cacheSkillFolder({
    cacheRoot: root,
    repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
    readSnapshot,
  });
}

function file(path, value) {
  return { path, bytes: Buffer.from(value) };
}

const conflictFiles = [
  file("skills/catalog/SKILL.md", "wide catalog skill\n"),
  file("skills/catalog/references/SKILL.md", "narrow references skill\n"),
  file("skills/catalog/references/lower-child.md", "lower child\n"),
  file("skills/catalog/References/upper-child.md", "upper child\n"),
];

test("case conflicts in a wider folder never publish and do not poison its narrow cache", async (t) => {
  const narrow = buildSnapshot(
    narrowFolder,
    "shared fixture commit",
    conflictFiles,
  );
  const wider = buildSnapshot(
    wideFolder,
    "shared fixture commit",
    conflictFiles,
  );

  for (const order of ["narrow-first", "wide-first"]) {
    await t.test(order, async (t) => {
      const root = await cacheRoot(t);
      const read = async (identity) => {
        assert.equal(identity.commit, narrow.commit);
        return identity.folder === narrowFolder ? narrow : wider;
      };
      const useNarrow = (reader = read) => request(root, narrow, reader);
      const useWide = (reader = read) => request(root, wider, reader);

      if (order === "narrow-first") {
        const cached = await useNarrow();
        assert.deepEqual(cached.files, ["SKILL.md", "lower-child.md"]);
        await assert.rejects(useWide(), /Duplicate portable snapshot path/);
        await assert.rejects(
          useWide(() => {
            throw new Error("offline wider cache must be absent");
          }),
          /offline wider cache must be absent/,
        );
        const offline = await useNarrow(() => {
          throw new Error("offline narrow cache should be reusable");
        });
        assert.deepEqual(offline, cached);
        assert.deepEqual(
          await readFile(join(offline.path, "SKILL.md")),
          Buffer.from("narrow references skill\n"),
        );
      } else {
        await assert.rejects(useWide(), /Duplicate portable snapshot path/);
        await assert.rejects(
          useWide(() => {
            throw new Error("offline wider cache must be absent");
          }),
          /offline wider cache must be absent/,
        );
        const cached = await useNarrow();
        assert.deepEqual(cached.files, ["SKILL.md", "lower-child.md"]);
        const offline = await useNarrow(() => {
          throw new Error("offline narrow cache should be reusable");
        });
        assert.deepEqual(offline, cached);
      }
    });
  }

  await t.test(
    "a valid wider tree at a new pin keeps both children",
    async (t) => {
      const root = await cacheRoot(t);
      const validFiles = [
        file("skills/catalog/SKILL.md", "valid wide skill\n"),
        file("skills/catalog/reference/SKILL.md", "first child skill\n"),
        file("skills/catalog/reference/first.md", "first child\n"),
        file("skills/catalog/references/second.md", "second child\n"),
      ];
      const valid = buildSnapshot(
        wideFolder,
        "new valid fixture pin",
        validFiles,
      );
      const cached = await request(root, valid, async () => valid);
      assert.deepEqual(cached.files, [
        "SKILL.md",
        "reference/SKILL.md",
        "reference/first.md",
        "references/second.md",
      ]);
      assert.deepEqual(
        await readFile(join(cached.path, "reference", "first.md")),
        Buffer.from("first child\n"),
      );
      assert.deepEqual(
        await readFile(join(cached.path, "references", "second.md")),
        Buffer.from("second child\n"),
      );
    },
  );
});
