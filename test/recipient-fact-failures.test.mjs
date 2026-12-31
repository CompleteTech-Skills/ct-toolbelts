import test from "node:test";
import assert from "node:assert/strict";
import {
  checkAvailability,
  chooseItems,
} from "../packages/core/src/unavailable-items.ts";
import {
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = `sha256:${"1".repeat(64)}`;

function skill(name, repo, path = `skills/${name}`) {
  return { kind: "skill", name, repo, path, commit: COMMIT };
}

function server(name, tools, address) {
  return {
    kind: "tool",
    server: name,
    ...(address ? { package: address } : {}),
    tools: tools.map((toolName) => ({
      name: toolName,
      fingerprint: FINGERPRINT,
    })),
  };
}

function mixedBelt() {
  return {
    name: "recipient-fact-failures",
    version: "1.0.0",
    items: [
      skill("first-readable", "github.com/example/first"),
      skill("check-failed-skill", "github.com/example/check-failed"),
      skill("private-skill", "github.com/example/private"),
      server("check-failed-server", ["uncertain_read", "uncertain_write"]),
      server("missing-server", ["missing_lookup"], undefined),
      server("addressed-server", ["remote_query"], "npm:@example/remote@1.2.3"),
      skill("last-readable", "github.com/example/last"),
    ],
  };
}

test("recipient review isolates failed checks and preserves the available remainder", async (t) => {
  await t.test("mixed availability, cancellation, and recovered facts", () => {
    const belt = mixedBelt();
    const throwingFacts = {
      repoAccess(repo) {
        if (repo.endsWith("/check-failed"))
          throw new Error("offline repository");
        if (repo.endsWith("/private")) return "no-access";
        return "readable";
      },
      serverPresent(name) {
        if (name === "check-failed-server") throw new Error("inventory failed");
        if (name === "missing-server") return false;
        return true;
      },
    };

    const review = reviewRecipientAvailability(belt, throwingFacts);
    assert.deepEqual(review.availability.available, [
      belt.items[0],
      belt.items[5],
      belt.items[6],
    ]);
    assert.deepEqual(
      review.availability.unavailable.map(({ label, tools, reason }) => ({
        label,
        tools,
        reason,
      })),
      [
        { label: "check-failed-skill", tools: [], reason: "repo-not-checked" },
        { label: "private-skill", tools: [], reason: "repo-no-access" },
        {
          label: "check-failed-server",
          tools: ["uncertain_read", "uncertain_write"],
          reason: "server-presence-not-checked",
        },
        {
          label: "missing-server",
          tools: ["missing_lookup"],
          reason: "server-without-address",
        },
      ],
    );

    const html = renderPage(recipientChoiceView(review));
    for (const name of [
      "check-failed-skill",
      "private-skill",
      "check-failed-server",
      "uncertain_read",
      "uncertain_write",
      "missing-server",
      "missing_lookup",
    ]) {
      assert.ok(html.includes(name), `review should name ${name}`);
    }
    assert.ok(html.includes("Repository access could not be checked"));
    assert.ok(html.includes("Repository not accessible"));
    assert.ok(html.includes("Local server presence could not be checked"));
    assert.ok(html.includes("Local server not present and has no address"));

    const selected = chooseItems(review.availability, "load-rest");
    assert.equal(selected.status, "continue");
    assert.deepEqual(selected.items, [
      belt.items[0],
      belt.items[5],
      belt.items[6],
    ]);
    assert.equal(selected.items[1].tools[0].fingerprint, FINGERPRINT);
    assert.equal(selected.items[1].tools[0].name, "remote_query");

    const cancelled = chooseItems(review.availability, "cancel");
    assert.equal(cancelled.status, "cancelled");
    assert.deepEqual(cancelled.items, []);

    const recoveredFacts = {
      repoAccess: () => "readable",
      serverPresent: () => true,
    };
    const recovered = reviewRecipientAvailability(belt, recoveredFacts);
    assert.deepEqual(recovered.availability.unavailable, []);
    assert.deepEqual(recovered.availability.available, belt.items);
    assert.deepEqual(
      chooseItems(recovered.availability, "load-all").items,
      belt.items,
    );
    assert.deepEqual(review.availability.available, [
      belt.items[0],
      belt.items[5],
      belt.items[6],
    ]);
    assert.equal(review.availability.unavailable[0].reason, "repo-not-checked");
    assert.equal(
      review.availability.unavailable[2].reason,
      "server-presence-not-checked",
    );
  });

  await t.test(
    "all unavailable offers cancellation only and selects no items",
    () => {
      const items = [
        skill("unreadable", "github.com/example/unreadable"),
        server("absent-local", ["local_tool"]),
      ];
      const availability = checkAvailability(items, {
        repoAccess: () => "no-access",
        serverPresent: () => false,
      });

      assert.deepEqual(availability.choices, ["cancel"]);
      assert.deepEqual(availability.available, []);
      assert.deepEqual(chooseItems(availability, "load-rest"), {
        status: "needs-choice",
        items: [],
      });
      assert.deepEqual(chooseItems(availability, "cancel"), {
        status: "cancelled",
        items: [],
      });
    },
  );
});
