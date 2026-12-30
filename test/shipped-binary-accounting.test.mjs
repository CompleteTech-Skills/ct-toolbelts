import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

test("mixed skill delivery exposes binary metadata and accounts only returned text", async (t) => {
  const folderPath = join(
    await realpath(await mkdtemp(join(tmpdir(), "shipped-binary-accounting-"))),
    "mixed-skill",
  );
  await mkdir(join(folderPath, "references"), { recursive: true });
  t.after(() => rm(folderPath, { recursive: true, force: true }));

  const instructions =
    "---\nname: mixed-skill\ndescription: Inspect a synthetic image and notes\n---\nPrivate instruction body stays unread.\n";
  const reference = "North notes\n";
  const imagePath = "references/fixture.png";
  const referencePath = "references/notes.txt";
  const smallImage = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0x00, 0x01, 0x02, 0x03]),
  ]);
  assert.equal(Buffer.byteLength(reference), smallImage.length);
  await writeFile(join(folderPath, "SKILL.md"), instructions);
  await writeFile(join(folderPath, imagePath), smallImage);
  await writeFile(join(folderPath, referencePath), reference);

  const folder = {
    path: await realpath(folderPath),
    files: ["SKILL.md", imagePath, referencePath],
    identity: {
      repository: "example/synthetic-skills",
      folder: "mixed-skill",
      commit: "synthetic-cache-entry",
    },
  };
  const skill = await describeSkill("mixed-skill", folder);
  const reader = createSkillReader((name) => name === "mixed-skill");
  reader.add(skill);

  const summary = skill.shown;
  assert.equal(
    summary,
    "skill mixed-skill: Inspect a synthetic image and notes",
  );
  assert.doesNotMatch(
    summary,
    /Private instruction body|fixture\.png|notes\.txt|North notes/,
  );

  const imageFullPath = join(folder.path, imagePath);
  const smallBinaryResponse = await reader.read("mixed-skill", imagePath);
  assert.equal(
    smallBinaryResponse,
    `${imageFullPath} (${smallImage.length} bytes; content omitted)`,
  );
  assert.doesNotMatch(smallBinaryResponse, /\u0000|PNG|fixture payload/);

  const events = [
    {
      kind: "skill",
      name: skill.name,
      event: "loaded",
      text: summary,
    },
    {
      kind: "skill",
      name: skill.name,
      event: "instructions-read",
      text: smallBinaryResponse,
      textMode: "additional",
      part: imagePath,
    },
  ];
  const afterSmallImage = contextUsage({ events });
  assert.equal(
    afterSmallImage.items[0].tokens,
    estimateItemSize(summary + smallBinaryResponse),
  );

  const largeImage = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(16 * 1024, 0xa5),
  ]);
  await writeFile(join(folder.path, imagePath), largeImage);
  const largeBinaryResponse = await reader.read("mixed-skill", imagePath);
  assert.equal(
    largeBinaryResponse,
    `${imageFullPath} (${largeImage.length} bytes; content omitted)`,
  );
  assert.notEqual(largeBinaryResponse, smallBinaryResponse);
  assert.doesNotMatch(largeBinaryResponse, /\u0000|PNG|fixture payload/);

  events.push({
    kind: "skill",
    name: skill.name,
    event: "instructions-read",
    text: largeBinaryResponse,
    textMode: "additional",
    part: imagePath,
  });
  const afterLargeImage = contextUsage({ events });
  assert.equal(
    afterLargeImage.items[0].tokens,
    estimateItemSize(summary + smallBinaryResponse + largeBinaryResponse),
  );
  assert.ok(afterLargeImage.items[0].tokens < largeImage.length / 4);

  const deliveredReference = await reader.read("mixed-skill", referencePath);
  assert.equal(deliveredReference, reference);
  events.push({
    kind: "skill",
    name: skill.name,
    event: "instructions-read",
    text: deliveredReference,
    textMode: "additional",
    part: referencePath,
  });
  const afterText = contextUsage({ events });
  assert.equal(
    afterText.items[0].tokens,
    estimateItemSize(
      summary + smallBinaryResponse + largeBinaryResponse + deliveredReference,
    ),
  );
  assert.equal(afterText.items[0].inContext, true);

  reader.remove("mixed-skill");
  await assert.rejects(
    reader.read("mixed-skill", referencePath),
    /mixed-skill is not loaded\. Do not follow it from memory\./,
  );
});
