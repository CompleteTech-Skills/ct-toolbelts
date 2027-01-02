import test from "node:test";
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { importPreviewBinding } from "../packages/picker/src/import-review-screen.ts";
import {
  UNSPECIFIED_FOUND_ON_LABEL,
  buildImportSourceLocations,
  importReviewSourceLocationsView,
  importSourceLocationsSection,
} from "../packages/picker/src/import-review-source-locations.ts";
import { importToolLocationsSection } from "../packages/picker/src/import-tool-locations.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const COMMIT_ALPHA = `a1${"1".repeat(38)}`;
const COMMIT_BETA = `b2${"2".repeat(38)}`;
const COMMIT_MISSING = `c3${"3".repeat(38)}`;
const COMMIT_EMPTY = `d4${"4".repeat(38)}`;

const FP_EARLY = `sha256:${"0".repeat(64)}`;
const FP_ALPHA_SHARED = `sha256:${"1".repeat(64)}`;
const FP_ALPHA_ONLY = `sha256:${"2".repeat(64)}`;
const FP_BETA_ONLY = `sha256:${"3".repeat(64)}`;
const FP_BETA_SHARED = `sha256:${"4".repeat(64)}`;

const PROVIDER = "same-org";
const SHARED_REPO = `github.com/${PROVIDER}/shared-skills`;
const ALPHA_ADDRESS = "npm:@example/alpha-server@1.2.3";
const BETA_ADDRESS = "https://tools.example.test/beta";

function buildBeltDocument({ includeEarlyTool }) {
  const alphaTools = [
    ...(includeEarlyTool
      ? [`      - name: early_inserted`, `        fingerprint: ${FP_EARLY}`]
      : []),
    `      - name: shared_scan`,
    `        fingerprint: ${FP_ALPHA_SHARED}`,
    `      - name: alpha_only`,
    `        fingerprint: ${FP_ALPHA_ONLY}`,
  ];

  return [
    `format_version: 1`,
    `name: discovery-and-tool-positions`,
    `version: 1.0.0`,
    `description: Synthetic interleaved belt with repeated tool and skill names.`,
    `items:`,
    `  - kind: skill`,
    `    name: check-notes`,
    `    repo: ${SHARED_REPO}`,
    `    path: skills/check-notes-alpha`,
    `    commit: ${COMMIT_ALPHA}`,
    `    found_on:`,
    `      - skills.sh`,
    `      - skillsmp`,
    `  - kind: tool`,
    `    server: alpha-server`,
    `    package: ${ALPHA_ADDRESS}`,
    `    tools:`,
    ...alphaTools,
    `  - kind: skill`,
    `    name: check-notes`,
    `    repo: ${SHARED_REPO}`,
    `    path: skills/check-notes-beta`,
    `    commit: ${COMMIT_BETA}`,
    `    found_on:`,
    `      - lobehub`,
    `  - kind: tool`,
    `    server: beta-server`,
    `    url: ${BETA_ADDRESS}`,
    `    tools:`,
    `      - name: beta_only`,
    `        fingerprint: ${FP_BETA_ONLY}`,
    `      - name: shared_scan`,
    `        fingerprint: ${FP_BETA_SHARED}`,
    `  - kind: skill`,
    `    name: audit-notes`,
    `    repo: ${SHARED_REPO}`,
    `    path: skills/audit-notes`,
    `    commit: ${COMMIT_MISSING}`,
    `  - kind: skill`,
    `    name: empty-discovery`,
    `    repo: ${SHARED_REPO}`,
    `    path: skills/empty-discovery`,
    `    commit: ${COMMIT_EMPTY}`,
    `    found_on: []`,
    ``,
  ].join("\n");
}

function makeLocalDeps(state) {
  return {
    async openFile(filePath) {
      state.openCalls += 1;
      state.openedPaths.push(filePath);
      const stream = createReadStream(filePath, { highWaterMark: 31 });
      return {
        isFile: true,
        chunks: stream,
      };
    },
    async fetch() {
      state.fetchCalls += 1;
      throw new Error("local preview must never download or open links");
    },
  };
}

