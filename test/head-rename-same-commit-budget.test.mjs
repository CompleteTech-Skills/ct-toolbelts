import assert from "node:assert/strict";
import test from "node:test";
import {
  createHeadReader,
  packet,
  readPackets,
} from "../packages/connectors/src/git-protocol.ts";

const REPO = "owner/repo";
const OTHER_REPO = "owner/other";
const SAME_COMMIT = "a1".repeat(20);
const NEW_COMMIT = "b2".repeat(20);

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function headReply(commit, branch) {
  return Buffer.concat([
    packet(`${commit} HEAD symref-target:refs/heads/${branch}\n`),
    Buffer.from("0000"),
  ]);
}

function response(bytes) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
  };
}

function fixtureFetch() {
  const pending = new Map([
    [REPO, []],
    [OTHER_REPO, []],
  ]);
  const counts = new Map([
    [REPO, 0],
    [OTHER_REPO, 0],
  ]);
  const fetch = async (url, init) => {
    assert.equal(init.method, "POST");
    assert.equal(init.headers["Git-Protocol"], "version=2");
    assert.deepEqual(
      readPackets(init.body).map((entry) =>
        entry.kind === "data"
          ? Buffer.from(entry.data).toString("utf8")
          : entry.kind,
      ),
      [
        "command=ls-refs\n",
        "object-format=sha1\n",
        "delimiter",
        "symrefs\n",
        "ref-prefix HEAD\n",
        "flush",
      ],
    );
    const match =
      /^https:\/\/github\.com\/([^/]+)\/([^/]+)\.git\/git-upload-pack$/.exec(
        url,
      );
    assert.ok(match, `Unexpected request URL: ${url}`);
    const repo = `${match[1]}/${match[2]}`.toLowerCase();
    assert.ok(counts.has(repo), `Unexpected repository: ${repo}`);
    counts.set(repo, counts.get(repo) + 1);
    const next = pending.get(repo).shift();
    assert.ok(next, `No response queued for ${repo}`);
    return next.promise;
  };
  const enqueue = (repo) => {
    const item = deferred();
    pending.get(repo).push(item);
    return item;
  };
  return { counts, enqueue, fetch };
}

test("default branch rename refreshes once even when its commit is unchanged", async () => {
  const keepMs = 1_000;
  let now = 10;
  const fixture = fixtureFetch();
  const readHead = createHeadReader({
    fetch: fixture.fetch,
    keepMs,
    now: () => now,
  });

  const initialRepo = fixture.enqueue(REPO);
  const initialPending = readHead("Owner/Repo");
  initialRepo.resolve(response(headReply(SAME_COMMIT, "main")));
  const original = await initialPending;
  assert.deepEqual(original, { commit: SAME_COMMIT, branch: "main" });

  const otherRepo = fixture.enqueue(OTHER_REPO);
  const otherPending = readHead("owner/other");
  otherRepo.resolve(response(headReply(SAME_COMMIT, "release")));
  const otherSnapshot = await otherPending;
  assert.deepEqual(otherSnapshot, {
    commit: SAME_COMMIT,
    branch: "release",
  });
  assert.deepEqual([...fixture.counts.values()], [1, 1]);

  now += keepMs - 1;
  const warmOne = await readHead("github.com/OWNER/REPO");
  const warmTwo = await readHead("OWNER/repo");
  assert.equal(fixture.counts.get(REPO), 1);
  assert.notEqual(warmOne, warmTwo);
  assert.deepEqual(warmOne, { commit: SAME_COMMIT, branch: "main" });

  now += 1;
  const renameResponse = fixture.enqueue(REPO);
  const refreshing = [
    readHead("owner/repo"),
    readHead("github.com/Owner/Repo"),
    readHead("OWNER/REPO"),
  ];
  assert.deepEqual([...fixture.counts.values()], [2, 1]);
  renameResponse.resolve(response(headReply(SAME_COMMIT, "trunk")));
  const renamed = await Promise.all(refreshing);
  assert.deepEqual(
    renamed,
    Array(3).fill({
      commit: SAME_COMMIT,
      branch: "trunk",
    }),
  );
  assert.notEqual(renamed[0], renamed[1]);
  assert.notEqual(renamed[1], renamed[2]);

  assert.deepEqual(original, { commit: SAME_COMMIT, branch: "main" });
  assert.deepEqual(warmOne, { commit: SAME_COMMIT, branch: "main" });
  assert.deepEqual(otherSnapshot, {
    commit: SAME_COMMIT,
    branch: "release",
  });
  const warmRenamed = await readHead("github.com/owner/repo");
  assert.deepEqual(warmRenamed, { commit: SAME_COMMIT, branch: "trunk" });
  warmRenamed.branch = "mutated-return-value";
  assert.deepEqual(await readHead("OWNER/repo"), {
    commit: SAME_COMMIT,
    branch: "trunk",
  });
  assert.equal(fixture.counts.get(REPO), 2);
  assert.equal(fixture.counts.get(OTHER_REPO), 1);

  now += keepMs;
  const commitResponse = fixture.enqueue(REPO);
  const commitRefresh = readHead("Owner/Repo");
  assert.deepEqual([...fixture.counts.values()], [3, 1]);
  commitResponse.resolve(response(headReply(NEW_COMMIT, "trunk")));
  const changedCommit = await commitRefresh;
  assert.deepEqual(changedCommit, { commit: NEW_COMMIT, branch: "trunk" });
  assert.deepEqual(original, { commit: SAME_COMMIT, branch: "main" });
  assert.deepEqual(renamed[0], { commit: SAME_COMMIT, branch: "trunk" });
  assert.deepEqual(otherSnapshot, {
    commit: SAME_COMMIT,
    branch: "release",
  });
  assert.deepEqual([...fixture.counts.values()], [3, 1]);
});
