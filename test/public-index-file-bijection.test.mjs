import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { checkPublicBeltIndex } from "../packages/core/src/public-belt-file.ts";
import { checkPullRequestBelts } from "../packages/core/src/pull-request-belts.ts";

const HEAD_SHA = "1".repeat(40);
const PR_NUMBER = "131";
const encoder = new TextEncoder();

function makeBeltYaml(name, toolName) {
  return [
    "format_version: 1",
    `name: ${name}`,
    'version: "1.0.0"',
    "license: CC-BY-4.0",
    "items:",
    "  - kind: tool",
    `    server: ${name}`,
    `    url: https://example.org/${name}/mcp`,
    "    tools:",
    `      - name: ${toolName}`,
    `        fingerprint: sha256:${"a".repeat(64)}`,
    "",
  ].join("\n");
}

function sampleFiles() {
  return [
    { name: "alpha.yaml", text: makeBeltYaml("alpha", "inspect_alpha") },
    { name: "bravo.yaml", text: makeBeltYaml("bravo", "inspect_bravo") },
    { name: "chart.yaml", text: makeBeltYaml("chart", "inspect_chart") },
  ];
}

function serializeList(list) {
  return `${JSON.stringify(list, null, 2)}\n`;
}

function buildRealIndex(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true);
  return result;
}

function sha1Hex(text) {
  return createHash("sha1").update(text, "utf8").digest("hex");
}

function makeMockGit(folderFiles) {
  const blobs = new Map();
  const records = [];
  for (const [name, content] of Object.entries(folderFiles)) {
    const oid = sha1Hex(`${name}:${content}`);
    const bytes = encoder.encode(content);
    blobs.set(oid, bytes);
    records.push(`100644 blob ${oid} ${bytes.byteLength}\tbelts/${name}`);
  }
  const treeOutput = records.length > 0 ? `${records.join("\0")}\0` : "";

  return async (args) => {
    if (args[0] === "fetch") return new Uint8Array();
    if (args[0] === "rev-parse") return encoder.encode(`${HEAD_SHA}\n`);
    if (args[0] === "ls-tree") return encoder.encode(treeOutput);
    if (args[0] === "cat-file") {
      const bytes = blobs.get(args[2]);
      if (!bytes) throw new Error(`Missing mock blob ${args[2]}`);
      return bytes;
    }
    throw new Error(`Unexpected git call: ${args.join(" ")}`);
  };
}

test("accepts output from the real builder and preserves optional absent text", () => {
  const files = sampleFiles();
  const built = buildRealIndex(files);
  const beltFiles = new Set(files.map((file) => file.name));

  assert.equal(checkPublicBeltIndex(built.text, beltFiles), true);
  assert.equal(checkPublicBeltIndex(undefined, beltFiles), true);
  assert.equal(checkPublicBeltIndex(undefined, new Set()), true);
  assert.equal(checkPublicBeltIndex("", beltFiles), false);
});

test("rejects deleted references from a real index", () => {
  const files = sampleFiles();
  const built = buildRealIndex(files);
  const beltFiles = new Set(files.map((file) => file.name));

  const missingOne = {
    ...built.list,
    belts: built.list.belts.slice(0, 2),
  };
  assert.equal(
    checkPublicBeltIndex(serializeList(missingOne), beltFiles),
    false,
  );

  const missingAll = {
    ...built.list,
    belts: [],
  };
  assert.equal(
    checkPublicBeltIndex(serializeList(missingAll), beltFiles),
    false,
  );
});

test("rejects duplicate references including equal-length replacement", () => {
  const files = sampleFiles();
  const built = buildRealIndex(files);
  const beltFiles = new Set(files.map((file) => file.name));

  const extraDuplicate = {
    ...built.list,
    belts: [...built.list.belts, built.list.belts[0]],
  };
  assert.equal(
    checkPublicBeltIndex(serializeList(extraDuplicate), beltFiles),
    false,
  );

  // Equal-length replacement: same count as beltFiles, every listed path exists,
  // but alpha.yaml appears twice while bravo.yaml goes unlisted.
  const duplicateReplacement = {
    ...built.list,
    belts: [built.list.belts[0], built.list.belts[0], built.list.belts[2]],
  };
  assert.equal(duplicateReplacement.belts.length, beltFiles.size);
  assert.equal(
    checkPublicBeltIndex(serializeList(duplicateReplacement), beltFiles),
    false,
  );
});

test("accepts reordered references while keeping byte freshness in the list builder", () => {
  const files = sampleFiles();
  const built = buildRealIndex(files);
  const beltFiles = new Set(files.map((file) => file.name));

  const reordered = {
    ...built.list,
    belts: [...built.list.belts].reverse(),
  };
  const reorderedText = serializeList(reordered);

  assert.equal(checkPublicBeltIndex(reorderedText, beltFiles), true);
  assert.equal(isListCurrent(reorderedText, built.text), false);
});

