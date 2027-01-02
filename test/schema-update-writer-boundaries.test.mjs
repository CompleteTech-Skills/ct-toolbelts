import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);
const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const localValidator = ajv.compile(schema);
const portableValidator = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const TIME = "2026-12-30T12:00:00.000Z";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const fp = (digit) => `sha256:${digit.repeat(64)}`;

function createMemoryLibrary(initialEntries) {
  const entries = new Map();
  for (const item of initialEntries) {
    const text = JSON.stringify(item.belt, null, 2);
    entries.set(item.id, {
      id: item.id,
      origin: item.origin,
      storedAt: TIME,
      name: item.belt.name,
      version: item.belt.version,
      text,
    });
  }
  const writes = [];
  let nextId = 1;

  return {
    entries,
    writes,
    async get(id) {
      return entries.get(id);
    },
    async replaceIfUnchanged(id, expectedText, text, origin) {
      writes.push({
        method: "replaceIfUnchanged",
        id,
        expectedText,
        text,
        origin,
      });
      const current = entries.get(id);
      if (!current || current.text !== expectedText) {
        return { status: "changed" };
      }
      const parsed = readBelt(
        text,
        origin === "imported" ? "portable" : "local",
      );
      if (!parsed.ok) {
        return { status: "invalid", problems: parsed.problems };
      }
      const entry = {
        ...current,
        origin,
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      };
      entries.set(id, entry);
      return { status: "stored", entry };
    },
    async put(text, origin) {
      writes.push({
        method: "put",
        id: undefined,
        expectedText: undefined,
        text,
        origin,
      });
      const parsed = readBelt(
        text,
        origin === "imported" ? "portable" : "local",
      );
      if (!parsed.ok) {
        return { status: "invalid", problems: parsed.problems };
      }
      for (const existing of entries.values()) {
        if (existing.name === parsed.belt.name) {
          return { status: "exists", id: existing.id };
        }
      }
      const entry = {
        id: `copy-${nextId++}`,
        origin,
        storedAt: TIME,
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      };
      entries.set(entry.id, entry);
      return { status: "stored", entry };
    },
  };
}

function assertInvalidAt(validator, document, instancePath, keyword, params) {
  assert.equal(
    validator(document),
    false,
    `expected schema rejection at ${instancePath} (${keyword})`,
  );
  const errors = validator.errors ?? [];
  const match = errors.find(
    (err) =>
      err.instancePath === instancePath &&
      err.keyword === keyword &&
      (params === undefined ||
        Object.entries(params).every(([k, v]) => err.params[k] === v)),
  );
  assert.ok(
    match,
    `expected error { instancePath: ${JSON.stringify(instancePath)}, keyword: ${JSON.stringify(keyword)} }, got ${JSON.stringify(
      errors.map((e) => ({
        instancePath: e.instancePath,
        keyword: e.keyword,
        params: e.params,
      })),
    )}`,
  );
}

function baseSkill(name = "base-skill", commit = COMMIT_A) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/skills",
    path: `skills/${name}`,
    commit,
    found_on: ["skills.sh"],
  };
}

function packageServer(server, packageRef, tools) {
  return {
    kind: "tool",
    server,
    package: packageRef,
    tools,
  };
}

function urlServer(server, url, tools) {
  return {
    kind: "tool",
    server,
    url,
    tools,
  };
}

function localServer(server, tools) {
  return {
    kind: "tool",
    server,
    tools,
  };
}

function makeBelt(overrides = {}) {
  return {
    format_version: 1,
    name: "writer-update-belt",
    version: "1.9.0",
    description: "Verify documents emitted by answerBeltUpdate.",
    license: "CC-BY-4.0",
    tasks: ["verify updates"],
    category: "testing-and-quality",
    items: [
      baseSkill("base-skill", COMMIT_A),
      packageServer("pkg-tools", "npm:@example-org/pkg-tools@1.2.3", [
        { name: "tool_a", fingerprint: fp("1") },
      ]),
    ],
    ...overrides,
  };
}

