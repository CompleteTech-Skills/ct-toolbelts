import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

function compileEntryPoints(candidate) {
  const ajv = new Ajv2020({ strict: true });
  addFormats(ajv);
  const local = ajv.compile(candidate);
  const portable = ajv.compile({
    $ref: `${candidate.$id}#/$defs/portableBelt`,
  });
  return { local, portable };
}

const validators = compileEntryPoints(schema);

function skillItem() {
  return {
    kind: "skill",
    name: "site-review",
    repo: "github.com/example-org/skills",
    path: "skills/site-review",
    commit: "0123456789abcdef0123456789abcdef01234567",
  };
}

function serverItem() {
  return {
    kind: "tool",
    server: "site-tools",
    package: "npm:@example-org/site-tools@1.2.3",
    tools: [
      {
        name: "check_links",
        fingerprint: `sha256:${"a".repeat(64)}`,
      },
    ],
  };
}

function belt(items = [skillItem(), serverItem()]) {
  return {
    format_version: 1,
    name: "schema-contract",
    version: "7.4.2",
    items,
  };
}

function checkBoth(candidateValidators, value, expected, label) {
  assert.equal(candidateValidators.local(value), expected, `local: ${label}`);
  assert.equal(
    candidateValidators.portable(value),
    expected,
    `portable: ${label}`,
  );
}

test("format_version is constant 1 and independent of belt SemVer", () => {
  const valid = belt();
  checkBoth(validators, valid, true, "format 1 with belt version 7.4.2");

  for (const formatVersion of [0, 2, "1"]) {
    const invalid = structuredClone(valid);
    invalid.format_version = formatVersion;
    checkBoth(validators, invalid, false, `format_version ${formatVersion}`);
  }

  for (const version of ["1.0.0", "7.4.2-beta.1+build.9"]) {
    const independent = structuredClone(valid);
    independent.version = version;
    checkBoth(validators, independent, true, `belt SemVer ${version}`);
  }
  const invalidSemVer = structuredClone(valid);
  invalidSemVer.version = "7.4";
  checkBoth(validators, invalidSemVer, false, "invalid belt SemVer");
});

test("skill and server shapes select their matching kind branches", () => {
  const validSkill = belt([skillItem()]);
  checkBoth(validators, validSkill, true, "skill with its own kind");

  const swappedSkill = structuredClone(validSkill);
  swappedSkill.items[0].kind = "tool";
  checkBoth(validators, swappedSkill, false, "skill with swapped kind");

  const missingSkillKind = structuredClone(validSkill);
  delete missingSkillKind.items[0].kind;
  checkBoth(validators, missingSkillKind, false, "skill with missing kind");

  const validServer = belt([serverItem()]);
  checkBoth(validators, validServer, true, "server with its own kind");

  const swappedServer = structuredClone(validServer);
  swappedServer.items[0].kind = "skill";
  checkBoth(validators, swappedServer, false, "server with swapped kind");

  const missingServerKind = structuredClone(validServer);
  delete missingServerKind.items[0].kind;
  checkBoth(validators, missingServerKind, false, "server with missing kind");
});

test("changing only the final discriminator rejects a mixed list", () => {
  const validMixedList = belt();
  checkBoth(validators, validMixedList, true, "skill then server");

  const changedFinalKind = structuredClone(validMixedList);
  changedFinalKind.items.at(-1).kind = "skill";
  checkBoth(validators, changedFinalKind, false, "only final kind changed");
});

test("required properties cannot mask relaxed item kind constants", () => {
  for (const [definition, ownKind, swappedKind, label] of [
    ["skill", "skill", "tool", "skill"],
    ["toolServer", "tool", "skill", "server"],
  ]) {
    const relaxedSchema = structuredClone(schema);
    delete relaxedSchema.$defs[definition].properties.kind.const;
    relaxedSchema.$id = `${schema.$id}?relaxed=${definition}`;
    const relaxedValidators = compileEntryPoints(relaxedSchema);

    const validShape = label === "skill" ? skillItem() : serverItem();
    checkBoth(
      relaxedValidators,
      belt([{ ...validShape, kind: ownKind }]),
      true,
      `${label} with relaxed constant and matching kind`,
    );

    const swappedShape = { ...validShape, kind: swappedKind };
    checkBoth(
      relaxedValidators,
      belt([swappedShape]),
      true,
      `${label} with relaxed constant and required properties intact`,
    );
  }
});
