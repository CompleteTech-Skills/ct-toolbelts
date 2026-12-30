import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import test from "node:test";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const configPath = join(root, ".github", "dependabot.yml");

test("Dependabot updates the root, Actions, and finished experiment", async () => {
  const config = parse(await readFile(configPath, "utf8"));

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

  assert.equal(actions["package-ecosystem"], "github-actions");
  assert.equal(actions.directory, "/");
  assert.deepEqual(actions.schedule, { interval: "weekly", day: "monday" });
  assert.equal(actions["open-pull-requests-limit"], 3);

  assert.equal(experiment["package-ecosystem"], "npm");
  assert.deepEqual(experiment.schedule, { interval: "weekly", day: "monday" });
  assert.equal(experiment["open-pull-requests-limit"], 3);

  await access(join(root, "package.json"));
  await access(join(root, ".github", "workflows"));
  await access(join(root, "experiments", "script-sandbox", "package.json"));
});
