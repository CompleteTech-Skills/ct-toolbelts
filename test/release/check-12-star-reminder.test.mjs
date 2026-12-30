import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  chooseAuthor,
  sayNotNow,
} from "../../packages/core/src/star-author.ts";
import {
  checkStar,
  countsAsStarred,
  requestText,
  shouldAskPermission,
} from "../../packages/core/src/star-check.ts";
import {
  countCommand,
  messageForUse,
  newStarState,
  noticeStar,
  readStarState,
  writeStarState,
} from "../../packages/core/src/star-message.ts";
import { tempDir } from "./samples.mjs";

const FIXED_TIME = "2026-12-30T12:00:00.000Z";
const TOOL_BELTS_REPO = "CompleteTech-Skills/ct-toolbelts";
const FAKE_TOKEN = "gho_fake_offline_token_for_test";

function userLoadEvent(id = "alpha-skill", round = 1) {
  return {
    type: "load",
    item: { kind: "skill", id },
    cause: "user",
    time: FIXED_TIME,
    round,
  };
}

function autoLoadEvent(id = "alpha-skill", round = 1) {
  return {
    type: "load",
    item: { kind: "skill", id },
    cause: "automatic",
    time: FIXED_TIME,
    round,
  };
}

function unloadEvent(id = "alpha-skill", round = 1) {
  return {
    type: "unload",
    item: { kind: "skill", id },
    time: FIXED_TIME,
    round,
  };
}

function useItemEvent(id = "alpha-skill", round = 1) {
  return {
    type: "use",
    item: { kind: "skill", id },
    time: FIXED_TIME,
    round,
  };
}

function roundEndEvent(round = 1) {
  return {
    type: "round-end",
    time: FIXED_TIME,
    round,
  };
}

function skill(overrides = {}) {
  return {
    repo: "github.com/alice/alpha-skills",
    path: "skills/alpha",
    loads: 1,
    visibility: "public",
    openFlag: false,
    overridden: false,
    ...overrides,
  };
}

function makeRecordingFetch(responder) {
  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return responder(String(url), init, calls.length);
  };
  return { calls, fakeFetch };
}

test("uses 5, 15 and 25 name Tool Belts; 10, 20 and 30 name an author", () => {
  const skills = [
    skill({ repo: "github.com/alice/alpha-skills", loads: 7 }),
    skill({ repo: "github.com/bob/beta-skills", loads: 3 }),
  ];

  let state = { ...newStarState };
  const shown = [];

  for (let use = 1; use <= 30; use += 1) {
    const counted = countCommand(state, [userLoadEvent("alpha-skill", use)]);
    assert.equal(counted.counted, true);
    state = counted.state;
    assert.equal(state.uses, use);

    const picked = messageForUse(state);
    state = picked.state;

    if (picked.message !== null) {
      shown.push({ use, message: picked.message });
    }

    if (use === 5 || use === 15 || use === 25) {
      assert.equal(picked.message, "ask-tool-belts");
      assert.equal(
        requestText("not-starred", "Star Tool Belts on GitHub"),
        "Star Tool Belts on GitHub",
      );
    } else if (use === 10 || use === 20 || use === 30) {
      assert.equal(picked.message, "ask-author");
      const author = chooseAuthor({
        skills,
        starred: [],
        notNow: [],
        ownOrganizations: [],
      });
      assert.deepEqual(author, { repo: "alice/alpha-skills", loads: 7 });
    } else {
      assert.equal(picked.message, null, `expected silence on use ${use}`);
    }
  }

  assert.deepEqual(shown, [
    { use: 5, message: "ask-tool-belts" },
    { use: 10, message: "ask-author" },
    { use: 15, message: "ask-tool-belts" },
    { use: 20, message: "ask-author" },
    { use: 25, message: "ask-tool-belts" },
    { use: 30, message: "ask-author" },
  ]);

  // Past use 30 without a star, reminders stop.
  for (let use = 31; use <= 35; use += 1) {
    state = countCommand(state, [userLoadEvent("alpha-skill", use)]).state;
    const picked = messageForUse(state);
    state = picked.state;
    assert.equal(picked.message, null);
  }
});

