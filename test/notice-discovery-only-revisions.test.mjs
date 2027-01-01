import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createUpdateNoticeFromEvidence } from "../packages/core/src/version-notice-evidence.ts";
import {
  buildFolderSpecificUpdateNotices,
  folderSpecificUpdateNoticesSection,
} from "../packages/picker/src/folder-specific-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const commit = (hex, suffix = "") =>
  `${hex.repeat(40 - suffix.length)}${suffix}`;

const fingerprint = (hex) => `sha256:${hex.repeat(64)}`;

const REPO = "github.com/example-org/shared-skills";
const ALPHA_PATH = "skills/alpha";
const BETA_PATH = "skills/beta";
const TOOL_SERVER = "example-tools";
const TOOL_NAME = "lint_docs";
const TOOL_PACKAGE = "npm:@example-org/example-tools@1.2.3";

const ALPHA_OLD = commit("a", "1");
const ALPHA_NEW = commit("b", "2");
const BETA_PIN = commit("c", "3");
const TOOL_FP = fingerprint("4");

function beltYaml({ version, alphaCommit, alphaFoundOn, betaFoundOn }) {
  const formatList = (items) =>
    items.map((site) => `      - ${site}`).join("\n");
  return `format_version: 1
name: discovery-check
version: ${version}
description: Synthetic belt for discovery-only revision checks.
license: CC-BY-4.0
tasks:
  - check discovery metadata
category: testing-and-quality
items:
  - kind: skill
    name: alpha-skill
    repo: ${REPO}
    path: ${ALPHA_PATH}
    commit: ${alphaCommit}
    found_on:
${formatList(alphaFoundOn)}
  - kind: skill
    name: beta-skill
    repo: ${REPO}
    path: ${BETA_PATH}
    commit: ${BETA_PIN}
    found_on:
${formatList(betaFoundOn)}
  - kind: tool
    server: ${TOOL_SERVER}
    package: ${TOOL_PACKAGE}
    tools:
      - name: ${TOOL_NAME}
        fingerprint: ${TOOL_FP}
`;
}

function parsePortableBelt(options) {
  const result = readBelt(beltYaml(options));
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.belt;
}

function skillItems(belt) {
  return belt.items.filter((item) => item.kind === "skill");
}

function toolEntry(belt) {
  const server = belt.items.find((item) => item.kind === "tool");
  assert.ok(server);
  return { server: server.server, tool: server.tools[0] };
}

function deepFreeze(value) {
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function evaluateBeltSkill(
  skill,
  approvedCommit,
  setting = "one-time-plus-updates",
) {
  const itemId = `${skill.repo}/${skill.path}`;
  const facts = deepFreeze({
    operation: "load",
    scope: "belt",
    scopeId: "belt:discovery-check",
    setting,
    itemId,
    currentVersion: skill.commit,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:discovery-check",
      setting,
      operations: ["load"],
      itemId,
      approvedVersion: approvedCommit,
    },
  });
  const currentItem = deepFreeze({
    kind: "skill",
    itemId,
    name: skill.name,
    repository: skill.repo,
    currentCommit: skill.commit,
  });
  const beforeFacts = JSON.stringify(facts);
  const beforeItem = JSON.stringify(currentItem);
  const result = createUpdateNoticeFromEvidence(facts, currentItem);
  assert.equal(JSON.stringify(facts), beforeFacts);
  assert.equal(JSON.stringify(currentItem), beforeItem);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.decision), true);
  return result;
}

function evaluateBeltTool(
  server,
  tool,
  approvedFingerprint,
  setting = "one-time-plus-updates",
) {
  const itemId = `${server}/${tool.name}`;
  const facts = deepFreeze({
    operation: "load",
    scope: "belt",
    scopeId: "belt:discovery-check",
    setting,
    itemId,
    currentVersion: tool.fingerprint,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:discovery-check",
      setting,
      operations: ["load"],
      itemId,
      approvedVersion: approvedFingerprint,
    },
  });
  const currentItem = deepFreeze({
    kind: "tool",
    itemId,
    name: tool.name,
    server,
    currentFingerprint: tool.fingerprint,
  });
  const beforeFacts = JSON.stringify(facts);
  const beforeItem = JSON.stringify(currentItem);
  const result = createUpdateNoticeFromEvidence(facts, currentItem);
  assert.equal(JSON.stringify(facts), beforeFacts);
  assert.equal(JSON.stringify(currentItem), beforeItem);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.decision), true);
  return result;
}

function evaluateNeverAskSkill(skill, observedVersions) {
  const itemId = `${skill.repo}/${skill.path}`;
  const facts = deepFreeze({
    operation: "load",
    scope: "belt",
    scopeId: "belt:discovery-check",
    setting: "never-ask",
    itemId,
    currentVersion: skill.commit,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:discovery-check",
      setting: "never-ask",
      operations: ["load"],
      observedVersions,
    },
  });
  const currentItem = deepFreeze({
    kind: "skill",
    itemId,
    name: skill.name,
    repository: skill.repo,
    currentCommit: skill.commit,
  });
  const beforeFacts = JSON.stringify(facts);
  const result = createUpdateNoticeFromEvidence(facts, currentItem);
  assert.equal(JSON.stringify(facts), beforeFacts);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.decision), true);
  return result;
}

