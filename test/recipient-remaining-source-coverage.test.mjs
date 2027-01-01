import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildRemainingSourceCoverage,
  formatRemainingSourceCoverage,
  remainingSourceCoverageSection,
} from "../packages/picker/src/recipient-remaining-source-coverage.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function skill(name, repo, path, foundOn) {
  const item = {
    kind: "skill",
    name,
    repo,
    path,
    commit: COMMIT,
  };
  if (foundOn !== undefined) {
    item.found_on = foundOn;
  }
  return item;
}

function tool(server, toolNames, extra = {}) {
  return {
    kind: "tool",
    server,
    tools: toolNames.map((name, index) => ({
      name,
      fingerprint: `sha256:${String(index + 1)
        .repeat(64)
        .slice(0, 64)}`,
    })),
    ...extra,
  };
}

function makeFacts(repoMap = {}, serverMap = {}) {
  return {
    repoAccess(repo) {
      if (repoMap[repo] === "throw") {
        throw new Error("access check failed");
      }
      return repoMap[repo] ?? "unknown";
    },
    serverPresent(server) {
      if (serverMap[server] === "throw") {
        throw new Error("server check failed");
      }
      return Boolean(serverMap[server]);
    },
  };
}

test("shared sources count each site while keeping unique skill totals accurate", () => {
  const items = [
    skill("shared-ok", "github.com/org/open", "skills/shared-ok", [
      "alpha.example",
      "beta.example",
      "alpha.example",
    ]),
    skill("shared-denied", "github.com/org/private", "skills/shared-denied", [
      "alpha.example",
      "gamma.example",
    ]),
    skill("beta-only", "github.com/org/open", "skills/beta-only", [
      "beta.example",
    ]),
  ];

  const report = buildRemainingSourceCoverage(
    items,
    makeFacts({
      "github.com/org/open": "readable",
      "github.com/org/private": "no-access",
    }),
    "load-rest",
  );

  assert.equal(report.status, "continue");
  assert.equal(report.informational, true);
  assert.equal(report.toolOnlyRemainder, false);
  assert.equal(report.chosenItems.length, 2);

  assert.deepEqual(report.totals, {
    uniqueSkills: 3,
    retainedSkills: 2,
    omittedSkills: 1,
    multiSourceSkills: 2,
    missingDiscoverySkills: 0,
    sourceCount: 3,
    representedSourceCount: 2,
    lostSourceCount: 1,
    retainedToolServers: 0,
    omittedToolServers: 0,
    retainedToolCount: 0,
    omittedToolCount: 0,
  });

  const alpha = report.sources.find((s) => s.source === "alpha.example");
  const beta = report.sources.find((s) => s.source === "beta.example");
  const gamma = report.sources.find((s) => s.source === "gamma.example");

  assert.ok(alpha && beta && gamma);
  assert.equal(alpha.status, "partial");
  assert.equal(alpha.retainedCount, 1);
  assert.equal(alpha.omittedCount, 1);
  assert.equal(alpha.retained[0].name, "shared-ok");
  assert.equal(alpha.retained[0].path, "skills/shared-ok");
  assert.equal(alpha.retained[0].sharedSource, true);
  assert.deepEqual(alpha.retained[0].foundOn, [
    "alpha.example",
    "beta.example",
  ]);
  assert.equal(alpha.omitted[0].name, "shared-denied");
  assert.equal(alpha.omitted[0].path, "skills/shared-denied");
  assert.equal(alpha.omitted[0].reason, "repo-no-access");

  assert.equal(beta.status, "retained");
  assert.equal(beta.retainedCount, 2);
  assert.equal(beta.omittedCount, 0);

  assert.equal(gamma.status, "lost");
  assert.equal(gamma.retainedCount, 0);
  assert.equal(gamma.omittedCount, 1);

  const text = formatRemainingSourceCoverage(report);
  assert.match(text, /alpha\.example \[partial\]: 1 retained, 1 omitted/);
  assert.match(text, /beta\.example \[retained\]: 2 retained, 0 omitted/);
  assert.match(text, /gamma\.example \[lost\]: 0 retained, 1 omitted/);
  assert.match(text, /listed on multiple discovery sites/);
  assert.match(text, /shared: alpha\.example, beta\.example/);
});

test("tracks loss of the only skill from a source with name, folder, and reason", () => {
  const items = [
    skill("keep-me", "github.com/org/open", "skills/keep-me", ["site-a"]),
    skill("only-from-b", "github.com/org/locked", "skills/only-from-b", [
      "site-b",
    ]),
  ];

  const report = buildRemainingSourceCoverage(
    items,
    makeFacts({
      "github.com/org/open": "readable",
      "github.com/org/locked": "no-access",
    }),
    "load-rest",
  );

  const siteB = report.sources.find((s) => s.source === "site-b");
  assert.ok(siteB);
  assert.equal(siteB.status, "lost");
  assert.equal(siteB.totalCount, 1);
  assert.equal(siteB.retainedCount, 0);
  assert.equal(siteB.omittedCount, 1);
  assert.equal(siteB.omitted[0].name, "only-from-b");
  assert.equal(siteB.omitted[0].path, "skills/only-from-b");
  assert.equal(siteB.omitted[0].reason, "repo-no-access");
  assert.equal(report.totals.lostSourceCount, 1);
  assert.equal(report.totals.representedSourceCount, 1);

  const text = formatRemainingSourceCoverage(report);
  assert.match(text, /site-b \[lost\]: 0 retained, 1 omitted/);
  assert.match(text, /only-from-b \(skills\/only-from-b\)/);
  assert.match(text, /repo-no-access/);
});

