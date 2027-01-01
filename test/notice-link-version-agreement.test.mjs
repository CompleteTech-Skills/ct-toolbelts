import test from "node:test";
import assert from "node:assert/strict";
import { buildDistinctComparisonTargets } from "../packages/picker/src/notice-distinct-comparison-targets.ts";
import { noticeComparisonAvailability } from "../packages/picker/src/notice-comparison-availability.ts";
import { formatNoticeVersionCopyList } from "../packages/picker/src/notice-version-copy.ts";

const sharedPrefix = "abcdef012345";
const commitA = `${sharedPrefix}0000000000000000000000000001`;
const commitB = `${sharedPrefix}0000000000000000000000000002`;

const toolPrefix = "1234567890ab";
const toolPrevA = `sha256:${toolPrefix}${"0".repeat(51)}1`;
const toolCurrA = `sha256:${toolPrefix}${"0".repeat(51)}2`;
const toolPrevB = `sha256:${toolPrefix}${"0".repeat(51)}3`;
const toolCurrB = `sha256:${toolPrefix}${"0".repeat(51)}4`;

const repoOne = "github.com/example-org/skills-one";
const repoTwo = "github.com/example-org/skills-two";

const softWarning = Object.freeze({
  outcome: "soft-warning",
  reason:
    "The approved item changed; updates remain covered with a soft warning.",
  requiresHumanApproval: false,
});

function skillIdentity(repo, path) {
  return Object.freeze({ kind: "skill", repo, path });
}

function toolIdentity(server, name) {
  return Object.freeze({ kind: "tool", server, name });
}

function rowId(identity) {
  return identity.kind === "skill"
    ? JSON.stringify(["skill", identity.repo, identity.path])
    : JSON.stringify(["tool", identity.server, identity.name]);
}

function makeFacts(itemId, currentVersion, approvedVersion) {
  return Object.freeze({
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time-plus-updates",
    itemId,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence: Object.freeze({
      valid: true,
      scope: "belt",
      scopeId: "belt:demo",
      setting: "one-time-plus-updates",
      operations: Object.freeze(["load"]),
      itemId,
      approvedVersion,
    }),
  });
}

function makeSkillEvidence(repo, path, name, previousCommit, currentCommit) {
  const identity = skillIdentity(repo, path);
  const itemId = `${repo}/${path}`;
  return Object.freeze({
    identity,
    facts: makeFacts(itemId, currentCommit, previousCommit),
    item: Object.freeze({
      kind: "skill",
      itemId,
      name,
      repository: repo,
      currentCommit,
    }),
  });
}

function makeToolEvidence(
  server,
  name,
  previousFingerprint,
  currentFingerprint,
  changedFields = [],
) {
  const identity = toolIdentity(server, name);
  const itemId = `${server}/${name}`;
  return Object.freeze({
    identity,
    facts: makeFacts(itemId, currentFingerprint, previousFingerprint),
    item: Object.freeze({
      kind: "tool",
      itemId,
      name,
      server,
      currentFingerprint,
      changedFields: Object.freeze([...changedFields]),
    }),
  });
}

function makeRow(identity, name, version) {
  return Object.freeze({
    id: rowId(identity),
    kind: identity.kind,
    name,
    version,
    decision: softWarning,
  });
}

function isViewElement(node) {
  return node !== null && typeof node === "object" && "tag" in node;
}

function flattenElements(node) {
  if (!isViewElement(node)) return [];
  const result = [node];
  for (const child of node.children ?? []) {
    result.push(...flattenElements(child));
  }
  return result;
}

function textContent(node) {
  if (typeof node === "string") return node;
  if (!isViewElement(node)) return "";
  return (node.children ?? []).map(textContent).join("");
}

function parseCompareUrl(rawUrl) {
  const url = new URL(rawUrl);
  assert.equal(url.protocol, "https:");
  assert.equal(url.hostname, "github.com");
  const match = url.pathname.match(
    /^\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/compare\/([0-9a-f]{40}|[0-9a-f]{64})\.\.\.([0-9a-f]{40}|[0-9a-f]{64})$/,
  );
  assert.ok(match, `expected GitHub compare URL, got ${rawUrl}`);
  return {
    repository: `github.com/${match[1]}/${match[2]}`,
    oldVersion: match[3],
    newVersion: match[4],
  };
}

function parseCopyBlocks(text) {
  if (text === "") return [];
  return text.split("\n\n").map((block) => {
    const lines = block.split("\n");
    const fields = new Map();
    for (const line of lines.slice(1)) {
      const separator = line.indexOf(": ");
      assert.ok(separator > 0, `expected labeled line, got: ${line}`);
      fields.set(line.slice(0, separator), line.slice(separator + 2));
    }
    return {
      header: lines[0],
      fields,
    };
  });
}

