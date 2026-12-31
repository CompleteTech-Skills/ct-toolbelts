import test from "node:test";
import assert from "node:assert/strict";
import { recipientRemainderPositionMap } from "../packages/picker/src/recipient-remainder-position-map.ts";
import { reviewRecipientRemainderProvenance } from "../packages/core/src/recipient-remainder-provenance.ts";

const commitA = "0123456789abcdef0123456789abcdef01234567";
const commitB = "fedcba9876543210fedcba9876543210fedcba98";
const fp = (char) => `sha256:${char.repeat(64)}`;
const skill = (repo, path, commit) => ({
  kind: "skill",
  name: "shared-label",
  repo,
  path,
  commit,
});
const server = (name, tools) => ({
  kind: "tool",
  server: name,
  package: `npm:@example/${name}@1.0.0`,
  tools: tools.map((tool, index) => ({
    name: tool,
    fingerprint: fp(String(index + 1)),
  })),
});
const localServer = (name, tools) => ({
  kind: "tool",
  server: name,
  tools: tools.map((tool, index) => ({
    name: tool,
    fingerprint: fp(String(index + 1)),
  })),
});
const facts = (readableRepos, presentServers = []) => ({
  repoAccess: (repo) => (readableRepos.has(repo) ? "readable" : "no-access"),
  serverPresent: (name) => presentServers.includes(name),
});
const previewRows = (items) =>
  items.flatMap((item) =>
    item.kind === "skill"
      ? [
          {
            kind: "skill",
            name: item.name,
            provider: item.repo.split("/")[1],
            repo: item.repo,
            path: item.path,
            commit: item.commit,
          },
        ]
      : item.tools.map((tool) => ({
          kind: "tool",
          server: item.server,
          tool: tool.name,
          fingerprint: tool.fingerprint,
          address: item.package ?? item.url ?? null,
        })),
  );
const mapFor = (items, review) =>
  recipientRemainderPositionMap(previewRows(items), items, review);

test("maps a middle tool omission and a whole omitted group back to preview rows", () => {
  const items = [
    server("primary", ["first", "middle", "last"]),
    localServer("unavailable", ["blocked-a", "blocked-b"]),
    server("tail", ["survives"]),
  ];
  const review = reviewRecipientRemainderProvenance({
    items,
    facts: facts(new Set(), ["primary", "tail"]),
    choice: "load-rest",
  });
  const result = recipientRemainderPositionMap(
    previewRows(items),
    items,
    review,
    [{ ...items[0], tools: [items[0].tools[0], items[0].tools[2]] }, items[2]],
  );

  assert.equal(result.canLoad, true);
  assert.deepEqual(
    result.rows.map(
      ({
        originalPosition,
        remainingPosition,
        server: name,
        tool,
        omissionReason,
      }) => ({
        originalPosition,
        remainingPosition,
        server: name,
        tool,
        omissionReason,
      }),
    ),
    [
      {
        originalPosition: 1,
        remainingPosition: 1,
        server: "primary",
        tool: "first",
        omissionReason: null,
      },
      {
        originalPosition: 2,
        remainingPosition: null,
        server: "primary",
        tool: "middle",
        omissionReason: null,
      },
      {
        originalPosition: 3,
        remainingPosition: 2,
        server: "primary",
        tool: "last",
        omissionReason: null,
      },
      {
        originalPosition: 4,
        remainingPosition: null,
        server: "unavailable",
        tool: "blocked-a",
        omissionReason: "server-without-address",
      },
      {
        originalPosition: 5,
        remainingPosition: null,
        server: "unavailable",
        tool: "blocked-b",
        omissionReason: "server-without-address",
      },
      {
        originalPosition: 6,
        remainingPosition: 3,
        server: "tail",
        tool: "survives",
        omissionReason: null,
      },
    ],
  );
  assert.equal(review.excluded[0].reason, "server-without-address");
});

