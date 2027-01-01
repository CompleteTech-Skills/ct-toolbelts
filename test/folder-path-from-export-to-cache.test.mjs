import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/path-punctuation-skills";
const repositoryUrl = `github.com/${repository}`;
const folders = [".", "skills/guide.v2", "skills/guide-v2", "skills/guide_v2"];

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function makeGitFixture() {
  const trees = {};
  function tree(entries) {
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }
  const root = { dirs: new Map(), files: new Map() };
  const folderNodes = new Map();
  for (const [index, folder] of folders.entries()) {
    const skill = Buffer.from(
      `---\nname: fixture-${index}\ndescription: Synthetic fixture\n---\n`,
    );
    const companion = Buffer.from(`companion ${index}: ${folder}\n`);
    let node = root;
    if (folder !== ".") {
      for (const segment of folder.split("/")) {
        if (!node.dirs.has(segment))
          node.dirs.set(segment, { dirs: new Map(), files: new Map() });
        node = node.dirs.get(segment);
      }
    }
    node.files.set("SKILL.md", skill);
    if (!node.dirs.has("references"))
      node.dirs.set("references", { dirs: new Map(), files: new Map() });
    node.dirs.get("references").files.set("companion.txt", companion);
    folderNodes.set(folder, { node, skill, companion });
  }
  function writeTree(node) {
    const entries = [];
    for (const [name, child] of node.dirs)
      entries.push(["40000", name, writeTree(child)]);
    for (const [name, bytes] of node.files)
      entries.push(["100644", name, objectId("blob", bytes)]);
    return tree(entries);
  }
  const rootTree = writeTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic folder fixture\n`,
  );
  const commit = objectId("commit", commitBody);
  const snapshots = new Map();
  for (const folder of folders) {
    const { node, skill, companion } = folderNodes.get(folder);
    let entries = [
      { path: "SKILL.md", kind: "file", executable: false, bytes: skill },
      {
        path: "references/companion.txt",
        kind: "file",
        executable: false,
        bytes: companion,
      },
    ];
    if (folder === ".") {
      entries = [];
      for (const [nestedFolder, nested] of folderNodes) {
        if (nestedFolder === ".") {
          entries.push(
            {
              path: "SKILL.md",
              kind: "file",
              executable: false,
              bytes: nested.skill,
            },
            {
              path: "references/companion.txt",
              kind: "file",
              executable: false,
              bytes: nested.companion,
            },
          );
        } else {
          entries.push(
            {
              path: `${nestedFolder}/SKILL.md`,
              kind: "file",
              executable: false,
              bytes: nested.skill,
            },
            {
              path: `${nestedFolder}/references/companion.txt`,
              kind: "file",
              executable: false,
              bytes: nested.companion,
            },
          );
        }
      }
    }
    void node;
    snapshots.set(folder, {
      repository: repositoryUrl,
      folder,
      commit,
      complete: true,
      git: { commit: commitBody.toString("base64"), trees },
      entries,
    });
  }
  return { commit, snapshots };
}

async function relativeFiles(root, current = root) {
  const result = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const full = join(current, entry.name);
    assert.equal(entry.isSymbolicLink(), false);
    if (entry.isDirectory()) result.push(...(await relativeFiles(root, full)));
    else result.push(relative(root, full).split(sep).join("/"));
  }
  return result.sort();
}

test("saved export recipient preview preserves punctuation paths through offline folder cache", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-path-export-cache-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const library = openBeltLibrary({
    root: join(temporary, "library"),
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-12-30T10:00:00.000Z"),
  });
  const { commit, snapshots } = makeGitFixture();
  const sourceBelt = {
    format_version: 1,
    name: "punctuation-paths",
    version: "1.0.0",
    items: folders.map((path, index) => ({
      kind: "skill",
      name: `fixture-${index}`,
      repo: repositoryUrl,
      path,
      commit,
    })),
  };
  const saved = await library.put(JSON.stringify(sourceBelt), "saved");
  assert.equal(saved.status, "stored");

  // The exported document is produced from the saved belt's parsed content.
  const exportedDocument = `${JSON.stringify(JSON.parse(saved.entry.text), null, 2)}\n`;
  const documentPath = join(temporary, "punctuation-paths.belt.json");
  await writeFile(documentPath, exportedDocument);
  const preview = await previewImport(
    { kind: "file", path: documentPath },
    {
      async openFile(path) {
        const info = await lstat(path);
        return {
          isFile: info.isFile() && !info.isSymbolicLink(),
          chunks: createReadStream(path),
        };
      },
      async fetch() {
        assert.fail("recipient preview must not fetch");
      },
    },
  );
  assert.equal(preview.status, "preview");
  if (preview.status !== "preview") return;
  const requests = preview.rows
    .filter((row) => row.kind === "skill")
    .map((row) => ({
      repository: row.repo,
      folder: row.path,
      commit: row.commit,
    }));
  assert.deepEqual(
    requests.map(({ folder }) => folder),
    folders,
  );

  const cacheRoot = join(temporary, "cache");
  const cachedByPath = new Map();
  for (const request of requests) {
    const cached = await cacheSkillFolder({
      ...request,
      cacheRoot,
      readSnapshot: async (identity) => snapshots.get(identity.folder),
    });
    cachedByPath.set(request.folder, cached);
  }

  const malformedPath = join(temporary, "malformed.belt.json");
  await writeFile(
    malformedPath,
    JSON.stringify({
      ...sourceBelt,
      items: [{ ...sourceBelt.items[1], path: "skills//guide.v2" }],
    }),
  );
  const malformed = await previewImport(
    { kind: "file", path: malformedPath },
    {
      async openFile(path) {
        const info = await lstat(path);
        return { isFile: info.isFile(), chunks: createReadStream(path) };
      },
      async fetch() {
        assert.fail("recipient preview must not fetch");
      },
    },
  );
  assert.equal(malformed.status, "invalid");

  let offlineReads = 0;
  for (const request of [...requests].reverse()) {
    const reopened = await cacheSkillFolder({
      ...request,
      cacheRoot,
      readSnapshot: async () => {
        offlineReads += 1;
        throw new Error("offline cache reopen must not read source");
      },
    });
    assert.deepEqual(reopened, cachedByPath.get(request.folder));
    assert.deepEqual(
      await relativeFiles(reopened.path),
      snapshots
        .get(request.folder)
        .entries.map((entry) => entry.path)
        .sort(),
    );
    for (const entry of snapshots.get(request.folder).entries) {
      assert.deepEqual(
        await readFile(join(reopened.path, ...entry.path.split("/"))),
        entry.bytes,
      );
    }
    assert.deepEqual(
      await readFile(
        join(reopened.path, "references", "companion.txt"),
        "utf8",
      ),
      `companion ${folders.indexOf(request.folder)}: ${request.folder}\n`,
    );
  }
  assert.equal(offlineReads, 0);
});