function buildMixedReview() {
  const alphaId = skillIdentity(repoOne, "skills/alpha");
  const betaId = skillIdentity(repoOne, "skills/beta");
  const gammaId = skillIdentity(repoOne, "skills/gamma");
  const deltaId = skillIdentity(repoTwo, "skills/delta");
  const fieldToolId = toolIdentity("demo-server", "check_links");
  const bareToolId = toolIdentity("demo-server", "read_page");

  const rows = Object.freeze([
    makeRow(alphaId, "alpha", commitB),
    makeRow(betaId, "beta", commitB),
    makeRow(gammaId, "gamma", commitA),
    makeRow(deltaId, "delta", commitB),
    makeRow(fieldToolId, "check_links", toolCurrA),
    makeRow(bareToolId, "read_page", toolCurrB),
  ]);

  const binding = Object.freeze({
    operation: "load",
    evidence: Object.freeze([
      makeSkillEvidence(repoOne, "skills/alpha", "alpha", commitA, commitB),
      makeSkillEvidence(repoOne, "skills/beta", "beta", commitA, commitB),
      makeSkillEvidence(repoOne, "skills/gamma", "gamma", commitB, commitA),
      makeSkillEvidence(repoTwo, "skills/delta", "delta", commitA, commitB),
      makeToolEvidence("demo-server", "check_links", toolPrevA, toolCurrA, [
        "description",
      ]),
      makeToolEvidence("demo-server", "read_page", toolPrevB, toolCurrB, []),
    ]),
  });

  return { rows, binding };
}

