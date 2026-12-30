import test from "node:test";
import assert from "node:assert/strict";
import {
  beltApprovalView,
  readBeltApproval,
} from "../packages/picker/src/belt-approval.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const makeItem = (
  id,
  kind,
  name,
  version,
  provider,
  trust,
  flags,
  decision,
) => ({
  id,
  kind,
  name,
  version,
  provider,
  trust,
  flags,
  decision,
});

const oldCommit = "a".repeat(40);
const newCommit = "b".repeat(40);

test("renders full version, trust, flag, and provider evidence for every item in a mixed review", () => {
  const askAcme = makeItem(
    "ask-acme",
    "skill",
    "Shared helper",
    "commit-ask-acme",
    "Acme",
    "Verified publisher",
    ["network"],
    {
      outcome: "approval-required",
      reason: "New item requires approval.",
      requiresHumanApproval: true,
    },
  );
  const askBeta = makeItem(
    "ask-beta",
    "tool",
    "Shared helper",
    "sha256:ask-beta",
    "Beta",
    "Community",
    [],
    {
      outcome: "approval-required",
      reason: "New tool requires approval.",
      requiresHumanApproval: true,
    },
  );
  const coveredAllowed = makeItem(
    "covered-allowed",
    "skill",
    "Shared helper",
    "commit-covered-111",
    "Gamma",
    "Local override",
    ["pinned"],
    {
      outcome: "allowed",
      reason: "Previously approved version.",
      requiresHumanApproval: false,
    },
  );
  const coveredChanged = makeItem(
    "covered-changed",
    "skill",
    "Changed helper",
    newCommit,
    null,
    "Org curated",
    ["auto-update"],
    {
      outcome: "soft-warning",
      reason: "Approved item updated.",
      requiresHumanApproval: false,
    },
  );
  const blockedPaused = makeItem(
    "blocked-paused",
    "tool",
    "Shared helper",
    "sha256:blocked-999",
    "Delta",
    "Unverified source",
    ["scan-alert", "exec"],
    {
      outcome: "paused",
      reason: "Security scan failed.",
      requiresHumanApproval: true,
    },
  );

  const request = {
    requestId: "req-mixed-1",
    belt: "Mixed belt",
    items: [askBeta, coveredAllowed, blockedPaused, coveredChanged, askAcme],
  };
  const changes = new Map([
    [
      "covered-changed",
      {
        kind: "skill",
        name: "Changed helper",
        repository: "github.com/example/changed-helper",
        previousCommit: oldCommit,
        currentCommit: newCommit,
      },
    ],
  ]);

  const html = renderNodes(beltApprovalView(request, [], changes).body);

  // Headings
  assert.match(html, /<h2>Covered items: 2<\/h2>/);
  assert.match(html, /<h2>Blocked items: 1<\/h2>/);
  assert.match(html, /<h2>Items needing approval: 2<\/h2>/);

  // Exactly one approve-belt form and one refuse-belt form
  assert.equal(
    (html.match(/name="action" value="approve-belt"/g) ?? []).length,
    1,
  );
  assert.equal(
    (html.match(/name="action" value="refuse-belt"/g) ?? []).length,
    1,
  );

  // Every item's version, trust label, and flags are visible
  for (const row of request.items) {
    assert.ok(html.includes(row.version), `missing version for ${row.id}`);
    assert.ok(html.includes(row.trust), `missing trust for ${row.id}`);
    if (row.flags.length === 0) {
      assert.ok(html.includes("No flags"), `missing No flags for ${row.id}`);
    } else {
      assert.ok(
        html.includes(row.flags.join(", ")),
        `missing flags for ${row.id}`,
      );
    }
  }

  // Provider context retained on read-only rows
  assert.match(
    html,
    /<section><p>Provider: Gamma<\/p><p>skill: <strong>Shared helper<\/strong><\/p><p>Version: commit-covered-111<\/p><p>Trust: Local override<\/p><p>Flags: pinned<\/p><\/section>/,
  );
  assert.match(
    html,
    new RegExp(
      `<section><p>Provider: Provider not known</p><p>skill: <strong>Changed helper</strong></p><p>Version: ${newCommit}</p><p>Trust: Org curated</p><p>Flags: auto-update</p><p>Changed helper: Approved item updated\\. <span>Changed helper changed from a{12} to b{12}\\. Changes: <a href="https://github\\.com/example/changed-helper/compare/${oldCommit}\\.\\.\\.${newCommit}"`,
    ),
  );
  assert.match(
    html,
    /<section><p>Provider: Delta<\/p><p>tool: <strong>Shared helper<\/strong><\/p><p>Version: sha256:blocked-999<\/p><p>Trust: Unverified source<\/p><p>Flags: scan-alert, exec<\/p><p>tool: Shared helper — Security scan failed\.<\/p><\/section>/,
  );

  // Hidden item inputs match only the approval-required set
  const hiddenValues = [
    ...html.matchAll(/<input type="hidden" name="item" value="([^"]*)"/g),
  ].map((match) =>
    JSON.parse(
      match[1]
        .replaceAll("&quot;", '"')
        .replaceAll("&amp;", "&")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&#39;", "'"),
    ),
  );
  assert.deepEqual(hiddenValues, [
    ["ask-acme", "commit-ask-acme"],
    ["ask-beta", "sha256:ask-beta"],
  ]);

  // Actionable form does not include covered or blocked rows
  const approveFormMatch = html.match(
    /<form[^>]*><input type="hidden" name="action" value="approve-belt">[\s\S]*?<\/form>/,
  );
  assert.ok(approveFormMatch);
  const approveForm = approveFormMatch[0];
  assert.doesNotMatch(approveForm, /commit-covered-111/);
  assert.doesNotMatch(approveForm, /sha256:blocked-999/);
  assert.doesNotMatch(approveForm, new RegExp(newCommit));

  // Read-only sections contain no inputs or forms
  const beforeForm = html.slice(0, approveFormMatch.index);
  assert.doesNotMatch(beforeForm, /<input\b|<form\b|<button\b/);

  // Approval rules unchanged: only the ask set is accepted
  assert.deepEqual(
    readBeltApproval(
      {
        request: ["req-mixed-1"],
        item: [
          JSON.stringify(["ask-acme", "commit-ask-acme"]),
          JSON.stringify(["ask-beta", "sha256:ask-beta"]),
        ],
      },
      request,
    ),
    {
      ok: true,
      approved: [
        { id: "ask-acme", version: "commit-ask-acme" },
        { id: "ask-beta", version: "sha256:ask-beta" },
      ],
    },
  );
  assert.deepEqual(
    readBeltApproval(
      {
        request: ["req-mixed-1"],
        item: [
          JSON.stringify(["ask-acme", "commit-ask-acme"]),
          JSON.stringify(["ask-beta", "sha256:ask-beta"]),
          JSON.stringify(["covered-allowed", "commit-covered-111"]),
        ],
      },
      request,
    ),
    {
      ok: false,
      message: "The list changed and must be read again.",
    },
  );
});

