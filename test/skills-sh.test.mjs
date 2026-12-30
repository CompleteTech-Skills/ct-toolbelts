import test from "node:test";
import assert from "node:assert/strict";
import { createSkillsShConnector } from "../packages/connectors/src/skills-sh.ts";

test("passes search text with shell characters unchanged as one string argument", async () => {
  const calls = [];
  const connector = createSkillsShConnector({
    loadSearch: async () => async (query, opts) => {
      calls.push({ query, opts });
      return [];
    },
  });

  const payload = "pdf; $(id) `uname` && echo hi | cat > /tmp/x";
  const result = await connector.search({
    text: payload,
    owner: "Octo-Org",
    limit: 5,
  });

  assert.equal(connector.source, "skills.sh");
  assert.deepEqual(result, { ok: true, results: [], more: false, dropped: 0 });
  assert.deepEqual(calls, [
    { query: payload, opts: { owner: "Octo-Org", limit: 5 } },
  ]);
});

test("reports not-installed when loadSearch returns undefined or rejects, and retries next search", async () => {
  let attempt = 0;
  const connector = createSkillsShConnector({
    loadSearch: async () => {
      attempt += 1;
      if (attempt === 1) return undefined;
      if (attempt === 2) throw new Error("module not found");
      return async () => [
        { name: "pdf", source: "acme/tools@pdf-skill", installs: 42 },
      ];
    },
  });

  assert.deepEqual(await connector.search({ text: "pdf" }), {
    ok: false,
    kind: "not-installed",
    message: "The skills package is not installed.",
  });
  assert.deepEqual(await connector.search({ text: "pdf" }), {
    ok: false,
    kind: "not-installed",
    message: "The skills package is not installed.",
  });

  const third = await connector.search({ text: "pdf" });
  assert.equal(third.ok, true);
  assert.equal(third.results.length, 1);
  assert.equal(attempt, 3);

  // Subsequent search reuses the loaded function instead of calling loadSearch again.
  const fourth = await connector.search({ text: "pdf" });
  assert.equal(fourth.ok, true);
  assert.equal(attempt, 3);
});

test("loadSearch does not run until the first search", async () => {
  let loads = 0;
  const connector = createSkillsShConnector({
    loadSearch: async () => {
      loads += 1;
      return async () => [];
    },
  });

  assert.equal(loads, 0);
  await connector.search({ text: "pdf", page: 2 });
  assert.equal(loads, 0);
  await connector.search({ text: "pdf", page: 1 });
  assert.equal(loads, 1);
});

test("maps official and unofficial github sources and never invents description, path, or commit", async () => {
  const connector = createSkillsShConnector({
    official: {
      owners: ["Anthropics"],
      repos: ["Vercel-Labs/Skills"],
    },
    loadSearch: async () => async () => [
      {
        name: "PDF Tool",
        source: "anthropics/my-skills@pdf tool",
        installs: 1200,
      },
      {
        name: "Helper",
        source: "vercel-labs/skills",
        installs: 500,
      },
      {
        name: "Community",
        source: "Someone/Repo@helper/sub",
        installs: 12,
      },
    ],
  });

  const res = await connector.search({ text: "pdf", limit: 3 });
  assert.equal(res.ok, true);
  assert.equal(res.more, true);
  assert.equal(res.dropped, 0);

  assert.deepEqual(res.results, [
    {
      source: "skills.sh",
      name: "PDF Tool",
      listingUrl: "https://skills.sh/anthropics/my-skills/pdf%20tool",
      provider: "anthropics",
      repo: "github.com/anthropics/my-skills",
      scores: [{ label: "skills.sh installs", value: 1200 }],
      official: { basis: "skills.sh official list" },
    },
    {
      source: "skills.sh",
      name: "Helper",
      listingUrl: "https://skills.sh/vercel-labs/skills/Helper",
      provider: "vercel-labs",
      repo: "github.com/vercel-labs/skills",
      scores: [{ label: "skills.sh installs", value: 500 }],
      official: { basis: "skills.sh official list" },
    },
    {
      source: "skills.sh",
      name: "Community",
      listingUrl: "https://skills.sh/Someone/Repo/helper%2Fsub",
      provider: "Someone",
      repo: "github.com/someone/repo",
      scores: [{ label: "skills.sh installs", value: 12 }],
    },
  ]);

  for (const item of res.results) {
    assert.equal(Object.hasOwn(item, "description"), false);
    assert.equal(Object.hasOwn(item, "path"), false);
    assert.equal(Object.hasOwn(item, "commit"), false);
  }
  assert.equal(Object.hasOwn(res.results[2], "official"), false);
});