test("rejects substituted references including equal-length names", () => {
  const files = sampleFiles();
  const built = buildRealIndex(files);
  const beltFiles = new Set(files.map((file) => file.name));

  // Replace "belts/bravo.yaml" with equal-length "belts/delta.yaml".
  const substitutedEqualLength = {
    ...built.list,
    belts: [
      built.list.belts[0],
      { ...built.list.belts[1], file: "belts/delta.yaml" },
      built.list.belts[2],
    ],
  };
  assert.equal(
    "belts/bravo.yaml".length,
    substitutedEqualLength.belts[1].file.length,
  );
  assert.equal(
    checkPublicBeltIndex(serializeList(substitutedEqualLength), beltFiles),
    false,
  );

  for (const badPath of [
    "belts/longer-name.yaml",
    "belts/../bravo.yaml",
    "belts/sub/bravo.yaml",
    "bravo.yaml",
  ]) {
    const substituted = {
      ...built.list,
      belts: [
        built.list.belts[0],
        { ...built.list.belts[1], file: badPath },
        built.list.belts[2],
      ],
    };
    assert.equal(
      checkPublicBeltIndex(serializeList(substituted), beltFiles),
      false,
      badPath,
    );
  }
});

test("handles an empty folder strictly", () => {
  const emptyBuilt = buildRealIndex([]);
  const nonEmptyBuilt = buildRealIndex(sampleFiles());
  const nonEmptySet = new Set(["alpha.yaml"]);

  assert.equal(checkPublicBeltIndex(emptyBuilt.text, new Set()), true);
  assert.equal(checkPublicBeltIndex(emptyBuilt.text, nonEmptySet), false);
  assert.equal(checkPublicBeltIndex(nonEmptyBuilt.text, new Set()), false);
});

test("public folder check reports index disagreement through its existing interface", async () => {
  const files = sampleFiles();
  const built = buildRealIndex(files);
  const baseFolder = Object.fromEntries(
    files.map((file) => [file.name, file.text]),
  );

  const valid = await checkPullRequestBelts({
    number: PR_NUMBER,
    headSha: HEAD_SHA,
    git: makeMockGit({ ...baseFolder, "index.json": built.text }),
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.checked, files.length);

  const absent = await checkPullRequestBelts({
    number: PR_NUMBER,
    headSha: HEAD_SHA,
    git: makeMockGit(baseFolder),
  });
  assert.equal(absent.ok, true);
  assert.equal(absent.checked, files.length);

  const reordered = serializeList({
    ...built.list,
    belts: [...built.list.belts].reverse(),
  });
  const reorderedResult = await checkPullRequestBelts({
    number: PR_NUMBER,
    headSha: HEAD_SHA,
    git: makeMockGit({ ...baseFolder, "index.json": reordered }),
  });
  assert.equal(reorderedResult.ok, true);
  assert.equal(reorderedResult.checked, files.length);

  const duplicateReplacement = serializeList({
    ...built.list,
    belts: [built.list.belts[0], built.list.belts[0], built.list.belts[2]],
  });
  const duplicateResult = await checkPullRequestBelts({
    number: PR_NUMBER,
    headSha: HEAD_SHA,
    git: makeMockGit({ ...baseFolder, "index.json": duplicateReplacement }),
  });
  assert.equal(duplicateResult.ok, false);
  assert.equal(duplicateResult.checked, files.length);
  assert.ok(
    duplicateResult.lines.includes(
      '- Refused invalid "index.json" for the belt files.',
    ),
  );

  const deleted = serializeList({
    ...built.list,
    belts: built.list.belts.slice(0, 2),
  });
  const deletedResult = await checkPullRequestBelts({
    number: PR_NUMBER,
    headSha: HEAD_SHA,
    git: makeMockGit({ ...baseFolder, "index.json": deleted }),
  });
  assert.equal(deletedResult.ok, false);
  assert.equal(deletedResult.checked, files.length);
  assert.ok(
    deletedResult.lines.includes(
      '- Refused invalid "index.json" for the belt files.',
    ),
  );

  const emptyWithExtra = await checkPullRequestBelts({
    number: PR_NUMBER,
    headSha: HEAD_SHA,
    git: makeMockGit({ "index.json": built.text }),
  });
  assert.equal(emptyWithExtra.ok, false);
  assert.equal(emptyWithExtra.checked, 0);
  assert.ok(
    emptyWithExtra.lines.includes(
      '- Refused invalid "index.json" for the belt files.',
    ),
  );
});
