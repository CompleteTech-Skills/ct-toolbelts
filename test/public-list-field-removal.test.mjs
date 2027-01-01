import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { resolveBeltMatch } from "../packages/core/src/belt-result-resolution.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const BELTS = [
  {
    file: "alpha.yaml",
    name: "alpha",
    task: "audit dependencies",
    category: "testing-and-quality",
    description: "Alpha belt information.",
    license: "CC-BY-4.0",
    skillName: "shared-skill",
    repo: "github.com/example-org/alpha-skills",
    skillPath: "skills/alpha-audit",
    commit: "0123456789abcdef0123456789abcdef01234567",
    foundOn: ["skills.sh", "skillsmp"],
    toolName: "alpha-tools",
    tool: "check_alpha",
    fingerprint: "a".repeat(64),
  },
  {
    file: "bravo.yaml",
    name: "bravo",
    task: "review test results",
    category: "testing-and-quality",
    description: "Bravo belt information.",
    license: "CC-BY-4.0",
    skillName: "shared-skill",
    repo: "github.com/example-org/bravo-skills",
    skillPath: "skills/bravo-review",
    commit: "abcdef0123456789abcdef0123456789abcdef01",
    foundOn: ["agentskill.sh"],
    toolName: "bravo-tools",
    tool: "check_bravo",
    fingerprint: "b".repeat(64),
  },
];

function beltYaml(belt, omit = new Set()) {
  const lines = ["format_version: 1", `name: ${belt.name}`, "version: 1.2.3"];
  if (!omit.has("description")) lines.push(`description: ${belt.description}`);
  if (!omit.has("license")) lines.push(`license: ${belt.license}`);
  if (!omit.has("tasks")) lines.push(`tasks: [${JSON.stringify(belt.task)}]`);
  if (!omit.has("category")) lines.push(`category: ${belt.category}`);
  lines.push(
    "items:",
    "  - kind: skill",
    `    name: ${belt.skillName}`,
    `    repo: ${belt.repo}`,
    `    path: ${belt.skillPath}`,
    `    commit: ${belt.commit}`,
  );
  if (!omit.has("found_on")) {
    lines.push(
      "    found_on:",
      ...belt.foundOn.map((source) => `      - ${source}`),
    );
  }
  lines.push(
    "  - kind: tool",
    `    server: ${belt.toolName}`,
    `    package: npm:@example-org/${belt.toolName}@1.0.0`,
    "    tools:",
    `      - name: ${belt.tool}`,
    `        fingerprint: sha256:${belt.fingerprint}`,
    "",
  );
  return lines.join("\n");
}

function fileRecord(list, file) {
  return list.belts.find((record) => record.file === `belts/${file}`);
}

function resolveOffline(listText, file) {
  const entry = parsePublicBeltList(listText).find(
    (candidate) => candidate.name === file.replace(/\.yaml$/, ""),
  );
  assert.ok(entry);
  return resolveBeltMatch({
    match: {
      candidate: { source: "public", entry },
      covers: true,
      matched: [],
      missing: [],
    },
    publicList: listText,
  });
}

