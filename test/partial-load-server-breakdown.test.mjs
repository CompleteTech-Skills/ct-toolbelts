import test from "node:test";
import assert from "node:assert/strict";
import { partialLoadServerBreakdown } from "../packages/picker/src/partial-load-server-breakdown.ts";

const fingerprint = "sha256:" + "a".repeat(64);

function toolServer(server, names) {
  return {
    kind: "tool",
    server,
    package: `npm:example/${server}@1.0.0`,
    tools: names.map((name) => ({ name, fingerprint })),
  };
}

function belt(items) {
  return {
    format_version: 1,
    name: "partial-load",
    version: "1.0.0",
    description: "Synthetic partial load inventory.",
    license: "CC-BY-4.0",
    tasks: ["inspect partial load"],
    category: "testing-and-quality",
    items,
  };
}

function ready(server, name) {
  return { kind: "tool", server, name, shown: `${server}/${name}` };
}

function failure(label, status, reason) {
  return { label, status, reason };
}

test("keeps identical ready and failed tool names attached to their own servers", () => {
  const result = partialLoadServerBreakdown({
    belt: belt([
      toolServer("alpha", ["shared", "bad"]),
      toolServer("beta", ["shared"]),
    ]),
    ready: [ready("alpha", "shared"), ready("beta", "shared")],
    failures: [failure("alpha/bad", "failed", "missing")],
  });

  assert.deepEqual(result.servers, [
    {
      server: "alpha",
      readyTools: ["shared"],
      failures: [
        {
          label: "alpha/bad",
          status: "failed",
          reason: "missing",
          scope: "tool",
          tool: "bad",
        },
      ],
    },
    { server: "beta", readyTools: ["shared"], failures: [] },
  ]);
  assert.deepEqual(result.ambiguousFailures, []);
});

test("keeps a failed skill separate when its label collides with a server", () => {
  const result = partialLoadServerBreakdown({
    belt: belt([
      {
        kind: "skill",
        name: "shared",
        repo: "github.com/example/skills",
        path: "skills/shared",
        commit: "0123456789abcdef0123456789abcdef01234567",
      },
      toolServer("shared", ["ready-tool"]),
    ]),
    ready: [ready("shared", "ready-tool")],
    failures: [failure("shared", "failed", "skill scan failed")],
  });

  assert.deepEqual(result.servers, [
    { server: "shared", readyTools: ["ready-tool"], failures: [] },
  ]);
  assert.deepEqual(result.ambiguousFailures, [
    failure("shared", "failed", "skill scan failed"),
  ]);
});

test("shows a server-wide failure separately from named failures while preserving ready tools", () => {
  const result = partialLoadServerBreakdown({
    belt: belt([
      toolServer("mixed", ["ready", "held", "unavailable"]),
      toolServer("offline", ["one", "two"]),
    ]),
    ready: [ready("mixed", "ready")],
    failures: [
      failure("mixed/held", "waiting", "approval pending"),
      failure("offline", "failed", "server could not start"),
    ],
  });

  assert.deepEqual(result.servers, [
    {
      server: "mixed",
      readyTools: ["ready"],
      failures: [
        {
          label: "mixed/held",
          status: "waiting",
          reason: "approval pending",
          scope: "tool",
          tool: "held",
        },
      ],
    },
    {
      server: "offline",
      readyTools: [],
      failures: [
        {
          label: "offline",
          status: "failed",
          reason: "server could not start",
          scope: "server",
        },
      ],
    },
  ]);
  assert.deepEqual(result.ambiguousFailures, []);
});

test("retains a bare failure label when it could name multiple server owners", () => {
  const result = partialLoadServerBreakdown({
    belt: belt([
      toolServer("alpha", ["lookup"]),
      toolServer("beta", ["lookup"]),
    ]),
    ready: [],
    failures: [failure("lookup", "waiting", "unknown owner")],
  });

  assert.deepEqual(result.ambiguousFailures, [
    failure("lookup", "waiting", "unknown owner"),
  ]);
  assert.deepEqual(
    result.servers.map((entry) => entry.failures),
    [[], []],
  );
});
