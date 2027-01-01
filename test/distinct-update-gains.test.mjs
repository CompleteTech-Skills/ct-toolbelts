import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { answerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { offerDistinctBeltUpdate as offerBeltUpdate } from "../packages/core/src/distinct-belt-update-offer.ts";
import { mergeBeltItems } from "../packages/core/src/merge-belt-items.ts";
import { summarizeDistinctBeltItemChanges } from "../packages/core/src/distinct-belt-item-summary.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  UPDATE_BELT_ACTION,
  submitUpdateBelt,
  updateBeltView,
} from "../packages/picker/src/update-belt-screen.ts";

const REPO_A = "github.com/example-org/alpha-skills";
const REPO_B = "github.com/example-org/beta-skills";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const COMMIT_D = "d".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

const skill = (name, repo, path, commit) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit,
});

const toolServer = (
  server = "site-tools",
  tools = [{ name: "check_links", fingerprint: FP_1 }],
  pkg = "npm:@example-org/site-tools@1.2.3",
) => ({
  kind: "tool",
  server,
  package: pkg,
  tools,
});

const baseBelt = (items, overrides = {}) => ({
  format_version: 1,
  name: "sample-belt",
  version: "1.2.3",
  description: "Check a small website before release.",
  license: "CC-BY-4.0",
  tasks: ["check a website"],
  category: "testing-and-quality",
  items,
  ...overrides,
});

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "distinct-update-gains-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  let tick = 0;
  const library = openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
    now: () => new Date(Date.UTC(2026, 0, 2, 3, 4, 5 + tick++)),
  });
  return { root, library };
}

test("update summaries report every distinct gained and conflicting skill when names collide", () => {
  const existing = [
    skill("site-check", REPO_A, "skills/base", COMMIT_A),
    toolServer("site-tools", [{ name: "check_links", fingerprint: FP_1 }]),
  ];
  const added = [
    skill("site-check", REPO_A, "skills/base", COMMIT_D),
    skill("site-check", REPO_A, "skills/base", COMMIT_D),
    skill("site-check", REPO_A, "skills/mobile", COMMIT_B),
    skill("site-check", REPO_A, "skills/mobile", COMMIT_B),
    skill("site-check", REPO_B, "skills/desktop", COMMIT_C),
    skill("link-audit", REPO_A, "skills/link-audit", COMMIT_B),
    toolServer("site-tools", [
      { name: "check_links", fingerprint: FP_2 },
      { name: "read_meta", fingerprint: FP_2 },
    ]),
  ];

  const existingSnapshot = structuredClone(existing);
  const addedSnapshot = structuredClone(added);

  const result = mergeBeltItems(existing, added);
  const summary = summarizeDistinctBeltItemChanges(
    existing,
    added,
    result.items,
  );

  assert.deepEqual(existing, existingSnapshot);
  assert.deepEqual(added, addedSnapshot);
  assert.deepEqual(summary.gained, [
    `site-check (${REPO_A}/skills/mobile)`,
    `site-check (${REPO_B}/skills/desktop)`,
    "link-audit",
    "site-tools/read_meta",
  ]);
  assert.deepEqual(summary.conflicts, [
    `site-check (${REPO_A}/skills/base)`,
    "site-tools/check_links",
  ]);
  assert.equal(result.items.length, 5);
  assert.equal(result.items[0].commit, COMMIT_A);
  assert.equal(result.items[2].commit, COMMIT_B);
  assert.equal(result.items[3].commit, COMMIT_C);
});

test("update summaries keep plain labels when skill names are unambiguous", () => {
  const existing = [skill("site-check", REPO_A, "skills/site-check", COMMIT_A)];
  const added = [
    skill("site-check", REPO_A, "skills/site-check", COMMIT_B),
    skill("link-audit", REPO_A, "skills/link-audit", COMMIT_C),
    skill("link-audit", REPO_A, "skills/link-audit", COMMIT_C),
    toolServer("audit-tools", [{ name: "scan", fingerprint: FP_1 }]),
  ];
  const merged = mergeBeltItems(existing, added);
  const result = summarizeDistinctBeltItemChanges(
    existing,
    added,
    merged.items,
  );

  assert.deepEqual(result.gained, ["link-audit", "audit-tools/scan"]);
  assert.deepEqual(result.conflicts, ["site-check"]);
});

test("update summaries keep a single gained and conflicting namesake plain", () => {
  const existing = [skill("guide", REPO_A, "skills/one", COMMIT_A)];
  const added = [
    skill("guide", REPO_A, "skills/one", COMMIT_B),
    skill("guide", REPO_A, "skills/two", COMMIT_C),
  ];
  const merged = mergeBeltItems(existing, added);
  const result = summarizeDistinctBeltItemChanges(
    existing,
    added,
    merged.items,
  );

  assert.deepEqual(result.gained, ["guide"]);
  assert.deepEqual(result.conflicts, ["guide"]);
});