function assertInertCompareHtml(html, expectedUrl) {
  assert.ok(html.includes(`href="${expectedUrl}"`));
  assert.ok(html.includes('rel="noopener noreferrer"'));
  assert.ok(html.includes('target="_blank"'));
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(html, /javascript:/i);
}

test("changing only found_on lists and belt version produces no update notice", () => {
  const beltV1 = parsePortableBelt({
    version: "1.0.0",
    alphaCommit: ALPHA_OLD,
    alphaFoundOn: ["registry-a.example", "registry-b.example"],
    betaFoundOn: ["directory-one.example"],
  });
  const beltV2 = parsePortableBelt({
    version: "2.0.0",
    alphaCommit: ALPHA_OLD,
    alphaFoundOn: ["registry-c.example", "registry-a.example"],
    betaFoundOn: ["directory-two.example", "directory-one.example"],
  });

  assert.notEqual(beltV1.version, beltV2.version);
  const v1Skills = skillItems(beltV1);
  const v2Skills = skillItems(beltV2);
  assert.notDeepEqual(v1Skills[0].found_on, v2Skills[0].found_on);
  assert.notDeepEqual(v1Skills[1].found_on, v2Skills[1].found_on);
  assert.equal(v1Skills[0].commit, v2Skills[0].commit);
  assert.equal(v1Skills[1].commit, v2Skills[1].commit);

  const toolV2 = toolEntry(beltV2);
  const evidence = [
    evaluateBeltSkill(v2Skills[0], v1Skills[0].commit),
    evaluateBeltSkill(v2Skills[1], v1Skills[1].commit),
    evaluateBeltTool(toolV2.server, toolV2.tool, TOOL_FP),
  ];

  for (const entry of evidence) {
    assert.equal(entry.decision.outcome, "allowed");
    assert.equal(entry.decision.requiresHumanApproval, false);
    assert.equal(entry.previousVersion, null);
    assert.equal(entry.changedItem, null);
    assert.equal(entry.notice, null);
  }

  const built = buildFolderSpecificUpdateNotices(v2Skills, evidence);
  assert.equal(Object.isFrozen(built), true);
  assert.deepEqual(built.notices, []);
  assert.deepEqual(built.unattributed, []);
  assert.equal(folderSpecificUpdateNoticesSection(v2Skills, evidence), null);

  // Check reversed discovery-site order under never-ask observedVersions as well.
  const beltV2Reversed = parsePortableBelt({
    version: "2.1.0",
    alphaCommit: ALPHA_OLD,
    alphaFoundOn: ["registry-b.example", "registry-a.example"],
    betaFoundOn: ["directory-one.example"],
  });
  const observed = [
    { itemId: `${REPO}/${ALPHA_PATH}`, version: ALPHA_OLD },
    { itemId: `${REPO}/${BETA_PATH}`, version: BETA_PIN },
  ];
  const neverAskEvidence = skillItems(beltV2Reversed).map((skill) =>
    evaluateNeverAskSkill(skill, observed),
  );
  assert.ok(
    neverAskEvidence.every(
      (entry) => entry.decision.outcome === "allowed" && entry.notice === null,
    ),
  );
  const neverAskBuilt = buildFolderSpecificUpdateNotices(
    skillItems(beltV2Reversed),
    neverAskEvidence,
  );
  assert.deepEqual(neverAskBuilt.notices, []);
  assert.deepEqual(neverAskBuilt.unattributed, []);
});

