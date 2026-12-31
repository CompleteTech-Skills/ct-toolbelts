import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import {
  mixedVersionDirectionsSection,
  groupMixedVersionDirections,
} from "../packages/picker/src/notice-mixed-version-directions.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};
const revision = (letter, suffix = "") =>
  `${letter.repeat(40 - suffix.length)}${suffix}`;

function skill(name, repository, folder, previousVersion, currentVersion) {
  const notice = createUpdateNotice(warning, {
    kind: "skill",
    name,
    repository,
    previousCommit: previousVersion,
    currentCommit: currentVersion,
  });
  return { notice, repository: `github.com/${repository}`, folder };
}

function tool(name) {
  return {
    notice: createUpdateNotice(warning, {
      kind: "tool",
      name,
      server: "local-tools",
      previousFingerprint: `sha256:${"1".repeat(64)}`,
      currentFingerprint: `sha256:${"2".repeat(64)}`,
    }),
    repository: null,
    folder: null,
  };
}

test("groups exact reverse skill comparisons across folders and keeps unpaired notices in review order", () => {
  const a = revision("a");
  const b = revision("b");
  const c = revision("c");
  const d = revision("d");
  const first = skill("alpha", "acme/skills", "packages/alpha", a, b);
  const unrelated = tool("inspect");
  const reverse = skill("beta", "acme/skills", "packages/beta", b, a);
  const unpaired = skill("gamma", "acme/skills", "packages/gamma", c, d);
  const entries = [first, unrelated, reverse, unpaired];

  const grouped = groupMixedVersionDirections(entries);
  assert.equal(grouped.groups.length, 1);
  assert.deepEqual(
    grouped.groups[0].items.map((item) => item.folder),
    ["packages/alpha", "packages/beta"],
  );
  assert.deepEqual(
    grouped.individual.map((item) => item.notice.name),
    ["inspect", "gamma"],
  );

  const html = renderNodes([mixedVersionDirectionsSection(entries)]);
  assert.ok(html.indexOf("packages/alpha") < html.indexOf("packages/beta"));
  assert.ok(html.indexOf("packages/beta") < html.indexOf("inspect"));
  assert.ok(html.indexOf("inspect") < html.indexOf("packages/gamma"));
  for (const entry of [first, reverse, unpaired]) {
    assert.ok(html.includes(entry.notice.previousVersion));
    assert.ok(html.includes(entry.notice.currentVersion));
    assert.ok(html.includes(entry.notice.changesUrl));
  }
  assert.ok(html.includes("alpha"));
  assert.ok(html.includes("beta"));
  assert.ok(html.includes("inspect on server local-tools"));
});

test("uses full revisions and repository identity when pairing", () => {
  const a = revision("a", "1111");
  const aDifferent = revision("a", "2222");
  const b = revision("b");
  const entries = [
    skill("one", "acme/one", "one", a, b),
    skill("two", "acme/one", "two", b, a),
    skill("three", "acme/two", "three", b, a),
    skill("four", "acme/one", "four", b, aDifferent),
  ];

  const grouped = groupMixedVersionDirections(entries);
  assert.equal(grouped.groups.length, 1);
  assert.equal(grouped.groups[0].repository, "github.com/acme/one");
  assert.deepEqual(
    grouped.groups[0].items.map((item) => item.name),
    ["one", "two"],
  );
  assert.deepEqual(
    grouped.individual.map((item) => item.notice.name),
    ["three", "four"],
  );
});
