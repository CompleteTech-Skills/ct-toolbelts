import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createAgentskillShConnector } from "../packages/connectors/src/agentskill-sh.ts";
import {
  mapSkillsDirectoryMainApiResponse,
  mapSkillsDirectoryRegistryResponse,
} from "../packages/connectors/src/skills-directory-response.ts";
import { createSkillsShConnector } from "../packages/connectors/src/skills-sh.ts";
import { createSkillsmpConnector } from "../packages/connectors/src/skillsmp.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

const TIME_LIMIT_MS = 50;
const NOW_MS = 1_798_588_800_000;
const QUERY = { text: "pdf", limit: 5, page: 1 };
const SOURCES = ["skillsmp", "skills.sh", "skills-directory", "agentskill.sh"];

const skillsmpFixture = JSON.parse(
  await readFile(
    new URL("./fixtures/sources/skillsmp.json", import.meta.url),
    "utf8",
  ),
);
const skillsDirectoryFixture = JSON.parse(
  await readFile(
    new URL("./fixtures/sources/skills-directory.json", import.meta.url),
    "utf8",
  ),
);
const agentskillShFixture = JSON.parse(
  await readFile(
    new URL("./fixtures/sources/agentskill-sh.json", import.meta.url),
    "utf8",
  ),
);

const skillsmpSearchExchange = skillsmpFixture.exchanges.find(
  (exchange) => exchange.purpose === "search",
);
const skillsDirectoryRegistryExchange = skillsDirectoryFixture.exchanges.find(
  (exchange) => exchange.purpose === "search, registry endpoint",
);
const skillsDirectoryMissingKeyExchange = skillsDirectoryFixture.exchanges.find(
  (exchange) => exchange.purpose.includes("v1 endpoint without a key"),
);
const agentskillShSearchExchange = agentskillShFixture.exchanges.find(
  (exchange) => exchange.purpose === "search, main endpoint",
);

assert.ok(skillsmpSearchExchange);
assert.ok(skillsDirectoryRegistryExchange);
assert.ok(skillsDirectoryMissingKeyExchange);
assert.ok(agentskillShSearchExchange);

const SKILLS_SH_LISTING_ITEMS = [
  {
    name: "example-skill-1",
    source: "example-org-1/example-skills@example-skill-1",
    installs: 120,
  },
  {
    name: "example-skill-2",
    source: "example-org-2/example-skills@example-skill-2",
    installs: 45,
  },
];

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function manualTimer(expectedMs) {
  let callback;
  let calls = 0;
  let cleared = 0;
  let fired = false;
  return {
    get calls() {
      return calls;
    },
    get cleared() {
      return cleared;
    },
    get fired() {
      return fired;
    },
    startTimer(cb, ms) {
      assert.equal(ms, expectedMs);
      calls += 1;
      callback = cb;
      return () => {
        cleared += 1;
      };
    },
    fire() {
      assert.equal(calls, 1);
      assert.equal(fired, false);
      fired = true;
      callback();
    },
  };
}

async function flushMicrotasks(turns = 12) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function jsonResponse(status, body, headers = {}) {
  const normalizedHeaders = new Map(
    Object.entries(headers).map(([key, value]) => [
      key.toLowerCase(),
      String(value),
    ]),
  );
  return {
    status,
    headers: {
      get(name) {
        return normalizedHeaders.get(name.toLowerCase()) ?? null;
      },
    },
    async text() {
      return typeof body === "string" ? body : JSON.stringify(body);
    },
  };
}

function expectedSkip(source, reason, retryAt) {
  const messages = {
    timeout: "Source search timed out.",
    "bad-response": "Source returned an invalid response.",
    "limit-reached": "Source rate limit reached.",
    "sign-in-needed": "Source requires sign-in.",
  };
  return {
    source,
    reason,
    message: messages[reason],
    ...(retryAt === undefined ? {} : { retryAt }),
  };
}

function expectedCountForSource(source) {
  if (source === "skillsmp") {
    return skillsmpSearchExchange.response.body.data.skills.length;
  }
  if (source === "skills.sh") {
    return SKILLS_SH_LISTING_ITEMS.length;
  }
  if (source === "skills-directory") {
    return skillsDirectoryRegistryExchange.response.body.skills.length;
  }
  return agentskillShSearchExchange.response.body.data.length;
}

