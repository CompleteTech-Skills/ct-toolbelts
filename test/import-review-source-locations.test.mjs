import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  UNSPECIFIED_FOUND_ON_LABEL,
  buildImportSourceLocations,
  importReviewSourceLocationsView,
  importSourceLocationsSection,
} from "../packages/picker/src/import-review-source-locations.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const COMMIT_1 = `a1${"1".repeat(38)}`;
const COMMIT_2 = `b2${"2".repeat(38)}`;
const COMMIT_3 = `c3${"3".repeat(38)}`;
const COMMIT_4 = `d4${"4".repeat(38)}`;
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;

async function chunkedFilePreview(text, chunkSize = 17) {
  const bytes = new TextEncoder().encode(text);
  let openCalls = 0;
  const result = await previewImport(
    { kind: "file", path: "/synthetic/source-locations.yaml" },
    {
      async openFile() {
        openCalls += 1;
        return {
          isFile: true,
          chunks: (async function* () {
            for (let i = 0; i < bytes.byteLength; i += chunkSize) {
              yield bytes.subarray(
                i,
                Math.min(i + chunkSize, bytes.byteLength),
              );
            }
          })(),
        };
      },
      async fetch() {
        throw new Error("local file preview must never contact a source");
      },
    },
  );
  assert.equal(openCalls, 1);
  return result;
}

const CHUNKED_FIXTURE = `format_version: 1
name: source-locations-fixture
version: 1.0.0
description: Synthetic belt with repeated skill names and an intervening multi-tool server.
items:
  - kind: skill
    name: lint-helper
    repo: github.com/alpha-org/alpha-skills
    path: skills/lint-alpha
    commit: ${COMMIT_1}
    found_on:
      - skills.sh
      - skillsmp
  - kind: skill
    name: lint-helper
    repo: github.com/beta-org/beta-skills
    path: skills/lint-beta
    commit: ${COMMIT_2}
    found_on:
      - skillsmp
      - lobehub
  - kind: tool
    server: multi-tool-server
    package: npm:@example/multi-tool@1.2.3
    tools:
      - name: first_tool
        fingerprint: ${FP_A}
      - name: second_tool
        fingerprint: ${FP_B}
      - name: third_tool
        fingerprint: ${FP_C}
  - kind: skill
    name: audit-helper
    repo: github.com/gamma-org/gamma-skills
    path: skills/audit
    commit: ${COMMIT_3}
    found_on:
      - skillsdirectory
  - kind: skill
    name: lint-helper
    repo: github.com/delta-org/delta-skills
    path: skills/lint-delta
    commit: ${COMMIT_4}
`;