test("update summaries disambiguate a gained skill colliding with an existing skill", () => {
  const existing = [skill("audit", REPO_A, "skills/audit", COMMIT_A)];
  const added = [skill("audit", REPO_B, "skills/audit", COMMIT_B)];
  const merged = mergeBeltItems(existing, added);
  const result = summarizeDistinctBeltItemChanges(
    existing,
    added,
    merged.items,
  );

  assert.deepEqual(result.gained, [`audit (${REPO_B}/skills/audit)`]);
  assert.deepEqual(result.conflicts, []);
  assert.equal(merged.items.length, 2);
});

test("update summaries track tool server and skill identities independently", () => {
  const existing = [
    {
      kind: "tool",
      server: "remote",
      url: "https://a.example/mcp",
      tools: [{ name: "ping", fingerprint: FP_1 }],
    },
  ];
  const added = [
    {
      kind: "tool",
      server: "remote",
      url: "https://b.example/mcp",
      tools: [],
    },
    skill("remote", REPO_A, "skills/remote", COMMIT_A),
    skill("remote", REPO_B, "skills/remote", COMMIT_B),
  ];
  const merged = mergeBeltItems(existing, added);
  const result = summarizeDistinctBeltItemChanges(
    existing,
    added,
    merged.items,
  );

  assert.deepEqual(result.gained, [
    `remote (${REPO_A}/skills/remote)`,
    `remote (${REPO_B}/skills/remote)`,
  ]);
  assert.deepEqual(result.conflicts, ["remote"]);
  assert.equal(merged.items.length, 3);
});

test("a lone conflict among saved namesakes stays plain and explicitly ambiguous", async (t) => {
  const { library } = await sandbox(t);
  const first = skill("audit", REPO_A, "skills/audit", COMMIT_A);
  const second = skill("audit", REPO_B, "skills/audit", COMMIT_B);
  const belt = baseBelt([first, second]);
  const stored = await library.put(JSON.stringify(belt), "imported");
  assert.equal(stored.status, "stored");
  const change = { ...second, commit: COMMIT_C };
  const offer = offerBeltUpdate(stored.entry, belt, [
    change,
    change,
    skill("meta", REPO_B, "skills/meta", COMMIT_D),
  ]);

  assert.ok(offer);
  assert.deepEqual(offer.conflicts, ["audit"]);
  const html = renderPage(updateBeltView(offer));
  assert.match(
    html,
    /audit.*ambiguous conflict label.*2 matching retained items/s,
  );
  for (const commit of [COMMIT_A, COMMIT_B, COMMIT_C]) {
    assert.ok(!html.includes(commit));
  }
});

test("plain and qualified conflicts resolve independently without changing the offer", async (t) => {
  const { library } = await sandbox(t);
  const first = skill("audit", REPO_A, "skills/audit", COMMIT_A);
  const second = skill("audit", REPO_B, "skills/audit", COMMIT_B);
  const unique = skill("meta", REPO_A, "skills/meta", COMMIT_C);
  const belt = baseBelt([first, second, unique]);
  const stored = await library.put(JSON.stringify(belt), "imported");
  assert.equal(stored.status, "stored");
  const offer = offerBeltUpdate(stored.entry, belt, [
    ...[second, unique, first, second].map((item) => ({
      ...item,
      commit: COMMIT_D,
    })),
    skill("extra", REPO_B, "skills/extra", COMMIT_D),
  ]);

  assert.ok(offer);
  const labels = [
    `audit (${REPO_B}/skills/audit)`,
    "meta",
    `audit (${REPO_A}/skills/audit)`,
  ];
  assert.deepEqual(offer.conflicts, labels);
  const before = structuredClone(offer);
  const html = renderPage(updateBeltView(offer));
  const rows = [...html.matchAll(/<li>(.*?)<\/li>/gs)].map((match) => match[1]);
  for (const [index, item] of [second, unique, first].entries()) {
    const row = rows.find((row) => row.startsWith(labels[index]));
    assert.ok(row?.includes("retained skill:"));
    assert.ok(row.includes(item.commit));
  }
  const conflictRows = rows.filter((row) =>
    labels.some((label) => row.startsWith(label)),
  );
  assert.ok(conflictRows.every((row) => !row.includes(COMMIT_D)));
  assert.deepEqual(offer, before);
});

