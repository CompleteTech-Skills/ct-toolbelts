import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { createUpdateNoticeFromEvidence } from "../packages/core/src/version-notice-evidence.ts";
import { beltApprovalView } from "../packages/picker/src/belt-approval.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

// Inert approval decisions (never mutated or persisted).
const SOFT_WARNING = Object.freeze({
  outcome: "soft-warning",
  reason:
    "The approved item changed; updates remain covered with a soft warning.",
  requiresHumanApproval: false,
});
const ALLOWED = Object.freeze({
  outcome: "allowed",
  reason: "The exact approved version matches.",
  requiresHumanApproval: false,
});
const APPROVAL_REQUIRED = Object.freeze({
  outcome: "approval-required",
  reason: "This item needs approval.",
  requiresHumanApproval: true,
});

function skillCommitPair(prefix, prevFill, currFill, length = 40) {
  const rest = length - prefix.length;
  return {
    previousCommit: `${prefix}${prevFill.repeat(rest)}`,
    currentCommit: `${prefix}${currFill.repeat(rest)}`,
  };
}

function toolFingerprintPair(prefix, prevFill, currFill) {
  const rest = 64 - prefix.length;
  return {
    previousFingerprint: `sha256:${prefix}${prevFill.repeat(rest)}`,
    currentFingerprint: `sha256:${prefix}${currFill.repeat(rest)}`,
  };
}

function makeEvidenceFacts(
  itemId,
  currentVersion,
  approvedVersion,
  setting = "one-time-plus-updates",
) {
  const scope = "belt";
  const scopeId = "belt:prefix-collision-demo";
  const evidence = Object.freeze({
    valid: true,
    scope,
    scopeId,
    setting,
    operations: Object.freeze(["load"]),
    ...(setting === "never-ask"
      ? {
          observedVersions: Object.freeze([
            Object.freeze({ itemId, version: approvedVersion }),
          ]),
        }
      : { itemId, approvedVersion }),
  });
  return Object.freeze({
    operation: "load",
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence,
  });
}

function visibleText(node) {
  if (typeof node === "string") return node;
  if (node === null || node === undefined) return "";
  return node.children.map(visibleText).join("");
}

function collectElements(node, tag, out = []) {
  if (node === null || node === undefined || typeof node === "string") {
    return out;
  }
  if (node.tag === tag) out.push(node);
  for (const child of node.children) {
    collectElements(child, tag, out);
  }
  return out;
}

function sectionElements(body) {
  return collectElements({ tag: "root", attrs: {}, children: body }, "section");
}

function assertNoLinks(node) {
  const links = collectElements(node, "a");
  assert.equal(links.length, 0, "tool notices must not invent any anchor link");
}

test("colliding 40-char and 64-char skill commits stay distinguishable with chronological compare links", () => {
  const cases = [
    {
      name: "skill-sha1",
      repo: "github.com/example-org/alpha-skills",
      ...skillCommitPair("a1b2c3d4e5f6", "1", "2", 40),
    },
    {
      name: "skill-sha256",
      repo: "github.com/example-org/beta-skills",
      ...skillCommitPair("deadbeef0123", "a", "b", 64),
    },
  ];

  for (const entry of cases) {
    const notice = createUpdateNotice(SOFT_WARNING, {
      kind: "skill",
      name: entry.name,
      repository: entry.repo,
      previousCommit: entry.previousCommit,
      currentCommit: entry.currentCommit,
    });
    assert.ok(notice !== null);
    assert.equal(
      notice.previousVersion.slice(0, 12),
      notice.currentVersion.slice(0, 12),
    );
    assert.notEqual(notice.previousVersion, notice.currentVersion);

    const expectedPath = entry.repo.slice("github.com/".length);
    const expectedUrl = `https://github.com/${expectedPath}/compare/${entry.previousCommit}...${entry.currentCommit}`;
    assert.equal(notice.changesUrl, expectedUrl);
    assert.ok(
      notice.text.includes(`${entry.previousCommit} to ${entry.currentCommit}`),
      "notice text must expand both colliding commits in chronological order",
    );

    const section = updateNoticesSection([notice]);
    assert.ok(section !== null);
    const text = visibleText(section);
    assert.ok(text.includes(entry.name));
    assert.ok(text.includes(entry.previousCommit));
    assert.ok(text.includes(entry.currentCommit));
    assert.ok(
      text.indexOf(entry.previousCommit) < text.indexOf(entry.currentCommit),
      "previous commit must precede current commit in visible text",
    );

    const links = collectElements(section, "a");
    assert.equal(links.length, 1);
    assert.equal(links[0].attrs.href, expectedUrl);

    const html = renderNodes([section]);
    assert.ok(html.includes(`href="${expectedUrl}"`));
    assert.ok(html.includes(entry.previousCommit));
    assert.ok(html.includes(entry.currentCommit));
  }
});

