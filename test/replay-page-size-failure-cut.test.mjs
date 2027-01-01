import assert from "node:assert/strict";
import test from "node:test";
import { compareReplayPageSizeFailureCut } from "../packages/core/src/replay-page-size-failure-cut.ts";

const endpoint = "https://catalog.example.test/search";
const requestUrl = (limit, page) => {
  const url = new URL(endpoint);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("page", String(page));
  return url.href;
};

const listing = (name, options = {}) => ({
  source: options.source ?? "fictional-catalog",
  name,
  listingUrl:
    options.listingUrl ?? `https://items.example.test/${name.toLowerCase()}`,
  ...(options.provider === undefined ? {} : { provider: options.provider }),
  ...(options.tags === undefined ? {} : { tags: options.tags }),
  scores: options.scores ?? [{ label: "match", value: 1 }],
});

const okExchange = (limit, page, items, more, extra = {}) => ({
  request: { method: "GET", url: requestUrl(limit, page), auth: "none" },
  response: { status: 200, body: { items, more, ...extra } },
});

const failExchange = (limit, page, status, body = {}, headers = {}) => ({
  request: { method: "GET", url: requestUrl(limit, page), auth: "none" },
  response: { status, body, headers },
});

const recording = (fixtureSet, exchanges) => ({ fixtureSet, exchanges });

function factory(fetch) {
  return {
    async search({ limit, page }) {
      const response = await fetch(requestUrl(limit, page), {
        method: "GET",
        headers: {},
        redirect: "error",
      });
      if (response.status === 429) {
        return {
          ok: false,
          kind: "limit-reached",
          message: "Rate limit reached.",
          retryAt: 1234567890,
        };
      }
      if (response.status === 401) {
        return {
          ok: false,
          kind: "sign-in-needed",
          message: "Sign-in required.",
        };
      }
      if (response.status >= 500) {
        return {
          ok: false,
          kind: "offline",
          message: "Source unavailable.",
        };
      }
      if (response.status !== 200) {
        return {
          ok: false,
          kind: "bad-response",
          message: "Bad response.",
        };
      }
      const body = JSON.parse(await response.text());
      return {
        ok: true,
        results: body.items,
        more: body.more,
        dropped: body.dropped ?? 0,
        ...(body.total === undefined ? {} : { total: body.total }),
      };
    },
  };
}

const compare = (first, second, firstLimit, secondLimit) =>
  compareReplayPageSizeFailureCut({
    factory,
    firstRecording: first,
    secondRecording: second,
    input: { text: "failure cut" },
    firstLimit,
    secondLimit,
  });

test("complete control reports complete-equal with matching prefix and no failures", async () => {
  const items = [
    listing("Alpha", {
      provider: "org-a",
      tags: ["lint"],
      scores: [{ label: "rank", value: 9 }],
    }),
    listing("Beta", {
      provider: "org-b",
      tags: ["test"],
      scores: [{ label: "rank", value: 7 }],
    }),
    listing("Gamma", {
      provider: "org-c",
      tags: ["docs"],
      scores: [{ label: "rank", value: 5 }],
    }),
  ];
  const first = recording("fixture-cut-v1", [
    okExchange(2, 1, items.slice(0, 2), true),
    okExchange(2, 2, items.slice(2), false),
  ]);
  const second = recording("fixture-cut-v1", [
    okExchange(1, 1, items.slice(0, 1), true),
    okExchange(1, 2, items.slice(1, 2), true),
    okExchange(1, 3, items.slice(2), false),
  ]);

  const result = await compare(first, second, 2, 1);
  assert.equal(result.status, "complete-equal");
  assert.equal(result.bothCompleted, true);
  assert.equal(result.hasFailure, false);
  assert.equal(result.prefixMatches, true);
  assert.equal(result.orderOrAssociationMismatch, false);
  assert.equal(result.commonPrefixCount, 3);
  assert.equal(result.difference, null);
  assert.deepEqual(result.firstExtra, []);
  assert.deepEqual(result.secondExtra, []);
  assert.deepEqual(result.first.terminal, { kind: "completed" });
  assert.deepEqual(result.second.terminal, { kind: "completed" });
  assert.deepEqual(result.combinedTrace, {
    equal: false,
    difference: { request: 1, fields: ["listings"] },
  });
});