async function withTempDir(fn) {
  const raw = await mkdtemp(path.join(tmpdir(), "ct-import-positions-"));
  const dir = await realpath(raw);
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function extractToolEntries(html, toolName) {
  const heading = `<h4>${toolName}</h4>`;
  const start = html.indexOf(heading);
  assert.notEqual(start, -1, `missing repeated tool heading for ${toolName}`);
  const end = html.indexOf("</ol>", start);
  assert.notEqual(end, -1, `missing list end for ${toolName}`);
  const section = html.slice(start, end);
  const matches = [
    ...section.matchAll(
      /<li><dl><dt>Preview row<\/dt><dd>([^<]+)<\/dd><dt>Server<\/dt><dd>([^<]+)<\/dd><dt>Address<\/dt><dd>([^<]+)<\/dd><dt>Fingerprint<\/dt><dd><code>([^<]+)<\/code><\/dd><\/dl><\/li>/g,
    ),
  ];
  return matches.map((m) => ({
    previewRow: Number(m[1]),
    server: m[2],
    address: m[3],
    fingerprint: m[4],
  }));
}

function extractSkillRowHtml(html, rowPosition, rowRef) {
  const marker = `Row ${rowPosition} (${rowRef})`;
  const start = html.indexOf(marker);
  assert.notEqual(start, -1, `missing skill row ${marker}`);
  const end = html.indexOf("</tr>", start);
  assert.notEqual(end, -1, `missing closing </tr> for ${marker}`);
  return html.slice(start, end);
}

test("interleaved multi-tool servers and same-provider skills keep row refs, attribution, provider, pins, and addresses before and after inserting a tool", async () => {
  await withTempDir(async (dir) => {
    const beforePath = path.join(dir, "before.yaml");
    const afterPath = path.join(dir, "after.yaml");
    await writeFile(
      beforePath,
      buildBeltDocument({ includeEarlyTool: false }),
      "utf8",
    );
    await writeFile(
      afterPath,
      buildBeltDocument({ includeEarlyTool: true }),
      "utf8",
    );

    const state = { openCalls: 0, fetchCalls: 0, openedPaths: [] };
    const deps = makeLocalDeps(state);

    const before = await previewImport(
      { kind: "file", path: beforePath },
      deps,
    );
    const after = await previewImport({ kind: "file", path: afterPath }, deps);

    assert.equal(state.openCalls, 2);
    assert.equal(state.fetchCalls, 0);
    assert.deepEqual(state.openedPaths, [beforePath, afterPath]);
    assert.equal(before.status, "preview");
    assert.equal(after.status, "preview");
    assert.notEqual(importPreviewBinding(before), importPreviewBinding(after));

    // Confirm flattened row counts match expected shift of +1 after inserting one tool.
    assert.equal(before.belt.items.length, 6);
    assert.equal(before.rows.length, 8);
    assert.equal(after.belt.items.length, 6);
    assert.equal(after.rows.length, 9);

    const beforeSummary = buildImportSourceLocations(before);
    const afterSummary = buildImportSourceLocations(after);
    assert.ok(beforeSummary !== null);
    assert.ok(afterSummary !== null);
    assert.equal(beforeSummary.approval, "none");
    assert.equal(afterSummary.approval, "none");
    assert.equal(beforeSummary.totalItems, 6);
    assert.equal(beforeSummary.totalRows, 8);
    assert.equal(afterSummary.totalItems, 6);
    assert.equal(afterSummary.totalRows, 9);

    // Every skill entry in buildImportSourceLocations must match the actual flattened preview row.
    const expectedSkillsBefore = [
      {
        itemIndex: 0,
        rowIndex: 0,
        rowPosition: 1,
        rowRef: "row-1",
        name: "check-notes",
        provider: PROVIDER,
        repo: SHARED_REPO,
        path: "skills/check-notes-alpha",
        commit: COMMIT_ALPHA,
        foundOn: ["skills.sh", "skillsmp"],
        foundOnLabel: "skills.sh, skillsmp",
        hasFoundOn: true,
      },
      {
        itemIndex: 2,
        rowIndex: 3,
        rowPosition: 4,
        rowRef: "row-4",
        name: "check-notes",
        provider: PROVIDER,
        repo: SHARED_REPO,
        path: "skills/check-notes-beta",
        commit: COMMIT_BETA,
        foundOn: ["lobehub"],
        foundOnLabel: "lobehub",
        hasFoundOn: true,
      },
      {
        itemIndex: 4,
        rowIndex: 6,
        rowPosition: 7,
        rowRef: "row-7",
        name: "audit-notes",
        provider: PROVIDER,
        repo: SHARED_REPO,
        path: "skills/audit-notes",
        commit: COMMIT_MISSING,
        foundOn: [],
        foundOnLabel: UNSPECIFIED_FOUND_ON_LABEL,
        hasFoundOn: false,
      },
      {
        itemIndex: 5,
        rowIndex: 7,
        rowPosition: 8,
        rowRef: "row-8",
        name: "empty-discovery",
        provider: PROVIDER,
        repo: SHARED_REPO,
        path: "skills/empty-discovery",
        commit: COMMIT_EMPTY,
        foundOn: [],
        foundOnLabel: UNSPECIFIED_FOUND_ON_LABEL,
        hasFoundOn: false,
      },
    ];

    const expectedSkillsAfter = [
      expectedSkillsBefore[0],
      {
        ...expectedSkillsBefore[1],
        rowIndex: 4,
        rowPosition: 5,
        rowRef: "row-5",
      },
      {
        ...expectedSkillsBefore[2],
        rowIndex: 7,
        rowPosition: 8,
        rowRef: "row-8",
      },
      {
        ...expectedSkillsBefore[3],
        rowIndex: 8,
        rowPosition: 9,
        rowRef: "row-9",
      },
    ];

    const normalizeSkills = (summary) =>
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
      }));

    assert.deepEqual(normalizeSkills(beforeSummary), expectedSkillsBefore);
    assert.deepEqual(normalizeSkills(afterSummary), expectedSkillsAfter);

    for (const [label, preview, summary] of [
      ["before", before, beforeSummary],
      ["after", after, afterSummary],
    ]) {
      for (const skill of summary.skills) {
        const row = preview.rows[skill.rowIndex];
        assert.equal(row.kind, "skill", `${label} ${skill.rowRef}`);
        assert.equal(row.name, skill.name);
        assert.equal(row.provider, skill.provider);
        assert.equal(row.repo, skill.repo);
        assert.equal(row.path, skill.path);
        assert.equal(row.commit, skill.commit);
      }
      assert.equal(Object.isFrozen(summary), true);
      assert.equal(Object.isFrozen(summary.skills), true);
    }

    // Compare rendered importSourceLocationsSection rows for both versions.
    const beforeSourceSection = importSourceLocationsSection(before);
    const afterSourceSection = importSourceLocationsSection(after);
    assert.ok(beforeSourceSection !== null);
    assert.ok(afterSourceSection !== null);
    const beforeSourceHtml = renderNodes([beforeSourceSection]);
    const afterSourceHtml = renderNodes([afterSourceSection]);

    const beforeAlphaHtml = extractSkillRowHtml(beforeSourceHtml, 1, "row-1");
    assert.match(beforeAlphaHtml, /skills\.sh/);
    assert.match(beforeAlphaHtml, /skillsmp/);
    assert.doesNotMatch(beforeAlphaHtml, /lobehub/);
    assert.match(beforeAlphaHtml, /skills\/check-notes-alpha/);
    assert.match(beforeAlphaHtml, new RegExp(COMMIT_ALPHA));

    const afterBetaHtml = extractSkillRowHtml(afterSourceHtml, 5, "row-5");
    assert.match(afterBetaHtml, /lobehub/);
    assert.doesNotMatch(afterBetaHtml, /skills\.sh|skillsmp/);
    assert.match(afterBetaHtml, /skills\/check-notes-beta/);
    assert.match(afterBetaHtml, new RegExp(COMMIT_BETA));

    const afterMissingHtml = extractSkillRowHtml(afterSourceHtml, 8, "row-8");
    assert.match(afterMissingHtml, /Unspecified/);
    assert.doesNotMatch(afterMissingHtml, /skills\.sh|skillsmp|lobehub/);
    assert.match(afterMissingHtml, new RegExp(COMMIT_MISSING));

    const afterEmptyHtml = extractSkillRowHtml(afterSourceHtml, 9, "row-9");
    assert.match(afterEmptyHtml, /Unspecified/);
    assert.doesNotMatch(afterEmptyHtml, /skills\.sh|skillsmp|lobehub/);
    assert.match(afterEmptyHtml, new RegExp(COMMIT_EMPTY));

    // Compare importToolLocationsSection against the actual flattened preview rows before and after.
    const beforeToolNode = importToolLocationsSection(before.rows);
    const afterToolNode = importToolLocationsSection(after.rows);
    assert.ok(beforeToolNode !== null);
    assert.ok(afterToolNode !== null);
    const beforeToolHtml = renderNodes([beforeToolNode]);
    const afterToolHtml = renderNodes([afterToolNode]);

    // Only shared_scan repeats across distinct servers.
    for (const html of [beforeToolHtml, afterToolHtml]) {
      assert.match(html, /<h4>shared_scan<\/h4>/);
      assert.doesNotMatch(html, /alpha_only|beta_only|early_inserted/);
    }

    assert.deepEqual(extractToolEntries(beforeToolHtml, "shared_scan"), [
      {
        previewRow: 2,
        server: "alpha-server",
        address: ALPHA_ADDRESS,
        fingerprint: FP_ALPHA_SHARED,
      },
      {
        previewRow: 6,
        server: "beta-server",
        address: BETA_ADDRESS,
        fingerprint: FP_BETA_SHARED,
      },
    ]);

    assert.deepEqual(extractToolEntries(afterToolHtml, "shared_scan"), [
      {
        previewRow: 3,
        server: "alpha-server",
        address: ALPHA_ADDRESS,
        fingerprint: FP_ALPHA_SHARED,
      },
      {
        previewRow: 7,
        server: "beta-server",
        address: BETA_ADDRESS,
        fingerprint: FP_BETA_SHARED,
      },
    ]);

    for (const [preview, toolHtml] of [
      [before, beforeToolHtml],
      [after, afterToolHtml],
    ]) {
      for (const entry of extractToolEntries(toolHtml, "shared_scan")) {
        const actualRow = preview.rows[entry.previewRow - 1];
        assert.equal(actualRow.kind, "tool");
        assert.equal(actualRow.tool, "shared_scan");
        assert.equal(actualRow.server, entry.server);
        assert.equal(actualRow.address, entry.address);
        assert.equal(actualRow.fingerprint, entry.fingerprint);
      }
    }

    // Mismatched belt/rows (before.belt paired with after.rows) must throw instead of misattributing.
    assert.throws(
      () =>
        buildImportSourceLocations({
          status: "preview",
          belt: before.belt,
          text: before.text,
          description: before.description,
          rows: after.rows,
        }),
      TypeError,
    );
  });
});