function responseForOutcome(source, mode) {
  if (source === "skillsmp") {
    if (mode === "listing") {
      return jsonResponse(
        skillsmpSearchExchange.response.status,
        structuredClone(skillsmpSearchExchange.response.body),
        skillsmpSearchExchange.response.headers,
      );
    }
    if (mode === "empty") {
      return jsonResponse(200, {
        success: true,
        data: {
          skills: [],
          pagination: { hasNext: false, total: 0, totalIsExact: true },
        },
      });
    }
    if (mode === "malformed") {
      return jsonResponse(200, {
        success: true,
        data: { unexpected: true },
      });
    }
    if (mode === "quota") {
      return jsonResponse(
        429,
        { error: { code: "DAILY_QUOTA_EXCEEDED" } },
        { "retry-after": "60" },
      );
    }
  }

  if (source === "skills.sh") {
    if (mode === "listing") {
      return structuredClone(SKILLS_SH_LISTING_ITEMS);
    }
    if (mode === "empty") {
      return [];
    }
    if (mode === "malformed") {
      return { notAnArray: true };
    }
  }

  if (source === "skills-directory") {
    if (mode === "listing") {
      return {
        kind: "registry",
        body: structuredClone(skillsDirectoryRegistryExchange.response.body),
      };
    }
    if (mode === "empty") {
      return {
        kind: "registry",
        body: {
          registry: "skillsdirectory",
          skills: [],
          pagination: { hasMore: false, total: 0 },
        },
      };
    }
    if (mode === "malformed") {
      return {
        kind: "registry",
        body: { registry: "unexpected", skills: "bad" },
      };
    }
    if (mode === "sign-in-needed") {
      return {
        kind: "main-api",
        response: structuredClone(skillsDirectoryMissingKeyExchange.response),
      };
    }
  }

  if (source === "agentskill.sh") {
    if (mode === "listing") {
      return jsonResponse(
        agentskillShSearchExchange.response.status,
        structuredClone(agentskillShSearchExchange.response.body),
        agentskillShSearchExchange.response.headers,
      );
    }
    if (mode === "empty") {
      return jsonResponse(200, {
        data: [],
        hasMore: false,
        total: 0,
        totalExact: true,
      });
    }
    if (mode === "malformed") {
      return jsonResponse(200, { unexpected: true });
    }
    if (mode === "quota") {
      return jsonResponse(
        429,
        { error: "rate_limited" },
        { "retry-after": "60" },
      );
    }
  }

  throw new Error(`Unsupported mode ${mode} for source ${source}`);
}

function createFixtureDirectoryAdapter(resolveBody) {
  return {
    source: "skills-directory",
    async search(_input, signal) {
      const payload = await resolveBody(signal);
      if (payload?.kind === "main-api") {
        return mapSkillsDirectoryMainApiResponse(payload.response);
      }
      return mapSkillsDirectoryRegistryResponse(payload?.body);
    },
  };
}

function buildFourSourceHarness(modesBySource, nowMs = NOW_MS) {
  const handles = new Map();

  for (const name of SOURCES) {
    handles.set(name, {
      mode: modesBySource[name],
      calls: 0,
      signals: [],
      gate: deferred(),
    });
  }

  const nextResponse = (name, signal) => {
    const handle = handles.get(name);
    handle.calls += 1;
    handle.signals.push(signal);
    if (handle.mode === "slow" || handle.mode === "slow-reject") {
      return handle.gate.promise;
    }
    return Promise.resolve(responseForOutcome(name, handle.mode));
  };

  const sources = [
    createSkillsmpConnector({
      now: () => nowMs,
      fetch: (_url, init) => nextResponse("skillsmp", init.signal),
    }),
    createSkillsShConnector({
      loadSearch: async () => (_query, _options) =>
        nextResponse("skills.sh", handles.get("skills.sh").lastSignal),
    }),
    createFixtureDirectoryAdapter((signal) =>
      nextResponse("skills-directory", signal),
    ),
    createAgentskillShConnector({
      now: () => nowMs,
      fetch: (_url, init) => nextResponse("agentskill.sh", init.signal),
    }),
  ];

  // Wrap skills.sh so its AbortSignal is recorded at search() entry, matching
  // the real SearchSource contract passed by searchAllSources.
  const originalSkillsSh = sources[1];
  sources[1] = {
    source: originalSkillsSh.source,
    search(input, signal) {
      handles.get("skills.sh").lastSignal = signal;
      return originalSkillsSh.search(input, signal);
    },
  };

  return { sources, handles };
}

