import assert from "node:assert/strict";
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
import { reviewPublicListVersionReuse } from "../packages/core/src/public-list-version-reuse.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_A = `sha256:${"1".repeat(64)}`;
const FP_B = `sha256:${"2".repeat(64)}`;

const ALPHA = [
  "format_version: 1",
  "name: alpha",
  "version: 1.0.0",
  "description: Synthetic order revision belt.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - inspect tools",
  "  - check dependencies",
  "category: testing-and-quality",
  "items:",
  "  - kind: skill",
  "    name: alpha-first",
  "    repo: github.com/example-org/synthetic-skills",
  "    path: skills/first",
  `    commit: ${COMMIT_A}`,
  "    found_on:",
  "      - skills.sh",
  "      - skillsmp",
  "  - kind: tool",
  "    server: alpha-tools",
  "    package: npm:@example-org/alpha-tools@1.2.3",
  "    tools:",
  "      - name: check_links",
  `        fingerprint: ${FP_A}`,
  "      - name: scan_files",
  `        fingerprint: ${FP_B}`,
  "  - kind: skill",
  "    name: alpha-last",
  "    repo: github.com/example-org/synthetic-skills",
  "    path: skills/last",
  `    commit: ${COMMIT_B}`,
  "",
].join("\n");

const ALPHA_REORDERED = [
  "items:",
  "  - path: skills/last",
  "    commit: " + COMMIT_B,
  "    repo: github.com/example-org/synthetic-skills",
  "    name: alpha-last",
  "    kind: skill",
  "  - tools:",
  `      - fingerprint: ${FP_B}`,
  "        name: scan_files",
  `      - fingerprint: ${FP_A}`,
  "        name: check_links",
  "    package: npm:@example-org/alpha-tools@1.2.3",
  "    server: alpha-tools",
  "    kind: tool",
  "  - found_on:",
  "      - skillsmp",
  "      - skills.sh",
  "    commit: " + COMMIT_A,
  "    path: skills/first",
  "    repo: github.com/example-org/synthetic-skills",
  "    name: alpha-first",
  "    kind: skill",
  "category: testing-and-quality",
  "tasks:",
  "  - inspect tools",
  "  - check dependencies",
  "license: CC-BY-4.0",
  "description: Synthetic order revision belt.",
  "version: 1.0.0",
  "name: alpha",
  "format_version: 1",
  "",
].join("\n");

const ALPHA_PRESENTATION_ONLY = [
  "version: '1.0.0'",
  'name: "alpha"',
  "format_version: 1",
  "description: 'Synthetic order revision belt.'",
  "license: CC-BY-4.0",
  "tasks: [inspect tools, check dependencies]",
  "category: testing-and-quality",
  "items:",
  "  - kind: skill",
  "    name: alpha-first",
  "    repo: github.com/example-org/synthetic-skills",
  "    path: skills/first",
  `    commit: "${COMMIT_A}"`,
  "    found_on: [skills.sh, skillsmp]",
  "  - kind: tool",
  "    server: alpha-tools",
  "    package: npm:@example-org/alpha-tools@1.2.3",
  "    tools:",
  "      - name: check_links",
  `        fingerprint: ${FP_A}`,
  "      - name: scan_files",
  `        fingerprint: ${FP_B}`,
  "  - kind: skill",
  "    name: alpha-last",
  "    repo: github.com/example-org/synthetic-skills",
  "    path: skills/last",
  `    commit: ${COMMIT_B}`,
  "",
].join("\n");

const BRAVO = [
  "format_version: 1",
  "name: bravo",
  "version: 2.0.0",
  "description: Unchanged synthetic belt.",
  "license: CC-BY-4.0",
  "items:",
  "  - kind: skill",
  "    name: bravo-skill",
  "    repo: github.com/example-org/synthetic-skills",
  "    path: skills/bravo",
  `    commit: ${COMMIT_A}`,
  "",
].join("\n");

async function buildFrom(folder) {
  const result = buildBeltList(await readBeltFolder(folder));
  assert.equal(
    result.ok,
    true,
    result.ok ? undefined : JSON.stringify(result.problems),
  );
  return result;
}

function entryFor(list, file) {
  const entry = list.belts.find((candidate) => candidate.file === file);
  assert.ok(entry, `expected ${file} in public list`);
  return entry;
}

function parsedEntries(text) {
  return parsePublicBeltList(text).map(({ id, name, version }) => ({
    id,
    name,
    version,
  }));
}