test("keeps same-label skills distinct by repository, folder, and commit", () => {
  const first = skill("github.com/example/one", "skills/shared", commitA);
  const second = skill("github.com/example/two", "other/shared", commitB);
  const items = [first, second];
  const review = reviewRecipientRemainderProvenance({
    items,
    facts: facts(new Set([first.repo])),
    choice: "load-rest",
  });
  const result = mapFor(items, review);

  assert.deepEqual(
    result.rows.map(
      ({
        originalPosition,
        remainingPosition,
        name,
        repo,
        path,
        commit,
        omissionReason,
      }) => ({
        originalPosition,
        remainingPosition,
        name,
        repo,
        path,
        commit,
        omissionReason,
      }),
    ),
    [
      {
        originalPosition: 1,
        remainingPosition: 1,
        name: "shared-label",
        repo: first.repo,
        path: first.path,
        commit: commitA,
        omissionReason: null,
      },
      {
        originalPosition: 2,
        remainingPosition: null,
        name: "shared-label",
        repo: second.repo,
        path: second.path,
        commit: commitB,
        omissionReason: "repo-no-access",
      },
    ],
  );
});

test("a fresh recheck restoring an item produces new remaining positions", () => {
  const items = [
    localServer("offline", ["tool-a", "tool-b"]),
    skill("github.com/example/skill", "skills/task", commitA),
  ];
  const firstReview = reviewRecipientRemainderProvenance({
    items,
    facts: facts(new Set([items[1].repo])),
    choice: "load-rest",
  });
  assert.deepEqual(
    mapFor(items, firstReview).rows.map((row) => row.remainingPosition),
    [null, null, 1],
  );

  const restoredReview = reviewRecipientRemainderProvenance({
    items,
    facts: facts(new Set([items[1].repo]), ["offline"]),
    choice: "load-all",
  });
  const restored = mapFor(items, restoredReview);
  assert.equal(restored.canLoad, true);
  assert.deepEqual(
    restored.rows.map((row) => row.remainingPosition),
    [1, 2, 3],
  );
});

test("a recheck rejects an earlier proposal containing a now excluded row", () => {
  const items = [localServer("a", ["check"]), localServer("b", ["check"])];
  const reviewFor = (present) =>
    reviewRecipientRemainderProvenance({
      items,
      facts: facts(new Set(), [present]),
      choice: "load-rest",
    });
  const earlier = reviewFor("a");
  const current = reviewFor("b");
  const result = mapFor(items, current);
  assert.equal(result.canLoad, true);
  assert.deepEqual(
    result.rows.map(({ remainingPosition, omissionReason }) => [
      remainingPosition,
      omissionReason,
    ]),
    [
      [null, "server-without-address"],
      [1, null],
    ],
  );
  assert.throws(
    () =>
      recipientRemainderPositionMap(
        previewRows(items),
        items,
        current,
        earlier.proposedItems,
      ),
    /Remainder row/,
  );
});

test("tool origins must match across the preview, reviewed entries and proposal", () => {
  const local = localServer("primary", ["first", "last"]);
  const packaged = server("primary", ["first", "last"]);
  const remote = { ...local, url: "https://example.org/tools" };
  const reviewFor = (item) =>
    reviewRecipientRemainderProvenance({
      items: [item],
      facts: facts(new Set()),
      choice: "load-all",
    });
  assert.equal(reviewFor(local).excluded[0].reason, "server-without-address");
  for (const [original, other] of [
    [packaged, local],
    [packaged, { ...packaged, package: "npm:@example/primary@2.0.0" }],
    [packaged, remote],
    [remote, { ...remote, url: "https://example.org/other" }],
  ]) {
    const items = [original];
    const rows = previewRows(items);
    const review = reviewFor(original);
    assert.throws(
      () => recipientRemainderPositionMap(previewRows([other]), items, review),
      /Import preview rows/,
    );
    assert.throws(
      () => recipientRemainderPositionMap(rows, items, review, [other]),
      /Remainder row/,
    );
    const remaining = [
      { ...review.remaining[0], package: other.package, url: other.url },
    ];
    assert.throws(
      () =>
        recipientRemainderPositionMap(rows, items, { ...review, remaining }),
      /Remainder row/,
    );
  }
});

test("a URL server keeps its origin when proposed tools are filtered and reordered", () => {
  const item = {
    ...localServer("primary", ["first", "middle", "last"]),
    url: "https://example.org/tools",
  };
  const review = reviewRecipientRemainderProvenance({
    items: [item],
    facts: facts(new Set()),
    choice: "load-all",
  });
  const result = recipientRemainderPositionMap(
    previewRows([item]),
    [item],
    review,
    [{ ...item, tools: [item.tools[2], item.tools[0]] }],
  );
  assert.equal(result.canLoad, true);
  assert.deepEqual(
    result.rows.map((row) => [row.address, row.remainingPosition]),
    [
      [item.url, 2],
      [item.url, null],
      [item.url, 1],
    ],
  );
});

