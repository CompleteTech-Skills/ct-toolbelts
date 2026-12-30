import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  readPicks,
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";

const skillRow = {
  id: "skill-1",
  kind: "skill",
  name: "Lint helper",
  description: "Checks formatting rules.",
  provider: "Example Org",
  sources: ["skills.sh", "github"],
  trust: "verified",
  scores: [
    { source: "skills.sh", label: "Stars", value: 42, max: 100 },
    { source: "github", label: "Quality", value: 8, max: 10 },
  ],
};

const toolRow = {
  id: "tool-1",
  kind: "tool",
  name: "JSON formatter",
  provider: null,
  sources: ["npm"],
  trust: "unknown",
  scores: [{ source: "npm", label: "Health", value: "good" }],
};

const beltRow = {
  id: "belt-1",
  kind: "belt",
  name: "Frontend basics",
  description: "Starter set of skills and tools.",
  provider: "Team",
  sources: ["local"],
  trust: "local",
  scores: [],
};

test("searchStateFrom distinguishes all-source offline from a source outage", () => {
  const skippedOffline = [
    { source: "skills.sh", reason: "offline", message: "Source is offline." },
    { source: "skillsmp", reason: "offline", message: "Source is offline." },
  ];
  assert.deepEqual(searchStateFrom("lint", [], skippedOffline, 0), {
    state: "offline",
    text: "lint",
    rows: [],
    skipped: skippedOffline,
  });

  assert.deepEqual(searchStateFrom("lint", [skillRow], skippedOffline, 1), {
    state: "results",
    text: "lint",
    rows: [skillRow],
    skipped: skippedOffline,
  });

  const mixedSkipped = [
    { source: "skills.sh", reason: "offline", message: "Source is offline." },
    {
      source: "skillsmp",
      reason: "limit-reached",
      message: "Source rate limit reached.",
    },
  ];
  assert.deepEqual(searchStateFrom("lint", [skillRow], mixedSkipped, 1), {
    state: "results",
    text: "lint",
    rows: [skillRow],
    skipped: mixedSkipped,
  });

  assert.deepEqual(searchStateFrom("lint", [], [], 1), {
    state: "results",
    text: "lint",
    rows: [],
    skipped: [],
  });
});

test("empty state renders search form with maxlength 200 and differs from no results", () => {
  const emptyView = searchView({ state: "empty" });
  const emptyHtml = renderNodes(emptyView.body);
  assert.match(emptyHtml, /name="action" value="search"/);
  assert.match(emptyHtml, /name="text"/);
  assert.match(emptyHtml, /maxlength="200"/);
  assert.doesNotMatch(emptyHtml, /No results/);
  assert.equal(emptyView.announcement, null);

  const noResultsView = searchView({
    state: "results",
    text: "missing",
    rows: [],
    skipped: [],
  });
  const noResultsHtml = renderNodes(noResultsView.body);
  assert.match(noResultsHtml, /No results/);
  assert.doesNotMatch(noResultsHtml, /Partial results/);
  assert.notEqual(noResultsHtml, emptyHtml);
  assert.match(noResultsView.announcement ?? "", /0 results/);
  assert.match(noResultsView.announcement ?? "", /0 skipped/);
});

test("loading and error states render search text and announcements", () => {
  const loadingView = searchView({ state: "loading", text: "formatter" });
  const loadingHtml = renderNodes(loadingView.body);
  assert.match(loadingHtml, /value="formatter"/);
  assert.match(loadingHtml, /Searching/);
  assert.match(loadingView.announcement ?? "", /formatter/);

  const errorView = searchView({
    state: "error",
    text: "formatter",
    message: "Network error",
  });
  const errorHtml = renderNodes(errorView.body);
  assert.match(errorHtml, /value="formatter"/);
  assert.match(errorHtml, /Network error/);
  assert.match(errorView.announcement ?? "", /Network error/);
});

test("offline state shows saved rows, offline skip reason, and announcement", () => {
  const view = searchView({
    state: "offline",
    text: "lint",
    rows: [skillRow],
    skipped: [
      { source: "skills.sh", reason: "offline", message: "Source is offline." },
    ],
  });
  const html = renderNodes(view.body);
  assert.match(html, /offline/i);
  assert.match(html, /Lint helper/);
  assert.match(html, /skills\.sh/);
  assert.match(view.announcement ?? "", /offline/i);
  assert.match(view.announcement ?? "", /1 result/);
  assert.match(view.announcement ?? "", /1 skipped/);
});

