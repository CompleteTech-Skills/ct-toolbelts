import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);

const ALPHA_DESC = "Verify r\u00e9sum\u00e9 links";
const ALPHA_DESC_ESCAPED = "Verify r\\u00e9sum\u00e9 links";
const ALPHA_DESC_DIFFERENT_ESCAPED = "Verify r\\u00easum\u00e9 links";
const ALPHA_DESC_DIFFERENT = "Verify r\u00easum\u00e9 links";
const BETA_DESC = "Inspect na\u00efve builds";

function makeBeltYaml(name, description, commit) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: "${description}"`,
    "license: CC-BY-4.0",
    "items:",
    "  - kind: skill",
    "    name: starter",
    "    repo: github.com/example-org/skills",
    "    path: skills/starter",
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

function sha256Hex(text) {
  return createHash("sha256")
    .update(text.replace(/\r\n/g, "\n"), "utf8")
    .digest("hex");
}

async function withTempDir(fn) {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "public-list-escaped-desc-"),
  );
  const dir = await realpath(raw);
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("public list freshness tracks Unicode escape edits even when search stays identical", async () => {
  await withTempDir(async (dir) => {
    const alphaPath = path.join(dir, "alpha.yaml");
    const betaPath = path.join(dir, "beta.yaml");

    const alphaBaseText = makeBeltYaml("alpha", ALPHA_DESC, COMMIT_A);
    const betaBaseText = makeBeltYaml("beta", BETA_DESC, COMMIT_B);

    await writeFile(alphaPath, alphaBaseText, "utf8");
    await writeFile(betaPath, betaBaseText, "utf8");

    const baseline = buildBeltList(await readBeltFolder(dir));
    assert.equal(baseline.ok, true);
    assert.equal(baseline.list.belts.length, 2);

    const [baseAlpha, baseBeta] = baseline.list.belts;
    assert.equal(baseAlpha.file, "belts/alpha.yaml");
    assert.equal(baseBeta.file, "belts/beta.yaml");
    assert.equal(baseAlpha.sha256, sha256Hex(alphaBaseText));
    assert.equal(baseBeta.sha256, sha256Hex(betaBaseText));
    assert.equal(baseAlpha.belt.description, ALPHA_DESC);
    assert.equal(baseBeta.belt.description, BETA_DESC);
    assert.equal(isListCurrent(baseline.text, baseline.text), true);

    const baseSearch = parsePublicBeltList(baseline.text);
    assert.equal(baseSearch.length, 2);
    assert.equal(baseSearch[0].description, ALPHA_DESC);
    assert.equal(baseSearch[1].description, BETA_DESC);

    // Replace one literal non-ASCII character with an equivalent JSON Unicode escape.
    const alphaEscapedText = makeBeltYaml(
      "alpha",
      ALPHA_DESC_ESCAPED,
      COMMIT_A,
    );
    assert.notEqual(alphaEscapedText, alphaBaseText);
    await writeFile(alphaPath, alphaEscapedText, "utf8");

    const escaped = buildBeltList(await readBeltFolder(dir));
    assert.equal(escaped.ok, true);

    const [escAlpha, escBeta] = escaped.list.belts;
    assert.notEqual(escAlpha.sha256, baseAlpha.sha256);
    assert.equal(escAlpha.sha256, sha256Hex(alphaEscapedText));
    assert.equal(escBeta.sha256, baseBeta.sha256);

    assert.deepEqual(escAlpha.belt, baseAlpha.belt);
    assert.deepEqual(escBeta.belt, baseBeta.belt);
    assert.equal(isListCurrent(baseline.text, escaped.text), false);
    assert.equal(isListCurrent(escaped.text, baseline.text), false);

    const escapedSearch = parsePublicBeltList(escaped.text);
    assert.deepEqual(escapedSearch, baseSearch);
    assert.equal(escapedSearch[0].description, ALPHA_DESC);
    assert.equal(escapedSearch[1].description, BETA_DESC);

    // Encode a genuinely different character and confirm only alpha changes in search.
    const alphaDifferentText = makeBeltYaml(
      "alpha",
      ALPHA_DESC_DIFFERENT_ESCAPED,
      COMMIT_A,
    );
    await writeFile(alphaPath, alphaDifferentText, "utf8");

    const changed = buildBeltList(await readBeltFolder(dir));
    assert.equal(changed.ok, true);

    const [chgAlpha, chgBeta] = changed.list.belts;
    assert.notEqual(chgAlpha.sha256, baseAlpha.sha256);
    assert.notEqual(chgAlpha.sha256, escAlpha.sha256);
    assert.equal(chgAlpha.sha256, sha256Hex(alphaDifferentText));
    assert.equal(chgBeta.sha256, baseBeta.sha256);

    assert.equal(isListCurrent(baseline.text, changed.text), false);
    assert.equal(isListCurrent(escaped.text, changed.text), false);

    const changedSearch = parsePublicBeltList(changed.text);
    assert.equal(changedSearch.length, 2);
    assert.equal(changedSearch[0].description, ALPHA_DESC_DIFFERENT);
    assert.notEqual(changedSearch[0].description, baseSearch[0].description);
    assert.deepEqual(changedSearch[1], baseSearch[1]);

    // CRLF control: newline normalization keeps digests, list text, and search identical.
    const alphaCrlfText = alphaBaseText.replace(/\n/g, "\r\n");
    const betaCrlfText = betaBaseText.replace(/\n/g, "\r\n");
    await writeFile(alphaPath, alphaCrlfText, "utf8");
    await writeFile(betaPath, betaCrlfText, "utf8");

    const crlf = buildBeltList(await readBeltFolder(dir));
    assert.equal(crlf.ok, true);
    assert.equal(crlf.text, baseline.text);
    assert.equal(crlf.list.belts[0].sha256, baseAlpha.sha256);
    assert.equal(crlf.list.belts[1].sha256, baseBeta.sha256);
    assert.equal(isListCurrent(baseline.text, crlf.text), true);
    assert.equal(
      isListCurrent(baseline.text.replace(/\n/g, "\r\n"), crlf.text),
      true,
    );
    assert.deepEqual(parsePublicBeltList(crlf.text), baseSearch);
  });
});