test("update offer and screen list every distinct colliding gain and conflict while preserving original commit on update and save-as-new", async (t) => {
  const { library } = await sandbox(t);
  const existingSkill = skill("audit", REPO_A, "skills/audit-core", COMMIT_A);
  const belt = baseBelt([
    existingSkill,
    toolServer("site-tools", [{ name: "check_links", fingerprint: FP_1 }]),
  ]);
  const initialText = JSON.stringify(belt, null, 2);
  const stored = await library.put(initialText, "imported");
  assert.equal(stored.status, "stored");

  const gainOne = skill("audit", REPO_A, "skills/audit-links", COMMIT_B);
  const gainTwo = skill("audit", REPO_B, "skills/audit-copy", COMMIT_C);
  const conflicting = skill("audit", REPO_A, "skills/audit-core", COMMIT_D);
  const uniqueGain = skill("meta-check", REPO_A, "skills/meta-check", COMMIT_B);
  const added = [
    gainOne,
    gainTwo,
    conflicting,
    gainOne,
    conflicting,
    uniqueGain,
    toolServer("site-tools", [{ name: "read_meta", fingerprint: FP_2 }]),
  ];

  const offer = offerBeltUpdate(stored.entry, belt, added);
  assert.ok(offer);
  assert.equal(offer.nextVersion, "1.3.0");
  assert.deepEqual(offer.gained, [
    `audit (${REPO_A}/skills/audit-links)`,
    `audit (${REPO_B}/skills/audit-copy)`,
    "meta-check",
    "site-tools/read_meta",
  ]);
  assert.deepEqual(offer.conflicts, [`audit (${REPO_A}/skills/audit-core)`]);

  // Summary agrees with proposed item contents.
  const proposedSkills = offer.items.filter((item) => item.kind === "skill");
  assert.equal(proposedSkills.length, 4);
  assert.equal(
    proposedSkills.find((s) => s.path === "skills/audit-core")?.commit,
    COMMIT_A,
  );
  assert.equal(
    proposedSkills.find((s) => s.path === "skills/audit-links")?.commit,
    COMMIT_B,
  );
  assert.equal(
    proposedSkills.find((s) => s.path === "skills/audit-copy")?.commit,
    COMMIT_C,
  );
  assert.equal(
    proposedSkills.find((s) => s.path === "skills/meta-check")?.commit,
    COMMIT_B,
  );

  // Picker screen renders every distinct gained label and conflict label.
  const html = renderPage(updateBeltView(offer));
  assert.match(html, /Gained: [^<]*, /);
  const addedSection = /<h3>Added items<\/h3>([\s\S]*?)<\/section>/.exec(
    html,
  )?.[1];
  assert.ok(addedSection);
  assert.equal(
    (addedSection.match(/folder <code>skills\/audit-links<\/code>/g) ?? [])
      .length,
    1,
  );
  for (const label of offer.gained) {
    assert.ok(html.includes(label), `expected gained label in HTML: ${label}`);
  }
  for (const label of offer.conflicts) {
    assert.ok(
      html.includes(label),
      `expected conflict label in HTML: ${label}`,
    );
  }
  assert.ok(html.includes("retained skill:"));
  assert.ok(html.includes(REPO_A));
  assert.ok(html.includes("skills/audit-core"));
  assert.ok(html.includes(COMMIT_A));
  assert.ok(!html.includes("retained item details unavailable"));
  assert.ok(html.includes("1.2.3"));
  assert.ok(html.includes("1.3.0"));

  // Save as new leaves the original untouched.
  const savedAsNew = await submitUpdateBelt(
    offer,
    belt,
    {
      action: [UPDATE_BELT_ACTION],
      choice: ["save-as-new"],
      name: ["sample-belt-copy"],
    },
    library,
  );
  assert.equal(savedAsNew.result.status, "saved");
  assert.equal(savedAsNew.result.entry.name, "sample-belt-copy");
  assert.equal(savedAsNew.result.entry.version, "1.0.0");
  const originalAfterSave = await library.get(stored.entry.id);
  assert.ok(originalAfterSave);
  assert.equal(originalAfterSave.text, initialText);
  assert.equal(originalAfterSave.version, "1.2.3");

  // Updating raises version, keeps name, and preserves conflicting original commit.
  const updated = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "update" },
    library,
  });
  assert.equal(updated.status, "updated");
  assert.equal(updated.entry.name, "sample-belt");
  assert.equal(updated.entry.version, "1.3.0");
  const reread = await library.get(stored.entry.id);
  assert.ok(reread);
  const parsed = JSON.parse(reread.text);
  assert.equal(
    parsed.items.find(
      (i) => i.kind === "skill" && i.path === "skills/audit-core",
    )?.commit,
    COMMIT_A,
  );
  assert.equal(
    parsed.items.filter((i) => i.kind === "skill" && i.name === "audit").length,
    3,
  );
});
