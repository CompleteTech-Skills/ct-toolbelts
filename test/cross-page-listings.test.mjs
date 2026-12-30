import assert from "node:assert/strict";
import test from "node:test";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";

const listing = (source, listingUrl, overrides = {}) => ({
  source,
  name: "shared-skill",
  listingUrl,
  scores: [],
  ...overrides,
});

const batch = (found = [], skipped = []) => ({ found, skipped });
const page = (source, results, more = false) => ({ source, results, more });

test("recomputes identity when later content identity connects an earlier listing", () => {
  const query = new CrossPageListings();
  const first = query.add(
    batch([
      page(
        "alpha",
        [
          listing("alpha", "https://alpha.example/skill", {
            contentHash: "a".repeat(64),
          }),
        ],
        true,
      ),
    ]),
  );
  assert.equal(first.results.length, 1);
  assert.equal(first.results[0].origin, null);

  const combined = query.add(
    batch([
      page("beta", [
        listing("beta", "https://beta.example/skill", {
          repo: "github.com/team/skills",
          path: "skills/shared-skill",
          contentHash: "a".repeat(64),
        }),
      ]),
      page("gamma", [
        listing("gamma", "https://gamma.example/skill", {
          contentHash: "a".repeat(64),
        }),
      ]),
    ]),
  );

  assert.equal(combined.results.length, 1);
  assert.deepEqual(combined.results[0].foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(combined.results[0].origin, {
    repo: "github.com/team/skills",
    path: "skills/shared-skill",
  });
  assert.deepEqual(combined.moreSources, ["alpha"]);
});

test("keeps a content match separate when multiple origins make it ambiguous", () => {
  const query = new CrossPageListings();
  query.add(
    batch([
      page("unresolved", [
        listing("unresolved", "https://u.example/skill", {
          contentHash: "b".repeat(64),
        }),
      ]),
    ]),
  );
  const combined = query.add(
    batch([
      page("origin-one", [
        listing("origin-one", "https://one.example/skill", {
          repo: "github.com/one/skills",
          path: "skills/shared-skill",
          contentHash: "b".repeat(64),
        }),
      ]),
      page("origin-two", [
        listing("origin-two", "https://two.example/skill", {
          repo: "github.com/two/skills",
          path: "skills/shared-skill",
          contentHash: "b".repeat(64),
        }),
      ]),
    ]),
  );

  assert.equal(combined.results.length, 3);
  assert.equal(
    combined.results.find((result) => result.foundOn.includes("unresolved"))
      .origin,
    null,
  );
});

test("keeps same-name skills in distinct folders and replaces a repeated source page", () => {
  const query = new CrossPageListings();
  query.add(
    batch([
      page(
        "catalog",
        [
          listing("catalog", "https://catalog.example/old", {
            repo: "github.com/team/skills",
            path: "skills/old",
          }),
          listing("catalog", "https://catalog.example/new", {
            repo: "github.com/team/skills",
            path: "skills/new",
          }),
        ],
        true,
      ),
    ]),
  );
  const combined = query.add(
    batch([
      page(
        "catalog",
        [
          listing("catalog", "https://catalog.example/replacement", {
            repo: "github.com/team/skills",
            path: "skills/old",
          }),
        ],
        false,
      ),
      page("other", [
        listing("other", "https://other.example/new", {
          repo: "github.com/team/skills",
          path: "skills/new",
        }),
      ]),
    ]),
  );

  assert.equal(combined.results.length, 2);
  assert.ok(
    combined.results.some((result) => result.origin?.path === "skills/new"),
  );
  assert.ok(
    combined.results.some((result) =>
      result.listings.some(
        (item) => item.listingUrl === "https://catalog.example/replacement",
      ),
    ),
  );
  assert.deepEqual(combined.moreSources, []);
});

test("is deterministic across arrival orders and isolated between queries", () => {
  const pages = [
    page(
      "zeta",
      [
        listing("zeta", "https://z.example/skill", {
          repo: "github.com/team/skills",
          path: "skills/shared-skill",
        }),
      ],
      true,
    ),
    page("alpha", [
      listing("alpha", "https://a.example/skill", {
        repo: "github.com/team/skills",
        path: "skills/shared-skill",
      }),
    ]),
  ];
  const forward = new CrossPageListings();
  const reverse = new CrossPageListings();
  for (const item of pages) forward.add(batch([item]));
  for (const item of [...pages].reverse()) reverse.add(batch([item]));
  assert.deepEqual(forward.snapshot(), reverse.snapshot());

  const other = new CrossPageListings();
  other.add(
    batch(
      [
        page("private-query", [
          listing("private-query", "https://p.example/skill"),
        ]),
      ],
      [{ source: "offline", reason: "offline", message: "Source is offline." }],
    ),
  );
  assert.equal(other.snapshot().results.length, 1);
  assert.deepEqual(
    other.snapshot().skipped.map(({ source }) => source),
    ["offline"],
  );
  assert.deepEqual(forward.snapshot().skipped, []);
  assert.deepEqual(forward.snapshot().results[0].foundOn, ["alpha", "zeta"]);
});

test("retains skipped reasons and the latest continuation state by source", () => {
  const query = new CrossPageListings();
  query.add(
    batch(
      [page("alpha", [listing("alpha", "https://alpha.example/skill")], true)],
      [
        {
          source: "beta",
          reason: "offline",
          message: "Source is offline.",
          retryAt: 12,
        },
      ],
    ),
  );
  const combined = query.add(
    batch(
      [
        page(
          "alpha",
          [
            listing("alpha", "https://alpha.example/skill", {
              description: "updated",
            }),
          ],
          false,
        ),
      ],
      [
        {
          source: "gamma",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ],
    ),
  );

  assert.deepEqual(combined.moreSources, []);
  assert.deepEqual(
    combined.skipped.map(({ source }) => source),
    ["beta", "gamma"],
  );
  assert.equal(combined.skipped[0].retryAt, 12);
});

test("retains a source failure returned with its earlier listings", () => {
  const query = new CrossPageListings();
  const combined = query.add(
    batch(
      [page("alpha", [listing("alpha", "https://alpha.example/skill")])],
      [
        {
          source: "alpha",
          reason: "timeout",
          message: "Source search timed out.",
          retryAt: 42,
        },
      ],
    ),
  );

  assert.equal(combined.results.length, 1);
  assert.deepEqual(combined.moreSources, []);
  assert.deepEqual(combined.skipped, [
    {
      source: "alpha",
      reason: "timeout",
      message: "Source search timed out.",
      retryAt: 42,
    },
  ]);
});
