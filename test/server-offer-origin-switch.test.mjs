import test from "node:test";
import assert from "node:assert/strict";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { buildServerRefusalRemainder } from "../packages/core/src/server-refusal-remainder.ts";

const fingerprint = `sha256:${"a".repeat(64)}`;

function server(origin, name = "lookup_record") {
  return {
    kind: "tool",
    server: "sample-server",
    ...origin,
    tools: [{ name, fingerprint }],
  };
}

function belt(items) {
  return {
    format_version: 1,
    name: "origin-review-fixture",
    version: "1.0.0",
    items,
  };
}

function review(item, known, answers = {}) {
  const plan = planServerOffers([item], known);
  const remainder = buildServerRefusalRemainder({
    belt: belt([item]),
    known,
    answers,
  });
  return { plan, remainder };
}

test("reviews server origin switches as independent offline offers", async (t) => {
  await t.test(
    "exact package is present, then a same-name HTTPS revision is offered",
    () => {
      const packageOrigin = {
        package: "npm:@example-org/sample-server@1.2.3",
      };
      const httpsOrigin = { url: "https://sample.example.test/mcp" };
      const knownPackage = [{ server: "sample-server", ...packageOrigin }];

      const initial = review(server(packageOrigin), knownPackage);
      assert.deepEqual(initial.plan, {
        present: ["sample-server"],
        offers: [],
        blocked: [],
      });
      assert.deepEqual(initial.remainder.presentServers, [
        { itemIndex: 0, server: "sample-server", tools: ["lookup_record"] },
      ]);

      const changed = review(server(httpsOrigin), knownPackage);
      assert.deepEqual(changed.plan.present, []);
      assert.deepEqual(changed.plan.blocked, [
        { server: "sample-server", reason: "name-in-use" },
      ]);
      assert.deepEqual(changed.plan.offers, []);
      assert.deepEqual(
        changed.remainder.excluded.map(({ reason }) => reason),
        ["name-in-use"],
      );

      const unconfiguredChange = review(server(httpsOrigin), []);
      assert.deepEqual(unconfiguredChange.plan, {
        present: [],
        offers: [
          {
            server: "sample-server",
            tools: ["lookup_record"],
            kind: "contacts-address",
            url: httpsOrigin.url,
            host: "sample.example.test",
          },
        ],
        blocked: [],
      });
      assert.equal(
        unconfiguredChange.remainder.pendingOffers[0]?.status,
        "unanswered",
      );
      assert.equal(
        unconfiguredChange.remainder.pendingOffers[0]?.offer.kind,
        "contacts-address",
      );
      assert.deepEqual(unconfiguredChange.remainder.remainder.items, []);
    },
  );

  await t.test(
    "reverse transition is a program offer, and refusal keeps other items",
    () => {
      const priorHttps = [
        {
          server: "sample-server",
          url: "https://sample.example.test/mcp",
        },
      ];
      const packageRevision = server({
        package: "npm:@example-org/sample-server@2.0.0",
      });
      const preservedSkill = {
        kind: "skill",
        name: "local-helper",
        repo: "github.com/example-org/sample-skills",
        path: "skills/local-helper",
        commit: "0123456789abcdef0123456789abcdef01234567",
      };
      const otherServer = server(
        { url: "https://other.example.test/mcp" },
        "read_status",
      );
      otherServer.server = "other-server";

      const requested = [packageRevision, otherServer];
      const priorOriginReview = review(packageRevision, priorHttps);
      assert.deepEqual(priorOriginReview.plan.blocked, [
        { server: "sample-server", reason: "name-in-use" },
      ]);

      const known = [
        { server: "other-server", url: "https://other.example.test/mcp" },
      ];
      const plan = planServerOffers(requested, known);
      assert.deepEqual(plan.present, ["other-server"]);
      assert.deepEqual(plan.blocked, []);
      assert.equal(plan.offers.length, 1);
      assert.deepEqual(plan.offers[0], {
        server: "sample-server",
        tools: ["lookup_record"],
        kind: "runs-program",
        package: "@example-org/sample-server",
        version: "2.0.0",
        command: ["npx", "--yes", "@example-org/sample-server@2.0.0"],
      });
      assert.deepEqual(
        plan.offers.map(({ server }) => server),
        ["sample-server"],
      );

      const result = buildServerRefusalRemainder({
        belt: belt([preservedSkill, ...requested]),
        known,
        answers: { "sample-server": "refuse" },
      });
      assert.deepEqual(
        result.excluded.map(({ server, reason, tools }) => ({
          server,
          reason,
          tools,
        })),
        [
          {
            server: "sample-server",
            reason: "refused",
            tools: ["lookup_record"],
          },
        ],
      );
      assert.deepEqual(
        result.remainder.items.map((item) =>
          item.kind === "skill" ? `skill:${item.name}` : `tool:${item.server}`,
        ),
        ["skill:local-helper", "tool:other-server"],
      );
      assert.deepEqual(result.pendingOffers, []);
      assert.deepEqual(
        result.presentServers.map(({ server }) => server),
        ["other-server"],
      );
    },
  );

  await t.test(
    "a new local-only revision remains present without an address",
    () => {
      const localOnly = server({});
      const knownLocal = [{ server: "sample-server" }];
      const { plan, remainder } = review(localOnly, knownLocal);

      assert.deepEqual(plan, {
        present: ["sample-server"],
        offers: [],
        blocked: [],
      });
      assert.deepEqual(remainder.presentServers, [
        { itemIndex: 0, server: "sample-server", tools: ["lookup_record"] },
      ]);
      assert.deepEqual(remainder.pendingOffers, []);
      assert.deepEqual(remainder.excluded, []);
    },
  );
});
