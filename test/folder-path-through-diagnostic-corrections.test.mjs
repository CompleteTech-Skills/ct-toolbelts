import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/diagnostic-correction-skills";
const repositoryUrl = `github.com/${repository}`;

const targets = [
  {
    name: "root-skill",
    invalidPath: "./",
    correctedPath: ".",
    skillPath: "SKILL.md",
    skillText:
      "---\nname: root-skill\ndescription: Root folder synthetic skill\n---\nROOT-MARKER: exact root SKILL.md bytes\n",
  },
  {
    name: "dotted-child",
    invalidPath: "skills.v1//guide.kit",
    correctedPath: "skills.v1/guide.kit",
    skillPath: "skills.v1/guide.kit/SKILL.md",
    skillText:
      "---\nname: dotted-child\ndescription: Dotted child synthetic skill\n---\nDOTTED-MARKER: exact skills.v1/guide.kit SKILL.md bytes\n",
  },
  {
    name: "deeper-sibling",
    invalidPath: "skills.v1/guide-kit/nested/sibling/",
    correctedPath: "skills.v1/guide-kit/nested/sibling",
    skillPath: "skills.v1/guide-kit/nested/sibling/SKILL.md",
    skillText:
      "---\nname: deeper-sibling\ndescription: Deeper sibling synthetic skill\n---\nSIBLING-MARKER: exact skills.v1/guide-kit/nested/sibling SKILL.md bytes\n",
  },
];

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function makeGitFixture() {
  const trees = {};
  const root = {};
  for (const target of targets) {
    let dir = root;
    const segments = target.skillPath.split("/");
    for (const segment of segments.slice(0, -1)) {
      dir[segment] ??= {};
      dir = dir[segment];
    }
    dir[segments.at(-1)] = Buffer.from(target.skillText, "utf8");
  }

  function writeTree(dir) {
    const entries = Object.entries(dir)
      .map(([name, value]) => {
        const isDir = !(value instanceof Uint8Array);
        return {
          mode: isDir ? "40000" : "100644",
          name,
          id: isDir ? writeTree(value) : objectId("blob", value),
        };
      })
      .sort((a, b) =>
        Buffer.compare(
          Buffer.from(a.mode === "40000" ? `${a.name}/` : a.name),
          Buffer.from(b.mode === "40000" ? `${b.name}/` : b.name),
        ),
      );
    const body = Buffer.concat(
      entries.flatMap(({ mode, name, id }) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const rootTree = writeTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic diagnostic correction fixture\n`,
  );
  const commit = objectId("commit", commitBody);
  return {
    commit,
    git: { commit: commitBody.toString("base64"), trees },
  };
}

function expectedEntriesFor(folder) {
  return targets
    .filter(
      (target) => folder === "." || target.skillPath.startsWith(`${folder}/`),
    )
    .map((target) => ({
      path:
        folder === "."
          ? target.skillPath
          : target.skillPath.slice(folder.length + 1),
      kind: "file",
      executable: false,
      bytes: Buffer.from(target.skillText, "utf8"),
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function renderBeltDocument(
  paths,
  commit,
  { extraHeaderLines = [], gapLines = 0 } = {},
) {
  const lines = [
    "format_version: 1",
    "name: diagnostic-corrections",
    "version: 1.0.0",
    ...extraHeaderLines,
    "items:",
  ];
  const pathLines = new Map();
  paths.forEach((path, index) => {
    for (let i = 0; i < gapLines; i++) lines.push("");
    lines.push("  - kind: skill");
    lines.push(`    name: ${targets[index].name}`);
    lines.push(`    repo: ${repositoryUrl}`);
    lines.push(`    path: ${JSON.stringify(path)}`);
    pathLines.set(`items[${index}].path`, lines.length);
    lines.push(`    commit: ${commit}`);
  });
  return { text: `${lines.join("\n")}\n`, pathLines };
}

async function listRelativeFiles(root, current = root) {
  const files = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const full = join(current, entry.name);
    assert.equal(entry.isSymbolicLink(), false);
    if (entry.isDirectory()) {
      files.push(...(await listRelativeFiles(root, full)));
    } else if (entry.isFile()) {
      files.push(relative(root, full).split(sep).join("/"));
    } else {
      assert.fail(`Unexpected cache entry: ${entry.name}`);
    }
  }
  return files.sort();
}

function assertInvalidPathDiagnostics(result, expectedFieldsAndLines) {
  assert.equal(result.ok, false);
  assert.equal(
    "belt" in result,
    false,
    "invalid read must yield no partial belt",
  );
  const actual = result.problems.map((problem) => ({
    field: problem.field,
    line: problem.line,
  }));
  assert.deepEqual(actual, expectedFieldsAndLines);
  for (const problem of result.problems) {
    assert.match(problem.fix, /relative skill folder/i);
  }
}

const editOrders = [
  { label: "forward order (0, 1, 2)", order: [0, 1, 2] },
  { label: "mixed order (2, 0, 1)", order: [2, 0, 1] },
];

for (const { label, order } of editOrders) {
  test(`diagnostic corrections in ${label} select exact cached folders offline`, async (t) => {
    const fixture = makeGitFixture();
    const currentPaths = targets.map((target) => target.invalidPath);

    // Step 0: all three paths are invalid in the starting document.
    const initial = renderBeltDocument(currentPaths, fixture.commit);
    assertInvalidPathDiagnostics(
      readBelt(initial.text, "portable"),
      [0, 1, 2].map((index) => ({
        field: `items[${index}].path`,
        line: initial.pathLines.get(`items[${index}].path`),
      })),
    );

    // Step 1: fix first path in this order and shift lines with a description.
    currentPaths[order[0]] = targets[order[0]].correctedPath;
    const afterFirst = renderBeltDocument(currentPaths, fixture.commit, {
      extraHeaderLines: [
        "description: Shifted header after first path correction",
      ],
    });
    const remainingAfterFirst = order.slice(1).sort((a, b) => a - b);
    assertInvalidPathDiagnostics(
      readBelt(afterFirst.text, "portable"),
      remainingAfterFirst.map((index) => ({
        field: `items[${index}].path`,
        line: afterFirst.pathLines.get(`items[${index}].path`),
      })),
    );
    for (const index of remainingAfterFirst) {
      assert.equal(
        afterFirst.pathLines.get(`items[${index}].path`),
        initial.pathLines.get(`items[${index}].path`) + 1,
      );
    }

    // Step 2: fix second path, add category + blank lines between items, keep last invalid.
    currentPaths[order[1]] = targets[order[1]].correctedPath;
    const afterSecond = renderBeltDocument(currentPaths, fixture.commit, {
      extraHeaderLines: [
        "description: Shifted header after first path correction",
        "category: testing-and-quality",
      ],
      gapLines: 1,
    });
    const finalIndex = order[2];
    assertInvalidPathDiagnostics(readBelt(afterSecond.text, "portable"), [
      {
        field: `items[${finalIndex}].path`,
        line: afterSecond.pathLines.get(`items[${finalIndex}].path`),
      },
    ]);
    assert.ok(
      afterSecond.pathLines.get(`items[${finalIndex}].path`) >
        afterFirst.pathLines.get(`items[${finalIndex}].path`),
      "final remaining diagnostic must reflect the shifted line number",
    );

    // Final edit: fix the last remaining invalid path.
    currentPaths[finalIndex] = targets[finalIndex].correctedPath;
    const afterFinal = renderBeltDocument(currentPaths, fixture.commit, {
      extraHeaderLines: [
        "description: Shifted header after first path correction",
        "category: testing-and-quality",
      ],
      gapLines: 1,
    });
    const parsed = readBelt(afterFinal.text, "portable");
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;

    assert.deepEqual(
      parsed.belt.items.map((item) => item.path),
      targets.map((target) => target.correctedPath),
    );

    const temporary = await realpath(
      await mkdtemp(join(tmpdir(), "folder-path-diag-corrections-")),
    );
    t.after(() => rm(temporary, { recursive: true, force: true }));
    const cacheRoot = join(temporary, "cache");

    const cachedByFolder = new Map();
    const cachedPaths = new Set();
    let remoteReads = 0;

    for (const item of parsed.belt.items) {
      assert.equal(item.kind, "skill");
      if (item.kind !== "skill") continue;
      const entries = expectedEntriesFor(item.path);
      const cached = await cacheSkillFolder({
        repository: item.repo,
        folder: item.path,
        commit: item.commit,
        cacheRoot,
        readSnapshot: async (identity) => {
          remoteReads += 1;
          assert.deepEqual(identity, {
            repository,
            folder: item.path,
            commit: fixture.commit,
          });
          return {
            ...identity,
            complete: true,
            git: fixture.git,
            entries,
          };
        },
      });
      assert.deepEqual(cached.identity, {
        repository,
        folder: item.path,
        commit: fixture.commit,
      });
      assert.deepEqual(
        await listRelativeFiles(cached.path),
        entries.map((entry) => entry.path).sort(),
      );
      assert.equal(
        cachedPaths.has(cached.path),
        false,
        `folder ${item.path} must not alias another cached folder`,
      );
      cachedPaths.add(cached.path);
      cachedByFolder.set(item.path, cached);
    }

    assert.equal(remoteReads, targets.length);

    // Reopen in reverse order with retrieval disabled.
    let offlineReads = 0;
    for (const item of [...parsed.belt.items].reverse()) {
      assert.equal(item.kind, "skill");
      if (item.kind !== "skill") continue;
      const target = targets.find((entry) => entry.correctedPath === item.path);
      assert.ok(target);
      const reopened = await cacheSkillFolder({
        repository: item.repo,
        folder: item.path,
        commit: item.commit,
        cacheRoot,
        readSnapshot: async () => {
          offlineReads += 1;
          throw new Error("offline reopen must not retrieve from source");
        },
      });
      assert.deepEqual(reopened, cachedByFolder.get(item.path));
      assert.equal(
        await readFile(join(reopened.path, "SKILL.md"), "utf8"),
        target.skillText,
      );
      if (item.path === ".") {
        // Root folder contains the full tree, including both nested skills.
        for (const nested of targets.slice(1)) {
          assert.equal(
            await readFile(
              join(reopened.path, ...nested.skillPath.split("/")),
              "utf8",
            ),
            nested.skillText,
          );
        }
      }
    }
    assert.equal(offlineReads, 0);
  });
}

test("uncorrected invalid paths are also rejected by cacheSkillFolder without reads", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-path-diag-invalid-cache-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  let reads = 0;

  for (const target of targets) {
    await assert.rejects(
      () =>
        cacheSkillFolder({
          repository: repositoryUrl,
          folder: target.invalidPath,
          commit: "a".repeat(40),
          cacheRoot,
          readSnapshot: async () => {
            reads += 1;
            throw new Error("invalid path must never call readSnapshot");
          },
        }),
      /Invalid folder identity/,
    );
  }
  assert.equal(reads, 0);
});
