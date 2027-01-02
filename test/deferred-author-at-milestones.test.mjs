import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import { selectAuthorForMilestone } from "../packages/core/src/author-credit-milestone-selection.ts";
import { createAuthorDeferrals } from "../packages/core/src/author-deferrals.ts";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import { SettingsFileError } from "../packages/core/src/settings-file.ts";
import {
  newStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

const DEFERRALS_PATH = resolve(
  tmpdir(),
  "ct-deferred-author-at-milestones.json",
);

function createMemorySettingsFiles() {
  const contents = new Map();
  const locks = new Map();
  let failReplace = false;

  return {
    contents,
    set failReplace(value) {
      failReplace = value;
    },
    api: {
      async read(path) {
        return contents.get(path) ?? null;
      },
      async replace(path, text) {
        if (failReplace) throw new Error("synthetic write failure");
        contents.set(path, text);
      },
      async withLock(path, action) {
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((resolve) => {
          release = resolve;
        });
        locks.set(path, current);
        await previous;
        try {
          return await action();
        } finally {
          if (locks.get(path) === current) locks.delete(path);
          release();
        }
      },
    },
  };
}

function createMemoryStarStateFile(initial = {}) {
  let text = writeStarState({ ...newStarState, ...initial });
  let tail = Promise.resolve();

  return {
    get text() {
      return text;
    },
    file: {
      async read() {
        return text;
      },
      async replace(next) {
        text = next;
      },
      async withLock(action) {
        const previous = tail;
        let release;
        tail = new Promise((resolve) => {
          release = resolve;
        });
        await previous;
        try {
          return await action();
        } finally {
          release();
        }
      },
    },
  };
}

function createTimelineFixture(initialStarState = {}) {
  const deferralFiles = createMemorySettingsFiles();
  const starStore = createMemoryStarStateFile(initialStarState);
  const history = [];
  let step = 0;

  function nextTime() {
    step += 1;
    return {
      time: new Date(Date.UTC(2026, 11, 30, 12, 0, step)).toISOString(),
      round: step,
    };
  }

  function reopenDeferrals() {
    return createAuthorDeferrals({
      path: DEFERRALS_PATH,
      files: deferralFiles.api,
    });
  }

  function reopenCounter() {
    return openCommandReminderCount(starStore.file);
  }

  async function runCommand({
    events,
    origins = {},
    metadata,
    starred = [],
    ownOrganizations = [],
  }) {
    const command = { events, origins };
    history.push(command);

    const counter = reopenCounter();
    const commandResult = await counter.recordCommandBatch(events);
    const notNow = await reopenDeferrals().list();
    const facts = {
      history: history.slice(),
      metadata,
      starred,
      notNow,
      ownOrganizations,
    };
    const selection = selectAuthorForMilestone(commandResult, facts);
    return { commandResult, selection, notNow };
  }

  function loadEvent(id, kind = "skill", cause = "user") {
    const { time, round } = nextTime();
    return {
      type: "load",
      item: { kind, id },
      cause,
      time,
      round,
    };
  }

  function unloadEvent(id, kind = "skill") {
    const { time, round } = nextTime();
    return {
      type: "unload",
      item: { kind, id },
      time,
      round,
    };
  }

  return {
    deferralFiles,
    history,
    reopenDeferrals,
    reopenCounter,
    runCommand,
    loadEvent,
    unloadEvent,
  };
}

const ORIGINS = {
  alphaLint: { repo: "github.com/Alpha/skills", path: "skills/lint" },
  betaDocs: { repo: "beta/tools", path: "skills/docs" },
  carolChecks: { repo: "github.com/Carol/kits", path: "skills/checks" },
  daveAudit: { repo: "dave/audit", path: "skills/audit" },
  erinFmt: { repo: "erin/fmt", path: "skills/fmt" },
};

function makeMetadata(overrides = {}) {
  const base = [
    {
      repo: "alpha/skills",
      path: "skills/lint",
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
    {
      repo: "beta/tools",
      path: "skills/docs",
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
    {
      repo: "carol/kits",
      path: "skills/checks",
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
    {
      repo: "dave/audit",
      path: "skills/audit",
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
    {
      repo: "erin/fmt",
      path: "skills/fmt",
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
  ];
  return base.map((entry) => ({
    ...entry,
    ...(overrides[entry.repo] ?? {}),
  }));
}

test("reopened Not now queue governs milestones across competitor loss, Tool Belts arrival, star transition, and all-ineligible turn", async () => {
  const fixture = createTimelineFixture();
  let metadata = makeMetadata();
  let starred = [];
  let ownOrganizations = [];
  const milestones = [];

  async function runLoad(id, kind = "skill", cause = "user") {
    const out = await fixture.runCommand({
      events: [fixture.loadEvent(id, kind, cause)],
      origins: ORIGINS,
      metadata,
      starred,
      ownOrganizations,
    });
    if (out.commandResult.counted && out.selection.use % 5 === 0) {
      milestones.push({
        use: out.selection.use,
        rawMessage: out.commandResult.message,
        selection: out.selection,
      });
    }
    return out;
  }

  // Uses 1..4: alpha=2, beta=2 (all non-milestones stay silent).
  for (const [index, id] of [
    "alphaLint",
    "betaDocs",
    "alphaLint",
    "betaDocs",
  ].entries()) {
    const { selection } = await runLoad(id);
    assert.deepEqual(selection, {
      use: index + 1,
      message: null,
      author: null,
    });
  }

  // Use 5 (Tool Belts turn): alpha=3, beta=2.
  const use5 = await runLoad("alphaLint");
  assert.deepEqual(use5.selection, {
    use: 5,
    message: "ask-tool-belts",
    author: null,
  });

  // Uses 6..9: alpha=5, beta=4.
  for (const [offset, id] of [
    "alphaLint",
    "betaDocs",
    "alphaLint",
    "betaDocs",
  ].entries()) {
    const { selection } = await runLoad(id);
    assert.deepEqual(selection, {
      use: 6 + offset,
      message: null,
      author: null,
    });
  }

  // Use 10 (first author turn): alpha=6 leads beta=4, so alpha is chosen.
  const use10 = await runLoad("alphaLint");
  assert.deepEqual(use10.selection, {
    use: 10,
    message: "ask-author",
    author: { repo: "alpha/skills", loads: 6 },
  });

  // User clicks "Not now" on the most loaded repository; reopen to verify save.
  await fixture.reopenDeferrals().defer("github.com/ALPHA/SKILLS");
  assert.deepEqual(await fixture.reopenDeferrals().list(), ["alpha/skills"]);

  // Uses 11..14: alpha=8, beta=5, plus a tool-only use; ignored events do not advance uses.
  assert.deepEqual((await runLoad("alphaLint")).selection, {
    use: 11,
    message: null,
    author: null,
  });
  assert.deepEqual((await runLoad("betaDocs")).selection, {
    use: 12,
    message: null,
    author: null,
  });
  assert.deepEqual((await runLoad("alphaLint")).selection, {
    use: 13,
    message: null,
    author: null,
  });
  assert.deepEqual((await runLoad("tool:format", "tool")).selection, {
    use: 14,
    message: null,
    author: null,
  });

  const automaticReload = await runLoad("alphaLint", "skill", "automatic");
  assert.equal(automaticReload.commandResult.counted, false);
  assert.deepEqual(automaticReload.selection, {
    use: 14,
    message: null,
    author: null,
  });

  const unloadOut = await fixture.runCommand({
    events: [fixture.unloadEvent("alphaLint")],
    origins: ORIGINS,
    metadata,
    starred,
    ownOrganizations,
  });
  assert.equal(unloadOut.commandResult.counted, false);
  assert.deepEqual(unloadOut.selection, {
    use: 14,
    message: null,
    author: null,
  });

  // Use 15 (Tool Belts turn): a new eligible author (carol/kits) arrives on this turn.
  const use15 = await runLoad("carolChecks");
  assert.deepEqual(use15.selection, {
    use: 15,
    message: "ask-tool-belts",
    author: null,
  });

  // Before the next author turn, competitor beta/tools becomes ineligible (open flag),
  // even while alpha/skills (deferred) and beta/tools keep accumulating loads.
  metadata = makeMetadata({
    "beta/tools": { openFlag: true },
  });

  assert.deepEqual((await runLoad("alphaLint")).selection, {
    use: 16,
    message: null,
    author: null,
  });
  assert.deepEqual((await runLoad("betaDocs")).selection, {
    use: 17,
    message: null,
    author: null,
  });
  assert.deepEqual((await runLoad("alphaLint")).selection, {
    use: 18,
    message: null,
    author: null,
  });
  assert.deepEqual((await runLoad("tool:check", "tool")).selection, {
    use: 19,
    message: null,
    author: null,
  });

  // Use 20 (second author turn):
  // - alpha/skills (10 loads) is still deferred in the reopened Not now queue,
  // - beta/tools (6 loads) is now ineligible due to an open flag,
  // - carol/kits (1 load, arrived during use 15) is the only fresh eligible author.
  const use20 = await runLoad("tool:check", "tool");
  assert.deepEqual(use20.notNow, ["alpha/skills"]);
  assert.deepEqual(use20.selection, {
    use: 20,
    message: "ask-author",
    author: { repo: "carol/kits", loads: 1 },
  });

  // Defer carol/kits and verify reopened queue order.
  await fixture.reopenDeferrals().defer("CAROL/KITS");
  assert.deepEqual(await fixture.reopenDeferrals().list(), [
    "alpha/skills",
    "carol/kits",
  ]);

  // Transition to already-starred Tool Belts using next-fifth-use timing.
  const starNotice = await fixture.reopenCounter().recordStar("next-fifth-use");
  assert.equal(starNotice.message, null);
  assert.equal(starNotice.state.toolBeltsStarred, true);
  assert.equal(starNotice.state.thanked, false);

  // Uses 21..24: carol gains loads (carol=3), non-milestones stay silent.
  assert.deepEqual((await runLoad("carolChecks")).selection, {
    use: 21,
    message: null,
    author: null,
  });
  assert.deepEqual((await runLoad("carolChecks")).selection, {
    use: 22,
    message: null,
    author: null,
  });
  assert.deepEqual((await runLoad("tool:check", "tool")).selection, {
    use: 23,
    message: null,
    author: null,
  });
  assert.deepEqual((await runLoad("tool:check", "tool")).selection, {
    use: 24,
    message: null,
    author: null,
  });

  // Use 25 (transition milestone): emits thank instead of ask-tool-belts, no author selected.
  const use25 = await runLoad("tool:check", "tool");
  assert.deepEqual(use25.selection, {
    use: 25,
    message: "thank",
    author: null,
  });

  // Uses 26..29.
  for (let expectedUse = 26; expectedUse <= 29; expectedUse += 1) {
    assert.deepEqual((await runLoad("tool:check", "tool")).selection, {
      use: expectedUse,
      message: null,
      author: null,
    });
  }

  // Use 30 (first credit-author turn): all eligible authors are deferred, so queue head wraps to alpha/skills.
  const use30 = await runLoad("tool:check", "tool");
  assert.deepEqual(use30.notNow, ["alpha/skills", "carol/kits"]);
  assert.deepEqual(use30.selection, {
    use: 30,
    message: "credit-author",
    author: { repo: "alpha/skills", loads: 10 },
  });

  // Defer alpha/skills again; reopened queue rotates carol/kits to the front.
  await fixture.reopenDeferrals().defer("alpha/skills");
  assert.deepEqual(await fixture.reopenDeferrals().list(), [
    "carol/kits",
    "alpha/skills",
  ]);

  // Uses 31..34.
  for (let expectedUse = 31; expectedUse <= 34; expectedUse += 1) {
    assert.deepEqual((await runLoad("tool:check", "tool")).selection, {
      use: expectedUse,
      message: null,
      author: null,
    });
  }

  // Use 35 (credit-author continues past use 30 once Tool Belts is starred): carol/kits is now queue head.
  const use35 = await runLoad("tool:check", "tool");
  assert.deepEqual(use35.notNow, ["carol/kits", "alpha/skills"]);
  assert.deepEqual(use35.selection, {
    use: 35,
    message: "credit-author",
    author: { repo: "carol/kits", loads: 3 },
  });

  // Before use 40, every loaded repository becomes private, own, or already starred.
  metadata = makeMetadata({
    "beta/tools": { visibility: "private", openFlag: false },
  });
  starred = ["github.com/ALPHA/SKILLS"];
  ownOrganizations = [{ login: "Carol", membership: "confirmed" }];

  for (let expectedUse = 36; expectedUse <= 39; expectedUse += 1) {
    assert.deepEqual((await runLoad("tool:check", "tool")).selection, {
      use: expectedUse,
      message: null,
      author: null,
    });
  }

  // Use 40 (credit-author turn with only private, own, or already-starred candidates): no message or author.
  const use40 = await runLoad("tool:check", "tool");
  assert.equal(use40.commandResult.message, "credit-author");
  assert.deepEqual(use40.selection, {
    use: 40,
    message: null,
    author: null,
  });
  assert.deepEqual(await fixture.reopenDeferrals().list(), [
    "carol/kits",
    "alpha/skills",
  ]);

  assert.deepEqual(milestones, [
    {
      use: 5,
      rawMessage: "ask-tool-belts",
      selection: { use: 5, message: "ask-tool-belts", author: null },
    },
    {
      use: 10,
      rawMessage: "ask-author",
      selection: {
        use: 10,
        message: "ask-author",
        author: { repo: "alpha/skills", loads: 6 },
      },
    },
    {
      use: 15,
      rawMessage: "ask-tool-belts",
      selection: { use: 15, message: "ask-tool-belts", author: null },
    },
    {
      use: 20,
      rawMessage: "ask-author",
      selection: {
        use: 20,
        message: "ask-author",
        author: { repo: "carol/kits", loads: 1 },
      },
    },
    {
      use: 25,
      rawMessage: "thank",
      selection: { use: 25, message: "thank", author: null },
    },
    {
      use: 30,
      rawMessage: "credit-author",
      selection: {
        use: 30,
        message: "credit-author",
        author: { repo: "alpha/skills", loads: 10 },
      },
    },
    {
      use: 35,
      rawMessage: "credit-author",
      selection: {
        use: 35,
        message: "credit-author",
        author: { repo: "carol/kits", loads: 3 },
      },
    },
    {
      use: 40,
      rawMessage: "credit-author",
      selection: { use: 40, message: null, author: null },
    },
  ]);
});

test("straight-away Tool Belts star switches the fifth use to credit-author while honoring reopened deferrals and exclusions", async () => {
  const fixture = createTimelineFixture();
  let metadata = makeMetadata();

  async function runLoad(id, kind = "skill") {
    return fixture.runCommand({
      events: [fixture.loadEvent(id, kind, "user")],
      origins: ORIGINS,
      metadata,
      starred: [],
      ownOrganizations: [],
    });
  }

  // Reach use 10 with alpha=6, beta=4.
  for (const id of [
    "alphaLint",
    "betaDocs",
    "alphaLint",
    "betaDocs",
    "alphaLint",
    "betaDocs",
    "alphaLint",
    "betaDocs",
    "alphaLint",
    "alphaLint",
  ]) {
    await runLoad(id);
  }

  // Defer alpha/skills and immediately star Tool Belts (straight-away thanks).
  await fixture.reopenDeferrals().defer("alpha/skills");
  const noticed = await fixture.reopenCounter().recordStar("straight-away");
  assert.equal(noticed.message, "thank");
  assert.equal(noticed.state.toolBeltsStarred, true);
  assert.equal(noticed.state.thanked, true);

  // Competitor beta/tools becomes overridden before use 15, leaving only deferred alpha/skills.
  metadata = makeMetadata({
    "beta/tools": { overridden: true },
  });

  for (let i = 0; i < 4; i += 1) {
    const out = await runLoad("tool:check", "tool");
    assert.deepEqual(out.selection, {
      use: 11 + i,
      message: null,
      author: null,
    });
  }

  // Use 15 is now a credit-author turn; with beta overridden and no fresh author, deferred alpha wraps around.
  const use15 = await runLoad("tool:check", "tool");
  assert.deepEqual(use15.notNow, ["alpha/skills"]);
  assert.deepEqual(use15.selection, {
    use: 15,
    message: "credit-author",
    author: { repo: "alpha/skills", loads: 6 },
  });

  // A fresh eligible author arrives on use 20 itself and takes precedence over deferred alpha/skills.
  for (let i = 0; i < 4; i += 1) {
    await runLoad("tool:check", "tool");
  }
  const use20 = await runLoad("carolChecks");
  assert.deepEqual(use20.selection, {
    use: 20,
    message: "credit-author",
    author: { repo: "carol/kits", loads: 1 },
  });
});

test("ask-author milestone suppresses output when every candidate is private, own, starred, flagged, or overridden", async (t) => {
  await t.test(
    "mixed private, own, starred, flagged, and overridden candidates",
    async () => {
      const fixture = createTimelineFixture();
      await fixture.reopenDeferrals().defer("alpha/skills");
      await fixture.reopenDeferrals().defer("carol/kits");

      const metadata = makeMetadata({
        "alpha/skills": { visibility: "private" },
        "dave/audit": { openFlag: true },
        "erin/fmt": { overridden: true },
      });
      const starred = ["github.com/CAROL/KITS"];
      const ownOrganizations = [{ login: "Beta", membership: "confirmed" }];

      const ids = [
        "alphaLint",
        "betaDocs",
        "carolChecks",
        "daveAudit",
        "erinFmt",
        "alphaLint",
        "betaDocs",
        "carolChecks",
        "daveAudit",
        "erinFmt",
      ];
      let last;
      for (const id of ids) {
        last = await fixture.runCommand({
          events: [fixture.loadEvent(id, "skill", "user")],
          origins: ORIGINS,
          metadata,
          starred,
          ownOrganizations,
        });
      }

      assert.equal(last.commandResult.message, "ask-author");
      assert.deepEqual(last.selection, {
        use: 10,
        message: null,
        author: null,
      });
      assert.deepEqual(await fixture.reopenDeferrals().list(), [
        "alpha/skills",
        "carol/kits",
      ]);
    },
  );

  await t.test("every loaded author repo is already starred", async () => {
    const fixture = createTimelineFixture();
    await fixture.reopenDeferrals().defer("alpha/skills");

    const metadata = makeMetadata();
    const starred = ["alpha/skills", "github.com/BETA/TOOLS"];
    let last;
    for (let i = 0; i < 10; i += 1) {
      last = await fixture.runCommand({
        events: [fixture.loadEvent(i % 2 === 0 ? "alphaLint" : "betaDocs")],
        origins: ORIGINS,
        metadata,
        starred,
        ownOrganizations: [],
      });
    }

    assert.equal(last.commandResult.message, "ask-author");
    assert.deepEqual(last.selection, { use: 10, message: null, author: null });
  });
});

test("failed deferral writes and damaged queue files do not alter saved order or corrupt milestone selection", async () => {
  const fixture = createTimelineFixture();
  const metadata = makeMetadata();

  await fixture.reopenDeferrals().defer("alpha/skills");
  const savedBefore = fixture.deferralFiles.contents.get(DEFERRALS_PATH);

  // Refused invalid repo name leaves saved queue unchanged.
  await assert.rejects(
    fixture.reopenDeferrals().defer("not a valid repo"),
    TypeError,
  );
  assert.equal(fixture.deferralFiles.contents.get(DEFERRALS_PATH), savedBefore);

  // Synthetic write failure leaves saved queue unchanged.
  fixture.deferralFiles.failReplace = true;
  await assert.rejects(
    fixture.reopenDeferrals().defer("beta/tools"),
    /synthetic write failure/,
  );
  fixture.deferralFiles.failReplace = false;
  assert.equal(fixture.deferralFiles.contents.get(DEFERRALS_PATH), savedBefore);
  assert.deepEqual(await fixture.reopenDeferrals().list(), ["alpha/skills"]);

  // Reach use 10: alpha=6, beta=4; saved deferral still routes choice to beta/tools without mutating inputs.
  let last;
  for (const id of [
    "alphaLint",
    "betaDocs",
    "alphaLint",
    "betaDocs",
    "alphaLint",
    "betaDocs",
    "alphaLint",
    "betaDocs",
    "alphaLint",
    "alphaLint",
  ]) {
    last = await fixture.runCommand({
      events: [fixture.loadEvent(id)],
      origins: ORIGINS,
      metadata,
      starred: [],
      ownOrganizations: [],
    });
  }
  assert.deepEqual(last.selection, {
    use: 10,
    message: "ask-author",
    author: { repo: "beta/tools", loads: 4 },
  });

  // Damaged deferral file rejects instead of silently discarding Not now history.
  const damaged = '{"format":1,"value":["alpha/skills",123]}\n';
  fixture.deferralFiles.contents.set(DEFERRALS_PATH, damaged);
  await assert.rejects(fixture.reopenDeferrals().list(), SettingsFileError);
  assert.equal(fixture.deferralFiles.contents.get(DEFERRALS_PATH), damaged);
});