test("escapes hostile literal text in covered and blocked item details", () => {
  const request = {
    requestId: "req-escape",
    belt: "Escape belt",
    items: [
      makeItem(
        "covered-hostile",
        "skill",
        "<script>alert(1)</script>",
        "v1<svg onload=alert(2)>",
        "<b>Provider & Co</b>",
        'Trust "quoted"',
        ["<img src=x>"],
        {
          outcome: "allowed",
          reason: "Allowed",
          requiresHumanApproval: false,
        },
      ),
      makeItem(
        "blocked-hostile",
        "tool",
        "<i>tool</i>",
        "v2'quote'",
        "Prov<br>",
        "<a href=x>trust</a>",
        ["flag & <b>bold</b>"],
        {
          outcome: "paused",
          reason: "<script>bad()</script>",
          requiresHumanApproval: true,
        },
      ),
    ],
  };

  const html = renderNodes(beltApprovalView(request, []).body);
  assert.doesNotMatch(
    html,
    /<script>|<svg\b|<img\b|<b>Provider|<i>tool|<a href=x|<b>bold/,
  );
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes("v1&lt;svg onload=alert(2)&gt;"));
  assert.ok(html.includes("&lt;b&gt;Provider &amp; Co&lt;/b&gt;"));
  assert.ok(html.includes("Trust &quot;quoted&quot;"));
  assert.ok(html.includes("&lt;img src=x&gt;"));
  assert.ok(html.includes("&lt;script&gt;bad()&lt;/script&gt;"));
  assert.ok(html.includes("v2&#39;quote&#39;"));
  assert.ok(html.includes("flag &amp; &lt;b&gt;bold&lt;/b&gt;"));
  assert.doesNotMatch(html, /approve-belt/);
});