test("the author is the most used unstarred one", async () => {
  const skills = [
    skill({
      repo: "github.com/alice/alpha-skills",
      path: "skills/one",
      loads: 5,
    }),
    skill({
      repo: "github.com/alice/alpha-skills",
      path: "skills/two",
      loads: 4,
    }),
    skill({
      repo: "github.com/bob/beta-skills",
      path: "skills/one",
      loads: 6,
    }),
    skill({
      repo: "github.com/carol/gamma-skills",
      path: "skills/one",
      loads: 2,
    }),
  ];

  // Alice has 5 + 4 = 9 loads, beating Bob (6) and Carol (2).
  assert.deepEqual(
    chooseAuthor({ skills, starred: [], notNow: [], ownOrganizations: [] }),
    { repo: "alice/alpha-skills", loads: 9 },
  );

  // Confirm via fake GitHub check that Alice is starred; Bob becomes the choice.
  const { calls, fakeFetch } = makeRecordingFetch(
    async () => new Response(null, { status: 204 }),
  );
  const answer = await checkStar({
    repo: "alice/alpha-skills",
    permission: "granted",
    getToken: async () => FAKE_TOKEN,
    fetch: fakeFetch,
    timeoutMs: 1_000,
  });
  assert.equal(answer, "starred");
  assert.equal(calls.length, 1);

  const starred = countsAsStarred(answer, false) ? ["alice/alpha-skills"] : [];
  assert.deepEqual(
    chooseAuthor({ skills, starred, notNow: [], ownOrganizations: [] }),
    { repo: "bob/beta-skills", loads: 6 },
  );
});

test("not now moves the author to the back of the line", () => {
  const skills = [
    skill({ repo: "github.com/alice/alpha-skills", loads: 10 }),
    skill({ repo: "github.com/bob/beta-skills", loads: 5 }),
    skill({ repo: "github.com/carol/gamma-skills", loads: 2 }),
  ];

  let notNow = [];

  const first = chooseAuthor({
    skills,
    starred: [],
    notNow,
    ownOrganizations: [],
  });
  assert.equal(first?.repo, "alice/alpha-skills");

  notNow = sayNotNow(notNow, first.repo);
  const second = chooseAuthor({
    skills,
    starred: [],
    notNow,
    ownOrganizations: [],
  });
  assert.equal(second?.repo, "bob/beta-skills");

  notNow = sayNotNow(notNow, second.repo);
  const third = chooseAuthor({
    skills,
    starred: [],
    notNow,
    ownOrganizations: [],
  });
  assert.equal(third?.repo, "carol/gamma-skills");

  // Once every author has been deferred, the earliest deferred one returns first.
  notNow = sayNotNow(notNow, third.repo);
  assert.deepEqual(notNow, [
    "alice/alpha-skills",
    "bob/beta-skills",
    "carol/gamma-skills",
  ]);
  const wrapped = chooseAuthor({
    skills,
    starred: [],
    notNow,
    ownOrganizations: [],
  });
  assert.equal(wrapped?.repo, "alice/alpha-skills");

  // Saying "not now" again moves that author to the back of the queue.
  notNow = sayNotNow(notNow, wrapped.repo);
  assert.deepEqual(notNow, [
    "bob/beta-skills",
    "carol/gamma-skills",
    "alice/alpha-skills",
  ]);
  assert.equal(
    chooseAuthor({ skills, starred: [], notNow, ownOrganizations: [] })?.repo,
    "bob/beta-skills",
  );
});

test("after the star, thanks comes once and then only authors", async (t) => {
  for (const timing of ["straight-away", "next-fifth-use"]) {
    await t.test(`timing: ${timing}`, async () => {
      let state = { ...newStarState };
      const messages = [];

      // Advance to use 5 and show the Tool Belts reminder.
      for (let use = 1; use <= 5; use += 1) {
        state = countCommand(state, [userLoadEvent("alpha-skill", use)]).state;
        const picked = messageForUse(state);
        state = picked.state;
        if (picked.message !== null) messages.push(picked.message);
      }
      assert.deepEqual(messages, ["ask-tool-belts"]);

      // Simulate detecting the star on Tool Belts via read-only check.
      const { fakeFetch } = makeRecordingFetch(
        async () => new Response(null, { status: 204 }),
      );
      const answer = await checkStar({
        repo: TOOL_BELTS_REPO,
        permission: "granted",
        getToken: async () => FAKE_TOKEN,
        fetch: fakeFetch,
        timeoutMs: 1_000,
      });
      assert.equal(countsAsStarred(answer, false), true);

      const noticed = noticeStar(state, timing);
      state = noticed.state;
      if (noticed.message !== null) messages.push(noticed.message);

      // Continue through use 30.
      for (let use = 6; use <= 30; use += 1) {
        state = countCommand(state, [userLoadEvent("alpha-skill", use)]).state;
        const picked = messageForUse(state);
        state = picked.state;
        if (picked.message !== null) messages.push(picked.message);
      }

      const afterFirstAsk = messages.slice(1);
      const thankCount = afterFirstAsk.filter((m) => m === "thank").length;
      assert.equal(thankCount, 1);

      const thankIndex = afterFirstAsk.indexOf("thank");
      const afterThank = afterFirstAsk.slice(thankIndex + 1);
      assert.ok(afterThank.length > 0);
      assert.ok(afterThank.every((m) => m === "credit-author"));
    });
  }
});