test("chunked local fixture preserves belt-to-row mapping across repeated names, overlapping sites, multi-tool server, and unattributed final skill", async () => {
  const preview = await chunkedFilePreview(CHUNKED_FIXTURE, 19);
  assert.equal(preview.status, "preview");
  assert.equal(preview.belt.items.length, 5);
  assert.equal(preview.rows.length, 7);

  const summary = buildImportSourceLocations(preview);
  assert.ok(summary !== null);
  assert.equal(summary.approval, "none");
  assert.equal(summary.totalItems, 5);
  assert.equal(summary.totalRows, 7);
  assert.equal(summary.skills.length, 4);

  assert.deepEqual(
    summary.skills.map((s) => ({
      itemIndex: s.itemIndex,
      rowIndex: s.rowIndex,
      rowPosition: s.rowPosition,
      rowRef: s.rowRef,
      name: s.name,
      provider: s.provider,
      repo: s.repo,
      path: s.path,
      commit: s.commit,
      foundOn: s.foundOn,
      foundOnLabel: s.foundOnLabel,
      hasFoundOn: s.hasFoundOn,
    })),
    [
      {
        itemIndex: 0,
        rowIndex: 0,
        rowPosition: 1,
        rowRef: "row-1",
        name: "lint-helper",
        provider: "alpha-org",
        repo: "github.com/alpha-org/alpha-skills",
        path: "skills/lint-alpha",
        commit: COMMIT_1,
        foundOn: ["skills.sh", "skillsmp"],
        foundOnLabel: "skills.sh, skillsmp",
        hasFoundOn: true,
      },
      {
        itemIndex: 1,
        rowIndex: 1,
        rowPosition: 2,
        rowRef: "row-2",
        name: "lint-helper",
        provider: "beta-org",
        repo: "github.com/beta-org/beta-skills",
        path: "skills/lint-beta",
        commit: COMMIT_2,
        foundOn: ["skillsmp", "lobehub"],
        foundOnLabel: "skillsmp, lobehub",
        hasFoundOn: true,
      },
      {
        itemIndex: 3,
        rowIndex: 5,
        rowPosition: 6,
        rowRef: "row-6",
        name: "audit-helper",
        provider: "gamma-org",
        repo: "github.com/gamma-org/gamma-skills",
        path: "skills/audit",
        commit: COMMIT_3,
        foundOn: ["skillsdirectory"],
        foundOnLabel: "skillsdirectory",
        hasFoundOn: true,
      },
      {
        itemIndex: 4,
        rowIndex: 6,
        rowPosition: 7,
        rowRef: "row-7",
        name: "lint-helper",
        provider: "delta-org",
        repo: "github.com/delta-org/delta-skills",
        path: "skills/lint-delta",
        commit: COMMIT_4,
        foundOn: [],
        foundOnLabel: UNSPECIFIED_FOUND_ON_LABEL,
        hasFoundOn: false,
      },
    ],
  );

  // Check exact separation: final repeated skill must not inherit any site from earlier lint-helper rows.
  const finalSkill = summary.skills[3];
  assert.equal(finalSkill.name, "lint-helper");
  assert.equal(finalSkill.provider, "delta-org");
  assert.equal(finalSkill.foundOnLabel, "Unspecified");
  assert.equal(finalSkill.hasFoundOn, false);
  assert.deepEqual(finalSkill.foundOn, []);

  // Mutating the source belt item array must not affect the returned summary copy.
  const firstFoundOn = summary.skills[0].foundOn;
  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.skills), true);
  assert.equal(Object.isFrozen(firstFoundOn), true);
});

test("rendered review view clearly distinguishes discovery sites from repository provider", async () => {
  const preview = await chunkedFilePreview(CHUNKED_FIXTURE, 23);
  assert.equal(preview.status, "preview");

  const view = importReviewSourceLocationsView(preview);
  const html = renderNodes(view.body);

  assert.match(html, /Discovery and provider locations/);
  assert.match(html, /Discovery sites \(found_on\)/);
  assert.match(html, /Provider \(repository owner\)/);
  assert.match(html, /No site is inferred from another row/);
  assert.match(html, /Row 1 \(row-1\)/);
  assert.match(html, /Row 2 \(row-2\)/);
  assert.match(html, /Row 6 \(row-6\)/);
  assert.match(html, /Row 7 \(row-7\)/);
  assert.match(html, /github\.com\/alpha-org\/alpha-skills/);
  assert.match(html, /skills\/lint-alpha/);
  assert.match(html, new RegExp(COMMIT_1));
  assert.match(html, /github\.com\/delta-org\/delta-skills/);
  assert.match(html, /skills\/lint-delta/);
  assert.match(html, new RegExp(COMMIT_4));
  assert.match(html, /Unspecified/);
  assert.match(html, /skills\.sh/);
  assert.match(html, /skillsmp/);
  assert.match(html, /lobehub/);
  assert.match(html, /skillsdirectory/);

  // Keep the final unattributed row's cell reading Unspecified, not any earlier site.
  const row7Start = html.indexOf("Row 7 (row-7)");
  assert.ok(row7Start !== -1);
  const row7End = html.indexOf("</tr>", row7Start);
  const row7Html = html.slice(row7Start, row7End);
  assert.match(row7Html, /Unspecified/);
  assert.doesNotMatch(row7Html, /skills\.sh|skillsmp|lobehub|skillsdirectory/);
  assert.match(row7Html, /delta-org/);
  assert.match(row7Html, new RegExp(COMMIT_4));
});