test("update and save-as-new emit valid local documents with grouped gains, addressless server, and digit-boundary version", async () => {
  const original = makeBelt({ version: "1.9.0" });
  const library = createMemoryLibrary([
    { id: "orig", origin: "saved", belt: original },
  ]);
  const entry = await library.get("orig");
  assert.ok(entry);

  const added = [
    packageServer("pkg-tools", "npm:@example-org/pkg-tools@1.2.3", [
      { name: "tool_b", fingerprint: fp("2") },
      { name: "tool_c", fingerprint: fp("3") },
    ]),
    urlServer("remote-tools", "https://mcp.example.org/remote", [
      { name: "fetch_note", fingerprint: fp("4") },
    ]),
    localServer("local-tools", [
      { name: "inspect_local", fingerprint: fp("5") },
    ]),
    baseSkill("added-skill", COMMIT_B),
  ];

  const offer = offerBeltUpdate(entry, original, added);
  assert.ok(offer);
  assert.equal(offer.nextVersion, "1.10.0");

  // Save-as-new first so the original remains intact for update.
  const saved = await answerBeltUpdate({
    offer,
    belt: original,
    answer: { choice: "save-as-new", name: "writer-update-copy" },
    library,
  });
  assert.equal(saved.status, "saved");
  assert.equal(library.writes.length, 1);

  const savedWrite = library.writes[0];
  assert.equal(savedWrite.method, "put");
  assert.equal(savedWrite.origin, "saved");
  const savedDoc = JSON.parse(savedWrite.text);
  assert.equal(savedDoc.name, "writer-update-copy");
  assert.equal(savedDoc.version, "1.0.0");
  assert.equal(
    localValidator(savedDoc),
    true,
    JSON.stringify(localValidator.errors),
  );
  assert.equal(portableValidator(savedDoc), false);
  assert.deepEqual(
    [...new Set((portableValidator.errors ?? []).map((e) => e.instancePath))],
    ["/items/3", "/items/3/kind"],
  );
  assert.deepEqual(
    savedDoc.items[1].tools.map((t) => t.name),
    ["tool_a", "tool_b", "tool_c"],
  );

  // Update in place across the 1.9.0 -> 1.10.0 digit boundary.
  const updated = await answerBeltUpdate({
    offer,
    belt: original,
    answer: { choice: "update" },
    library,
  });
  assert.equal(updated.status, "updated");
  assert.equal(library.writes.length, 2);

  const updateWrite = library.writes[1];
  assert.equal(updateWrite.method, "replaceIfUnchanged");
  assert.equal(updateWrite.origin, "saved");
  const updatedDoc = JSON.parse(updateWrite.text);
  assert.equal(updatedDoc.name, "writer-update-belt");
  assert.equal(updatedDoc.version, "1.10.0");
  assert.equal(
    localValidator(updatedDoc),
    true,
    JSON.stringify(localValidator.errors),
  );
  assert.equal(portableValidator(updatedDoc), false);
  assert.deepEqual(
    [...new Set((portableValidator.errors ?? []).map((e) => e.instancePath))],
    ["/items/3", "/items/3/kind"],
  );
  assert.deepEqual(updatedDoc.items[3], {
    kind: "tool",
    server: "local-tools",
    tools: [{ name: "inspect_local", fingerprint: fp("5") }],
  });

  // Single-field mutations on newly merged rows.
  const badMergedPackage = structuredClone(updatedDoc);
  badMergedPackage.items[1].package = "npm:@example-org/pkg-tools@latest";
  assertInvalidAt(
    localValidator,
    badMergedPackage,
    "/items/1/package",
    "pattern",
  );

  const longMergedPackage = structuredClone(updatedDoc);
  longMergedPackage.items[1].package = `npm:@example-org/${"p".repeat(240)}@1.2.3`;
  assertInvalidAt(
    localValidator,
    longMergedPackage,
    "/items/1/package",
    "maxLength",
  );

  const bothPackageAndUrl = structuredClone(updatedDoc);
  bothPackageAndUrl.items[1].url = "https://mcp.example.org/pkg-tools";
  assertInvalidAt(localValidator, bothPackageAndUrl, "/items/1", "not");

  const badMergedToolName = structuredClone(updatedDoc);
  badMergedToolName.items[1].tools[1].name = "bad tool!";
  assertInvalidAt(
    localValidator,
    badMergedToolName,
    "/items/1/tools/1/name",
    "pattern",
  );

  const badMergedToolFp = structuredClone(updatedDoc);
  badMergedToolFp.items[1].tools[2].fingerprint = "sha256:not-hex";
  assertInvalidAt(
    localValidator,
    badMergedToolFp,
    "/items/1/tools/2/fingerprint",
    "pattern",
  );

  const missingMergedToolFp = structuredClone(updatedDoc);
  delete missingMergedToolFp.items[1].tools[1].fingerprint;
  assertInvalidAt(
    localValidator,
    missingMergedToolFp,
    "/items/1/tools/1",
    "required",
    {
      missingProperty: "fingerprint",
    },
  );

  const duplicateMergedTool = structuredClone(updatedDoc);
  duplicateMergedTool.items[1].tools.push(
    structuredClone(duplicateMergedTool.items[1].tools[1]),
  );
  assertInvalidAt(
    localValidator,
    duplicateMergedTool,
    "/items/1/tools",
    "uniqueItems",
  );

  const extraMergedServerField = structuredClone(updatedDoc);
  extraMergedServerField.items[1].extra = true;
  assertInvalidAt(
    localValidator,
    extraMergedServerField,
    "/items/1",
    "additionalProperties",
    { additionalProperty: "extra" },
  );

  const badUrlUserInfo = structuredClone(updatedDoc);
  badUrlUserInfo.items[2].url = "https://user:secret@mcp.example.org/remote";
  assertInvalidAt(localValidator, badUrlUserInfo, "/items/2/url", "pattern");

  const badLocalServerName = structuredClone(updatedDoc);
  badLocalServerName.items[3].server = "-local-tools";
  assertInvalidAt(
    localValidator,
    badLocalServerName,
    "/items/3/server",
    "pattern",
  );

  const badSkillRepo = structuredClone(updatedDoc);
  badSkillRepo.items[4].repo = "github.com/example-org/..";
  assertInvalidAt(localValidator, badSkillRepo, "/items/4/repo", "pattern");

  const badSkillPath = structuredClone(updatedDoc);
  badSkillPath.items[4].path = "../escape";
  assertInvalidAt(localValidator, badSkillPath, "/items/4/path", "pattern");

  const badSkillCommit = structuredClone(updatedDoc);
  badSkillCommit.items[4].commit = "abc123";
  assertInvalidAt(localValidator, badSkillCommit, "/items/4/commit", "pattern");

  const tooManyFoundOn = structuredClone(updatedDoc);
  tooManyFoundOn.items[4].found_on = [
    "one.example",
    "two.example",
    "three.example",
    "four.example",
    "five.example",
    "six.example",
  ];
  assertInvalidAt(
    localValidator,
    tooManyFoundOn,
    "/items/4/found_on",
    "maxItems",
  );

  const longSkillName = structuredClone(updatedDoc);
  longSkillName.items[4].name = "s".repeat(65);
  assertInvalidAt(localValidator, longSkillName, "/items/4/name", "maxLength");

  const badCopyName = structuredClone(savedDoc);
  badCopyName.name = "-invalid-copy";
  assertInvalidAt(localValidator, badCopyName, "/name", "pattern");
});