function assertFreshAllListingResult(result) {
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(
    result.found.map((entry) => entry.source),
    SOURCES,
  );
  for (const entry of result.found) {
    assert.equal(entry.results.length, expectedCountForSource(entry.source));
    for (const row of entry.results) {
      assert.equal(row.source, entry.source);
    }
  }
}

test("rotates each of the four sources as slow alongside listing, empty, and malformed replies", async (t) => {
  const scenarios = [
    {
      slow: "skillsmp",
      listing: "skills.sh",
      empty: "skills-directory",
      malformed: "agentskill.sh",
    },
    {
      slow: "skills.sh",
      listing: "skills-directory",
      empty: "agentskill.sh",
      malformed: "skillsmp",
    },
    {
      slow: "skills-directory",
      listing: "agentskill.sh",
      empty: "skillsmp",
      malformed: "skills.sh",
    },
    {
      slow: "agentskill.sh",
      listing: "skillsmp",
      empty: "skills.sh",
      malformed: "skills-directory",
    },
  ];

  for (const scenario of scenarios) {
    await t.test(`slow=${scenario.slow}`, async () => {
      const modes = {
        [scenario.slow]: "slow",
        [scenario.listing]: "listing",
        [scenario.empty]: "empty",
        [scenario.malformed]: "malformed",
      };
      const timer = manualTimer(TIME_LIMIT_MS);
      const { sources, handles } = buildFourSourceHarness(modes);

      const pending = searchAllSources(sources, QUERY, {
        timeLimitMs: TIME_LIMIT_MS,
        startTimer: timer.startTimer,
      });

      await flushMicrotasks();
      assert.equal(timer.calls, 1);
      assert.equal(timer.fired, false);

      timer.fire();
      const result = await pending;
      const beforeLate = structuredClone(result);

      assert.equal(timer.cleared, 1);
      assert.equal(handles.get(scenario.slow).signals[0].aborted, true);
      assert.equal(handles.get(scenario.listing).signals[0].aborted, false);
      assert.equal(handles.get(scenario.empty).signals[0].aborted, false);
      assert.equal(handles.get(scenario.malformed).signals[0].aborted, false);

      const foundBySource = new Map(
        result.found.map((entry) => [entry.source, entry]),
      );
      assert.equal(foundBySource.size, 2);
      assert.equal(
        foundBySource.get(scenario.listing).results.length,
        expectedCountForSource(scenario.listing),
      );
      for (const row of foundBySource.get(scenario.listing).results) {
        assert.equal(row.source, scenario.listing);
      }
      assert.deepEqual(foundBySource.get(scenario.empty).results, []);
      assert.equal(foundBySource.get(scenario.empty).more, false);

      const skippedBySource = new Map(
        result.skipped.map((entry) => [entry.source, entry]),
      );
      assert.equal(skippedBySource.size, 2);
      assert.deepEqual(
        skippedBySource.get(scenario.slow),
        expectedSkip(scenario.slow, "timeout"),
      );
      assert.deepEqual(
        skippedBySource.get(scenario.malformed),
        expectedSkip(scenario.malformed, "bad-response"),
      );

      // Late settlement with valid listings must not alter the completed result.
      handles
        .get(scenario.slow)
        .gate.resolve(responseForOutcome(scenario.slow, "listing"));
      await flushMicrotasks();
      assert.deepEqual(result, beforeLate);

      // Fresh query succeeds across all four sources using the same instances.
      for (const name of SOURCES) {
        handles.get(name).mode = "listing";
      }
      const freshTimer = manualTimer(TIME_LIMIT_MS);
      const fresh = await searchAllSources(sources, QUERY, {
        timeLimitMs: TIME_LIMIT_MS,
        startTimer: freshTimer.startTimer,
      });
      assert.equal(freshTimer.fired, false);
      assert.equal(freshTimer.cleared, 1);
      assertFreshAllListingResult(fresh);
    });
  }
});

