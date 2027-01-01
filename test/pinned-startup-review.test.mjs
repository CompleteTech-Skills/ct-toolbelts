import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  pinnedStartupReviewSection,
  pinnedStartupReviewView,
  summarizePinnedStartup,
} from "../packages/picker/src/pinned-startup-review.ts";
import { pinnedInstructions } from "../packages/server/src/pinned-load.ts";

const skill = (name) => ({ kind: "skill", name, shown: name });
const tool = (server, name) => ({
  kind: "tool",
  server,
  name,
  shown: `${server}/${name}`,
});

function collectElements(nodes, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    found.push(node);
    collectElements(node.children, found);
  }
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

test("long mixed result gives a complete account where pinnedInstructions truncates", () => {
  const result = {
    loaded: [
      {
        belt: "frontend-checks",
        items: [
          skill("a11y-audit"),
          skill("css-lint"),
          skill("bundle-budget"),
          tool("browser-tools", "snapshot"),
          tool("browser-tools", "console"),
        ],
      },
      {
        belt: "backend-checks",
        items: [
          skill("schema-check"),
          skill("migration-verify"),
          skill("api-contract"),
          tool("db-tools", "explain"),
          tool("db-tools", "tables"),
        ],
      },
      {
        belt: "release-prep",
        items: [
          skill("changelog-lint"),
          skill("tag-check"),
          skill("license-audit"),
          tool("release-tools", "checksum"),
        ],
      },
    ],
    notLoaded: [
      {
        belt: "pending-security",
        status: "waiting",
        reason: "Waiting for user approval.",
      },
      {
        belt: "blocked-policy",
        status: "refused",
        reason: "Blocked by local scan policy.",
      },
      {
        belt: "broken-manifest",
        status: "failed",
        reason: "Could not read belt manifest.",
      },
      {
        belt: "slow-registry",
        status: "timed-out",
        reason: "Load timed out after 20 seconds.",
      },
    ],
  };

  const instructions = pinnedInstructions("Ready.", result);
  assert.ok(instructions.length <= 250);
  assert.match(instructions, /and \d+ more\./);
  assert.doesNotMatch(instructions, /license-audit/);
  assert.doesNotMatch(instructions, /Waiting for user approval\./);
  assert.doesNotMatch(instructions, /Blocked by local scan policy\./);
  assert.doesNotMatch(instructions, /Could not read belt manifest\./);
  assert.doesNotMatch(instructions, /Load timed out after 20 seconds\./);

  const summary = summarizePinnedStartup(result);
  assert.equal(summary.loadedBeltCount, 3);
  assert.equal(summary.notLoadedBeltCount, 4);
  assert.equal(summary.distinctLoadedItemCount, 14);

  const section = pinnedStartupReviewSection(result);
  const text = textOf(section);
  assert.match(text, /3 belts loaded \(14 distinct items\)/);
  assert.match(text, /4 not loaded/);

  for (const entry of result.loaded) {
    assert.ok(text.includes(entry.belt), `missing loaded belt ${entry.belt}`);
    for (const item of entry.items) {
      const expected =
        item.kind === "skill" ? item.name : `${item.server}/${item.name}`;
      assert.ok(text.includes(expected), `missing member ${expected}`);
    }
  }

  for (const entry of result.notLoaded) {
    assert.ok(
      text.includes(entry.belt),
      `missing not-loaded belt ${entry.belt}`,
    );
    assert.ok(
      text.includes(entry.reason),
      `missing reason for ${entry.belt}: ${entry.reason}`,
    );
  }
  assert.match(text, /Waiting/);
  assert.match(text, /Refused/);
  assert.match(text, /Failed/);
  assert.match(text, /Timed out/);
});

test("shared tools and skills stay attributable to each belt while counted once", () => {
  const result = {
    loaded: [
      {
        belt: "belt-one",
        items: [
          skill("shared-skill"),
          tool("alpha", "read"),
          skill("only-one"),
          tool("alpha", "read"),
        ],
      },
      {
        belt: "belt-two",
        items: [
          skill("shared-skill"),
          tool("alpha", "read"),
          skill("only-two"),
        ],
      },
    ],
    notLoaded: [],
  };

  const summary = summarizePinnedStartup(result);
  assert.equal(summary.loadedBeltCount, 2);
  assert.equal(summary.notLoadedBeltCount, 0);
  assert.equal(summary.distinctLoadedItemCount, 4);

  assert.deepEqual(
    summary.loaded[0].members.map((m) => m.identity),
    ["skill:shared-skill", "tool:alpha/read", "skill:only-one"],
  );
  assert.deepEqual(
    summary.loaded[1].members.map((m) => m.identity),
    ["skill:shared-skill", "tool:alpha/read", "skill:only-two"],
  );

  const sharedToolInOne = summary.loaded[0].members.find(
    (m) => m.identity === "tool:alpha/read",
  );
  const sharedToolInTwo = summary.loaded[1].members.find(
    (m) => m.identity === "tool:alpha/read",
  );
  assert.deepEqual(sharedToolInOne.sharedByBelts, ["belt-one", "belt-two"]);
  assert.deepEqual(sharedToolInTwo.sharedByBelts, ["belt-one", "belt-two"]);

  const text = textOf(pinnedStartupReviewSection(result));
  assert.match(text, /2 belts loaded \(4 distinct items\)/);
  assert.equal(text.split("alpha/read").length - 1, 2);
  assert.equal(text.split("shared-skill").length - 1, 2);
  assert.match(text, /shared with belt-two/);
  assert.match(text, /shared with belt-one/);
});

