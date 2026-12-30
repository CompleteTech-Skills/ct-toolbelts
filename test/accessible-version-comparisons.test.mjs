import assert from "node:assert/strict";
import test from "node:test";
import {
  accessibilityProblems,
  meetsContrast,
} from "../packages/picker/src/accessibility.ts";
import { beltReviewChangesView } from "../packages/picker/src/belt-review-changes.ts";
import {
  PICKER_COLOURS,
  renderNodes,
} from "../packages/picker/src/picker-view.ts";

const commit = (letter) => letter.repeat(40);
const fingerprint = (letter) => `sha256:${letter.repeat(64)}`;

const softWarning = {
  outcome: "soft-warning",
  reason: "This approved item changed and remains covered with a warning.",
  requiresHumanApproval: false,
};
const allowed = {
  outcome: "allowed",
  reason: "The item remains covered.",
  requiresHumanApproval: false,
};
const approvalRequired = {
  outcome: "approval-required",
  reason: "This item needs approval.",
  requiresHumanApproval: true,
};

function item(id, kind, name, version, provider, decision) {
  return {
    id,
    kind,
    name,
    version,
    provider,
    trust: "Synthetic verified trust",
    flags: [],
    decision,
  };
}

function nodesOf(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    nodesOf(node.children, predicate, found);
  }
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function compareState(
  providers = ["Alpha", "Alpha", "Beta", "Stable", "Gamma"],
  cleared = false,
) {
  const ids = {
    first: JSON.stringify(["skill", "github.com/example/skills", "first"]),
    second: JSON.stringify(["skill", "github.com/example/skills", "second"]),
    tool: JSON.stringify(["tool", "example-server", "lookup"]),
    unchanged: JSON.stringify(["tool", "steady-server", "status"]),
    unchangedSkill: JSON.stringify([
      "skill",
      "github.com/example/skills",
      "steady",
    ]),
  };
  const previousItems = [
    item(
      ids.first,
      "skill",
      "First Skill",
      commit("a"),
      providers[0],
      approvalRequired,
    ),
    item(
      ids.second,
      "skill",
      "Second Skill",
      commit("c"),
      providers[1],
      approvalRequired,
    ),
    item(
      ids.tool,
      "tool",
      "lookup",
      fingerprint("1"),
      providers[2],
      approvalRequired,
    ),
    item(
      ids.unchanged,
      "tool",
      "status",
      fingerprint("e"),
      providers[3],
      approvalRequired,
    ),
    item(
      ids.unchangedSkill,
      "skill",
      "Steady Skill",
      commit("e"),
      providers[4],
      approvalRequired,
    ),
  ];
  const currentItems = [
    item(
      ids.first,
      "skill",
      "First Skill",
      commit("b"),
      providers[0],
      cleared ? allowed : softWarning,
    ),
    item(
      ids.second,
      "skill",
      "Second Skill",
      commit("d"),
      providers[1],
      softWarning,
    ),
    item(
      ids.tool,
      "tool",
      "lookup",
      fingerprint("2"),
      providers[2],
      softWarning,
    ),
    item(
      ids.unchanged,
      "tool",
      "status",
      fingerprint("e"),
      providers[3],
      approvalRequired,
    ),
    item(
      ids.unchangedSkill,
      "skill",
      "Steady Skill",
      commit("e"),
      providers[4],
      approvalRequired,
    ),
  ];
  const previous = {
    requestId: "synthetic-review",
    belt: "Synthetic Belt",
    items: previousItems,
  };
  const current = {
    requestId: "synthetic-review",
    belt: "Synthetic Belt",
    items: currentItems,
  };
  const changes = new Map([
    [
      ids.first,
      {
        kind: "skill",
        name: "First Skill",
        repository: "github.com/example/skills",
        previousCommit: commit("a"),
        currentCommit: commit("b"),
      },
    ],
    [
      ids.second,
      {
        kind: "skill",
        name: "Second Skill",
        repository: "github.com/example/skills",
        previousCommit: commit("c"),
        currentCommit: commit("d"),
      },
    ],
    [
      ids.tool,
      {
        kind: "tool",
        name: "lookup",
        server: "example-server",
        previousFingerprint: fingerprint("1"),
        currentFingerprint: fingerprint("2"),
        changedFields: ["description"],
      },
    ],
  ]);
  return beltReviewChangesView(previous, current, [], changes);
}

function inspect(view, expectedLinks) {
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  const links = nodesOf(view.body, (node) => node.tag === "a");
  assert.equal(links.length, expectedLinks);
  assert.ok(links.every((link) => typeof link.attrs.href === "string"));

  const buttons = nodesOf(view.body, (node) => node.tag === "button");
  assert.deepEqual(
    buttons.map((button) => textOf(button).trim()),
    ["Approve these 2 items", "Do not approve"],
  );
  assert.match(html, /<button type="submit">Approve these 2 items<\/button>/);
  assert.match(html, /<button type="submit">Do not approve<\/button>/);

  for (const colour of PICKER_COLOURS) {
    assert.equal(
      meetsContrast(colour.foreground, colour.background, colour.use),
      true,
      `${colour.name} contrast`,
    );
  }
  return { html, links };
}

test("mixed belt version comparisons stay understandable and keyboard reachable across review changes", () => {
  const initial = compareState();
  const first = inspect(initial, 2);
  const firstLinks = first.links.map((link) => ({
    label: textOf(link),
    href: link.attrs.href,
  }));
  assert.deepEqual(firstLinks, [
    {
      label: `https://github.com/example/skills/compare/${commit("a")}...${commit("b")}`,
      href: `https://github.com/example/skills/compare/${commit("a")}...${commit("b")}`,
    },
    {
      label: `https://github.com/example/skills/compare/${commit("c")}...${commit("d")}`,
      href: `https://github.com/example/skills/compare/${commit("c")}...${commit("d")}`,
    },
  ]);
  assert.match(first.html, /First Skill changed from a{12} to b{12}/);
  assert.match(first.html, /Second Skill changed from c{12} to d{12}/);
  assert.match(
    first.html,
    /lookup on server example-server changed from sha256:1{12} to sha256:2{12}/,
  );
  assert.match(first.html, /Version: sha256:e{64}/);
  assert.doesNotMatch(
    first.html,
    /#(?:[\da-f]{3}){2}\b|\b(?:red|green|yellow|amber)\b/i,
  );

  const firstHeading = first.html.indexOf("First Skill");
  const secondHeading = first.html.indexOf("Second Skill");
  const toolText = first.html.indexOf(
    "lookup on server example-server changed",
  );
  assert.ok(
    firstHeading >= 0 &&
      firstHeading < secondHeading &&
      secondHeading < toolText,
  );
  assert.ok(first.html.indexOf("Approve these 2 items") > toolText);

  const regrouped = inspect(
    compareState(["Zulu", "Alpha", "Beta", "Zulu", "Alpha"]),
    2,
  );
  assert.deepEqual(
    regrouped.links.map((link) => link.attrs.href),
    firstLinks.map((link) => link.href),
    "provider regrouping preserves each comparison destination and reading sequence",
  );
  assert.ok(regrouped.html.indexOf("Alpha") < regrouped.html.indexOf("Zulu"));

  const warningCleared = inspect(
    compareState(["Alpha", "Alpha", "Beta"], true),
    1,
  );
  assert.doesNotMatch(warningCleared.html, /First Skill changed from/);
  assert.match(warningCleared.html, /Second Skill changed from/);
  assert.match(
    warningCleared.html,
    /lookup on server example-server changed from/,
  );
  assert.equal(warningCleared.links[0].attrs.href, firstLinks[1].href);
});