test("copy list, comparison targets, and availability view agree across mixed review", () => {
  assert.equal(commitA.slice(0, 12), commitB.slice(0, 12));
  assert.notEqual(commitA, commitB);
  assert.equal(toolPrevA.slice(0, 19), toolCurrA.slice(0, 19));
  assert.equal(toolPrevB.slice(0, 19), toolCurrB.slice(0, 19));

  const { rows, binding } = buildMixedReview();
  const rowsSnapshot = structuredClone(rows);
  const bindingSnapshot = structuredClone(binding);

  const grouped = buildDistinctComparisonTargets(rows, binding);
  const notices = grouped.notices.map((entry) => {
    assert.ok(entry.notice !== null, `expected notice for ${entry.id}`);
    return entry.notice;
  });
  const copyText = formatNoticeVersionCopyList(notices);
  const availability = noticeComparisonAvailability(notices);

  // Inputs remain unchanged and no approval decisions are altered.
  assert.deepEqual(rows, rowsSnapshot);
  assert.deepEqual(binding, bindingSnapshot);
  for (const row of rows) {
    assert.equal(row.decision.outcome, "soft-warning");
  }

  // Distinct comparison targets keep reverse ranges and second repositories separate.
  assert.equal(grouped.targets.length, 3);
  assert.equal(grouped.notices.length, 6);
  assert.equal(grouped.unlinked.length, 2);

  assert.deepEqual(
    grouped.targets.map((target) => ({
      repository: target.repository,
      previousVersion: target.previousVersion,
      currentVersion: target.currentVersion,
      folders: target.members.map((member) => member.folder),
    })),
    [
      {
        repository: repoOne,
        previousVersion: commitA,
        currentVersion: commitB,
        folders: ["skills/alpha", "skills/beta"],
      },
      {
        repository: repoOne,
        previousVersion: commitB,
        currentVersion: commitA,
        folders: ["skills/gamma"],
      },
      {
        repository: repoTwo,
        previousVersion: commitA,
        currentVersion: commitB,
        folders: ["skills/delta"],
      },
    ],
  );

  // Every grouped target maps back to exactly the corresponding notices.
  const noticesById = new Map(
    grouped.notices.map((entry) => [entry.id, entry]),
  );
  for (const [targetIndex, target] of grouped.targets.entries()) {
    const targetNumber = targetIndex + 1;
    const parsedTargetUrl = parseCompareUrl(target.changesUrl);
    assert.equal(parsedTargetUrl.repository, target.repository);
    assert.equal(parsedTargetUrl.oldVersion, target.previousVersion);
    assert.equal(parsedTargetUrl.newVersion, target.currentVersion);

    const matchingNotices = grouped.notices.filter(
      (entry) => entry.targetKey === target.key,
    );
    assert.deepEqual(
      matchingNotices.map((entry) => entry.id),
      target.members.map((member) => member.id),
    );

    for (const member of target.members) {
      const entry = noticesById.get(member.id);
      assert.ok(entry);
      assert.equal(entry.targetNumber, targetNumber);
      assert.equal(entry.targetKey, target.key);
      assert.equal(entry.name, member.name);
      assert.equal(entry.folder, member.folder);
      assert.equal(entry.previousVersion, target.previousVersion);
      assert.equal(entry.currentVersion, target.currentVersion);
      assert.equal(entry.changesUrl, target.changesUrl);
      assert.equal(entry.notice.changesUrl, target.changesUrl);
    }
  }

  for (const entry of grouped.unlinked) {
    assert.equal(entry.kind, "tool");
    assert.equal(entry.targetKey, null);
    assert.equal(entry.targetNumber, null);
    assert.equal(entry.changesUrl, null);
    assert.equal(entry.notice.changesUrl, null);
  }

  // Plain-text copy blocks preserve full versions and match each comparison direction.
  const copyBlocks = parseCopyBlocks(copyText);
  assert.equal(copyBlocks.length, notices.length);

  for (const [index, block] of copyBlocks.entries()) {
    const entry = grouped.notices[index];
    const notice = notices[index];
    assert.equal(block.header, `Comparison ${index + 1} of ${notices.length}`);
    assert.equal(block.fields.get("Item"), `${notice.name} (${notice.kind})`);
    assert.equal(block.fields.get("Previous version"), notice.previousVersion);
    assert.equal(block.fields.get("Current version"), notice.currentVersion);

    if (entry.kind === "skill") {
      const link = block.fields.get("Comparison link");
      assert.equal(link, entry.changesUrl);
      const parsed = parseCompareUrl(link);
      assert.equal(parsed.repository, entry.repository);
      assert.equal(parsed.oldVersion, block.fields.get("Previous version"));
      assert.equal(parsed.newVersion, block.fields.get("Current version"));
    } else {
      assert.equal(block.fields.get("Server"), notice.server);
      assert.equal(block.fields.get("Comparison link"), "Not available.");
      if (notice.changedFields.length > 0) {
        assert.equal(
          block.fields.get("Changed fields"),
          notice.changedFields.join(", "),
        );
      } else {
        assert.equal(
          block.fields.get("Changed fields"),
          "None provided (no comparison available).",
        );
      }
    }
  }

  // Availability view data agrees on categories, version direction, and links.
  assert.ok(availability !== null);
  const elements = flattenElements(availability);

  const sectionCount = (id) => {
    const section = elements.find(
      (node) => node.tag === "section" && node.attrs?.id === id,
    );
    assert.ok(section, `expected section #${id}`);
    return flattenElements(section).filter(
      (node) => node.tag === "li" && /^notice-\d+$/.test(node.attrs?.id ?? ""),
    );
  };

  const repoItems = sectionCount("repository-comparisons");
  const toolFieldItems = sectionCount("tool-field-changes");
  const bareItems = sectionCount("version-evidence-only");
  assert.equal(repoItems.length, 4);
  assert.equal(toolFieldItems.length, 1);
  assert.equal(bareItems.length, 1);

  const seenIndices = new Set();
  for (const item of [...repoItems, ...toolFieldItems, ...bareItems]) {
    const index = Number(item.attrs.id.slice("notice-".length));
    assert.equal(seenIndices.has(index), false);
    seenIndices.add(index);

    const entry = grouped.notices[index];
    const notice = notices[index];
    const block = copyBlocks[index];
    const itemElements = flattenElements(item);

    const heading = itemElements.find((node) => node.tag === "h3");
    assert.ok(heading);
    const headingText = textContent(heading);
    assert.ok(headingText.includes(notice.name));
    if (notice.kind === "tool") {
      assert.ok(headingText.includes(`on server ${notice.server}`));
    }

    const codeValues = itemElements
      .filter((node) => node.tag === "code")
      .map(textContent);
    assert.deepEqual(codeValues, [
      notice.previousVersion,
      notice.currentVersion,
    ]);
    assert.equal(codeValues[0], block.fields.get("Previous version"));
    assert.equal(codeValues[1], block.fields.get("Current version"));

    const compareLinks = itemElements.filter(
      (node) =>
        node.tag === "a" &&
        typeof node.attrs?.href === "string" &&
        node.attrs.href.startsWith("https://"),
    );

    if (entry.kind === "skill") {
      assert.equal(compareLinks.length, 1);
      const href = compareLinks[0].attrs.href;
      assert.equal(href, entry.changesUrl);
      assert.equal(href, block.fields.get("Comparison link"));
      const parsed = parseCompareUrl(href);
      assert.equal(parsed.oldVersion, codeValues[0]);
      assert.equal(parsed.newVersion, codeValues[1]);
    } else {
      assert.equal(compareLinks.length, 0);
      assert.equal(block.fields.get("Comparison link"), "Not available.");
    }
  }

  assert.equal(seenIndices.size, notices.length);
});

test("empty review inputs return empty views without errors", () => {
  assert.deepEqual(buildDistinctComparisonTargets([], null), {
    targets: [],
    notices: [],
    unlinked: [],
  });
  assert.equal(formatNoticeVersionCopyList([]), "");
  assert.equal(noticeComparisonAvailability([]), null);
});