test("exposes common prefix, extra delivered occurrences, and each terminal failure across page sizes", async () => {
  const a = listing("Alpha", {
    provider: "org-a",
    tags: ["security"],
    scores: [{ label: "trust", value: 8 }],
  });
  const b = listing("Beta", {
    provider: "org-b",
    tags: ["audit"],
    scores: [{ label: "trust", value: 6 }],
  });
  const c = listing("Gamma", {
    provider: "org-c",
    tags: ["qa"],
    scores: [{ label: "trust", value: 4 }],
  });

  const first = recording("fixture-cut-v1", [
    okExchange(2, 1, [a, b], true),
    failExchange(2, 2, 429),
  ]);
  const second = recording("fixture-cut-v1", [
    okExchange(3, 1, [a, b, c], true),
    failExchange(3, 2, 503),
  ]);

  const result = await compare(first, second, 2, 3);
  assert.equal(result.status, "prefix-match");
  assert.equal(result.bothCompleted, false);
  assert.equal(result.hasFailure, true);
  assert.equal(result.prefixMatches, true);
  assert.equal(result.orderOrAssociationMismatch, false);
  assert.equal(result.commonPrefixCount, 2);
  assert.deepEqual(result.commonPrefix, [
    {
      index: 1,
      source: "fictional-catalog",
      name: "Alpha",
      listingUrl: "https://items.example.test/alpha",
      first: { page: 1, row: 1 },
      second: { page: 1, row: 1 },
    },
    {
      index: 2,
      source: "fictional-catalog",
      name: "Beta",
      listingUrl: "https://items.example.test/beta",
      first: { page: 1, row: 2 },
      second: { page: 1, row: 2 },
    },
  ]);
  assert.deepEqual(result.firstExtra, []);
  assert.equal(result.secondExtra.length, 1);
  assert.deepEqual(result.secondExtra[0].location, { page: 1, row: 3 });
  assert.equal(result.secondExtra[0].listing.name, "Gamma");
  assert.deepEqual(result.first.terminal, {
    kind: "failure",
    page: 2,
    failureKind: "limit-reached",
    message: "Rate limit reached.",
    retryAt: 1234567890,
  });
  assert.deepEqual(result.second.terminal, {
    kind: "failure",
    page: 2,
    failureKind: "offline",
    message: "Source unavailable.",
  });
  assert.deepEqual(result.combinedTrace, {
    equal: false,
    difference: { request: 1, fields: ["listings"] },
  });
});

test("repeated identical listings at the cut keep exact occurrence count in prefix and extra", async () => {
  const duplicate = listing("Repeated", {
    provider: "org-dup",
    tags: ["dup"],
    scores: [{ label: "match", value: 3 }],
  });

  const first = recording("fixture-dup-cut", [
    okExchange(2, 1, [duplicate, duplicate], true),
    failExchange(2, 2, 502),
  ]);
  const second = recording("fixture-dup-cut", [
    okExchange(1, 1, [duplicate], true),
    okExchange(1, 2, [duplicate], true),
    okExchange(1, 3, [duplicate], true),
    failExchange(1, 4, 429),
  ]);

  const result = await compare(first, second, 2, 1);
  assert.equal(result.status, "prefix-match");
  assert.equal(result.commonPrefixCount, 2);
  assert.equal(result.difference, null);
  assert.deepEqual(result.firstExtra, []);
  assert.equal(result.secondExtra.length, 1);
  assert.equal(result.secondExtra[0].index, 3);
  assert.deepEqual(result.secondExtra[0].location, { page: 3, row: 1 });
  assert.deepEqual(result.secondExtra[0].listing, duplicate);
  assert.equal(result.first.terminal.kind, "failure");
  assert.equal(result.second.terminal.kind, "failure");
});

test("an empty successful page preserves prefix comparison across page boundaries", async () => {
  const a = listing("Alpha", {
    provider: "org-a",
    tags: ["one"],
    scores: [{ label: "match", value: 2 }],
  });

  const first = recording("fixture-empty-page", [
    okExchange(1, 1, [], true),
    okExchange(1, 2, [a], true),
    failExchange(1, 3, 503),
  ]);
  const second = recording("fixture-empty-page", [
    okExchange(2, 1, [a], true),
    failExchange(2, 2, 503),
  ]);

  const result = await compare(first, second, 1, 2);
  assert.equal(result.status, "prefix-match");
  assert.equal(result.commonPrefixCount, 1);
  assert.deepEqual(result.commonPrefix[0].first, { page: 2, row: 1 });
  assert.deepEqual(result.commonPrefix[0].second, { page: 1, row: 1 });
  assert.equal(result.first.pagesCompleted, 2);
  assert.equal(result.second.pagesCompleted, 1);
  assert.deepEqual(result.combinedTrace, {
    equal: false,
    difference: { request: 1, fields: ["listings"] },
  });
});

test("failure before any result is distinct from an empty completed search", async () => {
  const a = listing("Alpha");

  const failedBeforeAny = recording("fixture-zero", [failExchange(2, 1, 401)]);
  const emptyCompleted = recording("fixture-zero", [
    okExchange(1, 1, [], false),
  ]);
  const deliveredThenFailed = recording("fixture-zero", [
    okExchange(1, 1, [a], true),
    failExchange(1, 2, 503),
  ]);

  const vsEmpty = await compare(failedBeforeAny, emptyCompleted, 2, 1);
  assert.equal(vsEmpty.status, "prefix-match");
  assert.equal(vsEmpty.bothCompleted, false);
  assert.equal(vsEmpty.hasFailure, true);
  assert.equal(vsEmpty.commonPrefixCount, 0);
  assert.deepEqual(vsEmpty.first.terminal, {
    kind: "failure",
    page: 1,
    failureKind: "sign-in-needed",
    message: "Sign-in required.",
  });
  assert.deepEqual(vsEmpty.second.terminal, { kind: "completed" });
  assert.deepEqual(vsEmpty.combinedTrace, {
    equal: false,
    difference: { request: 1, fields: ["outcome"] },
  });

  const vsDelivered = await compare(failedBeforeAny, deliveredThenFailed, 2, 1);
  assert.equal(vsDelivered.status, "prefix-match");
  assert.equal(vsDelivered.commonPrefixCount, 0);
  assert.equal(vsDelivered.firstExtra.length, 0);
  assert.equal(vsDelivered.secondExtra.length, 1);
  assert.equal(vsDelivered.secondExtra[0].listing.name, "Alpha");
});

