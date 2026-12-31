import test from "node:test";
import assert from "node:assert/strict";
import { buildBeltList } from "../packages/core/src/belt-list.ts";

function skillBelt(name) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    "license: CC-BY-4.0",
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/skills",
    `    path: skills/${name}`,
    `    commit: ${"a".repeat(40)}`,
    "",
  ].join("\n");
}

const valid = { name: "valid.yaml", text: skillBelt("valid") };
const invalidFields = {
  name: "fields.yaml",
  text: [
    "format_version: 2",
    "name: fields",
    "version: not-semver",
    "items: []",
    "",
  ].join("\n"),
};
const mismatchedName = {
  name: "renamed.yaml",
  text: skillBelt("other-name"),
};
const localOnlyServer = {
  name: "server.yaml",
  text: [
    "format_version: 1",
    "name: server",
    "version: 1.0.0",
    "license: CC-BY-4.0",
    "items:",
    "  - kind: tool",
    "    server: local-only",
    "    tools:",
    "      - name: ping",
    `        fingerprint: sha256:${"b".repeat(64)}`,
    "",
  ].join("\n"),
};

const batch = [valid, invalidFields, mismatchedName, localOnlyServer];

test("reports every batch error in stable order and succeeds as files are corrected", () => {
  const failed = buildBeltList(batch);
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.problems, [
    {
      file: "belts/fields.yaml",
      message: "line 1 (format_version): Value is not allowed. Use 1.",
    },
    {
      file: "belts/fields.yaml",
      message:
        "line 3 (version): Text does not match the belt format or its limits. Use a SemVer version such as 1.2.3, with optional prerelease or build metadata.",
    },
    {
      file: "belts/fields.yaml",
      message:
        "line 4 (items): List length is outside the allowed limit. Use between 1 and 50 entries.",
    },
    {
      file: "belts/renamed.yaml",
      message:
        "line 2 (name): Belt name must match its file name. Set name to the file name without the .yaml extension.",
    },
    {
      file: "belts/server.yaml",
      message:
        "line 6 (items[0]): Portable tool servers require an origin. Add exactly one package or URL origin.",
    },
  ]);
  assert.equal("list" in failed, false);
  assert.equal("text" in failed, false);

  for (const shuffled of [
    [...batch].reverse(),
    [batch[2], batch[0], batch[3], batch[1]],
    [batch[3], batch[1], batch[0], batch[2]],
  ]) {
    assert.deepEqual(buildBeltList(shuffled), failed);
  }

  const withoutFieldErrors = buildBeltList([
    valid,
    { ...invalidFields, text: skillBelt("fields") },
    mismatchedName,
    localOnlyServer,
  ]);
  assert.equal(withoutFieldErrors.ok, false);
  assert.deepEqual(withoutFieldErrors.problems, failed.problems.slice(3));

  const withoutNameMismatch = buildBeltList([
    valid,
    { ...invalidFields, text: skillBelt("fields") },
    { ...mismatchedName, text: skillBelt("renamed") },
    localOnlyServer,
  ]);
  assert.equal(withoutNameMismatch.ok, false);
  assert.deepEqual(withoutNameMismatch.problems, failed.problems.slice(4));

  const complete = buildBeltList([
    valid,
    { ...invalidFields, text: skillBelt("fields") },
    { ...mismatchedName, text: skillBelt("renamed") },
    {
      ...localOnlyServer,
      text: localOnlyServer.text.replace(
        "    server: local-only",
        "    server: local-only\n    package: npm:local-tools@1.0.0",
      ),
    },
  ]);
  assert.equal(complete.ok, true);
  assert.deepEqual(
    complete.list.belts.map((entry) => entry.file),
    [
      "belts/fields.yaml",
      "belts/renamed.yaml",
      "belts/server.yaml",
      "belts/valid.yaml",
    ],
  );
});
