import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const ALPHA_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const BRAVO_COMMIT = "fedcba9876543210fedcba9876543210fedcba98";
const CHARLIE_COMMIT = "89abcdef0123456789abcdef0123456789abcdef";

function makeBeltYaml(name, descriptionBlock, commit) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    descriptionBlock,
    "license: CC-BY-4.0",
    "tasks:",
    "  - verify outputs",
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/synthetic-skills",
    `    path: skills/${name}`,
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

function sha256OfNormalizedBytes(bytes) {
  const normalized = bytes.toString("utf8").replaceAll("\r\n", "\n");
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

function wordsOf(text) {
  return text.trim().split(/\s+/);
}

function buildChecked(files) {
  const result = buildBeltList(files);
  assert.equal(
    result.ok,
    true,
    result.ok ? undefined : JSON.stringify(result.problems),
  );
  return result;
}

function findEntry(list, file) {
  const entry = list.belts.find((item) => item.file === file);
  assert.ok(entry, `expected entry for ${file}`);
  return entry;
}

function findSearchEntry(entries, file) {
  const id = `belt:${JSON.stringify(["public-list", file])}`;
  const entry = entries.find((item) => item.id === id);
  assert.ok(entry, `expected searchable entry for ${file}`);
  return entry;
}

const EXPECTED_WORDS = [
  "Check",
  "build",
  "scripts",
  "and",
  "verify",
  "output",
  "logs.",
];

const BRAVO_YAML = makeBeltYaml(
  "bravo",
  'description: "Untouched bravo belt description."',
  BRAVO_COMMIT,
);

const CHARLIE_YAML = makeBeltYaml(
  "charlie",
  "description: 'Untouched charlie belt description.'",
  CHARLIE_COMMIT,
);

const SUPPORTED_VARIANTS = [
  {
    label: "double-quoted baseline",
    descriptionBlock:
      'description: "Check build scripts and verify output logs."',
    expectedDescription: "Check build scripts and verify output logs.",
    equivalentToBaseline: true,
  },
  {
    label: "single-quoted equivalent",
    descriptionBlock:
      "description: 'Check build scripts and verify output logs.'",
    expectedDescription: "Check build scripts and verify output logs.",
    equivalentToBaseline: true,
  },
  {
    label: "plain unquoted equivalent",
    descriptionBlock:
      "description: Check build scripts and verify output logs.",
    expectedDescription: "Check build scripts and verify output logs.",
    equivalentToBaseline: true,
  },
  {
    label: "double-quoted with trailing space and line break",
    descriptionBlock:
      'description: "Check build scripts  \\nand verify output logs."',
    expectedDescription: "Check build scripts  \nand verify output logs.",
    equivalentToBaseline: false,
  },
  {
    label: "double-quoted with paragraph break",
    descriptionBlock:
      'description: "Check build scripts\\n\\nand verify output logs.\\n"',
    expectedDescription: "Check build scripts\n\nand verify output logs.\n",
    equivalentToBaseline: false,
  },
  {
    label: "double-quoted with trailing blank line",
    descriptionBlock:
      'description: "Check build scripts and verify output logs.\\n\\n"',
    expectedDescription: "Check build scripts and verify output logs.\n\n",
    equivalentToBaseline: false,
  },
  {
    label: "double-quoted with paragraph break and trailing spaces",
    descriptionBlock:
      'description: "Check build scripts\\n\\nand verify output logs.  \\n"',
    expectedDescription: "Check build scripts\n\nand verify output logs.  \n",
    equivalentToBaseline: false,
  },
  {
    label: "double-quoted with three trailing newlines",
    descriptionBlock:
      'description: "Check build scripts\\nand verify output logs.\\n\\n\\n"',
    expectedDescription: "Check build scripts\nand verify output logs.\n\n\n",
    equivalentToBaseline: false,
  },
];

const BLOCK_SCALAR_VARIANTS = [
  {
    label: "folded strip (>-)",
    descriptionBlock: [
      "description: >-",
      "  Check build scripts",
      "  and verify output logs.",
    ].join("\n"),
  },
  {
    label: "folded clip (>) with paragraph break",
    descriptionBlock: [
      "description: >",
      "  Check build scripts",
      "",
      "  and verify output logs.",
    ].join("\n"),
  },
  {
    label: "folded keep (>+) with trailing blank line",
    descriptionBlock: [
      "description: >+",
      "  Check build scripts",
      "  and verify output logs.",
      "",
    ].join("\n"),
  },
  {
    label: "literal strip (|-) with trailing space and line break",
    descriptionBlock: [
      "description: |-",
      "  Check build scripts  ",
      "  and verify output logs.",
    ].join("\n"),
  },
  {
    label: "literal clip (|) with paragraph break and trailing spaces",
    descriptionBlock: [
      "description: |",
      "  Check build scripts",
      "",
      "  and verify output logs.  ",
    ].join("\n"),
  },
  {
    label: "literal keep (|+) with trailing newlines",
    descriptionBlock: [
      "description: |+",
      "  Check build scripts",
      "  and verify output logs.",
      "",
      "",
    ].join("\n"),
  },
];

test("public list freshness and searchable text agree across supported quoted and plain descriptions", async (t) => {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "public-list-folded-description-"),
  );
  const root = await realpath(raw);
  const beltsFolder = path.join(root, "belts");
  await mkdir(beltsFolder);
  t.after(() => rm(root, { recursive: true, force: true }));

  const alphaPath = path.join(beltsFolder, "alpha.yaml");
  const bravoPath = path.join(beltsFolder, "bravo.yaml");
  const charliePath = path.join(beltsFolder, "charlie.yaml");

  const baseline = SUPPORTED_VARIANTS[0];
  const baselineYaml = makeBeltYaml(
    "alpha",
    baseline.descriptionBlock,
    ALPHA_COMMIT,
  );
  await writeFile(alphaPath, baselineYaml, "utf8");
  await writeFile(bravoPath, BRAVO_YAML, "utf8");
  await writeFile(charliePath, CHARLIE_YAML, "utf8");

  const baselineFiles = await readBeltFolder(beltsFolder);
  const baselineBuild = buildChecked(baselineFiles);
  const baselineSearch = parsePublicBeltList(baselineBuild.text);
  const baselineAlpha = findEntry(baselineBuild.list, "belts/alpha.yaml");
  const baselineBravo = findEntry(baselineBuild.list, "belts/bravo.yaml");
  const baselineCharlie = findEntry(baselineBuild.list, "belts/charlie.yaml");

  assert.equal(
    baselineAlpha.sha256,
    sha256OfNormalizedBytes(await readFile(alphaPath)),
  );
  assert.equal(
    baselineBravo.sha256,
    sha256OfNormalizedBytes(await readFile(bravoPath)),
  );
  assert.equal(
    baselineCharlie.sha256,
    sha256OfNormalizedBytes(await readFile(charliePath)),
  );
  assert.equal(baselineAlpha.belt.description, baseline.expectedDescription);
  assert.equal(
    findSearchEntry(baselineSearch, "belts/alpha.yaml").description,
    baselineAlpha.belt.description,
  );
  assert.equal(
    findSearchEntry(baselineSearch, "belts/bravo.yaml").description,
    baselineBravo.belt.description,
  );
  assert.equal(
    findSearchEntry(baselineSearch, "belts/charlie.yaml").description,
    baselineCharlie.belt.description,
  );
  assert.equal(isListCurrent(baselineBuild.text, baselineBuild.text), true);

  for (const variant of SUPPORTED_VARIANTS.slice(1)) {
    await t.test(variant.label, async () => {
      const yaml = makeBeltYaml(
        "alpha",
        variant.descriptionBlock,
        ALPHA_COMMIT,
      );
      await writeFile(alphaPath, yaml, "utf8");

      const actualAlphaBytes = await readFile(alphaPath);
      const actualBravoBytes = await readFile(bravoPath);
      const actualCharlieBytes = await readFile(charliePath);

      const files = await readBeltFolder(beltsFolder);
      const rebuilt = buildChecked(files);
      const searchable = parsePublicBeltList(rebuilt.text);

      const alphaEntry = findEntry(rebuilt.list, "belts/alpha.yaml");
      const bravoEntry = findEntry(rebuilt.list, "belts/bravo.yaml");
      const charlieEntry = findEntry(rebuilt.list, "belts/charlie.yaml");

      // File digests match the actual fixture bytes (with CRLF normalized).
      assert.equal(
        alphaEntry.sha256,
        sha256OfNormalizedBytes(actualAlphaBytes),
      );
      assert.equal(
        bravoEntry.sha256,
        sha256OfNormalizedBytes(actualBravoBytes),
      );
      assert.equal(
        charlieEntry.sha256,
        sha256OfNormalizedBytes(actualCharlieBytes),
      );

      // Words match across every variant; exact whitespace/newlines match parsed text.
      assert.equal(alphaEntry.belt.description, variant.expectedDescription);
      assert.deepEqual(wordsOf(alphaEntry.belt.description), EXPECTED_WORDS);

      // Searchable descriptions agree exactly with parsed belt values.
      assert.equal(
        findSearchEntry(searchable, "belts/alpha.yaml").description,
        alphaEntry.belt.description,
      );
      assert.equal(
        findSearchEntry(searchable, "belts/bravo.yaml").description,
        bravoEntry.belt.description,
      );
      assert.equal(
        findSearchEntry(searchable, "belts/charlie.yaml").description,
        charlieEntry.belt.description,
      );

      // Old list is always stale, even when parsed text stays equivalent.
      assert.notEqual(alphaEntry.sha256, baselineAlpha.sha256);
      assert.equal(isListCurrent(baselineBuild.text, rebuilt.text), false);
      assert.equal(isListCurrent(rebuilt.text, rebuilt.text), true);

      if (variant.equivalentToBaseline) {
        assert.deepEqual(alphaEntry.belt, baselineAlpha.belt);
        assert.deepEqual(searchable, baselineSearch);
      } else {
        assert.notEqual(
          alphaEntry.belt.description,
          baselineAlpha.belt.description,
        );
        assert.notDeepEqual(searchable, baselineSearch);
      }

      // Untouched entries remain stable.
      assert.deepEqual(bravoEntry, baselineBravo);
      assert.deepEqual(charlieEntry, baselineCharlie);
      assert.deepEqual(
        findSearchEntry(searchable, "belts/bravo.yaml"),
        findSearchEntry(baselineSearch, "belts/bravo.yaml"),
      );
      assert.deepEqual(
        findSearchEntry(searchable, "belts/charlie.yaml"),
        findSearchEntry(baselineSearch, "belts/charlie.yaml"),
      );

      // Shuffled inputs yield the exact same rebuild.
      const shuffled = [files[2], files[0], files[1]];
      const rebuiltShuffled = buildChecked(shuffled);
      assert.equal(rebuiltShuffled.text, rebuilt.text);
      assert.deepEqual(rebuiltShuffled.list, rebuilt.list);
      assert.equal(isListCurrent(rebuilt.text, rebuiltShuffled.text), true);
    });
  }

  await t.test(
    "CRLF line endings normalize to identical digests and list text",
    async () => {
      const crlfYaml = baselineYaml.replaceAll("\n", "\r\n");

      await writeFile(alphaPath, crlfYaml, "utf8");
      const crlfBytes = await readFile(alphaPath);
      const crlfBuild = buildChecked(await readBeltFolder(beltsFolder));

      const crlfAlpha = findEntry(crlfBuild.list, "belts/alpha.yaml");
      assert.equal(crlfAlpha.sha256, sha256OfNormalizedBytes(crlfBytes));
      assert.equal(crlfAlpha.sha256, baselineAlpha.sha256);
      assert.equal(crlfBuild.text, baselineBuild.text);
      assert.equal(isListCurrent(baselineBuild.text, crlfBuild.text), true);
      assert.equal(
        isListCurrent(
          baselineBuild.text.replaceAll("\n", "\r\n"),
          crlfBuild.text,
        ),
        true,
      );
      assert.deepEqual(parsePublicBeltList(crlfBuild.text), baselineSearch);
    },
  );

  for (const variant of BLOCK_SCALAR_VARIANTS) {
    await t.test(
      `folded and literal block scalars are rejected until #62: ${variant.label}`,
      async () => {
        const yaml = makeBeltYaml(
          "alpha",
          variant.descriptionBlock,
          ALPHA_COMMIT,
        );
        await writeFile(alphaPath, yaml, "utf8");

        const files = await readBeltFolder(beltsFolder);
        const result = buildBeltList(files);
        assert.equal(result.ok, false);
        assert.equal(result.problems.length, 1);
        assert.equal(result.problems[0].file, "belts/alpha.yaml");
        assert.match(
          result.problems[0].message,
          /Block scalars are not supported\./,
        );
        assert.match(
          result.problems[0].message,
          /Use a quoted single-line string\./,
        );

        // Shuffling inputs produces the same rejection diagnostic.
        const shuffledResult = buildBeltList([files[2], files[0], files[1]]);
        assert.deepEqual(shuffledResult, result);
      },
    );
  }
});
