import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { createCachedPublicBeltResolver } from "../packages/core/src/resolve-cached-public-matches.ts";

const URL = "https://example.test/belts/index.json";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const NOW = new Date("2026-12-30T12:00:00.000Z");

function belt(name, version = "1.0.0", description = "Check website links.") {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - check website links",
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/test-skills",
    `    path: skills/${name}`,
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function list(...belts) {
  const built = buildBeltList(
    belts.map((text) => ({
      name: `${text.match(/name: (.+)/)[1]}.yaml`,
      text,
    })),
  );
  assert.equal(built.ok, true);
  return built.text;
}

function memoryFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function matchFor(entry) {
  return {
    candidate: { source: "public", entry },
    covers: true,
    matched: ["check website links"],
    missing: [],
  };
}

test("stores a validated snapshot and resolves it after reopening without a fetcher", async () => {
  const file = memoryFile();
  const text = list(belt("site-check"));
  const first = createCachedPublicBeltResolver({
    url: URL,
    file,
    now: () => NOW,
    fetch: async () => new Response(text, { status: 200 }),
  });
  const initial = await first.get();
  assert.equal(initial.from, "download");
  assert.equal(initial.entries.length, 1);
  assert.equal(first.resolve(matchFor(initial.entries[0])).status, "resolved");

  const reopened = createCachedPublicBeltResolver({
    url: URL,
    file,
    now: () => NOW,
  });
  const saved = await reopened.get();
  assert.equal(saved.from, "saved");
  assert.equal(saved.entries[0].id, initial.entries[0].id);
  assert.equal(
    reopened.resolve(matchFor(saved.entries[0])).belt.description,
    "Check website links.",
  );
});

test("a failed refresh retains the prior snapshot", async () => {
  const file = memoryFile();
  const text = list(belt("site-check"));
  const resolver = createCachedPublicBeltResolver({
    url: URL,
    file,
    now: () => NOW,
    fetch: async () => new Response(text, { status: 200 }),
  });
  const first = await resolver.get();
  const refreshed = createCachedPublicBeltResolver({
    url: URL,
    file,
    now: () => new Date(NOW.getTime() + 120_000),
    fetch: async () => {
      throw new Error("offline fixture");
    },
  });
  const stale = await refreshed.get({ refresh: true });
  assert.equal(stale.from, "stale");
  assert.equal(
    refreshed.resolve(matchFor(first.entries[0])).status,
    "resolved",
  );
});

test("a failed storage replacement leaves the prior snapshot reopenable", async () => {
  const file = memoryFile();
  const firstResolver = createCachedPublicBeltResolver({
    url: URL,
    file,
    now: () => NOW,
    fetch: async () =>
      new Response(list(belt("site-check", "1.0.0")), { status: 200 }),
  });
  const first = await firstResolver.get();
  const replace = file.replace;
  file.replace = async () => {
    throw new Error("storage unavailable");
  };
  const replacement = createCachedPublicBeltResolver({
    url: URL,
    file,
    now: () => new Date(NOW.getTime() + 1),
    fetch: async () =>
      new Response(list(belt("site-check", "2.0.0")), { status: 200 }),
  });
  assert.equal(
    (await replacement.get({ refresh: true })).entries[0].version,
    "2.0.0",
  );
  file.replace = replace;

  const reopened = createCachedPublicBeltResolver({
    url: URL,
    file,
    now: () => NOW,
  });
  const saved = await reopened.get();
  assert.equal(saved.entries[0].version, "1.0.0");
  assert.equal(reopened.resolve(matchFor(first.entries[0])).status, "resolved");
});

test("removed and revised belts require refresh against the active snapshot", async () => {
  const file = memoryFile();
  const original = list(belt("site-check", "1.0.0"));
  const resolver = createCachedPublicBeltResolver({
    url: URL,
    file,
    now: () => NOW,
    fetch: async () => new Response(original, { status: 200 }),
  });
  const initial = await resolver.get();
  const oldMatch = matchFor(initial.entries[0]);

  const revised = createCachedPublicBeltResolver({
    url: URL,
    file,
    now: () => new Date(NOW.getTime() + 1),
    fetch: async () =>
      new Response(list(belt("site-check", "2.0.0")), { status: 200 }),
  });
  await revised.get({ refresh: true });
  assert.equal(revised.resolve(oldMatch).reason, "changed");

  const removed = createCachedPublicBeltResolver({
    url: URL,
    file,
    now: () => new Date(NOW.getTime() + 2),
    fetch: async () => new Response(list(belt("other-belt")), { status: 200 }),
  });
  await removed.get({ refresh: true });
  assert.equal(removed.resolve(oldMatch).reason, "missing");
});
