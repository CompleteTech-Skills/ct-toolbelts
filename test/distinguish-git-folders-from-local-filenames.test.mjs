import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/selector-boundary-fixture";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function buildCommitTree(filesByPath) {
  const root = { dirs: new Map(), files: new Map() };
  for (const [rawPath, content] of Object.entries(filesByPath)) {
    const parts = rawPath.split("/");
    let node = root;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const part = parts[index];
      if (!node.dirs.has(part)) {
        node.dirs.set(part, { dirs: new Map(), files: new Map() });
      }
      node = node.dirs.get(part);
    }
    const bytes =
      content instanceof Uint8Array ? content : Buffer.from(content);
    node.files.set(parts[parts.length - 1], new Uint8Array(bytes));
  }

  const trees = {};
  const treeIds = new Map();

  function writeTree(node, prefix) {
    const rawEntries = [];
    for (const [name, child] of node.dirs) {
      const childPath = prefix ? `${prefix}/${name}` : name;
      rawEntries.push(["40000", name, writeTree(child, childPath)]);
    }
    for (const [name, bytes] of node.files) {
      rawEntries.push(["100644", name, objectId("blob", bytes)]);
    }
    rawEntries.sort(([, left], [, right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    const body = Buffer.concat(
      rawEntries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    treeIds.set(prefix, id);
    return id;
  }

  const rootTreeId = writeTree(root, "");
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${rootTreeId}\nauthor ${author}\ncommitter ${author}\n\nsynthetic selector boundary\n`,
  );
  const commit = objectId("commit", commitBytes);
  const git = { commit: commitBytes.toString("base64"), trees };

  function snapshotFor(folder) {
    const prefix = folder === "." ? "" : `${folder}/`;
    const entries = Object.entries(filesByPath)
      .filter(([filePath]) =>
        folder === "." ? true : filePath.startsWith(prefix),
      )
      .map(([filePath, content]) => ({
        path: folder === "." ? filePath : filePath.slice(prefix.length),
        kind: "file",
        executable: false,
        bytes: new Uint8Array(
          content instanceof Uint8Array ? content : Buffer.from(content),
        ),
      }));
    return {
      repository,
      folder,
      commit,
      complete: true,
      git,
      entries,
    };
  }

  return { commit, snapshotFor };
}

function makeBeltYaml(items) {
  const lines = [
    "format_version: 1",
    "name: selector-boundary",
    "version: 1.0.0",
    "items:",
  ];
  for (const item of items) {
    lines.push(
      "  - kind: skill",
      `    name: ${item.name}`,
      `    repo: github.com/${repository}`,
      `    path: ${JSON.stringify(item.path)}`,
      `    commit: ${item.commit}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

async function createTempCacheRoot(t, prefix) {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function listEntryNamesRecursive(root) {
  const names = [];
  async function visit(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      names.push(entry.name);
      if (entry.isDirectory()) {
        await visit(join(dir, entry.name));
      }
    }
  }
  await visit(root);
  return names;
}

async function snapshotDirEntries(root) {
  return (await readdir(root)).sort();
}

test("Git selector segments remain distinct from materialized local filenames", async (t) => {
  const narrowFiles = {
    "skills/CON/SKILL.md": "# Reserved segment skill\n",
    "skills/notes./SKILL.md": "# Trailing dot segment skill\n",
    "skills/Alpha/SKILL.md": "# Uppercase Alpha skill\n",
    "skills/alpha/SKILL.md": "# Lowercase alpha skill\n",
  };
  const combined = buildCommitTree(narrowFiles);
  const caseOnlyParent = buildCommitTree({
    "skills/SKILL.md": "# Parent skill\n",
    "skills/Alpha/SKILL.md": "# Uppercase Alpha skill\n",
    "skills/alpha/SKILL.md": "# Lowercase alpha skill\n",
  });
  const reservedParent = buildCommitTree({
    "skills/SKILL.md": "# Parent skill\n",
    "skills/CON/SKILL.md": "# Reserved segment skill\n",
  });
  const trailingDotParent = buildCommitTree({
    "skills/SKILL.md": "# Parent skill\n",
    "skills/notes./SKILL.md": "# Trailing dot segment skill\n",
  });
  const portableParent = buildCommitTree({
    "skills/SKILL.md": "# Parent skill\n",
    "skills/plain/SKILL.md": "# Plain skill\n",
    "skills/other/SKILL.md": "# Other skill\n",
  });

  const narrowSpecs = [
    { name: "reserved-con", path: "skills/CON" },
    { name: "trailing-dot", path: "skills/notes." },
    { name: "case-upper", path: "skills/Alpha" },
    { name: "case-lower", path: "skills/alpha" },
  ];

  const cacheRoot = await createTempCacheRoot(t, "ct-selector-boundary-");
  const narrowResults = new Map();
  const offlineReader = async () => {
    throw new Error("cached folder unexpectedly requested a snapshot");
  };

  await t.test(
    "narrow selectors cache ordinary SKILL.md separately without materializing selector names",
    async () => {
      const parsed = readBelt(
        makeBeltYaml(
          narrowSpecs.map((spec) => ({ ...spec, commit: combined.commit })),
        ),
        "portable",
      );
      assert.equal(parsed.ok, true, JSON.stringify(parsed));
      assert.deepEqual(
        parsed.belt.items.map((item) => item.path),
        narrowSpecs.map((spec) => spec.path),
      );

      for (const item of parsed.belt.items) {
        let calls = 0;
        const cached = await cacheSkillFolder({
          cacheRoot,
          repository: item.repo,
          folder: item.path,
          commit: item.commit,
          readSnapshot: async (identity) => {
            calls += 1;
            assert.equal(identity.folder, item.path);
            assert.equal(identity.commit, combined.commit);
            return combined.snapshotFor(identity.folder);
          },
        });
        assert.equal(calls, 1);
        assert.deepEqual(cached.files, ["SKILL.md"]);
        assert.equal(cached.identity.folder, item.path);
        const expectedBytes = Buffer.from(narrowFiles[`${item.path}/SKILL.md`]);
        assert.deepEqual(
          await readFile(join(cached.path, "SKILL.md")),
          expectedBytes,
        );
        narrowResults.set(item.path, cached);
      }

      const distinctPaths = new Set(
        [...narrowResults.values()].map((result) => result.path),
      );
      assert.equal(distinctPaths.size, narrowSpecs.length);

      for (const item of parsed.belt.items) {
        const reused = await cacheSkillFolder({
          cacheRoot,
          repository: item.repo,
          folder: item.path,
          commit: item.commit,
          readSnapshot: offlineReader,
        });
        assert.deepEqual(reused, narrowResults.get(item.path));
        assert.deepEqual(
          await readFile(join(reused.path, "SKILL.md")),
          Buffer.from(narrowFiles[`${item.path}/SKILL.md`]),
        );
      }

      const storedNames = await listEntryNamesRecursive(cacheRoot);
      const lowerNames = new Set(storedNames.map((name) => name.toLowerCase()));
      for (const forbidden of ["con", "notes.", "alpha"]) {
        assert.equal(
          lowerNames.has(forbidden),
          false,
          `unexpected materialized selector name ${forbidden}`,
        );
      }
    },
  );

  await t.test(
    "parent selection refuses isolated case-only, reserved-name, and trailing-dot children before publication",
    async (t2) => {
      const refusedCases = [
        {
          label: "case-only clash",
          fixture: caseOnlyParent,
          pattern: /Duplicate portable snapshot path/,
        },
        {
          label: "reserved device name",
          fixture: reservedParent,
          pattern: /Invalid snapshot entry path/,
        },
        {
          label: "trailing dot name",
          fixture: trailingDotParent,
          pattern: /Invalid snapshot entry path/,
        },
      ];

      for (const refused of refusedCases) {
        await t2.test(refused.label, async (t3) => {
          const parsed = readBelt(
            makeBeltYaml([
              {
                name: "parent-skill",
                path: "skills",
                commit: refused.fixture.commit,
              },
            ]),
            "portable",
          );
          assert.equal(parsed.ok, true, JSON.stringify(parsed));
          const item = parsed.belt.items[0];

          const isolatedRoot = await createTempCacheRoot(
            t3,
            "ct-selector-refused-",
          );
          await assert.rejects(
            () =>
              cacheSkillFolder({
                cacheRoot: isolatedRoot,
                repository: item.repo,
                folder: item.path,
                commit: item.commit,
                readSnapshot: async (identity) =>
                  refused.fixture.snapshotFor(identity.folder),
              }),
            refused.pattern,
          );
          assert.deepEqual(await snapshotDirEntries(isolatedRoot), []);

          const beforeShared = await snapshotDirEntries(cacheRoot);
          await assert.rejects(
            () =>
              cacheSkillFolder({
                cacheRoot,
                repository: item.repo,
                folder: item.path,
                commit: item.commit,
                readSnapshot: async (identity) =>
                  refused.fixture.snapshotFor(identity.folder),
              }),
            refused.pattern,
          );
          assert.deepEqual(await snapshotDirEntries(cacheRoot), beforeShared);
          assert.equal(
            beforeShared.some((name) => name.startsWith(".entry-")),
            true,
          );
        });
      }

      for (const spec of narrowSpecs) {
        const reused = await cacheSkillFolder({
          cacheRoot,
          repository: `github.com/${repository}`,
          folder: spec.path,
          commit: combined.commit,
          readSnapshot: offlineReader,
        });
        assert.deepEqual(reused, narrowResults.get(spec.path));
        assert.deepEqual(
          await readFile(join(reused.path, "SKILL.md")),
          Buffer.from(narrowFiles[`${spec.path}/SKILL.md`]),
        );
      }
    },
  );

  await t.test(
    "portable parent control succeeds and reuses offline",
    async (t2) => {
      const parsed = readBelt(
        makeBeltYaml([
          {
            name: "portable-parent",
            path: "skills",
            commit: portableParent.commit,
          },
        ]),
        "portable",
      );
      assert.equal(parsed.ok, true, JSON.stringify(parsed));
      const item = parsed.belt.items[0];
      const controlRoot = await createTempCacheRoot(
        t2,
        "ct-selector-portable-parent-",
      );

      let calls = 0;
      const cached = await cacheSkillFolder({
        cacheRoot: controlRoot,
        repository: item.repo,
        folder: item.path,
        commit: item.commit,
        readSnapshot: async (identity) => {
          calls += 1;
          return portableParent.snapshotFor(identity.folder);
        },
      });
      assert.equal(calls, 1);
      assert.deepEqual(cached.files, [
        "SKILL.md",
        "other/SKILL.md",
        "plain/SKILL.md",
      ]);
      assert.deepEqual(
        await readFile(join(cached.path, "SKILL.md")),
        Buffer.from("# Parent skill\n"),
      );
      assert.deepEqual(
        await readFile(join(cached.path, "plain", "SKILL.md")),
        Buffer.from("# Plain skill\n"),
      );
      assert.deepEqual(
        await readFile(join(cached.path, "other", "SKILL.md")),
        Buffer.from("# Other skill\n"),
      );

      const reused = await cacheSkillFolder({
        cacheRoot: controlRoot,
        repository: item.repo,
        folder: item.path,
        commit: item.commit,
        readSnapshot: offlineReader,
      });
      assert.deepEqual(reused, cached);
    },
  );

  await t.test(
    "invalid separator spellings are rejected by both readBelt and cacheSkillFolder",
    async (t2) => {
      const invalidPaths = [
        "skills//CON",
        "skills/./CON",
        "skills/CON/",
        "./skills/CON",
        "skills\\CON",
        "/skills/CON",
        "skills/../CON",
      ];
      const invalidRoot = await createTempCacheRoot(
        t2,
        "ct-selector-invalid-sep-",
      );

      for (const badPath of invalidPaths) {
        const parsed = readBelt(
          makeBeltYaml([
            {
              name: "bad-selector",
              path: badPath,
              commit: combined.commit,
            },
          ]),
          "portable",
        );
        assert.equal(parsed.ok, false, `expected ${badPath} to be rejected`);
        assert.ok(
          parsed.problems.some((problem) => problem.field === "items[0].path"),
          `expected items[0].path problem for ${badPath}: ${JSON.stringify(parsed.problems)}`,
        );

        let readerCalled = false;
        await assert.rejects(
          () =>
            cacheSkillFolder({
              cacheRoot: invalidRoot,
              repository: `github.com/${repository}`,
              folder: badPath,
              commit: combined.commit,
              readSnapshot: async () => {
                readerCalled = true;
                throw new Error("readSnapshot must not run for invalid folder");
              },
            }),
          /Invalid folder identity/,
        );
        assert.equal(readerCalled, false);
      }

      assert.deepEqual(await snapshotDirEntries(invalidRoot), []);
    },
  );
});