test("same-named tools on different servers remain distinct", () => {
  const result = {
    loaded: [
      {
        belt: "alpha-belt",
        items: [tool("alpha", "search"), tool("alpha", "status")],
      },
      {
        belt: "beta-belt",
        items: [tool("beta", "search"), tool("alpha", "search")],
      },
    ],
    notLoaded: [],
  };

  const summary = summarizePinnedStartup(result);
  assert.equal(summary.distinctLoadedItemCount, 3);

  const betaSearch = summary.loaded[1].members.find(
    (m) => m.identity === "tool:beta/search",
  );
  assert.deepEqual(betaSearch.sharedByBelts, ["beta-belt"]);
  assert.equal(betaSearch.server, "beta");

  const text = textOf(pinnedStartupReviewSection(result));
  assert.match(text, /3 distinct items/);
  assert.ok(text.includes("alpha/search"));
  assert.ok(text.includes("beta/search"));
  assert.ok(text.includes("alpha/status"));
});

test("no pins produces a clear empty read-only section", () => {
  const result = { loaded: [], notLoaded: [] };

  const summary = summarizePinnedStartup(result);
  assert.equal(summary.loadedBeltCount, 0);
  assert.equal(summary.notLoadedBeltCount, 0);
  assert.equal(summary.distinctLoadedItemCount, 0);

  const view = pinnedStartupReviewView(result);
  assert.deepEqual(accessibilityProblems(view), []);

  const text = textOf(view.body[0]);
  assert.match(text, /No pinned belts were loaded when this session started\./);
  assert.equal(view.announcement, "No pinned belts at startup.");
});

test("total failure reports zero loaded belts and every not-loaded reason", () => {
  const result = {
    loaded: [],
    notLoaded: [
      { belt: "a", status: "waiting", reason: "Needs approval." },
      { belt: "b", status: "refused", reason: "Scan refused." },
      { belt: "c", status: "failed", reason: "Disk error." },
      { belt: "d", status: "timed-out", reason: "Timed out." },
      { belt: "e", status: "failed", reason: "   " },
    ],
  };

  const summary = summarizePinnedStartup(result);
  assert.equal(summary.loadedBeltCount, 0);
  assert.equal(summary.notLoadedBeltCount, 5);
  assert.equal(summary.distinctLoadedItemCount, 0);

  const view = pinnedStartupReviewView(result);
  assert.deepEqual(accessibilityProblems(view), []);

  const text = textOf(view.body[0]);
  assert.match(text, /0 belts loaded \(0 distinct items\)\. 5 not loaded\./);
  assert.match(text, /No pinned belts loaded\./);
  assert.match(text, /a — Waiting: Needs approval\./);
  assert.match(text, /b — Refused: Scan refused\./);
  assert.match(text, /c — Failed: Disk error\./);
  assert.match(text, /d — Timed out: Timed out\./);
  assert.match(text, /e — Failed: No reason supplied\./);
});

test("section is keyboard-readable, accessible, and has no retry or approval controls", () => {
  const result = {
    loaded: [
      {
        belt: "docs",
        items: [skill("lint-docs"), tool("docs-srv", "check")],
      },
    ],
    notLoaded: [
      {
        belt: "review",
        status: "waiting",
        reason: "Needs owner approval before loading.",
      },
      {
        belt: "sync",
        status: "failed",
        reason: "Network unavailable <offline> & retrying disabled.",
      },
    ],
  };

  const view = pinnedStartupReviewView(result);
  assert.deepEqual(accessibilityProblems(view), []);

  const elements = collectElements(view.body);
  const forbiddenTags = new Set([
    "button",
    "form",
    "input",
    "select",
    "a",
    "textarea",
  ]);
  for (const node of elements) {
    assert.ok(
      !forbiddenTags.has(node.tag.toLowerCase()),
      `unexpected interactive tag: ${node.tag}`,
    );
    const tabindex = node.attrs.tabindex;
    assert.equal(tabindex, undefined, `unexpected tabindex on ${node.tag}`);
  }

  const html = renderNodes(view.body);
  assert.doesNotMatch(html, /<(button|form|input|select|a)\b/i);
  assert.match(html, /&lt;offline&gt; &amp; retrying disabled\./);
  assert.doesNotMatch(html, /<offline>/);

  const page = renderPage(view);
  assert.match(page, /<h1 tabindex="-1">Pinned belts at startup<\/h1>/);
  assert.match(page, /<h2 id="pinned-startup-review-heading">/);
});

test("does not mutate the supplied PinnedResult", () => {
  const result = {
    loaded: [
      {
        belt: "belt-a",
        items: [skill("alpha"), tool("srv", "run")],
      },
    ],
    notLoaded: [{ belt: "belt-b", status: "refused", reason: "Denied." }],
  };
  const before = JSON.stringify(result);
  pinnedStartupReviewView(result);
  assert.equal(JSON.stringify(result), before);
});
