import test from "node:test";
import assert from "node:assert/strict";
import {
  beltReviewFlagChangesView,
  compareBeltReviewFlags,
} from "../packages/picker/src/belt-review-flag-changes.ts";
import {
  beltReviewProviderReassignmentView,
  compareBeltReviewProviders,
} from "../packages/picker/src/belt-review-provider-reassignment.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function item(id, name, provider, overrides = {}) {
  return {
    id,
    kind: "skill",
    name,
    version: "v1.0.0",
    provider,
    trust: "Community",
    flags: [],
    decision: {
      outcome: "approval-required",
      reason: "approval required",
      requiresHumanApproval: true,
    },
    ...overrides,
  };
}

function request(items) {
  return { requestId: "regroup-review", belt: "Regroup belt", items };
}

function occurrences(text, value) {
  return text.split(value).length - 1;
}

function approvalQuestionRows(html) {
  const questionSet = html.slice(html.indexOf("<h2>Items needing approval:"));
  const rows = [];
  let provider = null;
  for (const match of questionSet.matchAll(
    /<h3>([^<]+)<\/h3>|<section>([\s\S]*?)<\/section>/g,
  )) {
    if (match[1] !== undefined) {
      provider = match[1];
    } else {
      assert.ok(provider, "approval question has a provider heading");
      rows.push({ provider, html: match[2] });
    }
  }
  return rows;
}

