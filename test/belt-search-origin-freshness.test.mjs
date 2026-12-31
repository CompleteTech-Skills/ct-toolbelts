import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { beltSearchOriginFreshnessView } from "../packages/picker/src/belt-search-origin-freshness.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const retrieved = "2026-12-10T09:00:00.000Z";
const needs = ["check links", "review images"];

function belt(name, tasks) {
  return JSON.stringify({
    format_version: 1,
    name,
    version: "1.0.0",
    license: "CC-BY-4.0",
    tasks,
    items: [
      {
        kind: "skill",
        name: "site-review",
        repo: "github.com/example-org/sample-skills",
        path: "skills/site-review",
        commit: "a".repeat(40),
      },
    ],
  });
}

function local(origin, name, tasks) {
  return {
    id: origin + "-" + name,
    name,
    origin,
    version: "1.0.0",
    storedAt: "2026-12-01T09:00:00.000Z",
    text: belt(name, tasks),
  };
}

function fixture() {
  const list = buildBeltList([
    { name: "site-kit.yaml", text: belt("site-kit", needs) },
  ]);
  assert.equal(list.ok, true);
  let cache;
  const state = { now: Date.parse(retrieved), offline: false, requests: 0 };
  const publicIndex = createPublicBeltIndex({
    url: "https://example.test/belts/index.json",
    file: {
      async read() {
        return cache;
      },
      async replace(text) {
        cache = text;
      },
    },
    now: () => new Date(state.now),
    keepMs: 60_000,
    parse: parsePublicBeltList,
    async fetch() {
      state.requests++;
      if (state.offline) throw new Error("fixture transport details");
      return new Response(list.text);
    },
  });
  return {
    state,
    search(entries, tasks = needs) {
      return discoverBelts({
        needs: tasks,
        library: {
          async list() {
            return { entries, unreadable: [] };
          },
        },
        publicIndex,
      });
    },
  };
}

function render(result) {
  const before = structuredClone(result);
  const html = renderNodes([beltSearchOriginFreshnessView(result)]);
  assert.deepEqual(result, before);
  assert.doesNotMatch(
    html,
    /<form|<input|<button|<a |trust|approv|verified|safe\b/i,
  );
  return html;
}

function rows(html) {
  return [...html.matchAll(/<tr>(.*?)<\/tr>/gs)]
    .slice(1)
    .map((match) => match[1]);
}

test("download, reuse and failed refresh keep namesakes separate in discovery order", async () => {
  const { state, search } = fixture();
  const entries = [
    local("imported", "image-kit", ["review images"]),
    local("saved", "site-kit", needs),
  ];
  for (const [elapsed, status, label, requests] of [
    [0, "download", "Downloaded public list", 1],
    [30_000, "saved", "Cached public list", 1],
    [61_000, "stale", "Stale cached public list", 2],
  ]) {
    state.now = Date.parse(retrieved) + elapsed;
    state.offline = elapsed > 0;
    const result = await search(entries);
    assert.equal(result.publicData.status, status);
    assert.deepEqual(
      result.matches.map((m) => m.candidate.source),
      ["saved", "public", "imported"],
    );
    const html = render(result);
    assert.equal(state.requests, requests);
    assert.ok(html.includes("Last retrieved " + retrieved));
    assert.equal(html.includes("The refresh failed."), status === "stale");
    assert.doesNotMatch(html, /unavailable|no public matches/i);
    const table = rows(html);
    assert.equal(table.length, 3);
    const [saved, listed, imported] = table;
    assert.match(saved, /site-kit.*Saved.*personal library.*Full match/i);
    assert.match(listed, /site-kit.*Full match/i);
    assert.ok(listed.includes(label));
    assert.doesNotMatch(listed, /personal library/i);
    assert.match(
      imported,
      /image-kit.*Imported.*personal library.*Partial match.*review images.*check links/i,
    );
    for (const row of [saved, imported]) {
      assert.match(row, /available directly from your personal library/i);
      assert.doesNotMatch(row, /public|cached|stale|retrieved/i);
    }
  }
});

test("a successful refresh replaces the stale date for a public-only search", async () => {
  const { state, search } = fixture();
  await search([]);
  state.now += 61_000;
  state.offline = true;
  const stale = render(await search([]));
  assert.match(stale, /Stale cached public list/);
  assert.ok(stale.includes(retrieved));

  state.offline = false;
  state.now += 60_000;
  const refreshed = render(await search([]));
  assert.equal(state.requests, 3);
  assert.ok(refreshed.includes(new Date(state.now).toISOString()));
  assert.ok(!refreshed.includes(retrieved));
  assert.match(rows(refreshed)[0], /site-kit.*Downloaded public list/);
  assert.doesNotMatch(
    refreshed,
    /stale|cached|personal library|refresh failed/i,
  );
});

test("partial offers keep each belt's matched and missing tasks as text", async () => {
  const { search } = fixture();
  const result = await search(
    [local("saved", "site-kit", ["review images"])],
    [...needs, "compare A & B", "check <title>"],
  );
  assert.equal(result.next, "offer-partial");
  const html = render(result);
  assert.match(html, /Matched tasks.*Missing tasks/);
  const [saved, listed] = rows(html);
  assert.match(
    saved,
    /Partial match.*<td>review images<\/td><td>check links, compare A &amp; B, check &lt;title&gt;<\/td>/,
  );
  assert.match(
    listed,
    /Partial match.*<td>check links, review images<\/td><td>compare A &amp; B, check &lt;title&gt;<\/td>/,
  );
  assert.doesNotMatch(html, /single items|Full match/i);
});

test("an outage without a cache leaves local offers and does not claim zero public matches", async () => {
  const { search, state } = fixture();
  state.offline = true;
  const result = await search([local("saved", "site-kit", needs)]);
  assert.equal(result.publicData.status, "unavailable");
  const html = render(result);
  assert.match(html, /public list is unavailable/i);
  assert.doesNotMatch(
    html,
    /fixture transport details|no public matches|last retrieved|single items/i,
  );
  assert.match(rows(html)[0], /site-kit.*Saved.*personal library.*Full match/i);

  const empty = render(await search([]));
  assert.match(empty, /public list is unavailable/i);
  assert.doesNotMatch(empty, /no public matches|<table/i);
  assert.match(empty, /single items/i);
});

test("a searched list with no matches keeps its date even when a local belt fits", async () => {
  const { search } = fixture();
  const tasks = ["translate reports"];
  const empty = await search([], tasks);
  assert.equal(empty.publicData.entryCount, 1);
  assert.equal(empty.next, "single-items");
  const html = render(empty);
  assert.match(html, /no public matches/i);
  assert.match(html, /single items/i);
  assert.doesNotMatch(html, /unavailable|<table/i);
  assert.ok(html.includes(retrieved));

  const localOnly = render(
    await search([local("imported", "report-kit", tasks)], tasks),
  );
  assert.match(localOnly, /no public matches/i);
  assert.match(rows(localOnly)[0], /report-kit.*Imported.*personal library/i);
  assert.doesNotMatch(localOnly, /unavailable|single items/i);
});