test("imported original accepts portable update and rejects addressless update while allowing local save-as-new", async () => {
  const original = makeBelt({ name: "portable-orig", version: "2.9.4" });
  const library = createMemoryLibrary([
    { id: "imp", origin: "imported", belt: original },
  ]);
  const entry = await library.get("imp");
  assert.ok(entry);
  const originalText = entry.text;

  // Case A: portable gains only -> update passes both local and portable schemas.
  const portableGains = [
    packageServer("pkg-tools", "npm:@example-org/pkg-tools@1.2.3", [
      { name: "tool_b", fingerprint: fp("6") },
    ]),
    urlServer("remote-tools", "https://mcp.example.org/tools", [
      { name: "run_remote", fingerprint: fp("7") },
    ]),
  ];
  const portableOffer = offerBeltUpdate(entry, original, portableGains);
  assert.ok(portableOffer);
  assert.equal(portableOffer.nextVersion, "2.10.0");

  const portableUpdate = await answerBeltUpdate({
    offer: portableOffer,
    belt: original,
    answer: { choice: "update" },
    library,
  });
  assert.equal(portableUpdate.status, "updated");
  const portableWrite = library.writes.at(-1);
  assert.equal(portableWrite.origin, "imported");
  const portableDoc = JSON.parse(portableWrite.text);
  assert.equal(portableDoc.version, "2.10.0");
  assert.equal(
    localValidator(portableDoc),
    true,
    JSON.stringify(localValidator.errors),
  );
  assert.equal(
    portableValidator(portableDoc),
    true,
    JSON.stringify(portableValidator.errors),
  );

  // Case B: addressless local gain on imported original.
  const library2 = createMemoryLibrary([
    { id: "imp2", origin: "imported", belt: original },
  ]);
  const entry2 = await library2.get("imp2");
  assert.ok(entry2);

  const localGain = [
    localServer("local-only", [{ name: "inspect", fingerprint: fp("8") }]),
  ];
  const localOffer = offerBeltUpdate(entry2, original, localGain);
  assert.ok(localOffer);

  const refusedUpdate = await answerBeltUpdate({
    offer: localOffer,
    belt: original,
    answer: { choice: "update" },
    library: library2,
  });
  assert.equal(refusedUpdate.status, "invalid");
  const refusedWrite = library2.writes[0];
  assert.equal(refusedWrite.method, "replaceIfUnchanged");
  assert.equal(refusedWrite.origin, "imported");
  const refusedDoc = JSON.parse(refusedWrite.text);
  assert.equal(localValidator(refusedDoc), true);
  assert.equal(portableValidator(refusedDoc), false);
  assert.deepEqual(
    [...new Set((portableValidator.errors ?? []).map((e) => e.instancePath))],
    ["/items/2", "/items/2/kind"],
  );
  assert.equal((await library2.get("imp2")).text, originalText);

  const savedLocalCopy = await answerBeltUpdate({
    offer: localOffer,
    belt: original,
    answer: { choice: "save-as-new", name: "portable-orig-local" },
    library: library2,
  });
  assert.equal(savedLocalCopy.status, "saved");
  const savedCopyWrite = library2.writes[1];
  assert.equal(savedCopyWrite.method, "put");
  assert.equal(savedCopyWrite.origin, "saved");
  const savedCopyDoc = JSON.parse(savedCopyWrite.text);
  assert.equal(savedCopyDoc.name, "portable-orig-local");
  assert.equal(savedCopyDoc.version, "1.0.0");
  assert.equal(localValidator(savedCopyDoc), true);
  assert.equal(portableValidator(savedCopyDoc), false);
  assert.equal((await library2.get("imp2")).text, originalText);
});