test("optional public belt fields stay omitted through rebuild and offline reconstruction", async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-field-removal-"),
  );
  const root = await realpath(temporary);
  const beltsFolder = path.join(root, "belts");
  await mkdir(beltsFolder);
  t.after(() => rm(root, { recursive: true, force: true }));

  const originalBytes = new Map(
    BELTS.map((belt) => [belt.file, beltYaml(belt)]),
  );
  for (const [file, contents] of originalBytes) {
    await writeFile(path.join(beltsFolder, file), contents, "utf8");
  }

  const originalFiles = await readBeltFolder(beltsFolder);
  const originalBuild = buildBeltList(originalFiles);
  assert.equal(originalBuild.ok, true);
  const committedList = originalBuild.text;
  const originalAlpha = fileRecord(originalBuild.list, "alpha.yaml");
  assert.ok(originalAlpha);
  assert.deepEqual(originalAlpha.belt.tasks, ["audit dependencies"]);
  assert.deepEqual(originalAlpha.belt.items[0].found_on, [
    "skills.sh",
    "skillsmp",
  ]);

  const removals = [
    ["description", "description"],
    ["license", "license"],
    ["category", "category"],
    ["tasks", "tasks"],
    ["skill discovery sources", "found_on"],
  ];
  for (const [label, field] of removals) {
    const changedAlpha = beltYaml(BELTS[0], new Set([field]));
    await writeFile(path.join(beltsFolder, "alpha.yaml"), changedAlpha, "utf8");

    const changedFiles = await readBeltFolder(beltsFolder);
    const rebuilt = buildBeltList(changedFiles);
    if (field === "license") {
      assert.equal(rebuilt.ok, false, label);
      assert.match(rebuilt.problems[0].message, /CC-BY-4\.0 license/);
      await writeFile(
        path.join(beltsFolder, "alpha.yaml"),
        originalBytes.get("alpha.yaml"),
        "utf8",
      );
      continue;
    }
    assert.equal(rebuilt.ok, true, label);
    assert.equal(isListCurrent(committedList, rebuilt.text), false, label);
    const rebuiltAlpha = fileRecord(rebuilt.list, "alpha.yaml").belt;
    const builtFieldOwner =
      field === "found_on" ? rebuiltAlpha.items[0] : rebuiltAlpha;
    assert.equal(
      Object.hasOwn(builtFieldOwner, field),
      false,
      `${label} is absent from regenerated JSON`,
    );

    const reconstructed = resolveOffline(rebuilt.text, "alpha.yaml");
    assert.equal(reconstructed.status, "resolved", label);
    const reconstructedFieldOwner =
      field === "found_on" ? reconstructed.belt.items[0] : reconstructed.belt;
    assert.equal(
      Object.hasOwn(reconstructedFieldOwner, field),
      false,
      `${label} stays absent after an offline read`,
    );

    const sibling = fileRecord(rebuilt.list, "bravo.yaml").belt;
    assert.equal(sibling.name, "bravo");
    assert.equal(sibling.version, "1.2.3");
    assert.equal(sibling.items[0].name, "shared-skill");
    assert.equal(sibling.items[0].repo, "github.com/example-org/bravo-skills");
    assert.equal(sibling.items[0].path, "skills/bravo-review");
    assert.equal(
      sibling.items[0].commit,
      "abcdef0123456789abcdef0123456789abcdef01",
    );
    assert.deepEqual(sibling.items[0].found_on, ["agentskill.sh"]);
    if (field !== "license") {
      const offlineSibling = resolveOffline(rebuilt.text, "bravo.yaml");
      assert.equal(offlineSibling.status, "resolved");
      assert.equal(offlineSibling.belt.items[0].repo, sibling.items[0].repo);
      assert.deepEqual(offlineSibling.belt.items[0].found_on, [
        "agentskill.sh",
      ]);
    }

    // Restore exact original bytes before independently exercising the next field.
    await writeFile(
      path.join(beltsFolder, "alpha.yaml"),
      originalBytes.get("alpha.yaml"),
      "utf8",
    );
    const restored = buildBeltList(await readBeltFolder(beltsFolder));
    assert.equal(restored.ok, true);
    assert.equal(restored.text, committedList, `restore after ${label}`);
    assert.equal(isListCurrent(committedList, restored.text), true);
  }

  // Empty task and discovery arrays are present values and survive the same path.
  const emptyArrays = beltYaml({ ...BELTS[0], task: "", foundOn: [] });
  const emptyArrayYaml = emptyArrays
    .replace('tasks: [""]', "tasks: []")
    .replace("    found_on:\n", "    found_on: []\n");
  await writeFile(path.join(beltsFolder, "alpha.yaml"), emptyArrayYaml, "utf8");
  const emptyBuild = buildBeltList(await readBeltFolder(beltsFolder));
  assert.equal(emptyBuild.ok, true);
  const emptyAlpha = fileRecord(emptyBuild.list, "alpha.yaml").belt;
  assert.deepEqual(emptyAlpha.tasks, []);
  assert.deepEqual(emptyAlpha.items[0].found_on, []);
  const emptyOffline = resolveOffline(emptyBuild.text, "alpha.yaml");
  assert.equal(emptyOffline.status, "resolved");
  assert.deepEqual(emptyOffline.belt.tasks, []);
  assert.deepEqual(emptyOffline.belt.items[0].found_on, []);
});
