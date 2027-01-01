import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const sharedListing = (source, details = {}) => ({
  source,
  name: "deploy-helper",
  listingUrl: `https://${source}.example/deploy-helper`,
  repo: "github.com/team/automation",
  path: "skills/deploy-helper",
  scores: [],
  ...details,
});

const unrelatedListing = {
  source: "directory",
  name: "deploy-helper",
  listingUrl: "https://directory.example/other-deploy-helper",
  repo: "github.com/elsewhere/automation",
  path: "skills/deploy-helper",
  scores: [],
};

function controlledSource(name, response) {
  const gate = deferred();
  return {
    source: name,
    search() {
      return gate.promise;
    },
    respond(value = response) {
      gate.resolve(value);
    },
  };
}

function controlledTimer() {
  let fire;
  let cleared = false;
  return {
    startTimer(callback, ms) {
      assert.equal(ms, 25);
      fire = callback;
      return () => {
        cleared = true;
      };
    },
    fire() {
      assert.equal(typeof fire, "function");
      fire();
    },
    get cleared() {
      return cleared;
    },
  };
}

async function flushSearchReplies() {
  await new Promise((resolve) => setImmediate(resolve));
}

test("keeps duplicate results and timeout attribution stable when a richer source replies late", async () => {
  const firstTimer = controlledTimer();
  const sources = [
    controlledSource("skillsmp", {
      ok: true,
      results: [sharedListing("skillsmp", { description: "Deploy helpers." })],
      more: false,
    }),
    controlledSource("skillssh", {
      ok: true,
      results: [sharedListing("skillssh")],
      more: true,
    }),
    controlledSource("directory", {
      ok: true,
      results: [unrelatedListing],
      more: false,
    }),
    controlledSource("agentskill", {
      ok: true,
      results: [
        sharedListing("agentskill", {
          description: "A richer deploy helper listing.",
          tasks: ["deploy", "release"],
        }),
      ],
      more: true,
    }),
  ];

  const pending = searchAllSources(
    sources,
    { text: "deploy" },
    {
      timeLimitMs: 25,
      startTimer: firstTimer.startTimer,
    },
  );
  sources[0].respond({
    ok: true,
    results: [sharedListing("skillsmp", { description: "Deploy helpers." })],
    more: false,
  });
  sources[1].respond({
    ok: true,
    results: [sharedListing("skillssh")],
    more: true,
  });
  sources[2].respond({ ok: true, results: [unrelatedListing], more: false });
  await flushSearchReplies();

  firstTimer.fire();
  const completed = combineSearchResults(await pending);
  assert.equal(firstTimer.cleared, true);
  assert.deepEqual(completed.skipped, [
    {
      source: "agentskill",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  const shared = completed.results.find(
    (result) => result.origin?.repo === "github.com/team/automation",
  );
  const namesake = completed.results.find(
    (result) => result.origin?.repo === "github.com/elsewhere/automation",
  );
  assert.ok(shared);
  assert.ok(namesake);
  assert.deepEqual(shared.foundOn, ["skillsmp", "skillssh"]);
  assert.equal(shared.listings.length, 2);
  assert.equal(
    shared.listings.some((item) => item.source === "agentskill"),
    false,
  );
  assert.deepEqual(namesake.foundOn, ["directory"]);

  sources[3].respond({
    ok: true,
    results: [
      sharedListing("agentskill", {
        description: "A richer deploy helper listing.",
        tasks: ["deploy", "release"],
      }),
    ],
    more: true,
  });
  await flushSearchReplies();
  assert.deepEqual(completed.skipped, [
    {
      source: "agentskill",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(shared.foundOn, ["skillsmp", "skillssh"]);
  assert.equal(shared.listings.length, 2);

  const freshTimer = controlledTimer();
  const freshSources = [
    controlledSource("skillsmp", {
      ok: true,
      results: [sharedListing("skillsmp", { description: "Deploy helpers." })],
      more: false,
    }),
    controlledSource("skillssh", {
      ok: true,
      results: [sharedListing("skillssh")],
      more: true,
    }),
    controlledSource("directory", {
      ok: true,
      results: [unrelatedListing],
      more: false,
    }),
    controlledSource("agentskill", {
      ok: true,
      results: [
        sharedListing("agentskill", {
          description: "A richer deploy helper listing.",
          tasks: ["deploy", "release"],
        }),
      ],
      more: true,
    }),
  ];
  const freshPending = searchAllSources(
    freshSources,
    { text: "deploy" },
    {
      timeLimitMs: 25,
      startTimer: freshTimer.startTimer,
    },
  );
  for (const source of freshSources)
    source.respond(
      source === freshSources[2]
        ? { ok: true, results: [unrelatedListing], more: false }
        : {
            ok: true,
            results: [
              sharedListing(
                source.source,
                source.source === "agentskill"
                  ? {
                      description: "A richer deploy helper listing.",
                      tasks: ["deploy", "release"],
                    }
                  : source.source === "skillsmp"
                    ? { description: "Deploy helpers." }
                    : {},
              ),
            ],
            more: source.source !== "skillsmp",
          },
    );
  const fresh = combineSearchResults(await freshPending);
  assert.deepEqual(fresh.skipped, []);
  const freshShared = fresh.results.find(
    (result) => result.origin?.repo === "github.com/team/automation",
  );
  assert.ok(freshShared);
  assert.deepEqual(freshShared.foundOn, ["agentskill", "skillsmp", "skillssh"]);
  assert.equal(
    freshShared.listings.filter((item) => item.source === "agentskill").length,
    1,
  );
  assert.equal(freshShared.listings.length, 3);
  assert.deepEqual(fresh.moreSources, ["agentskill", "skillssh"]);
});