test("treats missing discovery metadata separately and preserves tools outside source totals", () => {
  const items = [
    skill("with-site", "github.com/org/open", "skills/with-site", ["dir.test"]),
    skill("no-found-on", "github.com/org/open", "skills/no-found-on"),
    skill("empty-found-on", "github.com/org/private", "skills/empty-found-on", [
      "",
      "   ",
    ]),
    tool("pkg-server", ["read_file"], {
      package: "npm:@example-org/pkg-server@1.0.0",
    }),
    tool("local-missing", ["run_local", "inspect_local"]),
    tool("local-unknown", ["check_status"]),
  ];

  const report = buildRemainingSourceCoverage(
    items,
    makeFacts(
      {
        "github.com/org/open": "readable",
        "github.com/org/private": "no-access",
      },
      {
        "local-missing": false,
        "local-unknown": "throw",
      },
    ),
    "load-rest",
  );

  assert.equal(report.sources.length, 1);
  assert.equal(report.sources[0].source, "dir.test");
  assert.equal(report.totals.sourceCount, 1);
  assert.equal(report.totals.representedSourceCount, 1);
  assert.equal(report.totals.lostSourceCount, 0);

  assert.equal(report.missingDiscovery.totalCount, 2);
  assert.equal(report.missingDiscovery.retainedCount, 1);
  assert.equal(report.missingDiscovery.omittedCount, 1);
  assert.equal(report.missingDiscovery.retained[0].name, "no-found-on");
  assert.equal(report.missingDiscovery.omitted[0].name, "empty-found-on");

  assert.equal(report.totals.retainedToolServers, 1);
  assert.equal(report.totals.retainedToolCount, 1);
  assert.equal(report.totals.omittedToolServers, 2);
  assert.equal(report.totals.omittedToolCount, 3);

  assert.equal(report.retainedTools[0].server, "pkg-server");
  assert.equal(report.retainedTools[0].addressKind, "package");
  assert.deepEqual(report.retainedTools[0].tools, ["read_file"]);

  assert.equal(report.omittedTools[0].server, "local-missing");
  assert.equal(report.omittedTools[0].reason, "server-without-address");
  assert.deepEqual(report.omittedTools[0].tools, [
    "run_local",
    "inspect_local",
  ]);
  assert.equal(report.omittedTools[1].server, "local-unknown");
  assert.equal(report.omittedTools[1].reason, "server-presence-not-checked");
  assert.deepEqual(report.omittedTools[1].tools, ["check_status"]);

  const text = formatRemainingSourceCoverage(report);
  assert.match(
    text,
    /Missing discovery metadata \(excluded from source totals\)/,
  );
  assert.match(text, /Tools \(outside source totals\)/);
  assert.match(text, /server-without-address/);
  assert.match(text, /server-presence-not-checked/);
});

test("reports a tool-only remainder when all skills are unavailable", () => {
  const items = [
    skill("private-skill", "github.com/org/private", "skills/private", [
      "catalog.example",
    ]),
    tool("web-tools", ["fetch_page"], { url: "https://example.org/mcp" }),
  ];

  const report = buildRemainingSourceCoverage(
    items,
    makeFacts({ "github.com/org/private": "no-access" }),
    "load-rest",
  );

  assert.equal(report.status, "continue");
  assert.equal(report.toolOnlyRemainder, true);
  assert.equal(report.chosenItems.length, 1);
  assert.equal(report.chosenItems[0].kind, "tool");
  assert.equal(report.chosenItems[0].server, "web-tools");
  assert.equal(report.totals.retainedSkills, 0);
  assert.equal(report.totals.omittedSkills, 1);
  assert.equal(report.totals.lostSourceCount, 1);
  assert.equal(report.sources[0].status, "lost");

  const text = formatRemainingSourceCoverage(report);
  assert.match(text, /Tool-only remainder:/);
  assert.match(text, /web-tools \(url\)/);

  const section = remainingSourceCoverageSection(report);
  assert.equal(section.tag, "section");
});