test("reordering belt content preserves order in output and reports reused versions accurately", async (t) => {
  const raw = await mkdtemp(path.join(os.tmpdir(), "public-list-order-only-"));
  const root = await realpath(raw);
  const belts = path.join(root, "belts");
  await mkdir(belts);
  t.after(() => rm(root, { recursive: true, force: true }));

  const alphaPath = path.join(belts, "alpha.yaml");
  const bravoPath = path.join(belts, "bravo.yaml");
  await writeFile(alphaPath, ALPHA, "utf8");
  await writeFile(bravoPath, BRAVO, "utf8");

  const previous = await buildFrom(belts);
  const previousBytes = previous.text;
  const previousBravo = entryFor(previous.list, "belts/bravo.yaml");
  assert.deepEqual(parsedEntries(previous.text), [
    {
      id: 'belt:["public-list","belts/alpha.yaml"]',
      name: "alpha",
      version: "1.0.0",
    },
    {
      id: 'belt:["public-list","belts/bravo.yaml"]',
      name: "bravo",
      version: "2.0.0",
    },
  ]);

  await t.test("YAML presentation change affects freshness only", async () => {
    await writeFile(alphaPath, ALPHA_PRESENTATION_ONLY, "utf8");
    const presented = await buildFrom(belts);
    assert.equal(isListCurrent(previousBytes, presented.text), false);
    assert.deepEqual(
      entryFor(presented.list, "belts/alpha.yaml").belt,
      entryFor(previous.list, "belts/alpha.yaml").belt,
    );
    assert.deepEqual(
      entryFor(presented.list, "belts/bravo.yaml"),
      previousBravo,
    );
    const presentationReview = reviewPublicListVersionReuse(
      previous.list,
      presented.list,
    );
    assert.deepEqual(presentationReview.reusedVersions, []);
    assert.deepEqual(
      presentationReview.sourceOnlyChanges.map(
        ({ file, previousFile, name, version }) => ({
          file,
          previousFile,
          name,
          version,
        }),
      ),
      [
        {
          file: "belts/alpha.yaml",
          previousFile: "belts/alpha.yaml",
          name: "alpha",
          version: "1.0.0",
        },
      ],
    );
    assert.equal(isListCurrent(presented.text, presented.text), true);
  });

  await t.test(
    "member, tool, and discovery reordering plus one pin edit is isolated to alpha",
    async () => {
      await writeFile(
        alphaPath,
        ALPHA_REORDERED.replace(COMMIT_B, COMMIT_A),
        "utf8",
      );
      const reordered = await buildFrom(belts);
      assert.equal(isListCurrent(previousBytes, reordered.text), false);
      assert.equal(isListCurrent(reordered.text, reordered.text), true);

      const alpha = entryFor(reordered.list, "belts/alpha.yaml").belt;
      assert.deepEqual(
        alpha.items.map((item) =>
          item.kind === "skill" ? item.name : item.server,
        ),
        ["alpha-last", "alpha-tools", "alpha-first"],
      );
      const toolServer = alpha.items.find((item) => item.kind === "tool");
      assert.ok(toolServer);
      assert.deepEqual(
        toolServer.tools.map((tool) => tool.name),
        ["scan_files", "check_links"],
      );
      const firstSkill = alpha.items.find(
        (item) => item.kind === "skill" && item.name === "alpha-first",
      );
      assert.ok(firstSkill && firstSkill.kind === "skill");
      assert.deepEqual(firstSkill.found_on, ["skillsmp", "skills.sh"]);
      assert.deepEqual(
        toolServer.tools.map(({ name }) => name).sort(),
        ["check_links", "scan_files"],
        "reordering must not drop a tool",
      );
      assert.deepEqual(
        parsedEntries(reordered.text),
        parsedEntries(previousBytes),
      );
      assert.deepEqual(
        entryFor(reordered.list, "belts/bravo.yaml"),
        previousBravo,
      );

      const review = reviewPublicListVersionReuse(
        previous.list,
        reordered.list,
      );
      assert.deepEqual(
        review.reusedVersions.map(({ file, name, version, changedGroups }) => ({
          file,
          name,
          version,
          changedGroups,
        })),
        [
          {
            file: "belts/alpha.yaml",
            name: "alpha",
            version: "1.0.0",
            changedGroups: ["member_pins", "tool_definitions"],
          },
        ],
      );
      assert.deepEqual(review.sourceOnlyChanges, []);

      const reversedInput = buildBeltList([
        { name: "bravo.yaml", text: BRAVO },
        {
          name: "alpha.yaml",
          text: ALPHA_REORDERED.replace(COMMIT_B, COMMIT_A),
        },
      ]);
      assert.equal(reversedInput.ok, true);
      assert.equal(reversedInput.text, reordered.text);
    },
  );
});