test("adjacent colliding updates separated by an ordinary short display keep each row faithful", () => {
  const firstCommit = skillCommitPair("001122334455", "1", "2", 40);
  const middleCommit = {
    previousCommit: `111111111111${"0".repeat(28)}`,
    currentCommit: `222222222222${"0".repeat(28)}`,
  };
  const thirdCommit = skillCommitPair("aabbccddeeff", "8", "9", 40);

  const notices = [
    createUpdateNotice(SOFT_WARNING, {
      kind: "skill",
      name: "colliding-first",
      repository: "github.com/example-org/skills",
      ...firstCommit,
    }),
    createUpdateNotice(SOFT_WARNING, {
      kind: "skill",
      name: "ordinary-middle",
      repository: "github.com/example-org/skills",
      ...middleCommit,
    }),
    createUpdateNotice(SOFT_WARNING, {
      kind: "skill",
      name: "colliding-third",
      repository: "github.com/example-org/skills",
      ...thirdCommit,
    }),
  ];

  // Confirm middle uses shortened 12-char form in text while colliding ones use full commits.
  assert.ok(
    notices[0].text.includes(
      `${firstCommit.previousCommit} to ${firstCommit.currentCommit}`,
    ),
  );
  assert.ok(
    notices[1].text.includes(
      `${middleCommit.previousCommit.slice(0, 12)} to ${middleCommit.currentCommit.slice(0, 12)}`,
    ),
  );
  assert.ok(
    !notices[1].text.includes(
      `${middleCommit.previousCommit} to ${middleCommit.currentCommit}`,
    ),
  );
  assert.ok(
    notices[2].text.includes(
      `${thirdCommit.previousCommit} to ${thirdCommit.currentCommit}`,
    ),
  );

  for (const ordered of [notices, [...notices].reverse()]) {
    const section = updateNoticesSection(ordered);
    assert.ok(section !== null);
    const rows = collectElements(section, "li").filter((row) =>
      row.children.some((child) => child?.tag === "h3"),
    );
    assert.equal(rows.length, ordered.length);

    for (let i = 0; i < ordered.length; i += 1) {
      const notice = ordered[i];
      const row = rows[i];
      const rowText = visibleText(row);
      assert.ok(rowText.includes(`skill: ${notice.name}`));
      assert.ok(rowText.includes(notice.previousVersion));
      assert.ok(rowText.includes(notice.currentVersion));
      assert.ok(
        rowText.indexOf(notice.previousVersion) <
          rowText.indexOf(notice.currentVersion),
      );
      const links = collectElements(row, "a");
      assert.equal(links.length, 1);
      assert.equal(links[0].attrs.href, notice.changesUrl);
    }
  }
});