test("digit-boundary version capacity allows 64-char updates and blocks unavailable 65-char bumps without writing", async () => {
  const added = [baseSkill("boundary-skill", COMMIT_B)];

  // Fits exactly at 64 characters after crossing the digit boundary.
  const fitVersion = `1.${"9".repeat(59)}.0`;
  assert.equal(fitVersion.length, 63);
  const fitBelt = makeBelt({ name: "fit-boundary", version: fitVersion });
  const fitLib = createMemoryLibrary([
    { id: "fit", origin: "imported", belt: fitBelt },
  ]);
  const fitEntry = await fitLib.get("fit");
  const fitOffer = offerBeltUpdate(fitEntry, fitBelt, added);
  assert.ok(fitOffer);
  assert.equal(fitOffer.nextVersion, `1.1${"0".repeat(59)}.0`);
  assert.equal(fitOffer.nextVersion.length, 64);
  assert.ok(fitOffer.choices.includes("update"));

  const fitResult = await answerBeltUpdate({
    offer: fitOffer,
    belt: fitBelt,
    answer: { choice: "update" },
    library: fitLib,
  });
  assert.equal(fitResult.status, "updated");
  const fitDoc = JSON.parse(fitLib.writes[0].text);
  assert.equal(fitDoc.version, fitOffer.nextVersion);
  assert.equal(
    localValidator(fitDoc),
    true,
    JSON.stringify(localValidator.errors),
  );
  assert.equal(
    portableValidator(fitDoc),
    true,
    JSON.stringify(portableValidator.errors),
  );

  // Overflows to 65 characters: update must be blocked with zero writes.
  const overflowVersion = `1.${"9".repeat(60)}.0`;
  assert.equal(overflowVersion.length, 64);
  const overflowBelt = makeBelt({
    name: "overflow-boundary",
    version: overflowVersion,
  });
  const overflowLib = createMemoryLibrary([
    { id: "overflow", origin: "imported", belt: overflowBelt },
  ]);
  const overflowEntry = await overflowLib.get("overflow");
  const originalText = overflowEntry.text;
  const overflowOffer = offerBeltUpdate(overflowEntry, overflowBelt, added);
  assert.ok(overflowOffer);
  assert.equal(overflowOffer.nextVersion.length, 65);
  assert.ok(overflowOffer.updateUnavailableReason);
  assert.deepEqual(overflowOffer.choices, ["save-as-new", "not-now"]);

  const blocked = await answerBeltUpdate({
    offer: overflowOffer,
    belt: overflowBelt,
    answer: { choice: "update" },
    library: overflowLib,
  });
  assert.equal(blocked.status, "invalid");
  assert.deepEqual(blocked.problems, [overflowOffer.updateUnavailableReason]);
  assert.equal(overflowLib.writes.length, 0);
  assert.equal((await overflowLib.get("overflow")).text, originalText);

  const mutatedVersion = structuredClone(fitDoc);
  mutatedVersion.version = overflowOffer.nextVersion;
  assertInvalidAt(localValidator, mutatedVersion, "/version", "maxLength");
  assertInvalidAt(portableValidator, mutatedVersion, "/version", "maxLength");

  // save-as-new remains available and emits a valid portable 1.0.0 document.
  const savedCopy = await answerBeltUpdate({
    offer: overflowOffer,
    belt: overflowBelt,
    answer: { choice: "save-as-new", name: "overflow-boundary-copy" },
    library: overflowLib,
  });
  assert.equal(savedCopy.status, "saved");
  assert.equal(overflowLib.writes.length, 1);
  const copyDoc = JSON.parse(overflowLib.writes[0].text);
  assert.equal(copyDoc.name, "overflow-boundary-copy");
  assert.equal(copyDoc.version, "1.0.0");
  assert.equal(
    localValidator(copyDoc),
    true,
    JSON.stringify(localValidator.errors),
  );
  assert.equal(
    portableValidator(copyDoc),
    true,
    JSON.stringify(portableValidator.errors),
  );
});
