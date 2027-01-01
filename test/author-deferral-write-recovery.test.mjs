import assert from "node:assert/strict";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chooseAuthorFromHistory } from "../packages/core/src/author-load-history.ts";
import { createAuthorDeferrals } from "../packages/core/src/author-deferrals.ts";

function memoryFiles(initialText) {
  let text = initialText;
  let replaceMode = "normal";
  const locks = new Map();
  return {
    set replaceMode(value) {
      replaceMode = value;
    },
    api: {
      async read() {
        return text;
      },
      async replace(_path, nextText) {
        if (replaceMode === "before") {
          throw new Error("synthetic failure before replacement");
        }
        text = nextText;
        if (replaceMode === "after") {
          throw new Error("synthetic failure after durable replacement");
        }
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

function openDeferrals(files) {
  return createAuthorDeferrals({
    path: join(tmpdir(), "ct-author-deferral-write-recovery.json"),
    files: files.api,
  });
}

function load(id) {
  return {
    type: "load",
    item: { kind: "skill", id },
    cause: "user",
    time: "2026-12-30T12:00:00.000Z",
    round: 1,
  };
}

const origins = {
  leader: { repo: "lead/repo", path: "skills/main" },
  runnerA: { repo: "alpha/repo", path: "skills/a" },
  runnerB: { repo: "beta/repo", path: "skills/b" },
  private: { repo: "hidden/repo", path: "skills/private" },
};

const history = [
  {
    events: [
      ...Array.from({ length: 6 }, () => load("leader")),
      ...Array.from({ length: 3 }, () => load("runnerA")),
      ...Array.from({ length: 3 }, () => load("runnerB")),
      ...Array.from({ length: 20 }, () => load("private")),
    ],
    origins,
  },
];

const metadata = [
  {
    repo: "lead/repo",
    path: "skills/main",
    visibility: "public",
    openFlag: false,
    overridden: false,
  },
  {
    repo: "alpha/repo",
    path: "skills/a",
    visibility: "public",
    openFlag: false,
    overridden: false,
  },
  {
    repo: "beta/repo",
    path: "skills/b",
    visibility: "public",
    openFlag: false,
    overridden: false,
  },
  {
    repo: "hidden/repo",
    path: "skills/private",
    visibility: "private",
    openFlag: false,
    overridden: false,
  },
];

const initialOrder = [
  "alpha/repo",
  "unrelated/one",
  "lead/repo",
  "unrelated/two",
];

function select(notNow, currentMetadata = metadata) {
  return chooseAuthorFromHistory({
    history,
    metadata: currentMetadata,
    starred: [],
    notNow,
    ownOrganizations: [],
  });
}

test("failed Not now writes recover from the order persisted across reopened sessions", async () => {
  assert.deepEqual(select([]), { repo: "lead/repo", loads: 6 });

  const beforeFiles = memoryFiles(
    JSON.stringify({ format: 1, value: initialOrder }),
  );
  const before = openDeferrals(beforeFiles);
  beforeFiles.replaceMode = "before";
  await assert.rejects(
    before.defer("GITHUB.COM/LEAD/REPO"),
    /before replacement/,
  );

  beforeFiles.replaceMode = "normal";
  const beforeReopened = openDeferrals(beforeFiles);
  assert.deepEqual(await beforeReopened.list(), initialOrder);
  assert.deepEqual(select(await beforeReopened.list()), {
    repo: "beta/repo",
    loads: 3,
  });

  await beforeReopened.defer("lead/repo");
  const afterBeforeRetry = await openDeferrals(beforeFiles).list();
  assert.deepEqual(afterBeforeRetry, [
    "alpha/repo",
    "unrelated/one",
    "unrelated/two",
    "lead/repo",
  ]);
  assert.deepEqual(select(afterBeforeRetry), { repo: "beta/repo", loads: 3 });

  const afterFiles = memoryFiles(
    JSON.stringify({ format: 1, value: initialOrder }),
  );
  const after = openDeferrals(afterFiles);
  afterFiles.replaceMode = "after";
  await assert.rejects(after.defer("lead/repo"), /after durable replacement/);

  afterFiles.replaceMode = "normal";
  const afterReopened = openDeferrals(afterFiles);
  const durableOrder = await afterReopened.list();
  assert.deepEqual(durableOrder, [
    "alpha/repo",
    "unrelated/one",
    "unrelated/two",
    "lead/repo",
  ]);
  assert.deepEqual(select(durableOrder), { repo: "beta/repo", loads: 3 });

  await afterReopened.defer("GITHUB.COM/LEAD/REPO");
  const afterRetry = await openDeferrals(afterFiles).list();
  assert.deepEqual(afterRetry, durableOrder);
  assert.deepEqual(afterRetry.filter((repo) => repo === "lead/repo").length, 1);
  assert.deepEqual(
    afterRetry.filter((repo) => repo.startsWith("unrelated/")),
    ["unrelated/one", "unrelated/two"],
  );
  assert.deepEqual(select(afterRetry), { repo: "beta/repo", loads: 3 });

  const ineligible = metadata.map((entry) => ({
    ...entry,
    visibility: "private",
  }));
  assert.equal(select(afterRetry, ineligible), null);
  const newlyEligible = ineligible.map((entry) =>
    entry.repo === "beta/repo" ? { ...entry, visibility: "public" } : entry,
  );
  assert.deepEqual(select(afterRetry, newlyEligible), {
    repo: "beta/repo",
    loads: 3,
  });
});
