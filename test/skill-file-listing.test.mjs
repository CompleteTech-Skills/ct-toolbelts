import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

test("lists shipped paths individually and each displayed path can be read", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "skill-file-listing-"));
  const path = await realpath(temporary);
  t.after(() => rm(path, { recursive: true, force: true }));

  const files = [
    "notes.md",
    "references/guide.md",
    "folder with spaces/read me.md",
    "punctuation/a, quoted file!.md",
    "Unicode/naïve 東京.md",
  ];
  await writeFile(
    join(path, "SKILL.md"),
    "---\ndescription: A listing test\n---\nPrivate instructions\n",
  );
  for (const [index, file] of files.entries()) {
    const target = join(path, ...file.split("/"));
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, `file body ${index}`);
  }

  const folder = {
    path,
    files: ["SKILL.md", ...files],
    identity: {
      repository: "example/skills",
      folder: "listing",
      commit: "abc",
    },
  };
  const skill = await describeSkill("listing", folder);
  assert.equal(skill.shown, "skill listing: A listing test");
  assert.doesNotMatch(skill.shown, /notes\.md|references|naïve/);

  const loaded = true;
  const reader = createSkillReader(() => loaded);
  reader.add(skill);
  const response = await reader.read("listing");
  assert.match(response, /Private instructions/);
  assert.match(
    response,
    new RegExp(`Folder: ${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
  );

  const displayed = response
    .split("\n")
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2));
  assert.deepEqual(
    displayed,
    files.map((file) => (/[,\s"]/u.test(file) ? JSON.stringify(file) : file)),
  );
  for (const [index, file] of files.entries()) {
    assert.equal(
      await reader.read("listing", displayed[index]),
      `file body ${index}`,
    );
  }
  assert.match(response, /pass one listed path as file to read it/);
  assert.match(response, /quoted paths are JSON strings/);

  reader.remove("listing");
  await assert.rejects(
    reader.read("listing", files[0]),
    /listing is not loaded/,
  );
});

test("accepts a displayed JSON path with a double quote", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "skill-file-listing-quote-"));
  const path = await realpath(temporary);
  t.after(() => rm(path, { recursive: true, force: true }));
  await writeFile(
    join(path, "SKILL.md"),
    "---\ndescription: Quote\n---\nInstructions\n",
  );
  const quoted = 'punctuation/a"quoted"file.md';
  const reader = createSkillReader(() => true);
  reader.add(
    await describeSkill("quote", {
      path,
      files: ["SKILL.md", quoted],
      identity: {
        repository: "example/skills",
        folder: "quote",
        commit: "abc",
      },
    }),
  );
  const response = await reader.read("quote");
  const listing = response.split("\n").find((line) => line.startsWith("- "));
  assert.equal(listing, `- ${JSON.stringify(quoted)}`);
  await assert.rejects(reader.read("quote", listing.slice(2)), /ENOENT/);
});

test("keeps the established listing for unambiguous paths", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "skill-file-listing-plain-"));
  const path = await realpath(temporary);
  t.after(() => rm(path, { recursive: true, force: true }));
  const files = ["references/nested/first.txt", "references/nested/second.txt"];
  const instructions = "---\ndescription: Plain paths\n---\nInstructions\n";
  await writeFile(join(path, "SKILL.md"), instructions);
  for (const file of files) {
    const target = join(path, ...file.split("/"));
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, file);
  }
  const reader = createSkillReader(() => true);
  reader.add(
    await describeSkill("plain", {
      path,
      files: ["SKILL.md", ...files],
      identity: {
        repository: "example/skills",
        folder: "plain",
        commit: "abc",
      },
    }),
  );

  assert.equal(
    await reader.read("plain"),
    `${instructions}\n\nFolder: ${path}\nOther shipped files: ${files.join(", ")}. Pass the file path as file to read one.`,
  );
});

test("an empty folder gives readable guidance without inventing a file", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "skill-file-listing-empty-"));
  const path = await realpath(temporary);
  t.after(() => rm(path, { recursive: true, force: true }));
  await writeFile(
    join(path, "SKILL.md"),
    "---\ndescription: Empty\n---\nInstructions\n",
  );
  const reader = createSkillReader(() => true);
  reader.add(
    await describeSkill("empty", {
      path,
      files: ["SKILL.md"],
      identity: {
        repository: "example/skills",
        folder: "empty",
        commit: "abc",
      },
    }),
  );
  assert.match(await reader.read("empty"), /Other shipped files[\s\S]*\nnone$/);
});
