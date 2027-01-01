import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { RECIPIENT_CHOICE_ACTION } from "../packages/picker/src/recipient-choice-screen.ts";
import {
  buildRecipientImportRowStatus,
  readRecipientImportRowStatusAction,
  recheckRecipientImportRowStatusAction,
  recipientImportRowStatusView,
  renderRecipientImportRowStatusView,
} from "../packages/picker/src/recipient-import-row-status.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";

function skill(name, repo, path, commit = COMMIT_A) {
  return { kind: "skill", name, repo, path, commit };
}

function toolServer(server, toolNames, address) {
  return {
    kind: "tool",
    server,
    ...(address !== undefined
      ? address.startsWith("https://")
        ? { url: address }
        : { package: address }
      : {}),
    tools: toolNames.map((name, idx) => ({
      name,
      fingerprint: idx === 0 ? FP_1 : idx === 1 ? FP_2 : FP_3,
    })),
  };
}

function makePreview(items, overrides = {}) {
  const rows = [];
  for (const item of items) {
    if (item.kind === "skill") {
      rows.push({
        kind: "skill",
        name: item.name,
        provider: item.repo.split("/")[1] ?? "",
        repo: item.repo,
        path: item.path,
        commit: item.commit,
      });
    } else {
      const address = item.package ?? item.url ?? null;
      for (const tool of item.tools) {
        rows.push({
          kind: "tool",
          server: item.server,
          tool: tool.name,
          fingerprint: tool.fingerprint,
          address,
        });
      }
    }
  }
  return {
    status: "preview",
    belt: {
      format_version: 1,
      name: overrides.name ?? "sample-belt",
      version: overrides.version ?? "1.2.3",
      description: overrides.description ?? "Fixture belt for testing.",
      license: "CC-BY-4.0",
      tasks: ["test task"],
      category: "testing-and-quality",
      items,
    },
    text: overrides.text ?? "fixture-yaml",
    description: overrides.description ?? "Fixture belt for testing.",
    rows,
  };
}

function facts({ repo = {}, servers = {} } = {}) {
  return {
    repoAccess: (name) => (name in repo ? repo[name] : "readable"),
    serverPresent: (name) => (name in servers ? servers[name] : true),
  };
}

function choiceValues(reviewId, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [reviewId],
    choice: [choice],
  };
}

test("interleaved skills and multi-tool servers preserve import order and explain shared missing server", () => {
  const items = [
    skill("alpha-skill", "github.com/org-a/skills", "skills/alpha", COMMIT_A),
    toolServer("local-missing", ["read_item", "write_item", "delete_item"]),
    skill("beta-skill", "github.com/org-b/skills", "skills/beta", COMMIT_B),
    toolServer(
      "remote-ok",
      ["query_db", "list_tables"],
      "npm:@example/db@1.0.0",
    ),
    skill("gamma-skill", "github.com/org-c/skills", "skills/gamma", COMMIT_A),
  ];
  const preview = makePreview(items);
  const recipientFacts = facts({
    repo: {
      "github.com/org-a/skills": "readable",
      "github.com/org-b/skills": "no-access",
      "github.com/org-c/skills": "readable",
    },
    servers: {
      "local-missing": false,
    },
  });

  const review = buildRecipientImportRowStatus(preview, recipientFacts);

  assert.deepEqual(
    review.rows.map((row) => [
      row.rowPosition,
      row.kind,
      row.kind === "skill" ? row.name : `${row.server}:${row.tool}`,
      row.status,
    ]),
    [
      [1, "skill", "alpha-skill", "available"],
      [2, "tool", "local-missing:read_item", "unavailable"],
      [3, "tool", "local-missing:write_item", "unavailable"],
      [4, "tool", "local-missing:delete_item", "unavailable"],
      [5, "skill", "beta-skill", "unavailable"],
      [6, "tool", "remote-ok:query_db", "available"],
      [7, "tool", "remote-ok:list_tables", "available"],
      [8, "skill", "gamma-skill", "available"],
    ],
  );

  // Shared server explanation on every unavailable tool row of local-missing.
  for (const row of review.rows.slice(1, 4)) {
    assert.equal(row.kind, "tool");
    assert.equal(row.serverToolCount, 3);
    assert.equal(row.reason, "server-without-address");
    assert.match(
      row.sharedServerExplanation ?? "",
      /Shares missing server "local-missing" \(3 tools from one belt entry: read_item, write_item, delete_item\)\./,
    );
  }

  // Counts distinguish omitted belt entries (2) from affected tools (3).
  assert.deepEqual(review.counts, {
    totalRows: 8,
    availableRows: 4,
    unavailableRows: 4,
    totalBeltEntries: 5,
    remainingBeltEntries: 3,
    omittedBeltEntries: 2,
    omittedSkills: 1,
    omittedServers: 1,
    affectedTools: 3,
    remainingTools: 2,
  });

  const html = renderPage(recipientImportRowStatusView(review));
  assert.match(html, /<dt>Omitted belt entries<\/dt><dd>2<\/dd>/);
  assert.match(html, /<dt>Affected tools<\/dt><dd>3<\/dd>/);
  assert.match(
    html,
    /Omitted 2 belt entries \(1 skill, 1 server\) affecting 3 tools; 3 belt entries \(4 displayed rows\) remain available\./,
  );

  // Row order in HTML table matches import order.
  const order = [
    "alpha-skill",
    "read_item",
    "write_item",
    "delete_item",
    "beta-skill",
    "query_db",
    "list_tables",
    "gamma-skill",
  ].map((token) => html.indexOf(`<td>${token}</td>`));
  for (let i = 0; i < order.length; i += 1) {
    assert.ok(order[i] >= 0, `missing row token at index ${i}`);
    if (i > 0) {
      assert.ok(order[i] > order[i - 1], `row ${i} is out of order`);
    }
  }
});

