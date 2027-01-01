import assert from "node:assert/strict";
import test from "node:test";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";

const first = { name: "example-org/first", branch: "main" };
const second = { name: "example-org/second", branch: "trunk" };
const firstTip = "1".repeat(40);
const movedTip = "2".repeat(40);
const secondTip = "3".repeat(40);
const recoveredTip = "4".repeat(40);
const pinA = "a".repeat(40);
const pinB = "b".repeat(40);
const pinC = "c".repeat(40);
const pinD = "d".repeat(40);

function readTip({ name, branch }, tip) {
  return [
    [name, { full_name: name, default_branch: branch }],
    [
      `${name}/branches/${branch}`,
      tip instanceof Error ? tip : { commit: { sha: tip } },
    ],
  ];
}

function compare(repo, pin, tip, body) {
  return [
    `${repo.name}/compare/${pin}...${tip}?per_page=1`,
    body ?? {
      status: "ahead",
      ahead_by: 2,
      behind_by: 0,
      merge_base_commit: { sha: pin },
    },
  ];
}

function member(repo, tip) {
  return { status: "member", branch: repo.branch, tip };
}

function startReview() {
  let now = 0;
  let responses;
  const calls = [];
  const check = createMembershipCheck({
    tipMaxAgeMs: 100,
    now: () => now,
    async fetch(url, options) {
      const [, body] = responses[calls.length] ?? [];
      calls.push({ url: String(url), options });
      if (body instanceof Error) throw body;
      return Response.json(body);
    },
  });

  return async function expectCheck(time, repo, pin, expected, requests) {
    now = time;
    responses = requests;
    calls.length = 0;
    const result = await check(repo.name, pin);
    // Fetch errors become offline results, so verify the requests outside fetch.
    assert.deepEqual(
      calls.map(({ url }) => url),
      requests.map(([path]) => `https://api.github.com/repos/${path}`),
      `${repo.name} at ${time} ms`,
    );
    for (const { options } of calls) {
      assert.equal(options.redirect, "manual");
      assert.equal(new Headers(options.headers).has("authorization"), false);
    }
    assert.deepEqual(result, expected);
    assert.equal(isTrustedCommit(result), expected.status === "member");
  };
}

test("interleaved pins use each repository's own tip through its exact expiry boundary", async () => {
  const expectCheck = startReview();
  await expectCheck(0, first, pinA, member(first, firstTip), [
    ...readTip(first, firstTip),
    compare(first, pinA, firstTip),
  ]);
  await expectCheck(40, second, pinC, member(second, secondTip), [
    ...readTip(second, secondTip),
    compare(second, pinC, secondTip),
  ]);
  await expectCheck(80, first, pinB, member(first, firstTip), [
    compare(first, pinB, firstTip),
  ]);
  await expectCheck(90, second, pinD, member(second, secondTip), [
    compare(second, pinD, secondTip),
  ]);
  await expectCheck(100, first, pinA, member(first, firstTip), [
    compare(first, pinA, firstTip),
  ]);

  // Comparing a pin does not extend the lifetime of the branch observation.
  await expectCheck(101, first, pinB, member(first, movedTip), [
    ...readTip(first, movedTip),
    compare(first, pinB, movedTip),
  ]);
  await expectCheck(101, second, pinC, member(second, secondTip), [
    compare(second, pinC, secondTip),
  ]);
  await expectCheck(120, first, pinA, member(first, movedTip), [
    compare(first, pinA, movedTip),
  ]);
  await expectCheck(140, second, pinD, member(second, secondTip), [
    compare(second, pinD, secondTip),
  ]);

  // The second tip now needs a fresh observation even if its SHA is unchanged.
  await expectCheck(141, second, pinC, member(second, secondTip), [
    ...readTip(second, secondTip),
    compare(second, pinC, secondTip),
  ]);
  await expectCheck(201, first, pinB, member(first, movedTip), [
    compare(first, pinB, movedTip),
  ]);
  await expectCheck(202, first, pinA, member(first, movedTip), [
    ...readTip(first, movedTip),
    compare(first, pinA, movedTip),
  ]);
  await expectCheck(202, second, pinD, member(second, secondTip), [
    compare(second, pinD, secondTip),
  ]);
});

test("an offline refresh leaves both pins unknown until a new tip can be checked", async () => {
  const expectCheck = startReview();
  await expectCheck(
    0,
    first,
    firstTip,
    member(first, firstTip),
    readTip(first, firstTip),
  );
  await expectCheck(
    50,
    second,
    secondTip,
    member(second, secondTip),
    readTip(second, secondTip),
  );
  await expectCheck(75, first, pinA, member(first, firstTip), [
    compare(first, pinA, firstTip),
  ]);
  await expectCheck(100, second, pinC, member(second, secondTip), [
    compare(second, pinC, secondTip),
  ]);

  const offline = { status: "unknown", reason: "offline" };
  await expectCheck(
    101,
    first,
    firstTip,
    offline,
    readTip(first, new TypeError("offline")),
  );
  await expectCheck(110, second, secondTip, member(second, secondTip), []);
  await expectCheck(
    115,
    first,
    pinA,
    offline,
    readTip(first, new TypeError("offline")),
  );

  // The old tip has diverged. A negative comparison needs a second observation.
  const rejection = [
    ...readTip(first, recoveredTip),
    compare(first, firstTip, recoveredTip, {
      status: "diverged",
      ahead_by: 2,
      behind_by: 2,
      merge_base_commit: { sha: pinA },
    }),
  ];
  await expectCheck(
    130,
    first,
    firstTip,
    { status: "not-member", branch: first.branch, tip: recoveredTip },
    [...rejection, ...rejection],
  );
  await expectCheck(140, first, pinA, member(first, recoveredTip), [
    compare(first, pinA, recoveredTip),
  ]);
  await expectCheck(150, second, pinC, member(second, secondTip), [
    compare(second, pinC, secondTip),
  ]);

  await expectCheck(
    151,
    second,
    secondTip,
    member(second, secondTip),
    readTip(second, secondTip),
  );
  // The recovered tip's window starts at the successful read, after both failures.
  await expectCheck(230, first, pinA, member(first, recoveredTip), [
    compare(first, pinA, recoveredTip),
  ]);
});
