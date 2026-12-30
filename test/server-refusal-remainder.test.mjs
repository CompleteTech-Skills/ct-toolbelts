import test from "node:test";
import assert from "node:assert/strict";
import { buildServerRefusalRemainder } from "../packages/core/src/server-refusal-remainder.ts";

const hash = (ch) => `sha256:${ch.repeat(64)}`;

function skill(name) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit: "0123456789abcdef0123456789abcdef01234567",
  };
}

function npmServer(server, pkg, toolNames) {
  return {
    kind: "tool",
    server,
    package: pkg,
    tools: toolNames.map((name, i) => ({
      name,
      fingerprint: hash(String((i + 1) % 10)),
    })),
  };
}

function urlServer(server, url, toolNames) {
  return {
    kind: "tool",
    server,
    url,
    tools: toolNames.map((name, i) => ({
      name,
      fingerprint: hash(String((i + 2) % 10)),
    })),
  };
}

function makeBelt(items, overrides = {}) {
  return {
    format_version: 1,
    name: "sample-imported-belt",
    version: "1.0.0",
    description: "Fixture belt for server refusal remainder tests.",
    license: "CC-BY-4.0",
    tasks: ["review server offers"],
    category: "testing-and-quality",
    items,
    ...overrides,
  };
}

test("mixed belt preserves skills and existing server, excludes refused server tools, and keeps pending offer distinct", () => {
  const belt = makeBelt([
    skill("site-check"),
    npmServer("existing", "npm:@example-org/existing@1.0.0", ["read_file"]),
    npmServer("refused-srv", "npm:@example-org/refused@2.3.4", [
      "write_note",
      "delete_note",
    ]),
    urlServer("pending-srv", "https://pending.example.test/mcp", [
      "fetch_status",
    ]),
  ]);

  const result = buildServerRefusalRemainder({
    belt,
    known: [{ server: "existing", package: "npm:@example-org/existing@1.0.0" }],
    answers: {
      "refused-srv": "refuse",
    },
  });

  assert.equal(result.proposedOnly, true);
  assert.equal(result.emptyRemainder, false);
  assert.deepEqual(result.preservedSkills, ["site-check"]);
  assert.deepEqual(result.presentServers, [
    { itemIndex: 1, server: "existing", tools: ["read_file"] },
  ]);
  assert.deepEqual(
    result.remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `tool:${item.server}`,
    ),
    ["skill:site-check", "tool:existing"],
  );
  assert.deepEqual(result.plan.present, ["existing"]);
  assert.deepEqual(
    result.plan.offers.map((offer) => offer.server),
    ["refused-srv", "pending-srv"],
  );
  assert.deepEqual(result.plan.blocked, []);

  assert.equal(result.excluded.length, 1);
  assert.equal(result.excluded[0].itemIndex, 2);
  assert.equal(result.excluded[0].server, "refused-srv");
  assert.equal(result.excluded[0].reason, "refused");
  assert.deepEqual(result.excluded[0].tools, ["write_note", "delete_note"]);
  assert.match(result.excluded[0].message, /refused-srv/);
  assert.match(result.excluded[0].message, /write_note/);
  assert.match(result.excluded[0].message, /delete_note/);
  assert.match(result.excluded[0].message, /refused/i);

  assert.equal(result.pendingOffers.length, 1);
  assert.equal(result.pendingOffers[0].itemIndex, 3);
  assert.equal(result.pendingOffers[0].server, "pending-srv");
  assert.equal(result.pendingOffers[0].status, "unanswered");
  assert.deepEqual(result.pendingOffers[0].tools, ["fetch_status"]);
  assert.equal(result.pendingOffers[0].offer.kind, "contacts-address");
  assert.match(result.pendingOffers[0].message, /pending-srv/);
  assert.match(result.pendingOffers[0].message, /no answer/i);

  assert.deepEqual(result.needsSetup, []);
});

test("affirmative answer requires separate setup and is never counted as installed", () => {
  const belt = makeBelt([
    skill("helper"),
    npmServer("approved-srv", "npm:@example-org/new-tool@1.2.3", ["run_job"]),
  ]);

  const result = buildServerRefusalRemainder({
    belt,
    known: [],
    answers: new Map([["approved-srv", "add"]]),
  });

  assert.equal(result.proposedOnly, true);
  assert.deepEqual(result.preservedSkills, ["helper"]);
  assert.deepEqual(result.presentServers, []);
  assert.deepEqual(result.plan.present, []);
  assert.deepEqual(result.excluded, []);
  assert.deepEqual(result.pendingOffers, []);
  assert.deepEqual(
    result.remainder.items.map((item) => item.kind),
    ["skill"],
  );

  assert.equal(result.needsSetup.length, 1);
  assert.equal(result.needsSetup[0].itemIndex, 1);
  assert.equal(result.needsSetup[0].server, "approved-srv");
  assert.equal(result.needsSetup[0].status, "needs-setup");
  assert.equal(result.needsSetup[0].installed, false);
  assert.deepEqual(result.needsSetup[0].tools, ["run_job"]);
  assert.equal(result.needsSetup[0].offer.kind, "runs-program");
  assert.match(result.needsSetup[0].message, /separate setup/i);
  assert.match(result.needsSetup[0].message, /not installed/i);
});