test("partial results state shows plain-word skipped reasons", () => {
  const view = searchView({
    state: "results",
    text: "lint",
    rows: [skillRow],
    skipped: [
      {
        source: "src-limit",
        reason: "limit-reached",
        message: "Limit reached",
      },
      { source: "src-auth", reason: "sign-in-needed", message: "Sign in" },
      { source: "src-bad", reason: "bad-response", message: "Bad response" },
      { source: "src-missing", reason: "not-installed", message: "Missing" },
      { source: "src-time", reason: "timeout", message: "Timed out" },
      { source: "src-err", reason: "error", message: "Error" },
      { source: "src-off", reason: "offline", message: "Offline" },
    ],
  });
  const html = renderNodes(view.body);
  assert.match(html, /Partial results/);
  assert.match(html, /src-limit: Rate limit reached/);
  assert.match(html, /src-auth: Sign-in needed/);
  assert.match(html, /src-bad: Invalid response/);
  assert.match(html, /src-missing: Not installed/);
  assert.match(html, /src-time: Timed out/);
  assert.match(html, /src-err: Search failed/);
  assert.match(html, /src-off: Offline/);
  assert.match(view.announcement ?? "", /1 result/);
  assert.match(view.announcement ?? "", /7 skipped/);
});

test("renders rows in order with index ids, provider fallback, separate scores, and actions", () => {
  const view = searchView({
    state: "results",
    text: "starter",
    rows: [skillRow, beltRow, toolRow],
    skipped: [],
  });
  const html = renderNodes(view.body);

  const skillPos = html.indexOf("Lint helper");
  const beltPos = html.indexOf("Frontend basics");
  const toolPos = html.indexOf("JSON formatter");
  assert.ok(skillPos > -1 && beltPos > skillPos && toolPos > beltPos);

  assert.match(html, /id="result-0"/);
  assert.match(html, /id="result-1"/);
  assert.match(html, /id="result-2"/);

  assert.match(html, /id="result-item-0"/);
  assert.match(html, /id="result-item-2"/);
  assert.match(html, /for="result-item-0"/);
  assert.match(html, /for="result-item-2"/);
  assert.match(html, /name="item" value="skill-1"/);
  assert.match(html, /name="item" value="tool-1"/);
  assert.match(html, /name="action" value="pick-items"/);
  assert.match(html, /Choose selected/);

  assert.match(html, /name="action" value="view-belt"/);
  assert.match(html, /name="belt" value="belt-1"/);
  assert.match(html, /View belt/);

  assert.match(html, /Provider not known/);
  assert.match(html, /Example Org/);
  assert.match(html, /skills\.sh, github/);
  assert.match(html, /verified/);

  // Scores stay separate with source and maximum
  assert.match(html, /skills\.sh: Stars 42 \/ 100/);
  assert.match(html, /github: Quality 8 \/ 10/);
  assert.match(html, /npm: Health good/);
  assert.doesNotMatch(html, /25/);
  assert.doesNotMatch(html, /average/i);

  // No nested forms
  assert.equal((html.match(/<form\b/g) ?? []).length, 3);
});

test("escapes hostile name, description, and metadata via renderNodes", () => {
  const hostile = {
    id: "skill-x",
    kind: "skill",
    name: '<script>alert("name")</script>',
    description: '<img src=x onerror="alert(1)"> & <b>bold</b>',
    provider: '<a href="https://evil.example">bad</a>',
    sources: ["src<1>"],
    trust: 'trust"level',
    scores: [{ source: "s<1>", label: "score<x>", value: "1<2>", max: 10 }],
  };
  const view = searchView({
    state: "results",
    text: "<b>q</b>",
    rows: [hostile],
    skipped: [],
  });
  const html = renderNodes(view.body);
  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /<img\b/i);
  assert.doesNotMatch(html, /<a href="https:\/\/evil\.example">/i);
  assert.match(html, /&lt;script&gt;alert\(&quot;name&quot;\)&lt;\/script&gt;/);
  assert.match(
    html,
    /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; &amp; &lt;b&gt;bold&lt;\/b&gt;/,
  );
  assert.match(html, /&lt;b&gt;q&lt;\/b&gt;/);
});

test("readPicks accepts valid skills/tools and refuses none, unknown, duplicate, and belt ids", () => {
  const rows = [skillRow, toolRow, beltRow];

  assert.deepEqual(readPicks({ item: ["skill-1", "tool-1"] }, rows), {
    ok: true,
    ids: ["skill-1", "tool-1"],
  });

  assert.equal(readPicks({}, rows).ok, false);
  assert.equal(readPicks({ item: [] }, rows).ok, false);
  assert.equal(readPicks({ item: ["unknown-1"] }, rows).ok, false);
  assert.equal(readPicks({ item: ["skill-1", "skill-1"] }, rows).ok, false);
  assert.equal(readPicks({ item: ["belt-1"] }, rows).ok, false);
  assert.equal(readPicks({ item: ["skill-1", "belt-1"] }, rows).ok, false);
});
