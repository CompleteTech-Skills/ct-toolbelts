import test from "node:test";
import assert from "node:assert/strict";
import {
  beltApprovalView,
  readBeltApproval,
  sortForApproval,
} from "../packages/picker/src/belt-approval.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const COMMIT_OLD = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_NEW = "fedcba9876543210fedcba9876543210fedcba98";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;

const decision = (outcome, reason = `${outcome} from synthetic facts`) => ({
  outcome,
  reason,
  requiresHumanApproval: outcome === "approval-required",
});

const skillItem = (id, provider, outcome, extra = {}) => ({
  id,
  kind: "skill",
  name: "helper",
  version: COMMIT_NEW,
  provider,
  trust: "Synthetic trust",
  flags: [],
  decision: decision(outcome),
  ...extra,
});

const toolItem = (id, provider, outcome, extra = {}) => ({
  id,
  kind: "tool",
  name: "lookup",
  version: FINGERPRINT,
  provider,
  trust: "Synthetic trust",
  flags: [],
  decision: decision(outcome),
  ...extra,
});

const hiddenItems = (html) =>
  [...html.matchAll(/<input type="hidden" name="item" value="([^"]+)">/g)].map(
    ([, encoded]) => JSON.parse(encoded.replaceAll("&quot;", '"')),
  );

const sectionHtmlFor = (html, heading) => {
  const start = html.indexOf(`<h2>${heading}</h2>`);
  assert.ok(start >= 0, `missing section heading: ${heading}`);
  const next = html.indexOf("<h2>", start + 1);
  return next === -1 ? html.slice(start) : html.slice(start, next);
};

test("shows origin details across covered, blocked, and ask sections for a shared skill name and version", () => {
  const covered = skillItem("skill-covered", "Shared Provider", "allowed", {
    origin: {
      kind: "skill",
      repo: "github.com/example-org/alpha-skills",
      path: "skills/covered",
    },
  });
  const blocked = skillItem("skill-blocked", "Shared Provider", "paused", {
    origin: {
      kind: "skill",
      repo: "github.com/example-org/beta-skills",
      path: "skills/blocked",
    },
  });
  const ask = skillItem("skill-ask", "Shared Provider", "approval-required", {
    origin: {
      kind: "skill",
      repo: "github.com/example-org/gamma-skills",
      path: "skills/ask",
    },
  });
  const uniqueCovered = skillItem(
    "skill-unique-covered",
    "Shared Provider",
    "allowed",
    {
      name: "unique-covered",
      origin: {
        kind: "skill",
        repo: "github.com/example-org/unique-repo",
        path: "skills/unique-covered",
      },
    },
  );
  const uniqueAsk = skillItem(
    "skill-unique-ask",
    "Shared Provider",
    "approval-required",
    {
      name: "unique-ask",
      origin: {
        kind: "skill",
        repo: "github.com/example-org/unique-repo",
        path: "skills/unique-ask",
      },
    },
  );

  const request = {
    requestId: "req-cross-skill",
    belt: "Cross-section skill belt",
    items: [covered, blocked, ask, uniqueCovered, uniqueAsk],
  };

  const view = beltApprovalView(request, []);
  const html = renderNodes(view.body);

  const coveredHtml = sectionHtmlFor(html, "Covered items: 2");
  const blockedHtml = sectionHtmlFor(html, "Blocked items: 1");
  const askHtml = sectionHtmlFor(html, "Items needing approval: 2");

  assert.match(
    coveredHtml,
    /<p>Repository: github\.com\/example-org\/alpha-skills<\/p>/,
  );
  assert.match(coveredHtml, /<p>Folder: skills\/covered<\/p>/);
  assert.doesNotMatch(
    coveredHtml,
    /unique-covered<\/p>|<p>Folder: skills\/unique-covered<\/p>/,
  );
  assert.doesNotMatch(
    coveredHtml,
    /<p>Repository: github\.com\/example-org\/unique-repo<\/p>/,
  );

  assert.match(
    blockedHtml,
    /<p>Repository: github\.com\/example-org\/beta-skills<\/p>/,
  );
  assert.match(blockedHtml, /<p>Folder: skills\/blocked<\/p>/);

  assert.equal((askHtml.match(/<h3>Shared Provider<\/h3>/g) ?? []).length, 1);
  assert.match(
    askHtml,
    /<p>Repository: github\.com\/example-org\/gamma-skills<\/p>/,
  );
  assert.match(askHtml, /<p>Folder: skills\/ask<\/p>/);
  assert.doesNotMatch(askHtml, /<p>Folder: skills\/unique-ask<\/p>/);

  // Covered and blocked stay read-only; only ask items are in the approve form.
  const expectedAsk = sortForApproval(request.items).ask;
  assert.deepEqual(
    hiddenItems(html),
    expectedAsk.map(({ id, version }) => [id, version]),
  );
  assert.deepEqual(
    readBeltApproval(
      {
        request: ["req-cross-skill"],
        item: expectedAsk.map(({ id, version }) =>
          JSON.stringify([id, version]),
        ),
      },
      request,
    ),
    {
      ok: true,
      approved: expectedAsk.map(({ id, version }) => ({ id, version })),
    },
  );
  assert.deepEqual(
    readBeltApproval(
      {
        request: ["req-cross-skill"],
        item: [...expectedAsk, covered].map(({ id, version }) =>
          JSON.stringify([id, version]),
        ),
      },
      request,
    ),
    {
      ok: false,
      message: "The list changed and must be read again.",
    },
  );
});

