import test from "node:test";
import assert from "node:assert/strict";
import { buildServerRefusalRemainder } from "../packages/core/src/server-refusal-remainder.ts";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import {
  readServerOfferChoices,
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";

const hash = (digit) => `sha256:${digit.repeat(64)}`;

function skill() {
  return {
    kind: "skill",
    name: "site-check",
    repo: "github.com/example-org/sample-skills",
    path: "skills/site-check",
    commit: "0123456789abcdef0123456789abcdef01234567",
  };
}

function packageServer(server, pkg, tools) {
  return {
    kind: "tool",
    server,
    package: pkg,
    tools: tools.map((name, index) => ({
      name,
      fingerprint: hash(String(index + 1)),
    })),
  };
}

function httpsServer(server, url, tools) {
  return {
    kind: "tool",
    server,
    url,
    tools: tools.map((name, index) => ({
      name,
      fingerprint: hash(String(index + 3)),
    })),
  };
}

function belt(items) {
  return {
    format_version: 1,
    name: "partial-setup-review",
    version: "1.0.0",
    description: "Synthetic partial setup fixture.",
    license: "CC-BY-4.0",
    tasks: ["review missing servers"],
    category: "testing-and-quality",
    items,
  };
}

function pickerAnswers(plan, decisions) {
  const values = { action: [SERVER_OFFER_REVIEW_ACTION] };
  plan.offers.forEach((offer, index) => {
    if (decisions[offer.server] !== undefined) {
      values[serverOfferFieldName(index)] = [decisions[offer.server]];
    }
  });
  const result = readServerOfferChoices(values, plan);
  assert.equal(result.status, "proposed");
  return new Map(
    result.choices
      .filter((choice) => choice.decision !== "unanswered")
      .map((choice) => [choice.server, choice.decision]),
  );
}

test("partial setup rebuilds package and HTTPS offers without losing or duplicating remainder tools", () => {
  for (const [newlyPresent, refused] of [
    [
      packageServer("package-added", "npm:@example-org/package@1.2.3", [
        "package_read",
        "package_write",
      ]),
      httpsServer("https-refused", "https://refused.example.test/mcp", [
        "remote_delete",
      ]),
    ],
    [
      httpsServer("https-added", "https://added.example.test/mcp", [
        "remote_read",
        "remote_search",
      ]),
      packageServer("package-refused", "npm:@example-org/refused@2.0.0", [
        "package_delete",
      ]),
    ],
  ]) {
    const original = belt([
      skill(),
      packageServer("already-there", "npm:@example-org/local@1.0.0", [
        "local_status",
      ]),
      newlyPresent,
      refused,
    ]);
    const initialPlan = planServerOffers(
      original.items.filter((item) => item.kind === "tool"),
      [{ server: "already-there", package: "npm:@example-org/local@1.0.0" }],
    );
    assert.deepEqual(
      initialPlan.offers.map((offer) => offer.server),
      [newlyPresent.server, refused.server],
    );

    const answers = pickerAnswers(initialPlan, {
      [newlyPresent.server]: "add",
      [refused.server]: "refuse",
    });
    const afterSetup = buildServerRefusalRemainder({
      belt: original,
      known: [
        { server: "already-there", package: "npm:@example-org/local@1.0.0" },
        newlyPresent.package !== undefined
          ? { server: newlyPresent.server, package: newlyPresent.package }
          : { server: newlyPresent.server, url: newlyPresent.url },
      ],
      answers,
    });

    assert.deepEqual(afterSetup.plan.present, [
      "already-there",
      newlyPresent.server,
    ]);
    assert.deepEqual(
      afterSetup.plan.offers.map((offer) => offer.server),
      [refused.server],
    );
    assert.deepEqual(
      afterSetup.remainder.items.map((item) =>
        item.kind === "skill" ? `skill:${item.name}` : `tool:${item.server}`,
      ),
      ["skill:site-check", "tool:already-there", `tool:${newlyPresent.server}`],
    );
    assert.equal(
      afterSetup.remainder.items.filter(
        (item) => item.kind === "tool" && item.server === newlyPresent.server,
      ).length,
      1,
    );
    assert.deepEqual(
      afterSetup.presentServers.at(-1).tools,
      newlyPresent.tools.map((tool) => tool.name),
    );
    assert.deepEqual(
      afterSetup.excluded.map(({ server, reason }) => ({ server, reason })),
      [{ server: refused.server, reason: "refused" }],
    );
    assert.equal(
      afterSetup.remainder.items.some(
        (item) => item.kind === "tool" && item.server === refused.server,
      ),
      false,
    );
    assert.equal(
      afterSetup.needsSetup.some((entry) => entry.server === refused.server),
      false,
    );
  }
});

test("an accepted server still absent after the recheck stays separate and is not installed", () => {
  const requested = httpsServer(
    "still-missing",
    "https://missing.example.test/mcp",
    ["lookup"],
  );
  const original = belt([
    skill(),
    packageServer("already-there", "npm:@example-org/local@1.0.0", ["status"]),
    requested,
    packageServer("refused", "npm:@example-org/refused@1.0.0", ["remove"]),
  ]);
  const initialPlan = planServerOffers(
    original.items.filter((item) => item.kind === "tool"),
    [{ server: "already-there", package: "npm:@example-org/local@1.0.0" }],
  );
  const answers = pickerAnswers(initialPlan, {
    "still-missing": "add",
    refused: "refuse",
  });

  const afterRecheck = buildServerRefusalRemainder({
    belt: original,
    known: [
      { server: "already-there", package: "npm:@example-org/local@1.0.0" },
    ],
    answers,
  });

  assert.deepEqual(
    afterRecheck.needsSetup.map(({ server, status, installed, tools }) => ({
      server,
      status,
      installed,
      tools,
    })),
    [
      {
        server: "still-missing",
        status: "needs-setup",
        installed: false,
        tools: ["lookup"],
      },
    ],
  );
  assert.deepEqual(
    afterRecheck.remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `tool:${item.server}`,
    ),
    ["skill:site-check", "tool:already-there"],
  );
  assert.deepEqual(
    afterRecheck.excluded.map((entry) => entry.server),
    ["refused"],
  );
  assert.deepEqual(
    afterRecheck.presentServers.map((entry) => entry.server),
    ["already-there"],
  );
});
