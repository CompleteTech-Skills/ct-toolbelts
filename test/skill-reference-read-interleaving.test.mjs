import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const ALPHA_NAME = "alpha-skill";
const BETA_NAME = "beta-skill";
const SHARED_FILE = "references/guide.md";
const UNLISTED_FILE = "references/extra.md";
const MISSING_ON_DISK_FILE = "references/missing.md";

const ALPHA_DESCRIPTION = "Short synthetic description for alpha.";
const BETA_DESCRIPTION = "Short synthetic description for beta.";

const ALPHA_BODY = [
  "---",
  `name: ${ALPHA_NAME}`,
  `description: ${ALPHA_DESCRIPTION}`,
  "---",
  "ALPHA_INSTRUCTIONS_SENTINEL",
  "Follow the synthetic alpha instructions.",
  "",
].join("\n");

const BETA_BODY = [
  "---",
  `name: ${BETA_NAME}`,
  `description: ${BETA_DESCRIPTION}`,
  "---",
  "BETA_INSTRUCTIONS_SENTINEL",
  "Follow the synthetic beta instructions.",
  "",
].join("\n");

const ALPHA_GUIDE = "ALPHA_SHARED_GUIDE_CONTENT\n";
const BETA_GUIDE = "BETA_SHARED_GUIDE_CONTENT\n";
const BETA_EXTRA = "BETA_EXTRA_REFERENCE_CONTENT\n";
const BETA_MISSING_MATCH = "BETA_PRESENT_REFERENCE_CONTENT\n";

function expectedInstructions(body, folderPath, otherFiles) {
  return `${body}\n\nFolder: ${resolve(folderPath)}\nOther shipped files: ${otherFiles.join(", ")}. Pass the file path as file to read one.`;
}

async function createFixture(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "skill-reference-read-interleaving-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const alphaPath = join(root, ALPHA_NAME);
  const betaPath = join(root, BETA_NAME);
  await mkdir(join(alphaPath, "references"), { recursive: true });
  await mkdir(join(betaPath, "references"), { recursive: true });

  await writeFile(join(alphaPath, "SKILL.md"), ALPHA_BODY);
  await writeFile(join(alphaPath, SHARED_FILE), ALPHA_GUIDE);

  await writeFile(join(betaPath, "SKILL.md"), BETA_BODY);
  await writeFile(join(betaPath, SHARED_FILE), BETA_GUIDE);
  await writeFile(join(betaPath, UNLISTED_FILE), BETA_EXTRA);
  await writeFile(join(betaPath, MISSING_ON_DISK_FILE), BETA_MISSING_MATCH);

  const alphaOtherFiles = [SHARED_FILE, MISSING_ON_DISK_FILE];
  const betaOtherFiles = [SHARED_FILE, UNLISTED_FILE, MISSING_ON_DISK_FILE];

  const alphaFolder = {
    path: alphaPath,
    files: ["SKILL.md", ...alphaOtherFiles],
    identity: {
      repository: "example/synthetic-skills",
      folder: `skills/${ALPHA_NAME}`,
      commit: "1111111111111111111111111111111111111111",
    },
  };
  const betaFolder = {
    path: betaPath,
    files: ["SKILL.md", ...betaOtherFiles],
    identity: {
      repository: "example/synthetic-skills",
      folder: `skills/${BETA_NAME}`,
      commit: "2222222222222222222222222222222222222222",
    },
  };

  return {
    alphaFolder,
    betaFolder,
    alphaOtherFiles,
    betaOtherFiles,
  };
}