test("don't ask again stops it for good", async (t) => {
  const dir = await tempDir(t);
  const statePath = path.join(dir, "star-state.json");

  let state = { ...newStarState, uses: 4, dontAskAgain: true };
  await writeFile(statePath, writeStarState(state), "utf8");

  // Simulate a restart from the stored state on disk.
  const raw = await readFile(statePath, "utf8");
  state = readStarState(raw);
  assert.equal(state.dontAskAgain, true);
  assert.equal(state.uses, 4);

  for (let use = 5; use <= 30; use += 1) {
    state = countCommand(state, [userLoadEvent("alpha-skill", use)]).state;
    const picked = messageForUse(state);
    state = picked.state;
    assert.equal(picked.message, null, `expected silence on use ${use}`);
  }

  for (const timing of ["straight-away", "next-fifth-use"]) {
    const noticed = noticeStar(state, timing);
    state = noticed.state;
    assert.equal(noticed.message, null);
  }

  // Persist again and verify a second restart stays silent.
  await writeFile(statePath, writeStarState(state), "utf8");
  const restarted = readStarState(await readFile(statePath, "utf8"));
  assert.equal(restarted.dontAskAgain, true);
  assert.equal(messageForUse(restarted).message, null);
});

test("loading counts; unloading, searching and automatic loads do not", () => {
  let state = { ...newStarState };

  const nonCounting = [
    ["unload", [unloadEvent("alpha-skill", 1)]],
    ["search (no load event)", []],
    ["automatic load", [autoLoadEvent("alpha-skill", 1)]],
    ["use event", [useItemEvent("alpha-skill", 1)]],
    ["round-end", [roundEndEvent(1)]],
    [
      "combined non-load events",
      [autoLoadEvent("a", 1), unloadEvent("a", 1), roundEndEvent(1)],
    ],
  ];

  for (const [label, events] of nonCounting) {
    const result = countCommand(state, events);
    assert.equal(result.counted, false, `${label} must not count`);
    assert.equal(result.state.uses, 0, `${label} must not change uses`);
    state = result.state;
  }

  // Only explicit user loads increment the count.
  const firstLoad = countCommand(state, [userLoadEvent("alpha-skill", 2)]);
  assert.equal(firstLoad.counted, true);
  assert.equal(firstLoad.state.uses, 1);
  state = firstLoad.state;

  // Mixing a user load with an automatic load and unload counts once.
  const mixed = countCommand(state, [
    autoLoadEvent("helper", 3),
    userLoadEvent("beta-skill", 3),
    unloadEvent("alpha-skill", 3),
  ]);
  assert.equal(mixed.counted, true);
  assert.equal(mixed.state.uses, 2);
});

test("skipped authors", () => {
  const ownOrganizations = [{ login: "my-company", membership: "confirmed" }];
  const eligible = skill({
    repo: "github.com/carol/gamma-skills",
    path: "skills/clean",
    loads: 1,
    visibility: "public",
    openFlag: false,
    overridden: false,
  });

  const disallowed = [
    skill({
      repo: "github.com/my-company/internal-skills",
      path: "skills/org",
      loads: 50,
    }),
    skill({
      repo: "github.com/dave/private-skills",
      path: "skills/secret",
      loads: 40,
      visibility: "private",
    }),
    skill({
      repo: "github.com/eve/flagged-skills",
      path: "skills/flagged",
      loads: 30,
      openFlag: true,
    }),
    skill({
      repo: "github.com/frank/overridden-skills",
      path: "skills/overridden",
      loads: 20,
      overridden: true,
    }),
    skill({
      repo: "github.com/CompleteTech-Skills/ct-toolbelts",
      path: "skills/self",
      loads: 100,
    }),
  ];

  // With only disallowed skills, nobody is chosen.
  assert.equal(
    chooseAuthor({
      skills: disallowed,
      starred: [],
      notNow: [],
      ownOrganizations,
    }),
    null,
  );

  // Adding one clean public skill selects only that author.
  assert.deepEqual(
    chooseAuthor({
      skills: [...disallowed, eligible],
      starred: [],
      notNow: [],
      ownOrganizations,
    }),
    { repo: "carol/gamma-skills", loads: 1 },
  );
});