function summaryItemRows(html) {
  return [...html.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
}

function summaryItemRow(html, id) {
  const rows = summaryItemRows(html).filter((row) => row.includes(`(${id})`));
  assert.equal(rows.length, 1, `one summary row for ${id}`);
  return rows[0];
}

test("successive regrouped reviews keep flags on stable items and questions unique", () => {
  const first = request([
    item("covered-id", "covered-skill", "Alpha", {
      version: "v3.2.1",
      trust: "Verified",
      flags: ["Previously checked"],
      decision: {
        outcome: "allowed",
        reason: "already covered",
        requiresHumanApproval: false,
      },
    }),
    item("moving-id", "shared-skill", null, {
      trust: "Unverified",
      flags: ["Initial warning"],
      origin: {
        kind: "skill",
        repo: "github.com/example/unknown",
        path: "skills/shared-skill",
      },
    }),
    item("staying-id", "shared-skill", "Beta", {
      trust: "Community",
      flags: ["Existing notice"],
      origin: {
        kind: "skill",
        repo: "github.com/example/beta",
        path: "skills/shared-skill",
      },
    }),
    item("version-id", "versioned-skill", "Gamma", {
      version: "v2.4.0",
      trust: "Verified",
      flags: ["Pinned review"],
    }),
    item("tool-id", "server-search", null, {
      kind: "tool",
      trust: "Community",
      flags: ["Server notice"],
      origin: { kind: "tool", server: "search-server" },
    }),
  ]);

  // Input order changes, the unknown item moves to Alpha, the other same-name
  // item gains its own flag, and a separate item's exact version changes.
  const second = request([
    item("version-id", "versioned-skill", "Gamma", {
      version: "v2.4.1",
      trust: "Verified",
      flags: ["Pinned review"],
    }),
    item("staying-id", "shared-skill", "Beta", {
      trust: "Community",
      flags: ["Existing notice", "Beta-only warning"],
      origin: {
        kind: "skill",
        repo: "github.com/example/beta",
        path: "skills/shared-skill",
      },
    }),
    item("covered-id", "covered-skill", "Alpha", {
      version: "v3.2.1",
      trust: "Verified",
      flags: ["Previously checked"],
      decision: {
        outcome: "allowed",
        reason: "already covered",
        requiresHumanApproval: false,
      },
    }),
    item("moving-id", "shared-skill", "Alpha", {
      trust: "Unverified",
      flags: ["Initial warning"],
      origin: {
        kind: "skill",
        repo: "github.com/example/alpha",
        path: "skills/shared-skill",
      },
    }),
    item("tool-id", "server-search", "Alpha", {
      kind: "tool",
      trust: "Community",
      flags: ["Server notice", "Tool warning"],
      origin: { kind: "tool", server: "search-server" },
    }),
  ]);

  const reassignment = compareBeltReviewProviders(first, second);
  assert.equal(reassignment.status, "compared");
  assert.equal(reassignment.readOnly, true);
  assert.equal(reassignment.providerOrderChanged, true);
  assert.deepEqual(
    reassignment.unknownToKnown.map(({ id }) => id),
    ["tool-id", "moving-id"],
  );
  assert.deepEqual(
    reassignment.unknownToKnown.find(({ id }) => id === "tool-id")?.origin,
    { kind: "tool", server: "search-server" },
  );
  assert.equal(reassignment.currentCounts.ask, 4);
  assert.equal(reassignment.currentCounts.covered, 1);

  const reassignmentHtml = renderNodes(
    beltReviewProviderReassignmentView(first, second).body,
  );
  const movingProviderRow = summaryItemRow(reassignmentHtml, "moving-id");
  assert.match(movingProviderRow, /Provider: Provider not known → Alpha/);
  assert.match(movingProviderRow, /Version: v1\.0\.0/);
  assert.match(movingProviderRow, /Trust: Unverified/);
  assert.match(movingProviderRow, /Flags: Initial warning/);
  assert.equal(occurrences(reassignmentHtml, "(moving-id)"), 1);
  const toolProviderRow = summaryItemRow(reassignmentHtml, "tool-id");
  assert.match(toolProviderRow, /Provider: Provider not known → Alpha/);
  assert.match(toolProviderRow, /Version: v1\.0\.0/);
  assert.match(toolProviderRow, /Trust: Community/);
  assert.match(toolProviderRow, /Flags: Server notice, Tool warning/);
  assert.equal(occurrences(reassignmentHtml, "(tool-id)"), 1);
  assert.equal(
    summaryItemRows(reassignmentHtml).filter((row) =>
      row.includes("(staying-id)"),
    ).length,
    0,
  );

  const flags = compareBeltReviewFlags(first, second);
  assert.equal(flags.status, "compared");
  assert.equal(flags.readOnly, true);
  assert.deepEqual(
    flags.flagChanged.map(({ id }) => id),
    ["tool-id", "staying-id"],
  );
  assert.deepEqual(
    flags.flagChanged.find(({ id }) => id === "tool-id")?.origin,
    { kind: "tool", server: "search-server" },
  );
  assert.deepEqual(
    flags.versionChanged.map(({ id }) => id),
    ["version-id"],
  );
  const flagsHtml = renderNodes(beltReviewFlagChangesView(first, second).body);
  const stayingFlagRow = summaryItemRow(flagsHtml, "staying-id");
  assert.match(stayingFlagRow, /Added flags: Beta-only warning/);
  assert.match(stayingFlagRow, /Trust unchanged: Community/);
  assert.match(stayingFlagRow, /Version unchanged: v1\.0\.0/);
  const versionFlagRow = summaryItemRow(flagsHtml, "version-id");
  assert.match(versionFlagRow, /Trust unchanged: Verified/);
  assert.match(versionFlagRow, /Version changed: v2\.4\.0 → v2\.4\.1/);
  const toolFlagRow = summaryItemRow(flagsHtml, "tool-id");
  assert.match(toolFlagRow, /Added flags: Tool warning/);
  assert.match(toolFlagRow, /Trust unchanged: Community/);
  assert.match(toolFlagRow, /Version unchanged: v1\.0\.0/);
  assert.equal(
    summaryItemRows(flagsHtml).filter((row) => row.includes("(moving-id)"))
      .length,
    0,
  );

  for (const comparisonHtml of [reassignmentHtml, flagsHtml]) {
    const questionSet = comparisonHtml.slice(
      comparisonHtml.indexOf("Items needing approval:"),
    );
    const rows = approvalQuestionRows(comparisonHtml);
    assert.match(questionSet, /Items needing approval: 4/);
    assert.equal(rows.length, 4);
    assert.doesNotMatch(questionSet, /covered-skill|Previously checked/);
    assert.deepEqual(
      rows.map(({ provider, html }) => ({
        provider,
        name: html.match(/<strong>([^<]+)<\/strong>/)?.[1],
        trust: html.match(/Trust: ([^<]+)/)?.[1],
        flags: html.match(/Flags: ([^<]+)/)?.[1],
      })),
      [
        {
          provider: "Alpha",
          name: "server-search",
          trust: "Community",
          flags: "Server notice, Tool warning",
        },
        {
          provider: "Alpha",
          name: "shared-skill",
          trust: "Unverified",
          flags: "Initial warning",
        },
        {
          provider: "Beta",
          name: "shared-skill",
          trust: "Community",
          flags: "Existing notice, Beta-only warning",
        },
        {
          provider: "Gamma",
          name: "versioned-skill",
          trust: "Verified",
          flags: "Pinned review",
        },
      ],
    );
  }
});
