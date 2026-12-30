import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  describeSkill,
  createSkillReader,
} from "../packages/server/src/skill-delivery.ts";

async function fixture(
  t,
  skill = "---\nname: skill\ndescription: A useful skill\n---\nBody text\n",
) {
  const path = await mkdtemp(join(tmpdir(), "skill-delivery-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  await writeFile(join(path, "SKILL.md"), skill);
  await mkdir(join(path, "references"));
  await writeFile(join(path, "references", "guide.md"), "Guide text\n");
  return {
    path,
    files: ["SKILL.md", "references/guide.md"],
    identity: { repository: "example/skills", folder: "skill", commit: "abc" },
  };
}

test("load shows only the sanitized name and description; reading returns full instructions", async (t) => {
  const folder = await fixture(
    t,
    "---\r\ndescription: 'A useful\r\n  skill'\r\n---\r\nSECRET BODY\r\n",
  );
  const skill = await describeSkill("belt-name", folder);
  assert.equal(skill.shown, "skill belt-name: A useful skill");
  assert.equal(skill.kind, "skill");
  const reader = createSkillReader((name) => name === "belt-name");
  reader.add(skill);
  const output = await reader.read("belt-name");
  assert.match(output, /SECRET BODY/);
  assert.match(
    output,
    new RegExp(folder.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  );
  assert.match(output, /references\/guide\.md/);
  assert.match(
    await reader.read("belt-name", "references/guide.md"),
    /Guide text/,
  );
});

test("parses quoted and block descriptions and strips control characters from shown text", async (t) => {
  const single = await fixture(
    t,
    "---\ndescription: 'one ''quoted'' line'\nother: ignored\n---\nBody\n",
  );
  assert.equal(
    (await describeSkill("single", single)).shown,
    "skill single: one 'quoted' line",
  );
  const double = await fixture(
    t,
    '---\ndescription: "double\\nquoted"\n---\nBody\n',
  );
  assert.equal(
    (await describeSkill("double", double)).shown,
    "skill double: double quoted",
  );
  for (const marker of ["|", ">-"]) {
    const block = await fixture(
      t,
      `---\ndescription: ${marker}\n  first line\n  second line\n---\nBody\n`,
    );
    assert.equal(
      (await describeSkill("block", block)).shown,
      "skill block: first line second line",
    );
  }
});

test("parses comments after block and quoted description scalars", async (t) => {
  for (const [value, expected] of [
    ["| # summary\n  Builds websites", "Builds websites"],
    [">- # summary\n  Builds\n  websites", "Builds websites"],
    ["|2- # summary\n  Builds websites", "Builds websites"],
    ["'Builds # sites' # summary", "Builds # sites"],
    ["'It''s useful' # summary", "It's useful"],
    ['"Builds \\"quoted\\" sites" # summary', 'Builds "quoted" sites'],
    ["'Builds\n  websites' # summary", "Builds websites"],
    ["Builds # summary", "Builds"],
    ["Builds#sites", "Builds#sites"],
  ]) {
    const folder = await fixture(t, `---\ndescription: ${value}\n---\n`);
    assert.equal(
      (await describeSkill("demo", folder)).shown,
      `skill demo: ${expected}`,
    );
  }
});

test("parses complete YAML descriptions and rejects invalid values", async (t) => {
  for (const [frontMatter, expected] of [
    ["description:\n  A useful skill", "A useful skill"],
    [
      "description: A useful skill\n  for writing tests",
      "A useful skill for writing tests",
    ],
    ['description: "\\x41 \\u0042 \\N skill"', "A B skill"],
    ["description: >\n  first\n\n  second", "first second"],
  ]) {
    const folder = await fixture(t, `---\n${frontMatter}\n---\n`);
    assert.equal(
      (await describeSkill("demo", folder)).shown,
      `skill demo: ${expected}`,
    );
  }
  for (const frontMatter of [
    "description: # no description",
    "description: null",
    "description: 42",
    "description: [one, two]",
    'description: "unterminated',
    'description: "\\n\\t"',
    "description: one\ndescription: two",
  ]) {
    const folder = await fixture(t, `---\n${frontMatter}\n---\n`);
    await assert.rejects(describeSkill("demo", folder), /description/);
  }
});

async function makeTestSymlink(
  target,
  path,
  create = symlink,
  platform = process.platform,
) {
  try {
    await create(target, path);
    return true;
  } catch (error) {
    if (
      platform === "win32" &&
      (error.code === "EPERM" || error.code === "EACCES")
    )
      return false;
    throw error;
  }
}

test("handles unavailable Windows symlink privileges without hiding other failures", async () => {
  for (const code of ["EPERM", "EACCES"]) {
    const create = async () => {
      throw Object.assign(new Error(code), { code });
    };
    assert.equal(
      await makeTestSymlink("target", "link", create, "win32"),
      false,
    );
    await assert.rejects(makeTestSymlink("target", "link", create, "linux"), {
      code,
    });
  }
  const create = async () => {
    throw Object.assign(new Error("missing"), { code: "ENOENT" });
  };
  await assert.rejects(makeTestSymlink("target", "link", create, "win32"), {
    code: "ENOENT",
  });
  assert.equal(
    await makeTestSymlink("target", "link", async () => {}, "win32"),
    true,
  );
});

test("refuses unlisted paths, parent paths, and symlinks", async (t) => {
  const folder = await fixture(t);
  const reader = createSkillReader(() => true);
  reader.add(await describeSkill("skill", folder));
  await assert.rejects(reader.read("skill", "../outside"));
  await assert.rejects(reader.read("skill", "missing.md"));
  await assert.rejects(reader.read("skill", "/etc/passwd"));
  await assert.rejects(reader.read("skill", "references\\guide.md"));
  await t.test("refuses a symlink when creation is supported", async (t) => {
    await rm(join(folder.path, "references"), { recursive: true });
    await mkdir(join(folder.path, "references"));
    const outside = join(folder.path, "outside.md");
    await writeFile(outside, "outside\n");
    if (
      !(await makeTestSymlink(
        outside,
        join(folder.path, "references", "guide.md"),
      ))
    ) {
      t.skip("Windows symlink privilege is unavailable");
      return;
    }
    await assert.rejects(
      reader.read("skill", "references/guide.md"),
      /symbolic link/i,
    );
  });
});

test("binary shipped files return path and size, and unloaded reads fail", async (t) => {
  const folder = await fixture(t);
  await writeFile(
    join(folder.path, "references", "guide.md"),
    Buffer.from([0x61, 0x00, 0x62]),
  );
  const reader = createSkillReader((name) => name === "skill");
  reader.add(await describeSkill("skill", folder));
  const binary = await reader.read("skill", "references/guide.md");
  const expectedPath = join(folder.path, "references", "guide.md");
  assert.equal(binary, `${expectedPath} (3 bytes; content omitted)`);
  assert.doesNotMatch(binary, /a\0b/);
  await writeFile(
    join(folder.path, "references", "guide.md"),
    Buffer.from([0xff, 0xfe]),
  );
  assert.equal(
    await reader.read("skill", "references/guide.md"),
    `${expectedPath} (2 bytes; content omitted)`,
  );
  await writeFile(
    join(folder.path, "references", "guide.md"),
    "x".repeat(256 * 1024 + 1),
  );
  assert.equal(
    await reader.read("skill", "references/guide.md"),
    `${expectedPath} (262145 bytes; content omitted)`,
  );
  reader.remove("skill");
  await assert.rejects(
    reader.read("skill"),
    /skill is not loaded\. Do not follow it from memory\./,
  );
});

test("missing front matter or description names the skill in the error", async (t) => {
  for (const contents of [
    "Body only\n",
    "---\nname: absent\n---\nBody\n",
    "---\nname: empty\ndescription: ''\n---\n",
  ]) {
    const folder = await fixture(t, contents);
    await assert.rejects(
      describeSkill("missing-skill", folder),
      /missing-skill/,
    );
  }
});
