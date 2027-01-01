import assert from "node:assert/strict";
import test from "node:test";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";

const REPO = "example-org/history";
const OTHER = "example-org/independent";
const OLD_TIP = "a".repeat(40);
const NEW_TIP = "b".repeat(40);
const OTHER_TIP = "c".repeat(40);
const PIN = "d".repeat(40);
const MAX_AGE = 100;

const ahead = {
  status: "ahead",
  ahead_by: 1,
  behind_by: 0,
  merge_base_commit: { sha: PIN },
};
const diverged = {
  status: "diverged",
  ahead_by: 1,
  behind_by: 1,
  merge_base_commit: { sha: "e".repeat(40) },
};

function readTip(repo, tip, delayMs = 0) {
  return [
    { path: repo, body: { full_name: repo, default_branch: "main" } },
    {
      path: `${repo}/branches/main`,
      body: tip instanceof Error ? tip : { commit: { sha: tip } },
      delayMs,
    },
  ];
}

function compare(repo, tip, body, delayMs = 0) {
  return {
    path: `${repo}/compare/${PIN}...${tip}?per_page=1`,
    body,
    delayMs,
  };
}

function member(tip) {
  return { status: "member", branch: "main", tip };
}

function fixture() {
  let now = 1_000;
  let responses;
  const calls = [];
  const check = createMembershipCheck({
    now: () => now,
    tipMaxAgeMs: MAX_AGE,
    async fetch(url, options) {
      const response = responses[calls.length];
      calls.push({ url: String(url), options });
      if (!response) throw new Error("Unexpected request");
      now += response.delayMs ?? 0;
      if (response.body instanceof Error) throw response.body;
      return Response.json(response.body);
    },
  });

  return {
    advance(ms) {
      now += ms;
    },
    async expectCheck(repo, commit, expected, requests) {
      responses = requests;
      calls.length = 0;
      const result = await check(repo, commit);
      // Check every call here because the checker handles fetch errors as offline.
      assert.deepEqual(
        calls.map(({ url }) => url),
        requests.map(({ path }) => `https://api.github.com/repos/${path}`),
      );
      for (const { options } of calls) {
        assert.equal(options.redirect, "manual");
        assert.equal(new Headers(options.headers).has("authorization"), false);
      }
      assert.deepEqual(result, expected);
      assert.equal(isTrustedCommit(result), expected.status === "member");
    },
  };
}

test("a slow branch response leaves the full lifetime available after the tip arrives", async () => {
  const { advance, expectCheck } = fixture();
  await expectCheck(
    REPO,
    OLD_TIP,
    member(OLD_TIP),
    readTip(REPO, OLD_TIP, MAX_AGE + 1),
  );
  await expectCheck(REPO, OLD_TIP, member(OLD_TIP), []);

  advance(MAX_AGE);
  await expectCheck(REPO, PIN, member(OLD_TIP), [
    compare(REPO, OLD_TIP, ahead),
  ]);
  advance(1);
  await expectCheck(REPO, PIN, member(NEW_TIP), [
    ...readTip(REPO, NEW_TIP),
    compare(REPO, NEW_TIP, ahead),
  ]);
});

test("a slow first comparison expires the tip before the next lookup", async () => {
  const { expectCheck } = fixture();
  await expectCheck(REPO, PIN, member(OLD_TIP), [
    ...readTip(REPO, OLD_TIP),
    compare(REPO, OLD_TIP, ahead, MAX_AGE + 1),
  ]);
  await expectCheck(REPO, PIN, member(NEW_TIP), [
    ...readTip(REPO, NEW_TIP),
    compare(REPO, NEW_TIP, ahead),
  ]);
  await expectCheck(REPO, NEW_TIP, member(NEW_TIP), []);
});

test("an expired tip stays untrusted through an outage and recovery checks the new history", async () => {
  const { advance, expectCheck } = fixture();
  await expectCheck(REPO, OLD_TIP, member(OLD_TIP), readTip(REPO, OLD_TIP));
  advance(MAX_AGE / 2);
  await expectCheck(
    OTHER,
    OTHER_TIP,
    member(OTHER_TIP),
    readTip(OTHER, OTHER_TIP),
  );

  // Only the older tip expires during this comparison.
  await expectCheck(REPO, PIN, member(OLD_TIP), [
    compare(REPO, OLD_TIP, ahead, MAX_AGE / 2 + 1),
  ]);
  await expectCheck(
    REPO,
    PIN,
    { status: "unknown", reason: "offline" },
    readTip(REPO, new TypeError("offline")),
  );
  await expectCheck(OTHER, PIN, member(OTHER_TIP), [
    compare(OTHER, OTHER_TIP, ahead),
  ]);

  // A negative comparison requires a second read to confirm the branch tip.
  const rejection = [
    ...readTip(REPO, NEW_TIP),
    compare(REPO, NEW_TIP, diverged),
  ];
  await expectCheck(
    REPO,
    PIN,
    { status: "not-member", branch: "main", tip: NEW_TIP },
    [...rejection, ...rejection],
  );
  await expectCheck(REPO, NEW_TIP, member(NEW_TIP), []);
  await expectCheck(OTHER, OTHER_TIP, member(OTHER_TIP), []);

  advance(MAX_AGE / 2);
  await expectCheck(
    OTHER,
    OTHER_TIP,
    member(OTHER_TIP),
    readTip(OTHER, OTHER_TIP),
  );
  await expectCheck(REPO, NEW_TIP, member(NEW_TIP), []);
});