test("identical tool names on different servers stay distinct", () => {
  const items = [
    toolServer("server-a", ["run", "inspect"], "npm:@example/a@1.0.0"),
    toolServer("server-b", ["run", "inspect"]),
    toolServer("server-c", ["run"]),
  ];
  const preview = makePreview(items);
  const recipientFacts = facts({
    servers: {
      "server-b": false,
      "server-c": true,
    },
  });

  const review = buildRecipientImportRowStatus(preview, recipientFacts);
  assert.deepEqual(
    review.rows.map((row) => [row.server, row.tool, row.status, row.reason]),
    [
      ["server-a", "run", "available", null],
      ["server-a", "inspect", "available", null],
      ["server-b", "run", "unavailable", "server-without-address"],
      ["server-b", "inspect", "unavailable", "server-without-address"],
      ["server-c", "run", "available", null],
    ],
  );
  assert.equal(review.rows[0].sharedServerExplanation, null);
  assert.match(
    review.rows[2].sharedServerExplanation ?? "",
    /Shares missing server "server-b" \(2 tools/,
  );
  assert.match(
    review.rows[3].sharedServerExplanation ?? "",
    /Shares missing server "server-b" \(2 tools/,
  );
  assert.equal(review.counts.omittedBeltEntries, 1);
  assert.equal(review.counts.affectedTools, 2);
});

test("single-tool missing server does not claim multiple tools share it", () => {
  const preview = makePreview([toolServer("solo-missing", ["only_tool"])]);
  const review = buildRecipientImportRowStatus(
    preview,
    facts({ servers: { "solo-missing": false } }),
  );
  assert.equal(review.rows.length, 1);
  assert.equal(review.rows[0].status, "unavailable");
  assert.equal(review.rows[0].sharedServerExplanation, null);
  assert.equal(review.counts.omittedBeltEntries, 1);
  assert.equal(review.counts.affectedTools, 1);
});

test("keeps unknown and denied repository access distinct", () => {
  const preview = makePreview([
    skill("denied-skill", "github.com/org/private", "skills/denied"),
    skill("unknown-skill", "github.com/org/unreachable", "skills/unknown"),
    skill("open-skill", "github.com/org/open", "skills/open"),
  ]);
  const review = buildRecipientImportRowStatus(
    preview,
    facts({
      repo: {
        "github.com/org/private": "no-access",
        "github.com/org/unreachable": "unknown",
        "github.com/org/open": "readable",
      },
    }),
  );

  assert.equal(review.rows[0].reason, "repo-no-access");
  assert.equal(review.rows[0].reasonLabel, "Repository not accessible");
  assert.match(
    review.rows[0].message ?? "",
    /may be private, deleted or renamed/,
  );

  assert.equal(review.rows[1].reason, "repo-not-checked");
  assert.equal(
    review.rows[1].reasonLabel,
    "Repository access could not be checked",
  );
  assert.match(
    review.rows[1].message ?? "",
    /Repository access could not be checked: github\.com\/org\/unreachable\./,
  );

  assert.equal(review.rows[2].status, "available");
  assert.equal(review.rows[2].reason, null);

  const html = renderPage(recipientImportRowStatusView(review));
  assert.ok(html.includes("Repository not accessible"));
  assert.ok(html.includes("Repository access could not be checked"));
  assert.equal(review.counts.omittedBeltEntries, 2);
  assert.equal(review.counts.affectedTools, 0);
});

test("recheck that changes one repository refreshes the row-status view without loading", () => {
  const items = [
    skill("repo-one", "github.com/org/one", "skills/one"),
    skill("repo-two", "github.com/org/two", "skills/two"),
    toolServer("local-ok", ["ping"]),
  ];
  const preview = makePreview(items);
  const initialFacts = facts({
    repo: {
      "github.com/org/one": "readable",
      "github.com/org/two": "readable",
    },
    servers: { "local-ok": true },
  });
  const shown = buildRecipientImportRowStatus(preview, initialFacts);
  assert.deepEqual(shown.availability.choices, ["load-all", "cancel"]);

  const freshFacts = facts({
    repo: {
      "github.com/org/one": "readable",
      "github.com/org/two": "no-access",
    },
    servers: { "local-ok": true },
  });
  const result = recheckRecipientImportRowStatusAction(
    choiceValues(shown.choiceReview.reviewId, "load-all"),
    shown,
    preview,
    freshFacts,
  );

  assert.equal(result.status, "refreshed");
  assert.equal(result.reason, "availability-changed");
  assert.deepEqual(result.items, []);
  assert.equal(result.review.rows[0].status, "available");
  assert.equal(result.review.rows[1].status, "unavailable");
  assert.equal(result.review.rows[1].reason, "repo-no-access");
  assert.equal(result.review.rows[2].status, "available");
  assert.deepEqual(result.review.availability.choices, ["load-rest", "cancel"]);
  assert.equal(result.review.counts.omittedBeltEntries, 1);
  assert.equal(result.review.counts.affectedTools, 0);

  const html = renderPage(result.view);
  assert.ok(html.includes("Item availability changed"));
  assert.ok(html.includes("Repository not accessible"));
});

test("cancel returns nothing and does not run a fresh availability check", () => {
  const preview = makePreview([
    skill("open", "github.com/org/open", "skills/open"),
    toolServer("missing", ["a", "b"]),
  ]);
  const shown = buildRecipientImportRowStatus(
    preview,
    facts({ servers: { missing: false } }),
  );

  const cancelled = readRecipientImportRowStatusAction(
    choiceValues(shown.choiceReview.reviewId, "cancel"),
    shown,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);

  let rechecked = false;
  const recheckCancelled = recheckRecipientImportRowStatusAction(
    choiceValues(shown.choiceReview.reviewId, "cancel"),
    shown,
    preview,
    {
      repoAccess: () => {
        rechecked = true;
        return "readable";
      },
      serverPresent: () => {
        rechecked = true;
        return true;
      },
    },
  );
  assert.equal(recheckCancelled.status, "cancelled");
  assert.deepEqual(recheckCancelled.items, []);
  assert.equal(rechecked, false);
});

test("choosing load-rest returns only available items and preserves server grouping", () => {
  const s1 = skill("first", "github.com/org/open", "skills/first");
  const missingServer = toolServer("missing-server", ["m1", "m2"]);
  const groupedServer = toolServer(
    "remote-server",
    ["t1", "t2", "t3"],
    "https://example.com/mcp",
  );
  const s2 = skill("blocked", "github.com/org/closed", "skills/blocked");
  const preview = makePreview([s1, missingServer, groupedServer, s2]);
  const review = buildRecipientImportRowStatus(
    preview,
    facts({
      repo: {
        "github.com/org/open": "readable",
        "github.com/org/closed": "no-access",
      },
      servers: { "missing-server": false },
    }),
  );

  const chosen = readRecipientImportRowStatusAction(
    choiceValues(review.choiceReview.reviewId, "load-rest"),
    review,
  );
  assert.equal(chosen.status, "continue");
  assert.equal(chosen.choice, "load-rest");
  assert.equal(chosen.items.length, 2);
  assert.deepEqual(chosen.items[0], s1);
  assert.deepEqual(chosen.items[1], groupedServer);
  assert.equal(chosen.items[1].kind, "tool");
  assert.equal(chosen.items[1].tools.length, 3);
  assert.deepEqual(
    chosen.items[1].tools.map((t) => t.name),
    ["t1", "t2", "t3"],
  );
});

test("invalid and failed imports fall back to importReviewView", () => {
  const invalidView = renderRecipientImportRowStatusView(
    {
      status: "invalid",
      problems: [
        {
          line: 1,
          field: "name",
          message: "Missing belt name.",
          fix: "Add a name field.",
        },
      ],
    },
    facts(),
  );
  assert.equal(invalidView.title, "Import review");
  assert.match(renderPage(invalidView), /Belt is invalid/);

  const failedView = renderRecipientImportRowStatusView(
    {
      status: "failed",
      reason: "not-found",
      message: "Belt file was not found.",
    },
    facts(),
  );
  assert.equal(failedView.title, "Import review");
  assert.match(renderPage(failedView), /Import failed/);
});