test("every author starred means silence on the author's turn", async () => {
  const skills = [
    skill({ repo: "github.com/alice/alpha-skills", loads: 5 }),
    skill({ repo: "github.com/bob/beta-skills", loads: 4 }),
  ];

  let state = { ...newStarState, uses: 9 };
  state = countCommand(state, [userLoadEvent("alpha-skill", 10)]).state;
  const picked = messageForUse(state);
  assert.equal(picked.message, "ask-author");

  const starred = ["alice/alpha-skills", "bob/beta-skills"];
  assert.equal(
    chooseAuthor({ skills, starred, notNow: [], ownOrganizations: [] }),
    null,
  );

  const { fakeFetch } = makeRecordingFetch(
    async () => new Response(null, { status: 204 }),
  );
  const answer = await checkStar({
    repo: "alice/alpha-skills",
    permission: "granted",
    getToken: async () => FAKE_TOKEN,
    fetch: fakeFetch,
    timeoutMs: 1_000,
  });
  assert.equal(answer, "starred");
  assert.equal(requestText(answer, "Star alice/alpha-skills"), null);
});

test("no permission means no request to GitHub", async () => {
  const { calls, fakeFetch } = makeRecordingFetch(
    async () => new Response(null, { status: 204 }),
  );

  // Permission not yet asked: ask first, make no request.
  assert.equal(shouldAskPermission("not-asked"), true);
  const notAsked = await checkStar({
    repo: TOOL_BELTS_REPO,
    permission: "not-asked",
    getToken: async () => FAKE_TOKEN,
    fetch: fakeFetch,
    timeoutMs: 1_000,
  });
  assert.equal(notAsked, "unknown");
  assert.equal(calls.length, 0);

  // Permission denied: do not ask again, make no request.
  assert.equal(shouldAskPermission("denied"), false);
  const denied = await checkStar({
    repo: TOOL_BELTS_REPO,
    permission: "denied",
    getToken: async () => FAKE_TOKEN,
    fetch: fakeFetch,
    timeoutMs: 1_000,
  });
  assert.equal(denied, "unknown");
  assert.equal(calls.length, 0);

  // Without a sign-in token, no request is made and clicking counts as starred.
  assert.equal(shouldAskPermission("granted"), false);
  const signedOut = await checkStar({
    repo: TOOL_BELTS_REPO,
    permission: "granted",
    getToken: async () => null,
    fetch: fakeFetch,
    timeoutMs: 1_000,
  });
  assert.equal(signedOut, "unknown");
  assert.equal(calls.length, 0);
  assert.equal(countsAsStarred(signedOut, true), true);
  assert.equal(countsAsStarred(signedOut, false), false);
  assert.equal(countsAsStarred("not-starred", true), false);
});

test("nothing is ever starred for the user", async () => {
  const statuses = [204, 404, 500];
  let index = 0;
  const { calls, fakeFetch } = makeRecordingFetch(async () => {
    const status = statuses[index % statuses.length];
    index += 1;
    return new Response(null, { status });
  });

  const answers = [];
  for (const repo of [
    TOOL_BELTS_REPO,
    "alice/alpha-skills",
    "bob/beta-skills",
  ]) {
    answers.push(
      await checkStar({
        repo,
        permission: "granted",
        getToken: async () => FAKE_TOKEN,
        fetch: fakeFetch,
        timeoutMs: 1_000,
      }),
    );
  }

  assert.deepEqual(answers, ["starred", "not-starred", "unknown"]);
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(call.init.method, "GET");
    assert.equal(call.init.redirect, "manual");
    assert.equal(call.init.body, undefined);
    assert.ok(call.url.startsWith("https://api.github.com/user/starred/"));
  }
});

test("the count is never sent", async () => {
  const state = { ...newStarState, uses: 1337 };
  const { calls, fakeFetch } = makeRecordingFetch(
    async () => new Response(null, { status: 404 }),
  );

  // Pick a message for the count, then check both repos.
  messageForUse(state);
  await checkStar({
    repo: TOOL_BELTS_REPO,
    permission: "granted",
    getToken: async () => FAKE_TOKEN,
    fetch: fakeFetch,
    timeoutMs: 1_000,
  });
  await checkStar({
    repo: "alice/alpha-skills",
    permission: "granted",
    getToken: async () => FAKE_TOKEN,
    fetch: fakeFetch,
    timeoutMs: 1_000,
  });

  assert.equal(calls.length, 2);
  for (const call of calls) {
    const serialized = JSON.stringify({
      url: call.url,
      method: call.init.method,
      headers: call.init.headers,
      body: call.init.body ?? null,
    });
    assert.ok(!serialized.includes("1337"));
    assert.ok(!serialized.includes("toolBeltsStarred"));
    assert.ok(!serialized.includes("dontAskAgain"));
    assert.ok(!serialized.includes("thanked"));
  }
});