test("shows server details across covered, blocked, and ask sections for colliding tools", () => {
  const request = {
    requestId: "req-cross-tool",
    belt: "Cross-section tool belt",
    items: [
      toolItem("tool-covered", "Shared Tools", "allowed", {
        origin: { kind: "tool", server: "server-covered" },
      }),
      toolItem("tool-blocked", "Shared Tools", "unverified", {
        origin: { kind: "tool", server: "server-blocked" },
      }),
      toolItem("tool-ask", "Shared Tools", "approval-required", {
        origin: { kind: "tool", server: "server-ask" },
      }),
      toolItem("tool-unique", "Shared Tools", "allowed", {
        name: "unique-tool",
        origin: { kind: "tool", server: "server-unique" },
      }),
    ],
  };

  const html = renderNodes(beltApprovalView(request, []).body);
  assert.match(
    sectionHtmlFor(html, "Covered items: 2"),
    /<p>Server: server-covered<\/p>/,
  );
  assert.match(
    sectionHtmlFor(html, "Blocked items: 1"),
    /<p>Server: server-blocked<\/p>/,
  );
  assert.match(
    sectionHtmlFor(html, "Items needing approval: 1"),
    /<p>Server: server-ask<\/p>/,
  );
  assert.doesNotMatch(html, /server-unique/);
  assert.deepEqual(hiddenItems(html), [["tool-ask", FINGERPRINT]]);
});

test("keeps same name and version compact when provider names differ", () => {
  const request = {
    requestId: "req-diff-providers",
    belt: "Distinct providers belt",
    items: [
      skillItem("s-covered", "Provider A", "allowed", {
        origin: {
          kind: "skill",
          repo: "github.com/example-org/repo-a",
          path: "skills/a",
        },
      }),
      skillItem("s-blocked", "Provider B", "paused", {
        origin: {
          kind: "skill",
          repo: "github.com/example-org/repo-b",
          path: "skills/b",
        },
      }),
      skillItem("s-ask", "Provider C", "approval-required", {
        origin: {
          kind: "skill",
          repo: "github.com/example-org/repo-c",
          path: "skills/c",
        },
      }),
    ],
  };

  const html = renderNodes(beltApprovalView(request, []).body);
  assert.doesNotMatch(html, /Repository:/);
  assert.doesNotMatch(html, /Folder:/);
  assert.match(
    sectionHtmlFor(html, "Items needing approval: 1"),
    /<h3>Provider C<\/h3>/,
  );
});

