import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parse as parseYaml } from "yaml";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/scalar-skills";
const nested = "skills/Guide..v1";
const sibling = "skills/Guide.v1";
const contents = new Map([
  [".", "Root skill\n"],
  [nested, "Two interior dots\n"],
  [sibling, "One interior dot\n"],
]);

function objectId(type, body) {
  return createHash("sha1")
    .update(`${type} ${body.length}\0`)
    .update(body)
    .digest("hex");
}

// All three folders belong to one revision, so only the folder can change the pin.
function makeRevision() {
  const trees = {};
  function tree(...entries) {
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
  const skill = (folder) => [
    "100644",
    "SKILL.md",
    objectId("blob", Buffer.from(contents.get(folder))),
  ];
  const skills = tree(
    ["40000", "Guide..v1", tree(skill(nested))],
    ["40000", "Guide.v1", tree(skill(sibling))],
  );
  const root = tree(skill("."), ["40000", "skills", skills]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const body = Buffer.from(
    `tree ${root}\nauthor ${author}\ncommitter ${author}\n\nYAML path fixture\n`,
  );
  return {
    commit: objectId("commit", body),
    git: { commit: body.toString("base64"), trees },
  };
}

const { commit, git } = makeRevision();
const pin = (folder) => ({ repository, folder, commit });

function beltText(scalar) {
  return `format_version: 1
name: scalar-paths
version: 1.0.0
items:
  - kind: skill
    name: guide
    repo: github.com/${repository}
    commit: "${commit}"
    path: ${scalar}
`;
}

async function openCache(t) {
  const temporary = await mkdtemp(join(tmpdir(), "scalar-paths-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = await realpath(temporary);
  const requests = [];

  async function readSnapshot(identity) {
    requests.push({ ...identity });
    const { folder } = identity;
    assert.ok(contents.has(folder), `Unexpected folder ${folder}`);
    const entries = [...contents]
      .filter(([path]) => folder === "." || path === folder)
      .map(([path, text]) => ({
        path: path === folder ? "SKILL.md" : `${path}/SKILL.md`,
        kind: "file",
        executable: false,
        bytes: Buffer.from(text),
      }));
    return { ...pin(folder), complete: true, git, entries };
  }

  async function handoff(scalar) {
    const result = readBelt(beltText(scalar), "portable");
    if (!result.ok) return result;
    const [item] = result.belt.items;
    const cached = await cacheSkillFolder({
      repository: item.repo,
      folder: item.path,
      commit: item.commit,
      cacheRoot,
      readSnapshot,
    });
    return { ...result, cached };
  }

  async function accept(scalar, folder) {
    const result = await handoff(scalar);
    assert.equal(
      result.ok,
      true,
      `${scalar} — ${JSON.stringify(result.problems)}`,
    );
    assert.deepEqual(result.belt.items, [
      {
        kind: "skill",
        name: "guide",
        repo: `github.com/${repository}`,
        path: folder,
        commit,
      },
    ]);
    const { cached } = result;
    assert.deepEqual(cached.identity, pin(folder), scalar);
    assert.equal(
      await readFile(join(cached.path, "SKILL.md"), "utf8"),
      contents.get(folder),
      scalar,
    );
    return cached;
  }

  async function reject(scalar, reason) {
    const before = requests.length;
    const result = await handoff(scalar);
    assert.equal(result.ok, false, scalar);
    assert.equal("belt" in result, false, scalar);
    assert.deepEqual(
      result.problems.map(({ field }) => field),
      ["items[0].path"],
      scalar,
    );
    assert.match(result.problems[0].message, reason, scalar);
    assert.equal(requests.length, before, scalar);
  }

  return { accept, reject, requests, cacheRoot };
}

test("plain, quoted and escaped paths reuse exactly one pin per decoded folder", async (t) => {
  const { accept, requests } = await openCache(t);
  const root = await accept(".", ".");
  for (const scalar of ["'.'", '"."', String.raw`"\u002e"`]) {
    assert.deepEqual(await accept(scalar, "."), root);
  }
  assert.deepEqual(requests, [pin(".")]);

  const dotted = await accept(nested, nested);
  assert.notEqual(dotted.path, root.path);
  for (const scalar of [
    "'skills/Guide..v1'",
    '"skills/Guide..v1"',
    String.raw`"skills\/Guide\u002e\u002ev1"`,
    String.raw`"skills\u002f\u0047uide..v1"`,
  ]) {
    assert.deepEqual(await accept(scalar, nested), dotted);
  }
  assert.deepEqual(requests, [pin("."), pin(nested)]);

  const changed = await accept(String.raw`"skills/Guide\u002ev1"`, sibling);
  assert.notEqual(changed.path, dotted.path);
  assert.deepEqual(await accept(sibling, sibling), changed);
  assert.deepEqual(await accept(nested, nested), dotted);
  assert.deepEqual(requests, [pin("."), pin(nested), pin(sibling)]);
});

test("invalid decoded folders stop at the path field before any snapshot read", async (t) => {
  const { reject, cacheRoot } = await openCache(t);
  for (const scalar of [
    '""',
    "./",
    "'./skills/Guide..v1'",
    String.raw`"\u002e\u002e"`,
    String.raw`"\u002fskills/Guide..v1"`,
    String.raw`"skills/\u002fGuide..v1"`,
    String.raw`"skills/\u002e/Guide..v1"`,
    String.raw`"skills/.\u002e/Guide..v1"`,
    String.raw`"skills/Guide..v1\u002f"`,
    String.raw`"skills\\Guide..v1"`,
    String.raw`'skills/Guide\u002e\u002ev1'`,
    String.raw`"skills/Guide..v1\u0020"`,
    String.raw`"skills/Guid\u00e9..v1"`,
    String.raw`".\n"`,
    `"${"a".repeat(240)}\\u0062"`,
  ]) {
    await reject(scalar, /belt format/);
  }
  assert.deepEqual(await readdir(cacheRoot), []);
});

test("literal blocks are unsupported, and only the stripped value is a valid quoted path", async (t) => {
  const { accept, reject, requests } = await openCache(t);
  const stripped = `|-\n      ${nested}`;
  const retained = `|\n      ${nested}`;
  await reject(stripped, /block scalars/i);
  await reject(retained, /block scalars/i);
  assert.deepEqual(requests, []);

  // Check YAML chomping independently, then use the belt format's single-line syntax.
  const withoutBreak = parseYaml(beltText(stripped)).items[0].path;
  const withBreak = parseYaml(beltText(retained)).items[0].path;
  assert.equal(withoutBreak, nested);
  assert.equal(withBreak, `${nested}\n`);
  const cached = await accept(JSON.stringify(withoutBreak), nested);
  await reject(JSON.stringify(withBreak), /belt format/);
  assert.deepEqual(await accept(nested, nested), cached);
  assert.deepEqual(requests, [pin(nested)]);
});