test("filtering out the last tool leaves no load action even with a server entry", () => {
  const items = [server("primary", ["check"])];
  const review = reviewRecipientRemainderProvenance({
    items,
    facts: facts(new Set()),
    choice: "load-all",
  });
  const result = recipientRemainderPositionMap(
    previewRows(items),
    items,
    review,
    [{ ...items[0], tools: [] }],
  );
  assert.equal(result.canLoad, false);
  assert.equal(result.rows[0].remainingPosition, null);
});

test("cancelled and empty remainders have no load action", () => {
  const items = [localServer("unavailable", ["blocked"])];
  const cancelled = reviewRecipientRemainderProvenance({
    items,
    facts: facts(new Set()),
    choice: "cancel",
  });
  const cancelledMap = mapFor(items, cancelled);
  assert.equal(cancelledMap.canLoad, false);
  assert.equal(cancelledMap.rows[0].remainingPosition, null);
  assert.equal(cancelledMap.rows[0].omissionReason, "server-without-address");

  const empty = reviewRecipientRemainderProvenance({
    items: [],
    facts: facts(new Set()),
    choice: "load-all",
  });
  const emptyMap = mapFor([], empty);
  assert.equal(empty.status, "empty");
  assert.equal(emptyMap.canLoad, false);
  assert.deepEqual(emptyMap.rows, []);
});

test("an exclusion for a missing local server cannot describe a different server or tool list", () => {
  const readable = skill(
    "github.com/example-org/skills",
    "skills/example-skill",
    commitA,
  );
  const local = localServer("example-mcp-server", [
    "create_page",
    "publish_page",
  ]);
  const review = reviewRecipientRemainderProvenance({
    items: [readable, local],
    facts: facts(new Set([readable.repo])),
    choice: "load-rest",
  });
  const original = mapFor([readable, local], review);
  assert.equal(original.canLoad, true);
  assert.equal(original.rows[2].omissionMessage, review.excluded[0].message);
  for (const replacement of [
    { ...local, package: "npm:@example-org/mcp-server@1.4.2" },
    { ...local, url: "https://example.org/tools" },
    { ...local, server: "other" },
    { ...local, tools: local.tools.slice(1) },
    {
      ...local,
      tools: [...local.tools, { name: "other", fingerprint: fp("3") }],
    },
    { ...local, tools: [local.tools[0], { ...local.tools[1], name: "other" }] },
    {
      ...local,
      tools: [local.tools[0], { ...local.tools[1], fingerprint: fp("3") }],
    },
    skill("github.com/example/other", "skills/example-skill", commitB),
  ]) {
    assert.throws(() => mapFor([readable, replacement], review), /Exclusion/);
  }
  assert.throws(() => mapFor([readable], review), /Exclusion/);
});

test("excluded skills must still match the name, repository, folder and commit", () => {
  const hidden = skill("github.com/example/one", "skills/shared", commitA);
  const available = server("present", ["check"]);
  const review = reviewRecipientRemainderProvenance({
    items: [hidden, available],
    facts: facts(new Set()),
    choice: "load-rest",
  });
  for (const change of [
    { name: "renamed" },
    { repo: "github.com/example/two" },
    { path: "skills/other" },
    { commit: commitB },
  ]) {
    assert.throws(
      () => mapFor([{ ...hidden, ...change }, available], review),
      /Exclusion/,
    );
  }
});

test("filtering the proposal cannot hide a mismatch in the reviewed items", () => {
  const kept = server("kept", ["keep"]);
  const reviewed = server("primary", ["first", "middle"]);
  const review = reviewRecipientRemainderProvenance({
    items: [kept, reviewed],
    facts: facts(new Set()),
    choice: "load-all",
  });
  const items = [kept, server("primary", ["first", "last"])];
  assert.throws(
    () =>
      recipientRemainderPositionMap(previewRows(items), items, review, [kept]),
    /Remainder row/,
  );
});
