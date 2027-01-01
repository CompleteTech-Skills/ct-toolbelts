import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNoticeFromEvidence } from "../packages/core/src/version-notice-evidence.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const versions = {
  alphaPrevious: `sha256:${"1".repeat(64)}`,
  alphaCurrent: `sha256:${"2".repeat(64)}`,
  betaPrevious: `sha256:${"3".repeat(64)}`,
  betaCurrent: `sha256:${"4".repeat(64)}`,
};

function makeNotice(server, previousVersion, currentVersion, changedFields) {
  const itemId = `tool:${server}:search`;
  const item = {
    kind: "tool",
    itemId,
    name: "search",
    server,
    currentFingerprint: currentVersion,
    changedFields,
  };
  const evidence = {
    valid: true,
    scope: "belt",
    scopeId: "belt:synthetic-search-tools",
    setting: "never-ask",
    operations: ["download", "load"],
    observedVersions: [{ itemId, version: previousVersion }],
  };
  const result = createUpdateNoticeFromEvidence(
    {
      operation: "load",
      scope: "belt",
      scopeId: evidence.scopeId,
      setting: "never-ask",
      itemId,
      currentVersion,
      isNewItem: false,
      scan: "passed",
      evidence,
    },
    item,
  );

  assert.equal(result.decision.outcome, "soft-warning");
  assert.equal(result.versionSource, "observed-scope");
  assert.equal(result.previousVersion, previousVersion);
  assert.equal(result.currentVersion, currentVersion);
  assert.equal(result.notice.changesUrl, null);
  return result.notice;
}

const alpha = makeNotice(
  "alpha-server",
  versions.alphaPrevious,
  versions.alphaCurrent,
  ["description", "inputSchema"],
);
const beta = makeNotice(
  "beta-server",
  versions.betaPrevious,
  versions.betaCurrent,
  ["outputSchema"],
);

function renderedRows(notices) {
  const html = renderNodes([updateNoticesSection(notices)]);
  const headings = [...html.matchAll(/<h3>[\s\S]*?<\/h3>/g)];
  return headings.map((heading, index) => {
    const nextRow = headings[index + 1]
      ? html.lastIndexOf("<li>", headings[index + 1].index)
      : html.indexOf("</ul></section>", heading.index);
    return html.slice(heading.index, nextRow < 0 ? undefined : nextRow);
  });
}

test("same-name tool warnings keep each server's evidence and details together", () => {
  const rows = renderedRows([alpha, beta]);

  assert.equal(rows.length, 2);
  assert.match(rows[0], /search on server alpha-server/);
  assert.match(rows[0], /<li><code>description<\/code><\/li>/);
  assert.match(rows[0], /<li><code>inputSchema<\/code><\/li>/);
  assert.ok(rows[0].includes(versions.alphaPrevious));
  assert.ok(rows[0].includes(versions.alphaCurrent));
  assert.doesNotMatch(rows[0], /beta-server|outputSchema|[34]{64}/);

  assert.match(rows[1], /search on server beta-server/);
  assert.match(rows[1], /<li><code>outputSchema<\/code><\/li>/);
  assert.ok(rows[1].includes(versions.betaPrevious));
  assert.ok(rows[1].includes(versions.betaCurrent));
  assert.doesNotMatch(rows[1], /alpha-server|inputSchema|[12]{64}/);
  assert.equal((rows.join("").match(/<a\b/g) ?? []).length, 0);
});

test("reversing notices and removing one cannot leave cross-item details", () => {
  const reversedRows = renderedRows([beta, alpha]);
  assert.equal(reversedRows.length, 2);
  assert.match(reversedRows[0], /search on server beta-server/);
  assert.match(reversedRows[0], /<li><code>outputSchema<\/code><\/li>/);
  assert.ok(reversedRows[0].includes(versions.betaPrevious));
  assert.ok(reversedRows[0].includes(versions.betaCurrent));
  assert.doesNotMatch(reversedRows[0], /alpha-server|inputSchema|[12]{64}/);
  assert.match(reversedRows[1], /search on server alpha-server/);
  assert.match(reversedRows[1], /<li><code>description<\/code><\/li>/);
  assert.match(reversedRows[1], /<li><code>inputSchema<\/code><\/li>/);
  assert.ok(reversedRows[1].includes(versions.alphaPrevious));
  assert.ok(reversedRows[1].includes(versions.alphaCurrent));

  const remainingRows = renderedRows([beta]);
  assert.equal(remainingRows.length, 1);
  assert.match(remainingRows[0], /search on server beta-server/);
  assert.match(remainingRows[0], /<li><code>outputSchema<\/code><\/li>/);
  assert.ok(remainingRows[0].includes(versions.betaPrevious));
  assert.ok(remainingRows[0].includes(versions.betaCurrent));
  assert.doesNotMatch(remainingRows[0], /alpha-server|inputSchema|[12]{64}/);
});
