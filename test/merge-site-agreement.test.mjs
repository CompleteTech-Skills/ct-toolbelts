import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { describeMergeSiteAgreement } from "../packages/core/src/merge-site-agreement.ts";

const listing = (source, name, key, extra = {}) => ({
  source,
  name,
  listingUrl: `https://${source}.example/${key}`,
  ...extra,
});

test("counts three-site results once per site pair and reports exact origins", () => {
  const results = mergeListings([
    listing("alpha", "shared", "one", {
      repo: "github.com/example/skills",
      path: "skills/one",
    }),
    listing("alpha", "shared", "one-duplicate", {
      repo: "github.com/example/skills",
      path: "skills/one",
    }),
    listing("beta", "shared", "one", {
      repo: "github.com/example/skills",
      path: "skills/one",
    }),
    listing("gamma", "shared", "one", {
      repo: "github.com/example/skills",
      path: "skills/one",
    }),
  ]);

  const report = describeMergeSiteAgreement(results);
  assert.deepEqual(
    report.map(({ firstSite, secondSite, sharedResultCount }) => [
      firstSite,
      secondSite,
      sharedResultCount,
    ]),
    [
      ["alpha", "beta", 1],
      ["alpha", "gamma", 1],
      ["beta", "gamma", 1],
    ],
  );
  assert.deepEqual(report[0].sharedExactOrigins, [
    { repo: "github.com/example/skills", path: "skills/one" },
  ]);
});

test("shows same-name distinct folders with representative result positions", () => {
  const report = describeMergeSiteAgreement(
    mergeListings([
      listing("alpha", "same-title", "first", {
        repo: "github.com/example/skills",
        path: "one",
      }),
      listing("beta", "same-title", "second", {
        repo: "github.com/example/skills",
        path: "two",
      }),
    ]),
  );

  assert.deepEqual(report[0].sameNameSeparateResults, [
    {
      name: "same-title",
      first: {
        resultPosition: 1,
        id: report[0].sameNameSeparateResults[0].first.id,
        listingUrl: "https://alpha.example/first",
        origin: { repo: "github.com/example/skills", path: "one" },
      },
      second: {
        resultPosition: 2,
        id: report[0].sameNameSeparateResults[0].second.id,
        listingUrl: "https://beta.example/second",
        origin: { repo: "github.com/example/skills", path: "two" },
      },
    },
  ]);
});

test("changed aliases remain shared and content-only matches keep unknown origins explicit", () => {
  const report = describeMergeSiteAgreement(
    mergeListings([
      listing("alpha", "old-alias", "alias", {
        repo: "github.com/example/skills",
        path: "skills/alias",
      }),
      listing("beta", "new-alias", "alias", {
        repo: "github.com/example/skills",
        path: "skills/alias",
      }),
      listing("alpha", "content-only", "content-a", {
        contentHash: "same-content",
      }),
      listing("beta", "content-only", "content-b", {
        contentHash: "same-content",
      }),
    ]),
  );

  assert.equal(report[0].sharedResultCount, 2);
  assert.deepEqual(report[0].sharedExactOrigins, [
    { repo: "github.com/example/skills", path: "skills/alias" },
  ]);
  assert.equal(report[0].sharedUnknownOriginResultCount, 1);
  assert.deepEqual(report[0].sameNameSeparateResults, []);
});

test("does not report repository-only origins as exact", () => {
  const report = describeMergeSiteAgreement(
    mergeListings([
      listing("alpha", "a", "a", {
        repo: "github.com/example/skills",
        refAndPath: "main/skills/a",
      }),
      listing("alpha", "b", "b", {
        repo: "github.com/example/skills",
        refAndPath: "main/skills/b",
      }),
      listing("beta", "a", "a", {
        repo: "github.com/example/skills",
        refAndPath: "main/skills/a",
      }),
      listing("beta", "b", "b", {
        repo: "github.com/example/skills",
        refAndPath: "main/skills/b",
      }),
    ]),
  );

  assert.equal(report[0].sharedResultCount, 2);
  assert.deepEqual(report[0].sharedExactOrigins, []);
  assert.equal(report[0].sharedUnknownOriginResultCount, 2);
});

test("compares site listing names and uses URLs for the matching aliases", () => {
  const report = describeMergeSiteAgreement(
    mergeListings([
      listing("alpha", "old-name", "old", {
        repo: "github.com/example/skills",
        path: "old-folder",
      }),
      listing("beta", "new-name", "new", {
        repo: "github.com/example/skills",
        path: "old-folder",
      }),
      listing("gamma", "new-name", "new", {
        repo: "github.com/example/skills",
        path: "new-folder",
      }),
    ]),
  );

  const betaGamma = report.find(
    ({ firstSite, secondSite }) =>
      firstSite === "beta" && secondSite === "gamma",
  );
  assert.deepEqual(
    betaGamma?.sameNameSeparateResults.map(({ name, first, second }) => ({
      name,
      firstUrl: first.listingUrl,
      secondUrl: second.listingUrl,
    })),
    [
      {
        name: "new-name",
        firstUrl: "https://beta.example/new",
        secondUrl: "https://gamma.example/new",
      },
    ],
  );
});

test("does not mutate result identities, ordering, or original listing data", () => {
  const results = mergeListings([
    listing("alpha", "same", "a", { repo: "github.com/example/r", path: "a" }),
    listing("beta", "same", "b", { repo: "github.com/example/r", path: "b" }),
  ]);
  const before = structuredClone(results);
  const ids = results.map(({ id }) => id);
  describeMergeSiteAgreement(results);
  assert.deepEqual(results, before);
  assert.deepEqual(
    results.map(({ id }) => id),
    ids,
  );
});