test("rotates each slow source alongside a listing source, an empty source, and a quota response", async (t) => {
  const scenarios = [
    {
      slow: "skillsmp",
      listing: "skills-directory",
      empty: "skills.sh",
      quota: "agentskill.sh",
    },
    {
      slow: "skills.sh",
      listing: "agentskill.sh",
      empty: "skills-directory",
      quota: "skillsmp",
    },
    {
      slow: "skills-directory",
      listing: "skills.sh",
      empty: "agentskill.sh",
      quota: "skillsmp",
    },
    {
      slow: "agentskill.sh",
      listing: "skills.sh",
      empty: "skills-directory",
      quota: "skillsmp",
    },
  ];

  for (const scenario of scenarios) {
    await t.test(`slow=${scenario.slow}, quota=${scenario.quota}`, async () => {
      const modes = {
        [scenario.slow]: "slow",
        [scenario.listing]: "listing",
        [scenario.empty]: "empty",
        [scenario.quota]: "quota",
      };
      const timer = manualTimer(TIME_LIMIT_MS);
      const { sources, handles } = buildFourSourceHarness(modes, NOW_MS);

      const pending = searchAllSources(sources, QUERY, {
        timeLimitMs: TIME_LIMIT_MS,
        startTimer: timer.startTimer,
      });

      await flushMicrotasks();
      timer.fire();
      const result = await pending;
      const beforeLate = structuredClone(result);

      assert.equal(timer.cleared, 1);
      assert.equal(handles.get(scenario.slow).signals[0].aborted, true);

      const foundBySource = new Map(
        result.found.map((entry) => [entry.source, entry]),
      );
      assert.equal(foundBySource.size, 2);
      assert.equal(
        foundBySource.get(scenario.listing).results.length,
        expectedCountForSource(scenario.listing),
      );
      for (const row of foundBySource.get(scenario.listing).results) {
        assert.equal(row.source, scenario.listing);
      }
      assert.deepEqual(foundBySource.get(scenario.empty).results, []);

      const skippedBySource = new Map(
        result.skipped.map((entry) => [entry.source, entry]),
      );
      assert.equal(skippedBySource.size, 2);
      assert.deepEqual(
        skippedBySource.get(scenario.slow),
        expectedSkip(scenario.slow, "timeout"),
      );
      assert.deepEqual(
        skippedBySource.get(scenario.quota),
        expectedSkip(scenario.quota, "limit-reached", NOW_MS + 60_000),
      );

      handles
        .get(scenario.slow)
        .gate.resolve(responseForOutcome(scenario.slow, "listing"));
      await flushMicrotasks();
      assert.deepEqual(result, beforeLate);

      for (const name of SOURCES) {
        handles.get(name).mode = "listing";
      }
      const freshTimer = manualTimer(TIME_LIMIT_MS);
      const fresh = await searchAllSources(sources, QUERY, {
        timeLimitMs: TIME_LIMIT_MS,
        startTimer: freshTimer.startTimer,
      });
      assert.equal(freshTimer.fired, false);
      assert.equal(freshTimer.cleared, 1);
      assertFreshAllListingResult(fresh);
    });
  }
});

test("survives late rejection after deadline and maps skills-directory 401 missing-key response", async () => {
  const timer = manualTimer(TIME_LIMIT_MS);
  const { sources, handles } = buildFourSourceHarness({
    skillsmp: "quota",
    "skills.sh": "listing",
    "skills-directory": "sign-in-needed",
    "agentskill.sh": "slow-reject",
  });

  const pending = searchAllSources(sources, QUERY, {
    timeLimitMs: TIME_LIMIT_MS,
    startTimer: timer.startTimer,
  });

  await flushMicrotasks();
  timer.fire();
  const result = await pending;
  const beforeLate = structuredClone(result);

  assert.equal(timer.cleared, 1);
  assert.deepEqual(
    result.found.map((entry) => entry.source),
    ["skills.sh"],
  );
  assert.equal(result.found[0].results.length, SKILLS_SH_LISTING_ITEMS.length);
  assert.deepEqual(result.skipped, [
    expectedSkip("skillsmp", "limit-reached", NOW_MS + 60_000),
    expectedSkip("skills-directory", "sign-in-needed"),
    expectedSkip("agentskill.sh", "timeout"),
  ]);

  // Late rejection must be absorbed cleanly without changing settled output.
  handles
    .get("agentskill.sh")
    .gate.reject(new Error("late synthetic transport failure"));
  await flushMicrotasks();
  assert.deepEqual(result, beforeLate);

  // Fresh query recovers cleanly across all four sources.
  for (const name of SOURCES) {
    handles.get(name).mode = "listing";
  }
  const freshTimer = manualTimer(TIME_LIMIT_MS);
  const fresh = await searchAllSources(sources, QUERY, {
    timeLimitMs: TIME_LIMIT_MS,
    startTimer: freshTimer.startTimer,
  });
  assert.equal(freshTimer.fired, false);
  assert.equal(freshTimer.cleared, 1);
  assertFreshAllListingResult(fresh);
});
