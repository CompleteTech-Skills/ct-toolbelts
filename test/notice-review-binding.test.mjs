import test from "node:test";
import assert from "node:assert/strict";
import { beltApprovalView } from "../packages/picker/src/belt-approval.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const oldCommit = (letter) => letter.repeat(40);
const newCommit = (letter) => letter.repeat(40);
const oldFingerprint = (letter) => `sha256:${letter.repeat(64)}`;
const newFingerprint = (letter) => `sha256:${letter.repeat(64)}`;

const softWarning = {
  outcome: "soft-warning",
  reason:
    "The approved item changed; updates remain covered with a soft warning.",
  requiresHumanApproval: false,
};
const approvalRequired = {
  outcome: "approval-required",
  reason: "This item needs approval.",
  requiresHumanApproval: true,
};
const allowed = {
  outcome: "allowed",
  reason: "The exact approved version matches.",
  requiresHumanApproval: false,
};

function facts(itemId, currentVersion, evidence, overrides = {}) {
  return {
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time-plus-updates",
    itemId,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:demo",
      setting: "one-time-plus-updates",
      operations: ["load"],
      itemId,
      approvedVersion: evidence,
    },
    ...overrides,
  };
}

function reviewed(id, kind, name, version, decision = softWarning) {
  return {
    id,
    kind,
    name,
    version,
    provider: "Acme",
    trust: "Community",
    flags: [],
    decision,
  };
}

test("binds mixed belt update details to each reviewed identity and version", () => {
  const skillOne = {
    kind: "skill",
    repo: "github.com/acme/skills",
    path: "one",
  };
  const skillTwo = {
    kind: "skill",
    repo: "github.com/acme/skills",
    path: "two",
  };
  const toolA = { kind: "tool", server: "server-a", name: "shared" };
  const toolB = { kind: "tool", server: "server-b", name: "shared" };
  const rows = [
    reviewed(
      JSON.stringify(["skill", skillOne.repo, skillOne.path]),
      "skill",
      "Same skill",
      newCommit("b"),
    ),
    reviewed(
      JSON.stringify(["skill", skillTwo.repo, skillTwo.path]),
      "skill",
      "Same skill",
      newCommit("d"),
    ),
    reviewed(
      JSON.stringify(["tool", toolA.server, toolA.name]),
      "tool",
      "shared",
      newFingerprint("2"),
    ),
    reviewed(
      JSON.stringify(["tool", toolB.server, toolB.name]),
      "tool",
      "shared",
      newFingerprint("4"),
    ),
    reviewed(
      JSON.stringify(["skill", skillOne.repo, "unchanged"]),
      "skill",
      "Unchanged",
      newCommit("e"),
      allowed,
    ),
  ];
  const evidence = [
    {
      identity: skillTwo,
      facts: facts(
        "github.com/acme/skills/two",
        newCommit("d"),
        oldCommit("c"),
      ),
      item: {
        kind: "skill",
        itemId: "github.com/acme/skills/two",
        name: "Same skill",
        repository: skillTwo.repo,
        currentCommit: newCommit("d"),
      },
    },
    {
      identity: toolB,
      facts: facts("server-b/shared", newFingerprint("4"), oldFingerprint("3")),
      item: {
        kind: "tool",
        itemId: "server-b/shared",
        name: "shared",
        server: "server-b",
        currentFingerprint: newFingerprint("4"),
        changedFields: ["description"],
      },
    },
    {
      identity: skillOne,
      facts: facts(
        "github.com/acme/skills/one",
        newCommit("b"),
        oldCommit("a"),
      ),
      item: {
        kind: "skill",
        itemId: "github.com/acme/skills/one",
        name: "Same skill",
        repository: skillOne.repo,
        currentCommit: newCommit("b"),
      },
    },
    {
      identity: toolA,
      facts: facts("server-a/shared", newFingerprint("2"), oldFingerprint("1")),
      item: {
        kind: "tool",
        itemId: "server-a/shared",
        name: "shared",
        server: "server-a",
        currentFingerprint: newFingerprint("2"),
        changedFields: ["input schema"],
      },
    },
  ];
  const html = renderNodes(
    beltApprovalView({ requestId: "r", belt: "demo", items: rows }, [], {
      operation: "load",
      evidence,
    }).body,
  );

  assert.match(
    html,
    new RegExp(`compare/${oldCommit("a")}\\.\\.\\.${newCommit("b")}`),
  );
  assert.match(
    html,
    new RegExp(`compare/${oldCommit("c")}\\.\\.\\.${newCommit("d")}`),
  );
  assert.match(
    html,
    /shared on server server-a changed from sha256:1{12} to sha256:2{12}\. Changed fields: input schema/,
  );
  assert.match(
    html,
    /shared on server server-b changed from sha256:3{12} to sha256:4{12}\. Changed fields: description/,
  );
  assert.doesNotMatch(html, /Unchanged changed from/);
  assert.doesNotMatch(html, /Unchanged|Unchanged changed from/);
});

test("missing, mismatched, and ordinary approval evidence do not invent change details", () => {
  const row = reviewed("skill-row", "skill", "Same", newCommit("b"));
  const html = renderNodes(
    beltApprovalView({ requestId: "r", belt: "demo", items: [row] }, [], {
      operation: "load",
      evidence: [
        {
          identity: {
            kind: "skill",
            repo: "github.com/acme/skills",
            path: "other",
          },
          facts: facts(
            "github.com/acme/skills/other",
            newCommit("b"),
            oldCommit("a"),
          ),
          item: {
            kind: "skill",
            itemId: "github.com/acme/skills/other",
            name: "Same",
            repository: "github.com/acme/skills",
            currentCommit: newCommit("b"),
          },
        },
      ],
    }).body,
  );
  assert.match(
    html,
    /Same: The approved item changed; updates remain covered with a soft warning\./,
  );
  assert.doesNotMatch(html, /compare\/|changed from/);

  const askHtml = renderNodes(
    beltApprovalView(
      {
        requestId: "r2",
        belt: "demo",
        items: [
          reviewed("ask", "skill", "New", newCommit("f"), approvalRequired),
        ],
      },
      [],
      {
        operation: "load",
        evidence: [
          {
            identity: {
              kind: "skill",
              repo: "github.com/acme/skills",
              path: "new",
            },
            facts: facts(
              "github.com/acme/skills/new",
              newCommit("f"),
              oldCommit("e"),
            ),
            item: {
              kind: "skill",
              itemId: "github.com/acme/skills/new",
              name: "New",
              repository: "github.com/acme/skills",
              currentCommit: newCommit("f"),
            },
          },
        ],
      },
    ).body,
  );
  assert.match(askHtml, /Items needing approval: 1/);
  assert.doesNotMatch(askHtml, /New changed from|compare\//);
});
