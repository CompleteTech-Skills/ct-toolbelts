import assert from "node:assert/strict";
import test from "node:test";
import { reconcileParallelServerImports } from "../packages/picker/src/server-offer-parallel-imports.ts";

function item(server, packageSpec, ...tools) {
  return {
    kind: "tool",
    server,
    ...(packageSpec === undefined ? {} : { package: packageSpec }),
    tools: tools.map((name) => ({ name })),
  };
}

function skill(name = "example-skill") {
  return {
    kind: "skill",
    name,
    repo: "github.com/example/skills",
    path: "skills/example-skill",
    commit: "0123456789abcdef0123456789abcdef01234567",
  };
}

test("compares two plans on one inventory while retaining each file position and tool subset", () => {
  const reviews = [
    {
      reviewId: "alpha",
      items: [
        item("shared", "npm:maps@1.2.3", "lookup", "route"),
        item("versioned", "npm:maps@1.2.3", "read"),
        item("local-only", undefined, "local"),
      ],
    },
    {
      reviewId: "beta",
      items: [
        item("shared", "npm:maps@1.2.3", "lookup"),
        item("versioned", "npm:maps@2.0.0", "write", "publish"),
        item("other", "npm:other@4.0.0", "inspect"),
      ],
    },
  ];

  const result = reconcileParallelServerImports(reviews, []);
  assert.deepEqual(
    result.reviews.map(({ plan }) => plan.offers.length),
    [2, 3],
  );
  assert.deepEqual(
    result.reviews[0].entries.map(({ position, status }) => [position, status]),
    [
      [1, "offer"],
      [2, "offer"],
      [3, "blocked"],
    ],
  );
  assert.deepEqual(result.reviews[0].entries[0].tools, ["lookup", "route"]);
  assert.deepEqual(result.reviews[1].entries[0].tools, ["lookup"]);
  assert.deepEqual(
    result.comparisons
      .filter(({ left }) => left.position === 1)
      .map(({ right, relation }) => [right.reviewId, right.position, relation]),
    [
      ["beta", 1, "identical-request"],
      ["beta", 2, "disjoint-requests"],
      ["beta", 3, "disjoint-requests"],
    ],
  );
  assert.equal(
    result.comparisons.find(
      ({ left, right }) => left.position === 2 && right.position === 2,
    ).relation,
    "same-name-different-origin",
  );
  assert.equal(result.reviews[0].entries[2].reason, "no-address");
});

test("fresh inventory replans both reviews and resolving either review first transfers no choice", () => {
  const reviews = [
    { reviewId: "first", items: [item("shared", "npm:maps@1.2.3", "read")] },
    { reviewId: "second", items: [item("shared", "npm:maps@1.2.3", "write")] },
  ];
  const inventory = [{ server: "shared", package: "npm:maps@1.2.3" }];
  const refreshed = reconcileParallelServerImports(reviews, inventory);
  assert.deepEqual(
    refreshed.reviews.map(({ plan }) => plan),
    [
      { present: ["shared"], offers: [], blocked: [] },
      { present: ["shared"], offers: [], blocked: [] },
    ],
  );
  assert.deepEqual(
    refreshed.reviews.map(({ entries }) => entries[0].status),
    ["present", "present"],
  );

  const firstClosed = reconcileParallelServerImports(
    reviews.slice(1),
    inventory,
  );
  const secondClosed = reconcileParallelServerImports(
    reviews.slice(0, 1),
    inventory,
  );
  assert.equal(firstClosed.reviews[0].reviewId, "second");
  assert.equal(secondClosed.reviews[0].reviewId, "first");
  assert.deepEqual(firstClosed.reviews[0].entries[0].tools, ["write"]);
  assert.deepEqual(secondClosed.reviews[0].entries[0].tools, ["read"]);
  assert.equal(Object.hasOwn(refreshed, "choices"), false);
});

test("a refreshed present destination leaves a conflicting version visible and needing no inherited answer", () => {
  const result = reconcileParallelServerImports(
    [
      { reviewId: "one", items: [item("shared", "npm:maps@1.2.3", "read")] },
      { reviewId: "two", items: [item("shared", "npm:maps@2.0.0", "write")] },
    ],
    [{ server: "shared", package: "npm:maps@1.2.3" }],
  );
  assert.equal(result.reviews[0].entries[0].status, "present");
  assert.equal(result.reviews[1].entries[0].status, "blocked");
  assert.equal(result.reviews[1].entries[0].reason, "name-in-use");
  assert.equal(result.reviews[1].plan.offers.length, 0);
});

test("same-name comparisons with a missing origin remain unknown", () => {
  const present = reconcileParallelServerImports(
    [
      { reviewId: "saved", items: [item("same", undefined, "local")] },
      {
        reviewId: "addressed",
        items: [item("same", "npm:one@1.2.3", "remote")],
      },
    ],
    [{ server: "same", package: "npm:one@1.2.3" }],
  );
  assert.deepEqual(
    present.reviews.map(({ entries }) => entries[0].status),
    ["present", "present"],
  );
  assert.equal(present.comparisons[0].relation, "unknown-origin");

  const blocked = reconcileParallelServerImports(
    [
      { reviewId: "saved-one", items: [item("same", undefined, "local-one")] },
      { reviewId: "saved-two", items: [item("same", undefined, "local-two")] },
    ],
    [],
  );
  assert.deepEqual(
    blocked.reviews.map(({ entries }) => [
      entries[0].status,
      entries[0].reason,
    ]),
    [
      ["blocked", "no-address"],
      ["blocked", "no-address"],
    ],
  );
  assert.equal(blocked.comparisons[0].relation, "unknown-origin");
});

test("blocked ambiguous and invalid origins do not compare as identical", () => {
  const cases = [
    [
      { package: "npm:one@1.2.3", url: "https://other.test" },
      { package: "npm:one@1.2.3" },
    ],
    [{ package: "npm:one" }, { package: "npm:one@1.2.3" }],
    [{ url: "http://one.test" }, { url: "https://one.test" }],
  ];

  for (const [invalidOrigin, validOrigin] of cases) {
    const result = reconcileParallelServerImports(
      [
        {
          reviewId: "invalid",
          items: [{ ...item("same", undefined, "first"), ...invalidOrigin }],
        },
        {
          reviewId: "valid",
          items: [{ ...item("same", undefined, "second"), ...validOrigin }],
        },
      ],
      [],
    );

    assert.equal(result.reviews[0].entries[0].status, "blocked");
    assert.equal(result.reviews[0].entries[0].reason, "bad-address");
    assert.equal(result.reviews[1].entries[0].status, "offer");
    assert.equal(result.comparisons[0].relation, "unknown-origin");
  }
});

test("keeps mixed-file positions and outcomes for repeated server names", () => {
  const result = reconcileParallelServerImports(
    [
      {
        reviewId: "mixed",
        items: [
          skill(),
          item("same", undefined, "addressless"),
          item("same", "npm:one@1.2.3", "package-tool"),
        ],
      },
    ],
    [],
  );

  assert.deepEqual(
    result.reviews[0].entries.map(({ position, status, reason, tools }) => [
      position,
      status,
      reason,
      tools,
    ]),
    [
      [2, "blocked", "no-address", ["addressless"]],
      [3, "offer", undefined, ["package-tool"]],
    ],
  );
  assert.equal(result.reviews[0].plan.offers[0].tools[0], "package-tool");
});
