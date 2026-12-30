import test from "node:test";
import assert from "node:assert/strict";
import { beltReviewRequest } from "../packages/picker/src/belt-review-rows.ts";
import { beltReviewProviderEvidence } from "../packages/picker/src/belt-review-provider-evidence.ts";

const decision = (outcome, reason = `${outcome} synthetic`) => ({
  outcome,
  reason,
  requiresHumanApproval:
    outcome === "approval-required" || outcome === "paused",
});

const commitA = "a".repeat(40);
const commitB = "b".repeat(40);
const fingerprintA = `sha256:${"1".repeat(64)}`;
const fingerprintB = `sha256:${"2".repeat(64)}`;

const belt = {
  format_version: 1,
  name: "origin-evidence",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "helper",
      repo: "github.com/example/one",
      path: "skills/helper",
      commit: commitA,
    },
    {
      kind: "skill",
      name: "helper",
      repo: "github.com/example/two",
      path: "skills/helper",
      commit: commitB,
    },
    {
      kind: "tool",
      server: "server-one",
      package: "npm:example-one@1.0.0",
      tools: [
        { name: "lookup", fingerprint: fingerprintA },
        { name: "covered", fingerprint: fingerprintB },
        { name: "paused", fingerprint: `sha256:${"3".repeat(64)}` },
        { name: "mystery", fingerprint: `sha256:${"5".repeat(64)}` },
      ],
    },
    {
      kind: "tool",
      server: "server-two",
      url: "https://example.test/mcp",
      tools: [{ name: "lookup", fingerprint: `sha256:${"4".repeat(64)}` }],
    },
  ],
};

const skill = (repo, path) => ({ kind: "skill", repo, path });
const tool = (server, name) => ({ kind: "tool", server, name });
const fact = (identity, version, extra = {}) => ({
  identity,
  version,
  provider: "Same display label",
  trust: "Synthetic verified trust",
  flags: [],
  decision: decision("approval-required"),
  ...extra,
});

const facts = [
  fact(skill("github.com/example/one", "skills/helper"), commitA, {
    flags: ["network"],
  }),
  fact(skill("github.com/example/two", "skills/helper"), commitB, {
    trust: "Synthetic community trust",
    flags: ["exec"],
  }),
  fact(tool("server-one", "lookup"), fingerprintA),
  fact(tool("server-one", "covered"), fingerprintB, {
    decision: decision("allowed", "Already covered"),
    trust: "Synthetic local trust",
    flags: ["pinned"],
  }),
  fact(tool("server-one", "paused"), `sha256:${"3".repeat(64)}`, {
    decision: decision("paused", "Synthetic scan block"),
    flags: ["scan-alert"],
  }),
  fact(tool("server-one", "mystery"), `sha256:${"5".repeat(64)}`, {
    provider: null,
  }),
  fact(tool("server-two", "lookup"), `sha256:${"4".repeat(64)}`),
];