test("omits unavailable origin details cleanly without affecting siblings that have origins", () => {
  const request = {
    requestId: "req-missing-origin",
    belt: "Partial origin belt",
    items: [
      skillItem("s-no-origin", "Shared Provider", "allowed"),
      skillItem("s-wrong-kind", "Shared Provider", "paused", {
        origin: { kind: "tool", server: "wrong-kind-server" },
      }),
      skillItem("s-with-origin", "Shared Provider", "approval-required", {
        origin: {
          kind: "skill",
          repo: "github.com/example-org/present-repo",
          path: "skills/present",
        },
      }),
    ],
  };

  const html = renderNodes(beltApprovalView(request, []).body);
  const coveredHtml = sectionHtmlFor(html, "Covered items: 1");
  const blockedHtml = sectionHtmlFor(html, "Blocked items: 1");
  const askHtml = sectionHtmlFor(html, "Items needing approval: 1");

  assert.doesNotMatch(coveredHtml, /Repository:|Folder:|Server:/);
  assert.doesNotMatch(
    blockedHtml,
    /Repository:|Folder:|Server:|wrong-kind-server/,
  );
  assert.match(
    askHtml,
    /<p>Repository: github\.com\/example-org\/present-repo<\/p>/,
  );
  assert.match(askHtml, /<p>Folder: skills\/present<\/p>/);
});

test("shows origin details alongside soft-warning changes link for a cross-section collision", () => {
  const softWarning = skillItem(
    "skill-warn",
    "Shared Provider",
    "soft-warning",
    {
      decision: decision("soft-warning", "Updated commit"),
      origin: {
        kind: "skill",
        repo: "github.com/example-org/warn-repo",
        path: "skills/warn",
      },
    },
  );
  const ask = skillItem("skill-ask", "Shared Provider", "approval-required", {
    origin: {
      kind: "skill",
      repo: "github.com/example-org/other-repo",
      path: "skills/other",
    },
  });
  const request = {
    requestId: "req-soft-warning",
    belt: "Soft warning belt",
    items: [softWarning, ask],
  };
  const changes = new Map([
    [
      softWarning.id,
      {
        kind: "skill",
        name: softWarning.name,
        repository: "github.com/example-org/warn-repo",
        previousCommit: COMMIT_OLD,
        currentCommit: COMMIT_NEW,
      },
    ],
  ]);

  const html = renderNodes(beltApprovalView(request, [], changes).body);
  const coveredHtml = sectionHtmlFor(html, "Covered items: 1");
  const expectedUrl = `https://github.com/example-org/warn-repo/compare/${COMMIT_OLD}...${COMMIT_NEW}`;

  assert.match(
    coveredHtml,
    /<p>Repository: github\.com\/example-org\/warn-repo<\/p>/,
  );
  assert.match(coveredHtml, /<p>Folder: skills\/warn<\/p>/);
  assert.match(coveredHtml, /Updated commit/);
  assert.match(
    coveredHtml,
    new RegExp(
      `<a href="${expectedUrl}" rel="noopener noreferrer" target="_blank">${expectedUrl}</a>`,
    ),
  );
  assert.deepEqual(hiddenItems(html), [["skill-ask", COMMIT_NEW]]);
});

test("disambiguates covered and blocked collisions even when no items require approval", () => {
  const request = {
    requestId: "req-readonly-only",
    belt: "Read-only collision belt",
    items: [
      skillItem("s-covered", "Shared Provider", "allowed", {
        origin: {
          kind: "skill",
          repo: "github.com/example-org/one",
          path: "skills/one",
        },
      }),
      skillItem("s-blocked", "Shared Provider", "paused", {
        origin: {
          kind: "skill",
          repo: "github.com/example-org/<two>",
          path: "skills/<two>&more",
        },
      }),
    ],
  };

  const html = renderNodes(beltApprovalView(request, []).body);
  assert.doesNotMatch(html, /approve-belt/);
  assert.match(
    sectionHtmlFor(html, "Covered items: 1"),
    /<p>Repository: github\.com\/example-org\/one<\/p>/,
  );
  const blockedHtml = sectionHtmlFor(html, "Blocked items: 1");
  assert.match(
    blockedHtml,
    /<p>Repository: github\.com\/example-org\/&lt;two&gt;<\/p>/,
  );
  assert.match(blockedHtml, /<p>Folder: skills\/&lt;two&gt;&amp;more<\/p>/);
  assert.doesNotMatch(blockedHtml, /<two>/);
});