test("shorter successful prefix is distinguished from different order and completed length mismatch", async () => {
  const a = listing("Alpha", {
    provider: "org-a",
    tags: ["t1"],
    scores: [{ label: "s", value: 1 }],
  });
  const b = listing("Beta", {
    provider: "org-b",
    tags: ["t2"],
    scores: [{ label: "s", value: 2 }],
  });

  const reorderedFirst = recording("fixture-distinguish", [
    okExchange(2, 1, [a, b], true),
    failExchange(2, 2, 503),
  ]);
  const reorderedSecond = recording("fixture-distinguish", [
    okExchange(1, 1, [b], true),
    okExchange(1, 2, [a], true),
    failExchange(1, 3, 503),
  ]);

  const reordered = await compare(reorderedFirst, reorderedSecond, 2, 1);
  assert.equal(reordered.status, "diverged");
  assert.equal(reordered.prefixMatches, false);
  assert.equal(reordered.orderOrAssociationMismatch, true);
  assert.equal(reordered.commonPrefixCount, 0);
  assert.deepEqual(reordered.difference, {
    index: 1,
    field: "listingUrl",
    first: { page: 1, row: 1 },
    second: { page: 1, row: 1 },
  });

  const completedShort = recording("fixture-distinguish", [
    okExchange(2, 1, [a], false),
  ]);
  const completedLong = recording("fixture-distinguish", [
    okExchange(1, 1, [a], true),
    okExchange(1, 2, [b], false),
  ]);

  const lengthMismatch = await compare(completedShort, completedLong, 2, 1);
  assert.equal(lengthMismatch.status, "completed-length-mismatch");
  assert.equal(lengthMismatch.bothCompleted, true);
  assert.equal(lengthMismatch.hasFailure, false);
  assert.equal(lengthMismatch.commonPrefixCount, 1);
  assert.equal(lengthMismatch.secondExtra.length, 1);
});

test("detects provider, tag, and score association drift across page boundaries", async () => {
  const base = listing("Alpha", {
    provider: "org-a",
    tags: ["alpha", "verified"],
    scores: [{ label: "quality", value: 8, max: 10 }],
  });

  const cases = [
    {
      label: "provider",
      changed: listing("Alpha", {
        provider: "org-other",
        tags: ["alpha", "verified"],
        scores: [{ label: "quality", value: 8, max: 10 }],
      }),
      expectedField: "provider",
    },
    {
      label: "tags",
      changed: listing("Alpha", {
        provider: "org-a",
        tags: ["alpha", "other"],
        scores: [{ label: "quality", value: 8, max: 10 }],
      }),
      expectedField: "tags[1]",
    },
    {
      label: "score",
      changed: listing("Alpha", {
        provider: "org-a",
        tags: ["alpha", "verified"],
        scores: [{ label: "quality", value: 7, max: 10 }],
      }),
      expectedField: "scores[0].value",
    },
  ];

  for (const testCase of cases) {
    const first = recording("fixture-assoc", [
      okExchange(2, 1, [base], true),
      failExchange(2, 2, 503),
    ]);
    const second = recording("fixture-assoc", [
      okExchange(1, 1, [], true),
      okExchange(1, 2, [testCase.changed], true),
      failExchange(1, 3, 503),
    ]);

    const result = await compare(first, second, 2, 1);
    assert.equal(result.status, "diverged", testCase.label);
    assert.deepEqual(
      result.difference,
      {
        index: 1,
        field: testCase.expectedField,
        first: { page: 1, row: 1 },
        second: { page: 2, row: 1 },
      },
      testCase.label,
    );
  }
});

test("records thrown replay interruption separately from connector failures and validates inputs", async () => {
  const a = listing("Alpha");
  const truncated = recording("fixture-interrupt", [
    okExchange(2, 1, [a], true),
  ]);
  const failed = recording("fixture-interrupt", [
    okExchange(1, 1, [a], true),
    failExchange(1, 2, 503),
  ]);

  const result = await compare(truncated, failed, 2, 1);
  assert.equal(result.status, "prefix-match");
  assert.equal(result.first.terminal.kind, "interrupted");
  assert.equal(result.second.terminal.kind, "failure");
  assert.equal(result.commonPrefixCount, 1);

  await assert.rejects(
    compare(recording("set-a", []), recording("set-b", []), 1, 2),
    /same fixture set/,
  );
  await assert.rejects(
    compare({ exchanges: [] }, recording("set-a", []), 1, 2),
    /fixture set/,
  );
  await assert.rejects(
    compare(recording("set-a", []), recording("set-a", []), 0, 2),
    /Page sizes/,
  );
});
