import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAuthorDeferrals } from "../packages/core/src/author-deferrals.ts";
import { chooseAuthor } from "../packages/core/src/star-author.ts";
import { SettingsFileError } from "../packages/core/src/settings-file.ts";

function memoryFiles() {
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

function store(files) {
  return createAuthorDeferrals({
    path: join(tmpdir(), "ct-author-deferrals-test.json"),
    files: files.api,
  });
}

function skill(repo, loads, overrides = {}) {
  return {
    repo,
    path: "skills/example",
    loads,
    visibility: "public",
    openFlag: false,
    overridden: false,
    ...overrides,
  };
}

function choose(skills, notNow) {
  return chooseAuthor({ skills, starred: [], notNow, ownOrganizations: [] });
}

test("reopen retains Not now order, fresh authors precede deferred high counts, and deferrals rotate", async () => {
  const files = memoryFiles();
  const first = store(files);
  const reopened = store(files);
  const skills = [skill("alice/large", 50), skill("bob/small", 2)];

  await first.defer("github.com/ALICE/LARGE");
  assert.deepEqual(await reopened.list(), ["alice/large"]);
  assert.deepEqual(choose(skills, await reopened.list()), {
    repo: "bob/small",
    loads: 2,
  });

  await reopened.defer("BOB/SMALL");
  assert.deepEqual(choose(skills, await first.list()), {
    repo: "alice/large",
    loads: 50,
  });

  await Promise.all([
    first.defer("github.com/ALICE/LARGE"),
    reopened.defer("bob/small"),
  ]);
  assert.deepEqual(await first.list(), ["alice/large", "bob/small"]);
  assert.deepEqual(choose(skills, await reopened.list()), {
    repo: "alice/large",
    loads: 50,
  });
});

test("independent handles preserve unrelated deferrals and spelling variants do not duplicate", async () => {
  const files = memoryFiles();
  const one = store(files);
  const two = store(files);

  await Promise.all([
    one.defer("alice/tools"),
    two.defer("github.com/BOB/KIT"),
  ]);
  await one.defer("GITHUB.COM/ALICE/TOOLS");
  assert.deepEqual(await two.list(), ["bob/kit", "alice/tools"]);
});

test("a deferred repository that becomes ineligible is ignored by author choice", async () => {
  const deferrals = store(memoryFiles());
  await deferrals.defer("alice/skills");

  assert.deepEqual(
    choose(
      [
        skill("alice/skills", 20, { visibility: "private" }),
        skill("bob/tools", 3),
      ],
      await deferrals.list(),
    ),
    { repo: "bob/tools", loads: 3 },
  );
  assert.deepEqual(await deferrals.list(), ["alice/skills"]);
});

test("damaged state and failed writes reject without reporting a successful deferral", async () => {
  const files = memoryFiles();
  const deferrals = store(files);
  const path = join(tmpdir(), "ct-author-deferrals-test.json");

  files.contents.set(path, '{"format":1,"value":["alice/tools",42]}\n');
  await assert.rejects(deferrals.list(), SettingsFileError);
  await assert.rejects(deferrals.defer("bob/tools"), SettingsFileError);
  assert.equal(
    files.contents.get(path),
    '{"format":1,"value":["alice/tools",42]}\n',
  );

  files.contents.delete(path);
  files.failReplace = true;
  await assert.rejects(
    deferrals.defer("alice/tools"),
    /synthetic write failure/,
  );
  files.failReplace = false;
  assert.deepEqual(await deferrals.list(), []);
});