test("adjacent colliding tool fingerprints identify servers and changed fields without links", () => {
  const firstFp = toolFingerprintPair("0f1e2d3c4b5a", "1", "2");
  const middleFp = {
    previousFingerprint: `sha256:333333333333${"0".repeat(52)}`,
    currentFingerprint: `sha256:444444444444${"0".repeat(52)}`,
  };
  const thirdFp = toolFingerprintPair("0f1e2d3c4b5a", "5", "6");

  const notices = [
    createUpdateNotice(SOFT_WARNING, {
      kind: "tool",
      name: "search",
      server: "alpha-server",
      ...firstFp,
      changedFields: ["description", "inputSchema"],
    }),
    createUpdateNotice(SOFT_WARNING, {
      kind: "tool",
      name: "search",
      server: "ordinary-server",
      ...middleFp,
      changedFields: ["outputSchema"],
    }),
    createUpdateNotice(SOFT_WARNING, {
      kind: "tool",
      name: "search",
      server: "beta-server",
      ...thirdFp,
      changedFields: [],
    }),
  ];

  // Colliding tool notices expand full sha256 fingerprints; ordinary uses short 12-hex prefix.
  assert.ok(
    notices[0].text.includes(
      `${firstFp.previousFingerprint} to ${firstFp.currentFingerprint}`,
    ),
  );
  assert.ok(
    notices[1].text.includes(`sha256:333333333333 to sha256:444444444444`),
  );
  assert.ok(
    notices[2].text.includes(
      `${thirdFp.previousFingerprint} to ${thirdFp.currentFingerprint}`,
    ),
  );
  assert.match(notices[2].text, /No comparison is available\./);

  for (const ordered of [notices, [notices[2], notices[0], notices[1]]]) {
    const section = updateNoticesSection(ordered);
    assert.ok(section !== null);
    assertNoLinks(section);
    const html = renderNodes([section]);
    assert.doesNotMatch(html, /https?:\/\//);

    const rows = collectElements(section, "li").filter((row) =>
      row.children.some((child) => child?.tag === "h3"),
    );
    assert.equal(rows.length, ordered.length);
    for (let i = 0; i < ordered.length; i += 1) {
      const notice = ordered[i];
      const rowHtml = renderNodes([rows[i]]);
      assert.ok(rowHtml.includes(`tool: search on server ${notice.server}`));
      assert.ok(rowHtml.includes(notice.previousVersion));
      assert.ok(rowHtml.includes(notice.currentVersion));
      assert.equal(notice.changesUrl, null);
      if (notice.changedFields.length > 0) {
        for (const field of notice.changedFields) {
          assert.ok(rowHtml.includes(`<li><code>${field}</code></li>`));
        }
      } else {
        assert.match(rowHtml, /Changed fields: Field evidence unavailable\./);
      }
    }
  }
});

test("reordered beltApprovalView review matches underlying notices and preserves controls", () => {
  const skillCollision = skillCommitPair("abcdef012345", "3", "4", 40);
  const skillOrdinary = {
    previousCommit: `121212121212${"0".repeat(28)}`,
    currentCommit: `343434343434${"0".repeat(28)}`,
  };
  const skillUnchangedCommit = `565656565656${"0".repeat(28)}`;
  const skillAskCommit = `787878787878${"0".repeat(28)}`;

  const toolAlphaCollision = toolFingerprintPair("9876543210fe", "a", "b");
  const toolBetaCollision = toolFingerprintPair("9876543210fe", "c", "d");
  const toolUnchangedFp = `sha256:999999999999${"0".repeat(52)}`;
  const toolAskFp = `sha256:888888888888${"0".repeat(52)}`;

  const repo = "github.com/example-org/mixed-skills";

  const idSkillCollision = JSON.stringify(["skill", repo, "colliding"]);
  const idSkillOrdinary = JSON.stringify(["skill", repo, "ordinary"]);
  const idToolAlpha = JSON.stringify(["tool", "srv-alpha", "lookup"]);
  const idToolBeta = JSON.stringify(["tool", "srv-beta", "lookup"]);
  const idSkillUnchanged = JSON.stringify(["skill", repo, "unchanged"]);
  const idToolUnchanged = JSON.stringify(["tool", "srv-gamma", "stable"]);
  const idSkillAsk = JSON.stringify(["skill", repo, "needs-approval"]);
  const idToolAsk = JSON.stringify(["tool", "srv-delta", "new-tool"]);

  const items = Object.freeze([
    Object.freeze({
      id: idSkillCollision,
      kind: "skill",
      name: "colliding-skill",
      version: skillCollision.currentCommit,
      provider: "Example",
      trust: "Community",
      flags: Object.freeze([]),
      decision: SOFT_WARNING,
    }),
    Object.freeze({
      id: idSkillOrdinary,
      kind: "skill",
      name: "ordinary-skill",
      version: skillOrdinary.currentCommit,
      provider: "Example",
      trust: "Community",
      flags: Object.freeze([]),
      decision: SOFT_WARNING,
    }),
    Object.freeze({
      id: idToolAlpha,
      kind: "tool",
      name: "lookup",
      version: toolAlphaCollision.currentFingerprint,
      provider: "Example",
      trust: "Community",
      flags: Object.freeze([]),
      decision: SOFT_WARNING,
    }),
    Object.freeze({
      id: idToolBeta,
      kind: "tool",
      name: "lookup",
      version: toolBetaCollision.currentFingerprint,
      provider: "Example",
      trust: "Community",
      flags: Object.freeze([]),
      decision: SOFT_WARNING,
    }),
    Object.freeze({
      id: idSkillUnchanged,
      kind: "skill",
      name: "unchanged-skill",
      version: skillUnchangedCommit,
      provider: "Example",
      trust: "Community",
      flags: Object.freeze([]),
      decision: ALLOWED,
    }),
    Object.freeze({
      id: idToolUnchanged,
      kind: "tool",
      name: "stable",
      version: toolUnchangedFp,
      provider: "Example",
      trust: "Community",
      flags: Object.freeze([]),
      decision: ALLOWED,
    }),
    Object.freeze({
      id: idSkillAsk,
      kind: "skill",
      name: "ask-skill",
      version: skillAskCommit,
      provider: "Example",
      trust: "Community",
      flags: Object.freeze([]),
      decision: APPROVAL_REQUIRED,
    }),
    Object.freeze({
      id: idToolAsk,
      kind: "tool",
      name: "new-tool",
      version: toolAskFp,
      provider: "Example",
      trust: "Community",
      flags: Object.freeze([]),
      decision: APPROVAL_REQUIRED,
    }),
  ]);

  const evidence = Object.freeze([
    Object.freeze({
      identity: Object.freeze({ kind: "skill", repo, path: "colliding" }),
      facts: makeEvidenceFacts(
        `${repo}/colliding`,
        skillCollision.currentCommit,
        skillCollision.previousCommit,
      ),
      item: Object.freeze({
        kind: "skill",
        itemId: `${repo}/colliding`,
        name: "colliding-skill",
        repository: repo,
        currentCommit: skillCollision.currentCommit,
      }),
    }),
    Object.freeze({
      identity: Object.freeze({ kind: "skill", repo, path: "ordinary" }),
      facts: makeEvidenceFacts(
        `${repo}/ordinary`,
        skillOrdinary.currentCommit,
        skillOrdinary.previousCommit,
        "never-ask",
      ),
      item: Object.freeze({
        kind: "skill",
        itemId: `${repo}/ordinary`,
        name: "ordinary-skill",
        repository: repo,
        currentCommit: skillOrdinary.currentCommit,
      }),
    }),
    Object.freeze({
      identity: Object.freeze({
        kind: "tool",
        server: "srv-alpha",
        name: "lookup",
      }),
      facts: makeEvidenceFacts(
        "srv-alpha/lookup",
        toolAlphaCollision.currentFingerprint,
        toolAlphaCollision.previousFingerprint,
      ),
      item: Object.freeze({
        kind: "tool",
        itemId: "srv-alpha/lookup",
        name: "lookup",
        server: "srv-alpha",
        currentFingerprint: toolAlphaCollision.currentFingerprint,
        changedFields: Object.freeze(["description"]),
      }),
    }),
    Object.freeze({
      identity: Object.freeze({
        kind: "tool",
        server: "srv-beta",
        name: "lookup",
      }),
      facts: makeEvidenceFacts(
        "srv-beta/lookup",
        toolBetaCollision.currentFingerprint,
        toolBetaCollision.previousFingerprint,
      ),
      item: Object.freeze({
        kind: "tool",
        itemId: "srv-beta/lookup",
        name: "lookup",
        server: "srv-beta",
        currentFingerprint: toolBetaCollision.currentFingerprint,
        changedFields: Object.freeze(["inputSchema", "annotations"]),
      }),
    }),
    // Include inert evidence for unchanged and approval-required controls to ensure they stay silent.
    Object.freeze({
      identity: Object.freeze({ kind: "skill", repo, path: "unchanged" }),
      facts: makeEvidenceFacts(
        `${repo}/unchanged`,
        skillUnchangedCommit,
        skillUnchangedCommit,
      ),
      item: Object.freeze({
        kind: "skill",
        itemId: `${repo}/unchanged`,
        name: "unchanged-skill",
        repository: repo,
        currentCommit: skillUnchangedCommit,
      }),
    }),
    Object.freeze({
      identity: Object.freeze({ kind: "skill", repo, path: "needs-approval" }),
      facts: makeEvidenceFacts(
        `${repo}/needs-approval`,
        skillAskCommit,
        skillCollision.previousCommit,
      ),
      item: Object.freeze({
        kind: "skill",
        itemId: `${repo}/needs-approval`,
        name: "ask-skill",
        repository: repo,
        currentCommit: skillAskCommit,
      }),
    }),
  ]);

  const expectedByName = new Map();
  for (const entry of evidence) {
    if (entry.item.name === "ask-skill") continue;
    const derived = createUpdateNoticeFromEvidence(entry.facts, entry.item);
    if (derived.notice !== null) {
      expectedByName.set(
        derived.server === null
          ? derived.name
          : `${derived.name}:${derived.server}`,
        derived.notice,
      );
    }
  }
  assert.equal(expectedByName.size, 4);

  const reorderedItems = [
    items[7],
    items[3],
    items[5],
    items[1],
    items[6],
    items[2],
    items[4],
    items[0],
  ];
  const reorderedEvidence = [...evidence].reverse();

  const itemsSnapshot = JSON.stringify(items);
  const evidenceSnapshot = JSON.stringify(evidence);

  for (const [label, currentItems, currentEvidence] of [
    ["original", items, evidence],
    ["reordered", reorderedItems, reorderedEvidence],
  ]) {
    const view = beltApprovalView(
      { requestId: `req-${label}`, belt: "demo-belt", items: currentItems },
      [],
      { operation: "load", evidence: currentEvidence },
    );
    const html = renderNodes(view.body);

    assert.match(html, /Covered items: 6/);
    assert.match(html, /Items needing approval: 2/);

    // Check every soft-warning notice matches its exact underlying notice data.
    const sections = sectionElements(view.body);
    const collidingSkill = expectedByName.get("colliding-skill");
    const ordinarySkill = expectedByName.get("ordinary-skill");
    const alphaTool = expectedByName.get("lookup:srv-alpha");
    const betaTool = expectedByName.get("lookup:srv-beta");

    assert.ok(html.includes(collidingSkill.changesUrl));
    assert.ok(
      html.includes(
        collidingSkill.text.slice(
          0,
          collidingSkill.text.indexOf(collidingSkill.changesUrl),
        ),
      ),
    );
    assert.ok(html.includes(ordinarySkill.changesUrl));
    assert.ok(
      html.includes(
        `${skillOrdinary.previousCommit.slice(0, 12)} to ${skillOrdinary.currentCommit.slice(0, 12)}`,
      ),
    );
    assert.ok(html.includes(alphaTool.text));
    assert.ok(html.includes(betaTool.text));

    // Verify row-by-row isolation for tool rows (no invented links) and controls.
    const alphaSection = sections.find((node) =>
      visibleText(node).includes("srv-alpha"),
    );
    const betaSection = sections.find((node) =>
      visibleText(node).includes("srv-beta"),
    );
    assert.ok(alphaSection);
    assert.ok(betaSection);
    assertNoLinks(alphaSection);
    assertNoLinks(betaSection);
    assert.ok(
      visibleText(alphaSection).includes("Changed fields: description."),
    );
    assert.ok(
      visibleText(betaSection).includes(
        "Changed fields: inputSchema, annotations.",
      ),
    );
    assert.ok(
      visibleText(alphaSection).includes(
        `${toolAlphaCollision.previousFingerprint} to ${toolAlphaCollision.currentFingerprint}`,
      ),
    );
    assert.ok(
      visibleText(betaSection).includes(
        `${toolBetaCollision.previousFingerprint} to ${toolBetaCollision.currentFingerprint}`,
      ),
    );

    // Unchanged and approval-required controls must not carry update notices or compare links.
    for (const controlName of [
      "unchanged-skill",
      "stable",
      "ask-skill",
      "new-tool",
    ]) {
      const controlSection = sections.find((node) =>
        visibleText(node).includes(controlName),
      );
      assert.ok(controlSection, `missing section for ${controlName}`);
      assertNoLinks(controlSection);
      assert.doesNotMatch(
        visibleText(controlSection),
        /changed from|Changed fields:/,
      );
    }

    // Approval-required hidden inputs stay intact.
    const hiddenInputs = collectElements(
      { tag: "root", attrs: {}, children: view.body },
      "input",
    ).filter((input) => input.attrs.name === "item");
    assert.equal(hiddenInputs.length, 2);
    const values = new Set(hiddenInputs.map((input) => input.attrs.value));
    assert.ok(values.has(JSON.stringify([idSkillAsk, skillAskCommit])));
    assert.ok(values.has(JSON.stringify([idToolAsk, toolAskFp])));
  }

  // Inert input fixtures were not mutated.
  assert.equal(JSON.stringify(items), itemsSnapshot);
  assert.equal(JSON.stringify(evidence), evidenceSnapshot);
});

test("non-warning decisions do not produce notices even with colliding prefixes", () => {
  const pair = skillCommitPair("abcdef123456", "1", "2", 40);
  const fpPair = toolFingerprintPair("abcdef123456", "1", "2");

  for (const decision of [ALLOWED, APPROVAL_REQUIRED]) {
    assert.equal(
      createUpdateNotice(decision, {
        kind: "skill",
        name: "s",
        repository: "github.com/example-org/skills",
        ...pair,
      }),
      null,
    );
    assert.equal(
      createUpdateNotice(decision, {
        kind: "tool",
        name: "t",
        server: "srv",
        ...fpPair,
        changedFields: ["description"],
      }),
      null,
    );
  }
});