test("invalid and failed previews stay errors with no source location section", async () => {
  const invalid = await chunkedFilePreview(
    `format_version: 1
name: invalid-belt
version: 1.0.0
items:
  - kind: skill
    name: bad-found-on
    repo: github.com/acme/skills
    path: skills/bad
    commit: ${COMMIT_1}
    found_on:
      - UPPERCASE_NOT_ALLOWED
`,
    11,
  );
  assert.equal(invalid.status, "invalid");
  assert.equal(buildImportSourceLocations(invalid), null);
  assert.equal(importSourceLocationsSection(invalid), null);

  const invalidView = importReviewSourceLocationsView(invalid);
  const invalidHtml = renderNodes(invalidView.body);
  assert.match(invalidHtml, /Belt is invalid/);
  assert.match(invalidHtml, /class="error"/);
  assert.doesNotMatch(invalidHtml, /Discovery and provider locations/);

  const failed = {
    status: "failed",
    reason: "not-found",
    message: "Belt file was not found.",
  };
  assert.equal(buildImportSourceLocations(failed), null);
  assert.equal(importSourceLocationsSection(failed), null);

  const failedView = importReviewSourceLocationsView(failed);
  const failedHtml = renderNodes(failedView.body);
  assert.match(failedHtml, /Import failed/);
  assert.match(failedHtml, /class="error"/);
  assert.doesNotMatch(failedHtml, /Discovery and provider locations/);
});

test("tools-only preview renders empty skill locations without inventing sites", async () => {
  const preview = await chunkedFilePreview(
    `format_version: 1
name: tools-only
version: 1.0.0
items:
  - kind: tool
    server: solo-server
    package: npm:@example/solo@1.0.0
    tools:
      - name: tool_one
        fingerprint: ${FP_A}
      - name: tool_two
        fingerprint: ${FP_B}
`,
    13,
  );
  assert.equal(preview.status, "preview");

  const summary = buildImportSourceLocations(preview);
  assert.ok(summary !== null);
  assert.deepEqual(summary.skills, []);
  assert.equal(summary.totalItems, 1);
  assert.equal(summary.totalRows, 2);

  const section = importSourceLocationsSection(preview);
  assert.ok(section !== null);
  const html = renderNodes([section]);
  assert.match(html, /No skill items listed in this belt\./);
});

test("refuses misaligned preview rows instead of inferring sites from another row", async () => {
  const preview = await chunkedFilePreview(CHUNKED_FIXTURE, 31);
  assert.equal(preview.status, "preview");

  // Drop one tool row to simulate misalignment between belt.items and preview.rows.
  const truncated = {
    ...preview,
    rows: preview.rows.slice(0, 5),
  };
  assert.throws(() => buildImportSourceLocations(truncated), TypeError);

  // Swap the two repeated lint-helper rows so repo/commit no longer matches belt.items.
  const swappedRows = [...preview.rows];
  [swappedRows[0], swappedRows[1]] = [swappedRows[1], swappedRows[0]];
  const swapped = {
    ...preview,
    rows: swappedRows,
  };
  assert.throws(() => buildImportSourceLocations(swapped), TypeError);

  // Append an extra trailing row.
  const extra = {
    ...preview,
    rows: [...preview.rows, preview.rows[0]],
  };
  assert.throws(() => buildImportSourceLocations(extra), TypeError);
});

test("treats explicit empty found_on list as Unspecified", async () => {
  const preview = await chunkedFilePreview(
    `format_version: 1
name: empty-found-on
version: 1.0.0
items:
  - kind: skill
    name: plain-skill
    repo: github.com/acme/skills
    path: skills/plain
    commit: ${COMMIT_1}
    found_on: []
`,
    17,
  );
  assert.equal(preview.status, "preview");

  const summary = buildImportSourceLocations(preview);
  assert.ok(summary !== null);
  assert.equal(summary.skills.length, 1);
  assert.equal(summary.skills[0].hasFoundOn, false);
  assert.equal(summary.skills[0].foundOnLabel, "Unspecified");
  assert.deepEqual(summary.skills[0].foundOn, []);
});
