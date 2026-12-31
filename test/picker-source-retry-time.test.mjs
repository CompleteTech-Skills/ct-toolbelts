import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

const rows = [
  {
    id: "skill-a",
    kind: "skill",
    name: "Alpha",
    provider: "Example",
    sources: ["working-source"],
    trust: "verified",
    scores: [],
  },
  {
    id: "tool-b",
    kind: "tool",
    name: "Beta",
    provider: "Example",
    sources: ["saved"],
    trust: "local",
    scores: [],
  },
];

function render(skipped, selectedIds = ["tool-b"]) {
  return renderNodes(
    searchView({
      state: "results",
      text: "example",
      rows,
      skipped,
      selectedIds,
    }).body,
  );
}

test("shows each rate limited source's shared retry deadline in UTC", () => {
  const retryAt = Date.UTC(2026, 11, 30, 17, 6, 7, 8);
  const html = render([
    {
      source: "skillsmp",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt,
    },
    {
      source: "skills.sh",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt,
    },
    {
      source: "offline-source",
      reason: "offline",
      message: "Source is offline.",
      retryAt,
    },
  ]);

  assert.match(
    html,
    /skillsmp: Rate limit reached \(retry at 2026-12-30T17:06:07\.008Z\)/,
  );
  assert.match(
    html,
    /skills\.sh: Rate limit reached \(retry at 2026-12-30T17:06:07\.008Z\)/,
  );
  assert.match(html, /offline-source: Offline/);
  assert.doesNotMatch(html, /offline-source: Offline \(retry at/);
});

test("keeps source and reason when retry time is missing or unsupported", () => {
  const html = render([
    {
      source: "missing-time",
      reason: "limit-reached",
      message: "Source rate limit reached.",
    },
    {
      source: "too-early",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: -8_640_000_000_000_001,
    },
    {
      source: "too-late",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 8_640_000_000_000_001,
    },
    {
      source: "not-finite",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: Number.POSITIVE_INFINITY,
    },
  ]);

  for (const source of [
    "missing-time",
    "too-early",
    "too-late",
    "not-finite",
  ]) {
    assert.match(html, new RegExp(`${source}: Rate limit reached`));
    assert.doesNotMatch(
      html,
      new RegExp(`${source}: Rate limit reached \\(retry at`),
    );
  }
});

test("keeps partial results, selection IDs, and counts, then removes stale retry times", () => {
  const skipped = [
    {
      source: "limited-source",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: Date.UTC(2026, 11, 30, 17),
    },
  ];
  const partialView = searchView({
    state: "results",
    text: "example",
    rows,
    skipped,
    selectedIds: ["tool-b"],
  });
  const partialHtml = renderNodes(partialView.body);
  assert.match(
    partialHtml,
    /limited-source: Rate limit reached \(retry at 2026-12-30T17:00:00\.000Z\)/,
  );
  assert.match(partialHtml, /id="result-0"/);
  assert.match(partialHtml, /id="result-1"/);
  assert.match(partialHtml, /name="item" value="skill-a"/);
  assert.match(partialHtml, /name="item" value="tool-b"[^>]*checked/);
  assert.match(partialView.announcement ?? "", /2 results, 1 skipped source/);

  const retriedView = searchView({
    state: "results",
    text: "example",
    rows,
    skipped: [],
    selectedIds: ["tool-b"],
  });
  const retriedHtml = renderNodes(retriedView.body);
  assert.doesNotMatch(retriedHtml, /limited-source/);
  assert.doesNotMatch(retriedHtml, /retry at/);
  assert.match(retriedHtml, /name="item" value="tool-b"[^>]*checked/);
  assert.match(retriedView.announcement ?? "", /2 results, 0 skipped sources/);
});