test("maps bare domain source without provider, repo, or official marker", async () => {
  const connector = createSkillsShConnector({
    official: { owners: ["example.com"], repos: ["example.com"] },
    loadSearch: async () => async () => [
      { name: "Docs", source: "docs.example.com", installs: 7 },
    ],
  });

  const res = await connector.search({ text: "docs", limit: 10 });
  assert.deepEqual(res, {
    ok: true,
    results: [
      {
        source: "skills.sh",
        name: "Docs",
        listingUrl: "https://skills.sh/",
        scores: [{ label: "skills.sh installs", value: 7 }],
      },
    ],
    more: false,
    dropped: 0,
  });
  assert.equal(Object.hasOwn(res.results[0], "provider"), false);
  assert.equal(Object.hasOwn(res.results[0], "repo"), false);
  assert.equal(Object.hasOwn(res.results[0], "official"), false);
});

test("returns bad-response for non-array answers and drops malformed items while counting raw more", async () => {
  const badConnector = createSkillsShConnector({
    loadSearch: async () => async () => ({ items: [] }),
  });
  assert.deepEqual(await badConnector.search({ text: "pdf" }), {
    ok: false,
    kind: "bad-response",
    message: "The source returned an invalid response.",
  });

  const mixedConnector = createSkillsShConnector({
    loadSearch: async () => async () => [
      null,
      { name: "", source: "a/b", installs: 1 },
      { name: "bad-installs", source: "a/b", installs: "5" },
      { name: "neg-installs", source: "a/b", installs: -1 },
      { name: "bad-source", source: "a/b/c", installs: 1 },
      { name: "empty-skill", source: "a/b@", installs: 1 },
      { name: "valid", source: "acme/tool", installs: 0 },
    ],
  });
  const res = await mixedConnector.search({ text: "pdf", limit: 7 });
  assert.equal(res.ok, true);
  assert.equal(res.dropped, 6);
  assert.equal(res.more, true);
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].name, "valid");
});

test("classifies rejected search as offline with a fixed message", async () => {
  const connector = createSkillsShConnector({
    loadSearch: async () => async () => {
      throw new Error("secret internal detail");
    },
  });

  const res = await connector.search({ text: "pdf" });
  assert.deepEqual(res, {
    ok: false,
    kind: "offline",
    message: "The source could not be reached.",
  });
  assert.equal(res.message.includes("secret"), false);
});

test("page above 1 returns empty results and more false", async () => {
  const connector = createSkillsShConnector({
    loadSearch: async () => async () => {
      throw new Error("should not be called");
    },
  });

  assert.deepEqual(await connector.search({ text: "pdf", page: 2 }), {
    ok: true,
    results: [],
    more: false,
    dropped: 0,
  });
});

test("aborted signal ends wait immediately and ignores late rejections", async () => {
  let rejectLate;
  const connector = createSkillsShConnector({
    loadSearch: () =>
      Promise.resolve(
        () =>
          new Promise((_, reject) => {
            rejectLate = reject;
          }),
      ),
  });

  const controller = new AbortController();
  const promise = connector.search({ text: "pdf" }, controller.signal);

  // Give loadSearch a microtask to settle and enter searchSkills.
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();

  const res = await promise;
  assert.deepEqual(res, {
    ok: false,
    kind: "offline",
    message: "The source could not be reached.",
  });

  // Late rejection must not cause an unhandledRejection.
  rejectLate(new Error("late failure"));
  await new Promise((resolve) => setImmediate(resolve));
});

test("already-aborted signal returns offline without calling loadSearch", async () => {
  let called = false;
  const connector = createSkillsShConnector({
    loadSearch: async () => {
      called = true;
      return async () => [];
    },
  });

  const controller = new AbortController();
  controller.abort();
  const res = await connector.search({ text: "pdf" }, controller.signal);
  assert.deepEqual(res, {
    ok: false,
    kind: "offline",
    message: "The source could not be reached.",
  });
  assert.equal(called, false);
});

test("rejects invalid search input", async () => {
  const connector = createSkillsShConnector({
    loadSearch: async () => async () => [],
  });

  await assert.rejects(() => connector.search({ text: "   " }), RangeError);
  await assert.rejects(
    () => connector.search({ text: "pdf", owner: "bad owner" }),
    RangeError,
  );
  await assert.rejects(
    () => connector.search({ text: "pdf", limit: 51 }),
    RangeError,
  );
});