test("same-name different-address conflict excludes conflicting tools while keeping matching entry", () => {
  const belt = makeBelt([
    npmServer("shared", "npm:@example-org/original@1.0.0", ["safe_read"]),
    npmServer("shared", "npm:@example-org/impostor@9.9.9", [
      "other_read",
      "other_write",
    ]),
  ]);

  const result = buildServerRefusalRemainder({
    belt,
    known: [{ server: "shared", package: "npm:@example-org/original@1.0.0" }],
    answers: { shared: "add" },
  });

  assert.equal(result.emptyRemainder, false);
  assert.deepEqual(result.presentServers, [
    { itemIndex: 0, server: "shared", tools: ["safe_read"] },
  ]);
  assert.equal(result.remainder.items.length, 1);
  assert.equal(
    result.remainder.items[0].package,
    "npm:@example-org/original@1.0.0",
  );
  assert.deepEqual(result.needsSetup, []);
  assert.deepEqual(result.pendingOffers, []);

  assert.equal(result.excluded.length, 1);
  assert.equal(result.excluded[0].itemIndex, 1);
  assert.equal(result.excluded[0].server, "shared");
  assert.equal(result.excluded[0].reason, "name-in-use");
  assert.deepEqual(result.excluded[0].tools, ["other_read", "other_write"]);
  assert.match(result.excluded[0].message, /different address/i);
  assert.match(result.excluded[0].message, /other_read/);
  assert.match(result.excluded[0].message, /other_write/);
});

test("no-address and bad-address blocked servers are excluded with affected tools", () => {
  const belt = makeBelt([
    {
      kind: "tool",
      server: "missing-origin",
      tools: [{ name: "orphan_tool", fingerprint: hash("a") }],
    },
    urlServer("bad-origin", "http://insecure.example.test/mcp", ["bad_tool"]),
  ]);

  const result = buildServerRefusalRemainder({
    belt,
    known: [],
    answers: {
      "missing-origin": "add",
      "bad-origin": "add",
    },
  });

  assert.equal(result.emptyRemainder, true);
  assert.deepEqual(result.remainder.items, []);
  assert.deepEqual(result.needsSetup, []);
  assert.deepEqual(result.pendingOffers, []);
  assert.deepEqual(
    result.excluded.map(({ server, reason, tools }) => ({
      server,
      reason,
      tools,
    })),
    [
      {
        server: "missing-origin",
        reason: "no-address",
        tools: ["orphan_tool"],
      },
      { server: "bad-origin", reason: "bad-address", tools: ["bad_tool"] },
    ],
  );
});

test("empty remainder when every item is refused, conflicting, pending, or awaiting setup", () => {
  const belt = makeBelt([
    npmServer("refused", "npm:@example-org/refused@1.0.0", ["a"]),
    npmServer("conflict", "npm:@example-org/new@1.0.0", ["b"]),
    urlServer("unanswered", "https://u.example.test/mcp", ["c"]),
    urlServer("setup-later", "https://s.example.test/mcp", ["d"]),
  ]);

  const result = buildServerRefusalRemainder({
    belt,
    known: [{ server: "conflict", package: "npm:@example-org/existing@1.0.0" }],
    answers: {
      refused: "refuse",
      unanswered: "unanswered",
      "setup-later": "add",
    },
  });

  assert.equal(result.emptyRemainder, true);
  assert.deepEqual(result.remainder.items, []);
  assert.deepEqual(result.preservedSkills, []);
  assert.deepEqual(result.presentServers, []);
  assert.equal(result.excluded.length, 2);
  assert.equal(result.pendingOffers.length, 1);
  assert.equal(result.needsSetup.length, 1);
  assert.equal(result.needsSetup[0].installed, false);
});

test("rejects non-exact answers and avoids prototype lookup on plain answer objects", () => {
  const belt = makeBelt([
    npmServer("toString", "npm:@example-org/proto@1.0.0", ["read"]),
  ]);

  const protoResult = buildServerRefusalRemainder({
    belt,
    known: [],
    answers: {},
  });
  assert.equal(protoResult.pendingOffers.length, 1);
  assert.equal(protoResult.pendingOffers[0].status, "unanswered");

  for (const badAnswer of ["yes", true, false, null, undefined, ""]) {
    assert.throws(
      () =>
        buildServerRefusalRemainder({
          belt,
          known: [],
          answers: { toString: badAnswer },
        }),
      RangeError,
    );
    assert.throws(
      () =>
        buildServerRefusalRemainder({
          belt,
          known: [],
          answers: new Map([["toString", badAnswer]]),
        }),
      RangeError,
    );
  }
});

test("does not mutate frozen inputs and clones returned items", () => {
  const frozenTool = Object.freeze({ name: "read", fingerprint: hash("1") });
  const frozenServer = Object.freeze({
    kind: "tool",
    server: "existing",
    package: "npm:@example-org/existing@1.0.0",
    tools: Object.freeze([frozenTool]),
  });
  const frozenSkill = Object.freeze({
    ...skill("kept"),
    found_on: Object.freeze(["catalog-a"]),
  });
  const frozenBelt = Object.freeze({
    format_version: 1,
    name: "frozen-belt",
    version: "1.0.0",
    tasks: Object.freeze(["check"]),
    items: Object.freeze([frozenSkill, frozenServer]),
  });
  const frozenKnown = Object.freeze([
    Object.freeze({
      server: "existing",
      package: "npm:@example-org/existing@1.0.0",
    }),
  ]);

  const result = buildServerRefusalRemainder({
    belt: frozenBelt,
    known: frozenKnown,
  });

  result.remainder.items[0].found_on.push("mutated");
  result.remainder.items[1].tools[0].name = "mutated";
  assert.deepEqual(frozenSkill.found_on, ["catalog-a"]);
  assert.equal(frozenTool.name, "read");
});
