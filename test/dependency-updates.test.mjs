import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import test from "node:test";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const configPath = join(root, ".github", "dependabot.yml");

test("Dependabot updates the root, Actions, and finished experiment", async () => {
  const raw = await readFile(configPath, "utf8");
  const config = parse(raw);

  assert.equal(config.version, 2);
  assert.equal(config.updates.length, 3);
  for (const update of config.updates) {
    assert.ok(Number.isInteger(update["open-pull-requests-limit"]));
    assert.ok(update["open-pull-requests-limit"] > 0);
  }

  const updates = new Map(
    config.updates.map((update) => [
      `${update["package-ecosystem"]}:${update.directory}`,
      update,
    ]),
  );
  assert.deepEqual([...updates.keys()].sort(), [
    "github-actions:/",
    "npm:/",
    "npm:/experiments/script-sandbox",
  ]);

  const rootNpm = updates.get("npm:/");
  const actions = config.updates.find(
    (update) => update["package-ecosystem"] === "github-actions",
  );
  const experiment = updates.get("npm:/experiments/script-sandbox");

  assert.equal(rootNpm["package-ecosystem"], "npm");
  assert.deepEqual(rootNpm.schedule, { interval: "weekly", day: "monday" });
  assert.equal(rootNpm["open-pull-requests-limit"], 3);
  assert.deepEqual(rootNpm.groups, {
    "development-dependencies": {
      "dependency-type": "development",
      "update-types": ["minor", "patch"],
    },
  });
  assert.deepEqual(rootNpm.ignore, [
    {
      "dependency-name": "*",
      "update-types": ["version-update:semver-major"],
    },
    {
      "dependency-name": "@types/node",
      "update-types": ["version-update:semver-major"],
    },
  ]);

  assert.equal(actions["package-ecosystem"], "github-actions");
  assert.equal(actions.directory, "/");
  assert.deepEqual(actions.schedule, { interval: "weekly", day: "monday" });
  assert.equal(actions["open-pull-requests-limit"], 3);
  assert.equal(actions.ignore, undefined);

  assert.equal(experiment["package-ecosystem"], "npm");
  assert.deepEqual(experiment.schedule, { interval: "weekly", day: "monday" });
  assert.equal(experiment["open-pull-requests-limit"], 3);
  assert.deepEqual(experiment.ignore, [
    {
      "dependency-name": "*",
      "update-types": [
        "version-update:semver-major",
        "version-update:semver-minor",
        "version-update:semver-patch",
      ],
    },
  ]);

  const commentText = raw
    .split(/\r?\n/)
    .filter((line) => line.trimStart().startsWith("#"))
    .map((line) => line.trimStart().replace(/^#\s?/, ""))
    .join(" ");
  assert.match(
    commentText,
    /@types\/node.*22.*docs\/decisions\.md.*"Repo and Language"/,
  );
  assert.match(commentText, /finished.*pinned versions/i);

  await access(join(root, "package.json"));
  await access(join(root, ".github", "workflows"));
  await access(join(root, "experiments", "script-sandbox", "package.json"));
});
