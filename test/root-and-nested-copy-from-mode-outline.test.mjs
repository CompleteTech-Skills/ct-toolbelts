import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBeltDiagnosticModeOutline } from "../packages/core/src/belt-diagnostic-mode-outline.ts";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";

const repository = "github.com/example-org/mode-outline-fixture";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function makeSnapshot(files, folder, expectedCommit) {
  const root = new Map();
  for (const [path, bytes] of Object.entries(files)) {
    let directory = root;
    const segments = path.split("/");
    for (const segment of segments.slice(0, -1)) {
      if (!directory.has(segment)) directory.set(segment, new Map());
      directory = directory.get(segment);
    }
    directory.set(segments.at(-1), Buffer.from(bytes));
  }

  const trees = {};
  const buildTree = (directory) => {
    const entries = [...directory]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([name, value]) => {
        if (value instanceof Map) return ["40000", name, buildTree(value)];
        return ["100644", name, objectId("blob", value)];
      });
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const rootTree = buildTree(root);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\nroot and nested fixture\n`,
  );
  const actualCommit = objectId("commit", commitBody);
  if (expectedCommit !== undefined) assert.equal(expectedCommit, actualCommit);
  const commit = actualCommit;

  const prefix = folder === "." ? "" : `${folder}/`;
  const entries = Object.entries(files)
    .filter(([path]) => path.startsWith(prefix) && path !== folder)
    .map(([path, bytes]) => ({
      path: prefix ? path.slice(prefix.length) : path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(bytes),
    }));
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

function beltText(rootPath, nestedPath, commit = "a".repeat(40)) {
  return JSON.stringify(
    {
      format_version: 1,
      name: "mode-outline-copy",
      version: "1.0.0",
      items: [
        {
          kind: "skill",
          name: "root-skill",
          repo: repository,
          path: rootPath,
          commit,
        },
        {
          kind: "skill",
          name: "nested-skill",
          repo: repository,
          path: nestedPath,
          commit,
        },
        {
          kind: "tool",
          server: "addressless-local-server",
          tools: [
            {
              name: "local_tool",
              fingerprint: `sha256:${"b".repeat(64)}`,
            },
          ],
        },
      ],
    },
    null,
    2,
  );
}

test("copies root and maximum length nested skills from the diagnostic outline", async (t) => {
  const nestedPath = `skills/${"x".repeat(233)}`;
  assert.equal(nestedPath.length, 240);
  const rootBytes = Buffer.from("root SKILL.md bytes\n");
  const nestedBytes = Buffer.from("nested SKILL.md bytes\n");
  const files = {
    "SKILL.md": rootBytes,
    [`${nestedPath}/SKILL.md`]: nestedBytes,
  };
  const rootSnapshot = makeSnapshot(files, ".");
  const commit = rootSnapshot.commit;
  const text = beltText(".", nestedPath, commit);
  const outline = buildBeltDiagnosticModeOutline(text);

  assert.equal(outline.ok, false);
  assert.deepEqual(outline.totals, {
    local: 0,
    portable: 1,
    shared: 0,
    localOnly: 0,
    portableOnly: 1,
  });
  assert.deepEqual(
    outline.groups.flatMap((group) =>
      group.problems.map(({ field, mode }) => ({ field, mode })),
    ),
    [{ field: "items[2]", mode: "portable" }],
  );
  assert.equal(Object.hasOwn(outline, "belt"), false);

  const validBelt = JSON.parse(text);
  validBelt.items.pop();
  const validBeltText = JSON.stringify(validBelt);
  const validOutline = buildBeltDiagnosticModeOutline(validBeltText);
  assert.equal(validOutline.ok, true);
  assert.deepEqual(
    validOutline.belt.items.map(({ path }) => path),
    [".", nestedPath],
  );
  const skillItems = validOutline.belt.items;
  const snapshots = new Map(
    skillItems.map((skill) => [
      skill.path,
      skill.path === "."
        ? rootSnapshot
        : makeSnapshot(files, skill.path, skill.commit),
    ]),
  );

  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "root-nested-outline-copy-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  await mkdir(cacheRoot);
  const requested = [];
  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      requested.push({ ...identity });
      const snapshot = snapshots.get(identity.folder);
      assert.ok(snapshot);
      return snapshot;
    },
    requests: skillItems.map((skill) => ({
      repository: skill.repo,
      folder: skill.path,
      commit: skill.commit,
      files: ["SKILL.md"],
    })),
  });

  assert.deepEqual(
    copied.results.map(({ identity, path, status, bytes }) => ({
      identity,
      path,
      status,
      bytes: Buffer.from(bytes),
    })),
    [
      {
        identity: {
          repository,
          folder: ".",
          commit,
        },
        path: "SKILL.md",
        status: "read",
        bytes: rootBytes,
      },
      {
        identity: {
          repository,
          folder: nestedPath,
          commit,
        },
        path: "SKILL.md",
        status: "read",
        bytes: nestedBytes,
      },
    ],
  );
  assert.deepEqual(
    requested.map(({ folder, commit: requestedCommit }) => [
      folder,
      requestedCommit,
    ]),
    [
      [".", commit],
      [nestedPath, commit],
    ],
  );
});

test("reports noncanonical folder spellings as shared path errors", async () => {
  for (const [fieldPath, path] of [
    ["items[0].path", "./"],
    ["items[1].path", "skills//x"],
    ["items[0].path", "skills/./x"],
    ["items[1].path", "skills/x/"],
    ["items[0].path", "./skills/x"],
  ]) {
    const text = beltText(
      fieldPath === "items[0].path" ? path : "skills/ok",
      fieldPath === "items[1].path" ? path : "skills/other",
    );
    const outline = buildBeltDiagnosticModeOutline(text);
    assert.equal(outline.ok, false, path);
    assert.equal(Object.hasOwn(outline, "belt"), false, path);
    const problem = outline.groups
      .flatMap((group) => group.problems)
      .find((entry) => entry.field === fieldPath);
    assert.ok(problem, path);
    assert.equal(problem.mode, "shared", path);
    assert.equal(
      problem.line,
      text
        .split(/\r?\n/)
        .findIndex(
          (line) => line === `      "path": ${JSON.stringify(path)},`,
        ) + 1,
      path,
    );
  }
});

test("rejects noncanonical offline file selections before any cache read", async () => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "root-nested-outline-reject-")),
  );
  try {
    for (const path of [
      "./SKILL.md",
      "skills//SKILL.md",
      "skills/./SKILL.md",
      "skills/SKILL.md/",
    ]) {
      let reads = 0;
      await assert.rejects(
        copyOfflineSkillFolderFiles({
          cacheRoot: join(root, "cache"),
          readSnapshotOnMiss: async () => {
            reads += 1;
            throw new Error("unexpected read");
          },
          requests: [
            {
              repository,
              folder: ".",
              commit: "a".repeat(40),
              files: ["SKILL.md", path],
            },
          ],
        }),
        /Invalid relative skill file path/,
      );
      assert.equal(reads, 0, path);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