for (const [choice, status, message] of [
  ["cancel", "cancelled", "Import cancelled. No items chosen to load."],
  [
    "load-all",
    "needs-choice",
    "Choice not accepted. Available choices: load-rest, cancel. No items chosen to load.",
  ],
]) {
  test(`${choice} shows no selection breakdown when the result is ${status}`, () => {
    const items = [
      skill(
        "example-skill",
        "github.com/example-org/skills",
        "skills/example-skill",
        ["skills.sh", "skillsmp"],
      ),
      tool("example-mcp-server", ["create_page", "publish_page"], {
        package: "npm:@example-org/mcp-server@1.4.2",
      }),
      skill("closed-skill", "github.com/org/closed", "skills/closed", [
        "skillsmp",
      ]),
      skill("unlisted", "github.com/example-org/skills", "skills/unlisted"),
      tool("local-missing", ["inspect_local"]),
    ];
    const facts = makeFacts({
      "github.com/example-org/skills": "readable",
      "github.com/org/closed": "no-access",
    });

    const report = buildRemainingSourceCoverage(items, facts, choice);
    assert.equal(report.status, status);
    assert.deepEqual(report.availableChoices, ["load-rest", "cancel"]);
    assert.equal(report.availability.available.length, 3);
    assert.equal(report.availability.unavailable.length, 2);
    assert.deepEqual(report.chosenItems, []);
    assert.equal(report.toolOnlyRemainder, false);
    for (const [name, count] of Object.entries(report.totals)) {
      assert.equal(count, 0, name);
    }
    assert.deepEqual(report.sources, []);
    assert.equal(report.missingDiscovery.totalCount, 0);
    assert.deepEqual(report.retainedTools, []);
    assert.deepEqual(report.omittedTools, []);

    assert.equal(
      formatRemainingSourceCoverage(report),
      `${message}\n${report.note}`,
    );
    const html = renderNodes([remainingSourceCoverageSection(report)]);
    assert.ok(html.includes(message));
    assert.ok(html.includes(report.note));
    assert.doesNotMatch(
      html,
      /retained|omitted|discovery sources recorded|<ul|<h4/i,
    );
  });
}

test("rechecking after access changes updates coverage without mutating inputs", () => {
  const originalFoundOn = ["source-a", "source-b"];
  const items = [
    skill(
      "later-granted",
      "github.com/org/team",
      "skills/later-granted",
      originalFoundOn,
    ),
    tool("local-helper", ["help"]),
  ];

  const before = buildRemainingSourceCoverage(
    items,
    makeFacts(
      { "github.com/org/team": "no-access" },
      { "local-helper": false },
    ),
    "cancel",
  );
  assert.equal(before.status, "cancelled");
  assert.deepEqual(before.availableChoices, ["cancel"]);
  assert.deepEqual(
    before.availability.unavailable.map(({ reason }) => reason),
    ["repo-no-access", "server-without-address"],
  );
  assert.equal(before.totals.lostSourceCount, 0);
  assert.equal(before.totals.representedSourceCount, 0);

  const after = buildRemainingSourceCoverage(
    items,
    makeFacts({ "github.com/org/team": "readable" }, { "local-helper": true }),
    "load-all",
  );
  assert.equal(after.status, "continue");
  assert.deepEqual(after.availableChoices, ["load-all", "cancel"]);
  assert.equal(after.chosenItems.length, 2);
  assert.equal(after.totals.lostSourceCount, 0);
  assert.equal(after.totals.representedSourceCount, 2);
  assert.equal(after.sources[0].status, "retained");
  assert.equal(after.sources[1].status, "retained");
  assert.deepEqual(items[0].found_on, originalFoundOn);
});

test("never infers repository access from discovery sites or failed checks", () => {
  const items = [
    skill("readable-from-site", "github.com/org/public", "skills/pub", [
      "github.com",
      "skills-hub.example",
    ]),
    skill("denied-same-site", "github.com/org/private", "skills/priv", [
      "github.com",
      "skills-hub.example",
    ]),
    skill("throwing-check", "github.com/org/broken", "skills/broken", [
      "github.com",
    ]),
  ];

  const report = buildRemainingSourceCoverage(
    items,
    makeFacts({
      "github.com/org/public": "readable",
      "github.com/org/private": "no-access",
      "github.com/org/broken": "throw",
    }),
    "load-rest",
  );

  assert.equal(report.chosenItems.length, 1);
  assert.equal(report.chosenItems[0].name, "readable-from-site");
  assert.equal(report.totals.retainedSkills, 1);
  assert.equal(report.totals.omittedSkills, 2);

  const githubGroup = report.sources.find((s) => s.source === "github.com");
  assert.ok(githubGroup);
  assert.equal(githubGroup.retainedCount, 1);
  assert.equal(githubGroup.omittedCount, 2);
  assert.equal(githubGroup.omitted[0].reason, "repo-no-access");
  assert.equal(githubGroup.omitted[1].reason, "repo-not-checked");
  assert.match(report.note, /never imply repository access/i);
});

test("strips unsafe control and bidi characters from rendered labels", () => {
  const items = [
    skill("bad\u202ename", "github.com/org/open", "skills/bad\u0007path", [
      "src\u200e.example",
    ]),
  ];

  const report = buildRemainingSourceCoverage(
    items,
    makeFacts({ "github.com/org/open": "readable" }),
    "load-all",
  );

  assert.equal(report.sources[0].source, "src.example");
  assert.equal(report.sources[0].retained[0].name, "badname");
  assert.equal(report.sources[0].retained[0].path, "skills/badpath");
});
