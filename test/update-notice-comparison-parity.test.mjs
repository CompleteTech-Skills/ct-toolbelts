import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const ABBREV_LENGTH = 12;

function pairWithDiffAt(length, diffIndex, prevChar = "1", currChar = "2") {
  const base = "a".repeat(length);
  const replace = (char) =>
    `${base.slice(0, diffIndex)}${char}${base.slice(diffIndex + 1)}`;
  return {
    previous: replace(prevChar),
    current: replace(currChar),
  };
}

function makeDecision({
  setting = "one-time-plus-updates",
  scope = setting === "never-ask" ? "belt" : "skill",
  scopeId = setting === "never-ask" ? "belt:parity" : "skill:parity",
  itemId,
  previousVersion,
  currentVersion,
  isNewItem = false,
  scan = "passed",
}) {
  const evidence = {
    valid: true,
    scope,
    scopeId,
    setting,
    operations: ["download", "load"],
    ...(setting === "never-ask"
      ? { observedVersions: [{ itemId, version: previousVersion }] }
      : { itemId, approvedVersion: previousVersion }),
  };
  return decideApproval({
    operation: "load",
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion,
    isNewItem,
    scan,
    evidence,
  });
}

function extractRows(html) {
  const headings = [...html.matchAll(/<h3>[\s\S]*?<\/h3>/g)];
  return headings.map((heading, index) => {
    const nextRow = headings[index + 1]
      ? html.lastIndexOf("<li>", headings[index + 1].index)
      : html.indexOf("</ul></section>", heading.index);
    return html.slice(heading.index, nextRow < 0 ? undefined : nextRow);
  });
}

function extractCodes(rowHtml) {
  const versions =
    rowHtml.match(/<p>Previous version:[\s\S]*?<\/p>/)?.[0] ?? "";
  return [...versions.matchAll(/<code>([^<]+)<\/code>/g)].map(
    (match) => match[1],
  );
}

function parseCompactVersions(text) {
  const match = text.match(/ changed from (\S+) to (\S+)\. /);
  assert.ok(match, `Expected compact version clause in: ${text}`);
  return { previous: match[1], current: match[2] };
}

test("skill compact messages and picker details agree across abbreviation boundaries", () => {
  const cases = [
    {
      label: "before-40",
      length: 40,
      diffIndex: ABBREV_LENGTH - 2,
      expectAbbreviated: true,
      setting: "one-time-plus-updates",
    },
    {
      label: "at-40",
      length: 40,
      diffIndex: ABBREV_LENGTH - 1,
      expectAbbreviated: true,
      setting: "never-ask",
    },
    {
      label: "after-40",
      length: 40,
      diffIndex: ABBREV_LENGTH,
      expectAbbreviated: false,
      setting: "one-time-plus-updates",
    },
    {
      label: "before-64",
      length: 64,
      diffIndex: ABBREV_LENGTH - 2,
      expectAbbreviated: true,
      setting: "one-time-plus-updates",
    },
    {
      label: "at-64",
      length: 64,
      diffIndex: ABBREV_LENGTH - 1,
      expectAbbreviated: true,
      setting: "never-ask",
    },
    {
      label: "after-64",
      length: 64,
      diffIndex: ABBREV_LENGTH,
      expectAbbreviated: false,
      setting: "one-time-plus-updates",
    },
  ];

  const entries = cases.map((item) => {
    const { previous, current } = pairWithDiffAt(item.length, item.diffIndex);
    const name = `skill-${item.label}`;
    const decision = makeDecision({
      setting: item.setting,
      scope: item.setting === "never-ask" ? "belt" : "skill",
      scopeId: item.setting === "never-ask" ? "belt:parity" : `skill:${name}`,
      itemId: `skill:${name}`,
      previousVersion: previous,
      currentVersion: current,
    });
    assert.equal(decision.outcome, "soft-warning");

    const notice = createUpdateNotice(decision, {
      kind: "skill",
      name,
      repository: "example-org/sample-skills",
      previousCommit: previous,
      currentCommit: current,
    });
    assert.ok(notice);
    return { item, name, previous, current, notice };
  });

  const html = renderNodes([
    updateNoticesSection(entries.map((entry) => entry.notice)),
  ]);
  const rows = extractRows(html);
  assert.equal(rows.length, entries.length);

  for (let i = 0; i < entries.length; i += 1) {
    const { item, name, previous, current, notice } = entries[i];
    const row = rows[i];

    assert.match(row, new RegExp(`<h3>skill: ${name}</h3>`));
    assert.ok(notice.text.startsWith(`${name} changed from `));

    const compact = parseCompactVersions(notice.text);
    assert.notEqual(
      compact.previous,
      compact.current,
      `Compact versions must stay distinguishable for ${item.label}`,
    );

    const detailVersions = extractCodes(row);
    assert.deepEqual(detailVersions, [previous, current]);
    assert.equal(notice.previousVersion, previous);
    assert.equal(notice.currentVersion, current);

    if (item.expectAbbreviated) {
      assert.equal(compact.previous, previous.slice(0, ABBREV_LENGTH));
      assert.equal(compact.current, current.slice(0, ABBREV_LENGTH));
      assert.ok(previous.startsWith(compact.previous));
      assert.ok(current.startsWith(compact.current));
    } else {
      assert.equal(compact.previous, previous);
      assert.equal(compact.current, current);
    }

    const expectedUrl = `https://github.com/example-org/sample-skills/compare/${previous}...${current}`;
    assert.equal(notice.changesUrl, expectedUrl);
    assert.ok(notice.text.includes(`Changes: ${expectedUrl}`));
    assert.ok(
      row.includes(
        `<a href="${expectedUrl}" aria-label="Compare versions for skill ${name} in example-org/sample-skills from ${previous} to ${current}" rel="noopener noreferrer" target="_blank">Compare versions</a>`,
      ),
      `Expected comparison link in detail row for ${item.label}`,
    );
    assert.deepEqual(notice.changedFields, []);
    assert.doesNotMatch(row, /Changed fields:/);
    assert.doesNotMatch(notice.text, /Changed fields:/);
  }
});