test("changing one folder commit warns only for that skill even when discovery sites reverse order", () => {
  const baseBelt = parsePortableBelt({
    version: "1.0.0",
    alphaCommit: ALPHA_OLD,
    alphaFoundOn: ["site-one.example", "site-two.example"],
    betaFoundOn: ["site-three.example", "site-four.example"],
  });
  const updatedBelt = parsePortableBelt({
    version: "2.0.0",
    alphaCommit: ALPHA_NEW,
    alphaFoundOn: ["site-two.example", "site-one.example"],
    betaFoundOn: ["site-four.example", "site-three.example"],
  });
  const reversedBelt = parsePortableBelt({
    version: "3.0.0",
    alphaCommit: ALPHA_NEW,
    alphaFoundOn: [
      "site-three.example",
      "site-one.example",
      "site-two.example",
    ],
    betaFoundOn: ["site-two.example", "site-four.example"],
  });

  const baseSkills = skillItems(baseBelt);
  const updatedSkills = skillItems(updatedBelt);
  const updatedTool = toolEntry(updatedBelt);
  const expectedUrl = `https://${REPO}/compare/${ALPHA_OLD}...${ALPHA_NEW}`;

  const alphaResult = evaluateBeltSkill(updatedSkills[0], baseSkills[0].commit);
  const betaResult = evaluateBeltSkill(updatedSkills[1], baseSkills[1].commit);
  const toolResult = evaluateBeltTool(
    updatedTool.server,
    updatedTool.tool,
    TOOL_FP,
  );

  assert.equal(alphaResult.decision.outcome, "soft-warning");
  assert.equal(alphaResult.decision.requiresHumanApproval, false);
  assert.equal(alphaResult.previousVersion, ALPHA_OLD);
  assert.equal(alphaResult.currentVersion, ALPHA_NEW);
  assert.equal(alphaResult.notice?.changesUrl, expectedUrl);

  assert.equal(betaResult.decision.outcome, "allowed");
  assert.equal(betaResult.notice, null);

  assert.equal(toolResult.decision.outcome, "allowed");
  assert.equal(toolResult.notice, null);

  const evidence = [alphaResult, betaResult, toolResult];
  const forward = buildFolderSpecificUpdateNotices(updatedSkills, evidence);
  const reversed = buildFolderSpecificUpdateNotices(
    [...skillItems(reversedBelt)].reverse(),
    [...evidence].reverse(),
  );

  for (const result of [forward, reversed]) {
    assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.notices), true);
    assert.equal(result.unattributed.length, 0);
    assert.equal(result.notices.length, 1);

    const [notice] = result.notices;
    assert.equal(Object.isFrozen(notice), true);
    assert.equal(notice.itemId, `${REPO}/${ALPHA_PATH}`);
    assert.equal(notice.name, "alpha-skill");
    assert.equal(notice.repository, REPO);
    assert.equal(notice.folder, ALPHA_PATH);
    assert.equal(notice.previousVersion, ALPHA_OLD);
    assert.equal(notice.currentVersion, ALPHA_NEW);
    assert.equal(notice.changesUrl, expectedUrl);
    assert.ok(notice.text.includes("alpha-skill"));
    assert.ok(notice.text.includes(ALPHA_PATH));
    assert.ok(notice.text.includes(ALPHA_OLD));
    assert.ok(notice.text.includes(ALPHA_NEW));
    assert.ok(notice.text.includes(expectedUrl));
    assert.equal(notice.text.includes("beta-skill"), false);
    assert.equal(notice.text.includes(BETA_PATH), false);
    assert.equal(notice.text.includes(BETA_PIN), false);
    assert.equal(notice.text.includes(TOOL_NAME), false);
    assert.equal(notice.text.includes(TOOL_SERVER), false);
  }

  assert.deepEqual(reversed.notices, forward.notices);

  const section = folderSpecificUpdateNoticesSection(updatedSkills, evidence);
  assert.ok(section);
  const html = renderNodes([section]);
  assert.equal((html.match(/<li>/g) ?? []).length, 1);
  assert.ok(html.includes(ALPHA_PATH));
  assert.ok(html.includes("alpha-skill"));
  assert.ok(html.includes(ALPHA_OLD));
  assert.ok(html.includes(ALPHA_NEW));
  assert.equal(html.includes(BETA_PATH), false);
  assert.equal(html.includes("beta-skill"), false);
  assert.equal(html.includes(TOOL_NAME), false);
  assert.equal(html.includes(TOOL_SERVER), false);
  assertInertCompareHtml(html, expectedUrl);
});

test("never-ask observedVersions warns only for the changed folder when discovery sites change", () => {
  const updatedBelt = parsePortableBelt({
    version: "2.0.0",
    alphaCommit: ALPHA_NEW,
    alphaFoundOn: ["mirror-z.example", "mirror-a.example"],
    betaFoundOn: ["mirror-b.example"],
  });
  const updatedSkills = skillItems(updatedBelt);
  const updatedTool = toolEntry(updatedBelt);
  const observed = deepFreeze([
    { itemId: `${REPO}/${ALPHA_PATH}`, version: ALPHA_OLD },
    { itemId: `${REPO}/${BETA_PATH}`, version: BETA_PIN },
  ]);

  const alphaResult = evaluateNeverAskSkill(updatedSkills[0], observed);
  const betaResult = evaluateNeverAskSkill(updatedSkills[1], observed);
  const toolResult = evaluateBeltTool(
    updatedTool.server,
    updatedTool.tool,
    TOOL_FP,
  );

  assert.equal(alphaResult.decision.outcome, "soft-warning");
  assert.equal(alphaResult.versionSource, "observed-scope");
  assert.equal(betaResult.decision.outcome, "allowed");
  assert.equal(betaResult.notice, null);
  assert.equal(toolResult.decision.outcome, "allowed");
  assert.equal(toolResult.notice, null);

  const built = buildFolderSpecificUpdateNotices(updatedSkills, [
    alphaResult,
    betaResult,
    toolResult,
  ]);
  const expectedUrl = `https://${REPO}/compare/${ALPHA_OLD}...${ALPHA_NEW}`;
  assert.equal(built.unattributed.length, 0);
  assert.equal(built.notices.length, 1);
  assert.equal(built.notices[0].folder, ALPHA_PATH);
  assert.equal(built.notices[0].previousVersion, ALPHA_OLD);
  assert.equal(built.notices[0].currentVersion, ALPHA_NEW);
  assert.equal(built.notices[0].changesUrl, expectedUrl);
});