test("rejected replacement file produces no source locations or repeated-tool attribution and never downloads", async () => {
  await withTempDir(async (dir) => {
    const validPath = path.join(dir, "valid.yaml");
    const rejectedPath = path.join(dir, "rejected.yaml");

    await writeFile(
      validPath,
      buildBeltDocument({ includeEarlyTool: false }),
      "utf8",
    );
    await writeFile(
      rejectedPath,
      [
        `format_version: 1`,
        `name: rejected-replacement`,
        `version: 1.0.0`,
        `items:`,
        `  - kind: skill`,
        `    name: bad-discovery`,
        `    repo: ${SHARED_REPO}`,
        `    path: skills/bad-discovery`,
        `    commit: ${COMMIT_ALPHA}`,
        `    found_on:`,
        `      - INVALID_UPPERCASE_SITE`,
        ``,
      ].join("\n"),
      "utf8",
    );

    const state = { openCalls: 0, fetchCalls: 0, openedPaths: [] };
    const deps = makeLocalDeps(state);

    const valid = await previewImport({ kind: "file", path: validPath }, deps);
    const rejected = await previewImport(
      { kind: "file", path: rejectedPath },
      deps,
    );

    assert.equal(state.openCalls, 2);
    assert.equal(state.fetchCalls, 0);
    assert.equal(valid.status, "preview");
    assert.equal(rejected.status, "invalid");
    assert.ok(rejected.problems.length > 0);

    assert.equal(buildImportSourceLocations(rejected), null);
    assert.equal(importSourceLocationsSection(rejected), null);

    const rejectedView = importReviewSourceLocationsView(rejected);
    const rejectedHtml = renderNodes(rejectedView.body);
    assert.doesNotMatch(rejectedHtml, /Discovery and provider locations/);
    assert.doesNotMatch(rejectedHtml, /Repeated tool names across servers/);

    // A skill-only valid preview without repeated tools returns null for importToolLocationsSection.
    const skillOnlyRows = valid.rows.filter((row) => row.kind === "skill");
    assert.equal(importToolLocationsSection(skillOnlyRows), null);
  });
});

test("CRLF line endings are accepted when reading synthetic local belt files", async () => {
  await withTempDir(async (dir) => {
    const crlfPath = path.join(dir, "crlf.yaml");
    const crlfText = buildBeltDocument({ includeEarlyTool: true }).replaceAll(
      "\n",
      "\r\n",
    );
    await writeFile(crlfPath, crlfText, "utf8");

    const state = { openCalls: 0, fetchCalls: 0, openedPaths: [] };
    const result = await previewImport(
      { kind: "file", path: crlfPath },
      makeLocalDeps(state),
    );

    assert.equal(state.fetchCalls, 0);
    assert.equal(result.status, "preview");
    assert.equal(result.rows.length, 9);

    const summary = buildImportSourceLocations(result);
    assert.ok(summary !== null);
    assert.equal(summary.skills.length, 4);
    assert.equal(summary.skills[1].rowRef, "row-5");
    assert.equal(summary.skills[2].foundOnLabel, UNSPECIFIED_FOUND_ON_LABEL);
    assert.equal(summary.skills[3].foundOnLabel, UNSPECIFIED_FOUND_ON_LABEL);
  });
});