test("tool compact messages and picker details agree across abbreviation boundaries without links", () => {
  const cases = [
    {
      label: "before",
      server: "alpha",
      diffIndex: ABBREV_LENGTH - 2,
      expectAbbreviated: true,
      changedFields: ["description", "inputSchema"],
      setting: "one-time-plus-updates",
    },
    {
      label: "at",
      server: "beta",
      diffIndex: ABBREV_LENGTH - 1,
      expectAbbreviated: true,
      changedFields: ["outputSchema"],
      setting: "never-ask",
    },
    {
      label: "after",
      server: "gamma",
      diffIndex: ABBREV_LENGTH,
      expectAbbreviated: false,
      changedFields: ["annotations", "inputSchema"],
      setting: "one-time-plus-updates",
    },
    {
      label: "after-empty-fields",
      server: "delta",
      diffIndex: ABBREV_LENGTH,
      expectAbbreviated: false,
      changedFields: [],
      setting: "one-time-plus-updates",
    },
  ];

  const entries = cases.map((item) => {
    const hexPair = pairWithDiffAt(64, item.diffIndex, "3", "4");
    const previous = `sha256:${hexPair.previous}`;
    const current = `sha256:${hexPair.current}`;
    const decision = makeDecision({
      setting: item.setting,
      scope: "belt",
      scopeId: "belt:tools",
      itemId: `tool:${item.server}:search`,
      previousVersion: previous,
      currentVersion: current,
    });
    assert.equal(decision.outcome, "soft-warning");

    const notice = createUpdateNotice(decision, {
      kind: "tool",
      name: "search",
      server: item.server,
      previousFingerprint: previous,
      currentFingerprint: current,
      changedFields: item.changedFields,
    });
    assert.ok(notice);
    return { item, hexPair, previous, current, notice };
  });

  const html = renderNodes([
    updateNoticesSection(entries.map((entry) => entry.notice)),
  ]);
  const rows = extractRows(html);
  assert.equal(rows.length, entries.length);

  for (let i = 0; i < entries.length; i += 1) {
    const { item, hexPair, previous, current, notice } = entries[i];
    const row = rows[i];

    assert.match(
      row,
      new RegExp(`<h3>tool: search on server ${item.server}</h3>`),
    );
    assert.ok(
      notice.text.startsWith(`search on server ${item.server} changed from `),
    );

    const compact = parseCompactVersions(notice.text);
    assert.notEqual(
      compact.previous,
      compact.current,
      `Compact versions must stay distinguishable for ${item.label}`,
    );

    const detailVersions = extractCodes(row);
    assert.deepEqual(detailVersions, [previous, current]);
    assert.equal(notice.previousVersion, previous);
    assert.equal(notice.currentVersion, current);

    if (item.expectAbbreviated) {
      assert.equal(
        compact.previous,
        `sha256:${hexPair.previous.slice(0, ABBREV_LENGTH)}`,
      );
      assert.equal(
        compact.current,
        `sha256:${hexPair.current.slice(0, ABBREV_LENGTH)}`,
      );
      assert.ok(previous.startsWith(compact.previous));
      assert.ok(current.startsWith(compact.current));
    } else {
      assert.equal(compact.previous, previous);
      assert.equal(compact.current, current);
    }

    assert.equal(notice.changesUrl, null);
    assert.doesNotMatch(notice.text, /https?:\/\//);
    assert.doesNotMatch(row, /<a\b/);
    assert.doesNotMatch(row, /https?:\/\//);

    if (item.changedFields.length > 0) {
      const joined = item.changedFields.join(", ");
      assert.deepEqual(notice.changedFields, item.changedFields);
      assert.ok(notice.text.includes(`Changed fields: ${joined}.`));
      for (const field of item.changedFields) {
        assert.ok(row.includes(`<li><code>${field}</code></li>`));
      }
    } else {
      assert.deepEqual(notice.changedFields, []);
      assert.ok(notice.text.includes("No comparison is available."));
      assert.match(row, /Changed fields: Field evidence unavailable\./);
    }
  }
});

test("mixed skill and tool notices render together in order without cross-row leakage", () => {
  const skillPair = pairWithDiffAt(40, ABBREV_LENGTH);
  const toolHexPair = pairWithDiffAt(64, ABBREV_LENGTH - 1);

  const skillDecision = makeDecision({
    setting: "one-time-plus-updates",
    scope: "skill",
    scopeId: "skill:writer",
    itemId: "skill:writer",
    previousVersion: skillPair.previous,
    currentVersion: skillPair.current,
  });
  const toolDecision = makeDecision({
    setting: "never-ask",
    scope: "belt",
    scopeId: "belt:mixed",
    itemId: "tool:lookup",
    previousVersion: `sha256:${toolHexPair.previous}`,
    currentVersion: `sha256:${toolHexPair.current}`,
  });

  const skillNotice = createUpdateNotice(skillDecision, {
    kind: "skill",
    name: "writer",
    repository: "example-org/writer-skill",
    previousCommit: skillPair.previous,
    currentCommit: skillPair.current,
  });
  const toolNotice = createUpdateNotice(toolDecision, {
    kind: "tool",
    name: "lookup",
    server: "local-mcp",
    previousFingerprint: `sha256:${toolHexPair.previous}`,
    currentFingerprint: `sha256:${toolHexPair.current}`,
    changedFields: ["description"],
  });

  const html = renderNodes([updateNoticesSection([skillNotice, toolNotice])]);
  const rows = extractRows(html);
  assert.equal(rows.length, 2);

  assert.match(rows[0], /<h3>skill: writer<\/h3>/);
  assert.ok(
    rows[0].includes(
      `<a href="${skillNotice.changesUrl}" aria-label="Compare versions for skill writer in example-org/writer-skill from ${skillNotice.previousVersion} to ${skillNotice.currentVersion}" rel="noopener noreferrer" target="_blank">Compare versions</a>`,
    ),
  );
  assert.doesNotMatch(rows[0], /local-mcp|Changed fields:/);

  assert.match(rows[1], /<h3>tool: lookup on server local-mcp<\/h3>/);
  assert.ok(rows[1].includes("<li><code>description</code></li>"));
  assert.doesNotMatch(rows[1], /<a\b|github\.com/);
});

test("non-warning decisions produce no notice or picker section", () => {
  const { previous, current } = pairWithDiffAt(40, ABBREV_LENGTH - 1);
  const skillItem = {
    kind: "skill",
    name: "writer",
    repository: "example-org/writer-skill",
    previousCommit: previous,
    currentCommit: current,
  };

  const controls = [
    {
      label: "one-time requires approval",
      decision: makeDecision({
        setting: "one-time",
        scopeId: "skill:writer",
        itemId: "skill:writer",
        previousVersion: previous,
        currentVersion: current,
      }),
      expectedOutcome: "approval-required",
    },
    {
      label: "unchanged version is allowed",
      decision: makeDecision({
        setting: "one-time-plus-updates",
        scopeId: "skill:writer",
        itemId: "skill:writer",
        previousVersion: previous,
        currentVersion: previous,
      }),
      expectedOutcome: "allowed",
    },
    {
      label: "new item requires approval",
      decision: makeDecision({
        setting: "one-time-plus-updates",
        scopeId: "skill:writer",
        itemId: "skill:writer",
        previousVersion: previous,
        currentVersion: current,
        isNewItem: true,
      }),
      expectedOutcome: "approval-required",
    },
    {
      label: "failed scan pauses",
      decision: makeDecision({
        setting: "one-time-plus-updates",
        scopeId: "skill:writer",
        itemId: "skill:writer",
        previousVersion: previous,
        currentVersion: current,
        scan: "failed",
      }),
      expectedOutcome: "paused",
    },
  ];

  const generated = controls.map(({ label, decision, expectedOutcome }) => {
    assert.equal(decision.outcome, expectedOutcome, label);
    const notice = createUpdateNotice(decision, skillItem);
    assert.equal(notice, null, label);
    return notice;
  });

  assert.equal(
    updateNoticesSection(generated.filter((notice) => notice !== null)),
    null,
  );
});