test("interleaved reads keep two skills isolated and survive unloading one", async (t) => {
  const { alphaFolder, betaFolder, alphaOtherFiles, betaOtherFiles } =
    await createFixture(t);

  const alphaSkill = await describeSkill(ALPHA_NAME, alphaFolder);
  const betaSkill = await describeSkill(BETA_NAME, betaFolder);

  assert.equal(alphaSkill.shown, `skill ${ALPHA_NAME}: ${ALPHA_DESCRIPTION}`);
  assert.equal(betaSkill.shown, `skill ${BETA_NAME}: ${BETA_DESCRIPTION}`);

  const hiddenContent = [
    "ALPHA_INSTRUCTIONS_SENTINEL",
    "BETA_INSTRUCTIONS_SENTINEL",
    "ALPHA_SHARED_GUIDE_CONTENT",
    "BETA_SHARED_GUIDE_CONTENT",
    "BETA_EXTRA_REFERENCE_CONTENT",
    "BETA_PRESENT_REFERENCE_CONTENT",
  ];
  for (const text of hiddenContent) {
    assert.equal(alphaSkill.shown.includes(text), false);
    assert.equal(betaSkill.shown.includes(text), false);
  }

  const loaded = new Set([ALPHA_NAME, BETA_NAME]);
  const reader = createSkillReader((name) => loaded.has(name));
  reader.add(alphaSkill);
  reader.add(betaSkill);

  const expectedAlphaMain = expectedInstructions(
    ALPHA_BODY,
    alphaFolder.path,
    alphaOtherFiles,
  );
  const expectedBetaMain = expectedInstructions(
    BETA_BODY,
    betaFolder.path,
    betaOtherFiles,
  );

  // Interleave sequential reads of supporting files and main instructions.
  assert.equal(await reader.read(ALPHA_NAME, SHARED_FILE), ALPHA_GUIDE);
  assert.equal(await reader.read(BETA_NAME), expectedBetaMain);
  assert.equal(await reader.read(BETA_NAME, SHARED_FILE), BETA_GUIDE);
  assert.equal(await reader.read(ALPHA_NAME), expectedAlphaMain);

  // Interleave concurrent reads across both skills.
  const [alphaFileRead, betaMainRead, betaFileRead, alphaMainRead] =
    await Promise.all([
      reader.read(ALPHA_NAME, SHARED_FILE),
      reader.read(BETA_NAME),
      reader.read(BETA_NAME, SHARED_FILE),
      reader.read(ALPHA_NAME),
    ]);
  assert.equal(alphaFileRead, ALPHA_GUIDE);
  assert.equal(betaMainRead, expectedBetaMain);
  assert.equal(betaFileRead, BETA_GUIDE);
  assert.equal(alphaMainRead, expectedAlphaMain);

  // Missing supporting file on alpha (unlisted) leaves beta readable.
  await assert.rejects(
    reader.read(ALPHA_NAME, UNLISTED_FILE),
    new RegExp(`File is not shipped with this skill: ${UNLISTED_FILE}`),
  );
  assert.equal(await reader.read(BETA_NAME, UNLISTED_FILE), BETA_EXTRA);

  // Missing supporting file on alpha (listed but absent on disk) leaves beta readable.
  await assert.rejects(reader.read(ALPHA_NAME, MISSING_ON_DISK_FILE), {
    code: "ENOENT",
  });
  assert.equal(
    await reader.read(BETA_NAME, MISSING_ON_DISK_FILE),
    BETA_MISSING_MATCH,
  );

  // Unload only alpha and repeat the reads.
  loaded.delete(ALPHA_NAME);
  reader.remove(ALPHA_NAME);

  await assert.rejects(
    reader.read(ALPHA_NAME),
    new RegExp(
      `${ALPHA_NAME} is not loaded\\. Do not follow it from memory\\.`,
    ),
  );
  await assert.rejects(
    reader.read(ALPHA_NAME, SHARED_FILE),
    new RegExp(
      `${ALPHA_NAME} is not loaded\\. Do not follow it from memory\\.`,
    ),
  );

  assert.equal(await reader.read(BETA_NAME, SHARED_FILE), BETA_GUIDE);
  assert.equal(await reader.read(BETA_NAME), expectedBetaMain);
  assert.equal(await reader.read(BETA_NAME, UNLISTED_FILE), BETA_EXTRA);
  assert.equal(
    await reader.read(BETA_NAME, MISSING_ON_DISK_FILE),
    BETA_MISSING_MATCH,
  );
});

test("unloading the second skill leaves the first skill readable", async (t) => {
  const { alphaFolder, betaFolder, alphaOtherFiles } = await createFixture(t);

  const alphaSkill = await describeSkill(ALPHA_NAME, alphaFolder);
  const betaSkill = await describeSkill(BETA_NAME, betaFolder);

  const loaded = new Set([ALPHA_NAME, BETA_NAME]);
  const reader = createSkillReader((name) => loaded.has(name));
  reader.add(alphaSkill);
  reader.add(betaSkill);

  // Interleave before unloading beta.
  assert.equal(await reader.read(BETA_NAME, SHARED_FILE), BETA_GUIDE);
  assert.equal(await reader.read(ALPHA_NAME, SHARED_FILE), ALPHA_GUIDE);

  // Unload beta via predicate only to confirm the guard denies without removal.
  loaded.delete(BETA_NAME);

  await assert.rejects(
    reader.read(BETA_NAME),
    new RegExp(`${BETA_NAME} is not loaded\\. Do not follow it from memory\\.`),
  );
  await assert.rejects(
    reader.read(BETA_NAME, SHARED_FILE),
    new RegExp(`${BETA_NAME} is not loaded\\. Do not follow it from memory\\.`),
  );

  assert.equal(
    await reader.read(ALPHA_NAME),
    expectedInstructions(ALPHA_BODY, alphaFolder.path, alphaOtherFiles),
  );
  assert.equal(await reader.read(ALPHA_NAME, SHARED_FILE), ALPHA_GUIDE);
});