test("breaks matching provider labels down by distinct origins and preserves member facts", () => {
  const request = beltReviewRequest(belt, "request-origin-evidence", facts);
  const evidence = beltReviewProviderEvidence(request);

  assert.deepEqual(
    evidence.providers.map(({ provider, label }) => ({ provider, label })),
    [
      { provider: "Same display label", label: "Same display label" },
      { provider: null, label: "Provider not known" },
    ],
  );
  const known = evidence.providers[0];
  assert.deepEqual(
    known.repositories.map(({ repository, folders }) => ({
      repository,
      folders: folders.map(({ path, skills }) => ({
        path,
        skills: skills.map(({ name, version, trust, flags, outcome }) => ({
          name,
          version,
          trust,
          flags,
          outcome,
        })),
      })),
    })),
    [
      {
        repository: "github.com/example/one",
        folders: [
          {
            path: "skills/helper",
            skills: [
              {
                name: "helper",
                version: commitA,
                trust: "Synthetic verified trust",
                flags: ["network"],
                outcome: "approval-required",
              },
            ],
          },
        ],
      },
      {
        repository: "github.com/example/two",
        folders: [
          {
            path: "skills/helper",
            skills: [
              {
                name: "helper",
                version: commitB,
                trust: "Synthetic community trust",
                flags: ["exec"],
                outcome: "approval-required",
              },
            ],
          },
        ],
      },
    ],
  );
  assert.deepEqual(
    known.questions.map(({ name }) => name),
    ["helper", "helper", "lookup", "lookup"],
  );
  assert.deepEqual(
    known.servers.map(({ server }) => server),
    ["server-one", "server-two"],
  );
  assert.deepEqual(
    known.servers[0].tools.map(({ name, outcome }) => [name, outcome]),
    [
      ["covered", "allowed"],
      ["lookup", "approval-required"],
      ["paused", "paused"],
    ],
  );
  assert.deepEqual(known.servers[0].tools[0].flags, ["pinned"]);
  assert.equal(known.servers[0].tools[0].trust, "Synthetic local trust");
  assert.deepEqual(known.servers[0].tools[2].flags, ["scan-alert"]);
  assert.equal(known.servers[0].tools[2].reason, "Synthetic scan block");
  assert.deepEqual(
    known.servers[1].tools.map(({ name }) => name),
    ["lookup"],
  );
  const unknown = evidence.providers[1];
  assert.deepEqual(unknown.repositories, []);
  assert.deepEqual(
    unknown.servers.map(({ server }) => server),
    ["server-one"],
  );
  assert.deepEqual(
    unknown.questions.map(({ name }) => name),
    ["mystery"],
  );
  assert.equal(evidence.questions.length, 5);
  assert.ok(
    evidence.questions.every(({ outcome }) => outcome === "approval-required"),
  );
});

test("keeps unknown origins explicit and produces identical evidence for reordered facts", () => {
  const originless = {
    ...beltReviewRequest(belt, "request-originless", facts),
    items: beltReviewRequest(belt, "request-originless", facts).items.map(
      (item) =>
        item.id === JSON.stringify(["tool", "server-one", "mystery"])
          ? { ...item, origin: undefined }
          : item,
    ),
  };
  const forward = beltReviewProviderEvidence(originless);
  const reversedRequest = beltReviewRequest(
    belt,
    "request-originless",
    [...facts].reverse(),
  );
  const reversedOriginless = {
    ...reversedRequest,
    items: reversedRequest.items.map((item) =>
      item.id === JSON.stringify(["tool", "server-one", "mystery"])
        ? { ...item, origin: undefined }
        : item,
    ),
  };
  assert.deepEqual(
    forward.providers[1].unknownOrigins.map(({ name }) => name),
    ["mystery"],
  );
  assert.deepEqual(forward, beltReviewProviderEvidence(reversedOriginless));
  assert.equal(forward.questions.length, 5);
});

test("groups same named skills by repository and folder", () => {
  const sameRepositoryBelt = {
    format_version: 1,
    name: "same-repository-folders",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "helper",
        repo: "github.com/example/one",
        path: "skills/a",
        commit: commitA,
      },
      {
        kind: "skill",
        name: "helper",
        repo: "github.com/example/one",
        path: "skills/b",
        commit: commitB,
      },
    ],
  };
  const sameRepositoryFacts = [
    fact(skill("github.com/example/one", "skills/a"), commitA),
    fact(skill("github.com/example/one", "skills/b"), commitB),
  ];
  const evidence = beltReviewProviderEvidence(
    beltReviewRequest(
      sameRepositoryBelt,
      "request-same-repository-folders",
      sameRepositoryFacts,
    ),
  );

  assert.deepEqual(evidence.providers[0].repositories, [
    {
      repository: "github.com/example/one",
      folders: [
        {
          path: "skills/a",
          skills: [
            {
              id: JSON.stringify([
                "skill",
                "github.com/example/one",
                "skills/a",
              ]),
              kind: "skill",
              name: "helper",
              version: commitA,
              trust: "Synthetic verified trust",
              flags: [],
              outcome: "approval-required",
              reason: "approval-required synthetic",
              requiresHumanApproval: true,
            },
          ],
        },
        {
          path: "skills/b",
          skills: [
            {
              id: JSON.stringify([
                "skill",
                "github.com/example/one",
                "skills/b",
              ]),
              kind: "skill",
              name: "helper",
              version: commitB,
              trust: "Synthetic verified trust",
              flags: [],
              outcome: "approval-required",
              reason: "approval-required synthetic",
              requiresHumanApproval: true,
            },
          ],
        },
      ],
    },
  ]);
});
