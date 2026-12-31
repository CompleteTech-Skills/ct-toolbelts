import test from "node:test";
import assert from "node:assert/strict";
import { checkAvailability } from "../packages/core/src/unavailable-items.ts";
import { groupRecipientUnavailableReasons } from "../packages/picker/src/recipient-grouped-reasons.ts";

const skill = (name, repo, path) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit: "0123456789abcdef0123456789abcdef01234567",
});
const tool = (server, names, address) => ({
  kind: "tool",
  server,
  ...(address ? { package: address } : {}),
  tools: names.map((name) => ({
    name,
    fingerprint:
      "sha256:1111111111111111111111111111111111111111111111111111111111111111",
  })),
});
const facts = (repoAccess, serverPresent) => ({ repoAccess, serverPresent });

test("groups each omitted folder and tool by reason, preserving identities and offered choices", () => {
  const items = [
    skill("guide", "github.com/a/shared", "skills/guide"),
    skill("same-name", "github.com/a/shared", "skills/first/same-name"),
    skill("same-name", "github.com/a/shared", "skills/second/same-name"),
    skill("unknown", "github.com/b/unknown", "skills/unknown"),
    tool("missing-tools", ["read_one", "write_one"]),
    tool("uncertain-tools", ["inspect", "update"]),
    tool("present-local", ["local_check"]),
    tool("remote", ["remote_check"], "npm:@example/remote@1.0.0"),
  ];
  const availability = checkAvailability(
    items,
    facts(
      (repo) =>
        repo === "github.com/a/shared"
          ? "no-access"
          : repo === "github.com/b/unknown"
            ? "unknown"
            : "readable",
      (server) => {
        if (server === "present-local") return true;
        if (server === "missing-tools") return false;
        throw new Error("presence check did not complete");
      },
    ),
  );

  const grouped = groupRecipientUnavailableReasons(availability);
  assert.deepEqual(grouped.choices, ["load-rest", "cancel"]);
  assert.equal(grouped.availableCount, 2);
  assert.equal(grouped.unavailableCount, 6);
  assert.deepEqual(grouped.unavailable, [
    {
      reason: "repo-no-access",
      kind: "repository",
      repositories: [
        {
          repo: "github.com/a/shared",
          folders: [
            { name: "guide", path: "skills/guide" },
            { name: "same-name", path: "skills/first/same-name" },
            { name: "same-name", path: "skills/second/same-name" },
          ],
        },
      ],
    },
    {
      reason: "repo-not-checked",
      kind: "repository",
      repositories: [
        {
          repo: "github.com/b/unknown",
          folders: [{ name: "unknown", path: "skills/unknown" }],
        },
      ],
    },
    {
      reason: "server-without-address",
      kind: "server",
      servers: [{ server: "missing-tools", tools: ["read_one", "write_one"] }],
    },
    {
      reason: "server-presence-not-checked",
      kind: "server",
      servers: [{ server: "uncertain-tools", tools: ["inspect", "update"] }],
    },
  ]);
  assert.match(grouped.summary, /3 items: Repository access unavailable/);
  assert.match(
    grouped.summary,
    /1 item: Repository access could not be checked/,
  );
  assert.match(grouped.summary, /1 item: Local server not present/);
  assert.match(
    grouped.summary,
    /1 item: Local server presence could not be checked/,
  );
  assert.match(
    grouped.summary,
    /2 items remain available; choices: load remaining items, cancel import/,
  );
});

test("all unavailable keeps cancel as the only choice and accounts for every omitted item", () => {
  const availability = checkAvailability(
    [
      skill("private", "github.com/a/private", "nested/private"),
      tool("gone", ["one", "two"]),
    ],
    facts(
      () => "no-access",
      () => false,
    ),
  );
  const grouped = groupRecipientUnavailableReasons(availability);

  assert.deepEqual(grouped.choices, ["cancel"]);
  assert.equal(grouped.availableCount, 0);
  assert.equal(grouped.unavailableCount, 2);
  assert.match(grouped.summary, /1 item: Repository access unavailable/);
  assert.match(grouped.summary, /1 item: Local server not present/);
  assert.match(
    grouped.summary,
    /0 items remain available; choices: cancel import/,
  );
});
