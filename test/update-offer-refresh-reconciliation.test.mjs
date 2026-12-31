import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";
import { mergeBeltItems } from "../packages/core/src/merge-belt-items.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { UPDATE_BELT_ACTION } from "../packages/picker/src/update-belt-screen.ts";
import {
  UPDATE_OFFER_REFRESH_ACTION,
  reconcileUpdateOffers,
  submitRefreshedUpdateOffer,
  updateOfferRefreshView,
} from "../packages/picker/src/update-offer-refresh-reconciliation.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const COMMIT_D = "d".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;
const FP_4 = `sha256:${"4".repeat(64)}`;
const FIXED_TIME = new Date("2026-12-30T10:00:00.000Z");

function skill(name, path, commit = COMMIT_A) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path,
    commit,
  };
}

function toolServer(server, tools) {
  return {
    kind: "tool",
    server,
    package: `npm:@example-org/${server}@1.0.0`,
    tools: tools.map(([name, fingerprint]) => ({ name, fingerprint })),
  };
}

function baseBelt(overrides = {}) {
  return {
    format_version: 1,
    name: "sample-belt",
    version: "1.0.0",
    description: "Check a small website before release.",
    license: "CC-BY-4.0",
    tasks: ["check a website"],
    category: "testing-and-quality",
    items: [skill("site-check", "skills/site-check", COMMIT_A)],
    ...overrides,
  };
}

function readLibraryBelt(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

async function createTempLibrary(t) {
  const rawDir = await mkdtemp(join(tmpdir(), "ct-update-reconcile-"));
  const root = await realpath(rawDir);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return openBeltLibrary({
    root,
    read: readLibraryBelt,
    now: () => FIXED_TIME,
  });
}

async function putBelt(library, belt, origin = "imported") {
  const stored = await library.put(JSON.stringify(belt, null, 2), origin);
  assert.equal(stored.status, "stored");
  return { entry: stored.entry, belt };
}

test("disjoint concurrent gains keep rejected gains outstanding and bump versions", async (t) => {
  const library = await createTempLibrary(t);
  const initial = await putBelt(library, baseBelt());

  const additions = [skill("link-check", "skills/link-check", COMMIT_B)];
  const rejected = offerBeltUpdate(initial.entry, initial.belt, additions);
  assert.ok(rejected);

  // Another writer adds an unrelated skill concurrently.
  const concurrentBelt = baseBelt({
    version: "1.1.0",
    items: [
      ...initial.belt.items,
      skill("perf-check", "skills/perf-check", COMMIT_C),
    ],
  });
  const stored = await library.replaceIfUnchanged(
    initial.entry.id,
    initial.entry.text,
    JSON.stringify(concurrentBelt, null, 2),
    initial.entry.origin,
  );
  assert.equal(stored.status, "stored");

  // Old offer is rejected.
  const staleResult = await answerBeltUpdate({
    offer: rejected,
    belt: initial.belt,
    answer: { choice: "update" },
    library,
  });
  assert.equal(staleResult.status, "changed");

  const fresh = offerBeltUpdate(stored.entry, concurrentBelt, additions);
  assert.ok(fresh);

  const reconciliation = reconcileUpdateOffers(rejected, fresh);
  assert.equal(reconciliation.entryId, initial.entry.id);
  assert.equal(reconciliation.entryName, "sample-belt");
  assert.equal(reconciliation.previousBaseVersion, "1.0.0");
  assert.equal(reconciliation.previousProposedVersion, "1.1.0");
  assert.equal(reconciliation.newBaseVersion, "1.1.0");
  assert.equal(reconciliation.newProposedVersion, "1.2.0");
  assert.deepEqual(reconciliation.alreadyIncorporated, []);
  assert.deepEqual(reconciliation.stillOutstanding, ["link-check"]);
  assert.deepEqual(reconciliation.newConflicts, []);
  assert.equal(reconciliation.hasRemainingGains, true);

  const html = renderPage(updateOfferRefreshView(reconciliation, fresh));
  assert.match(html, /1\.1\.0/);
  assert.match(html, /1\.2\.0/);
  assert.match(html, /link-check/);
});

test("overlapping concurrent gains separate incorporated items from still outstanding items", async (t) => {
  const library = await createTempLibrary(t);
  const initial = await putBelt(library, baseBelt());

  const additions = [
    skill("link-check", "skills/link-check", COMMIT_B),
    skill("a11y-check", "skills/a11y-check", COMMIT_C),
  ];
  const rejected = offerBeltUpdate(initial.entry, initial.belt, additions);
  assert.ok(rejected);

  // Another writer incorporates link-check concurrently.
  const concurrentBelt = baseBelt({
    version: "1.1.0",
    items: [
      ...initial.belt.items,
      skill("link-check", "skills/link-check", COMMIT_B),
    ],
  });
  const stored = await library.replaceIfUnchanged(
    initial.entry.id,
    initial.entry.text,
    JSON.stringify(concurrentBelt, null, 2),
    initial.entry.origin,
  );
  assert.equal(stored.status, "stored");

  const fresh = offerBeltUpdate(stored.entry, concurrentBelt, additions);
  assert.ok(fresh);

  const reconciliation = reconcileUpdateOffers(rejected, fresh);
  assert.deepEqual(reconciliation.alreadyIncorporated, ["link-check"]);
  assert.deepEqual(reconciliation.stillOutstanding, ["a11y-check"]);
  assert.deepEqual(reconciliation.newConflicts, []);
  assert.equal(reconciliation.newBaseVersion, "1.1.0");
  assert.equal(reconciliation.newProposedVersion, "1.2.0");

  // Explicit fresh update uses the latest version.
  const submission = await submitRefreshedUpdateOffer({
    rejected,
    fresh,
    latestBelt: concurrentBelt,
    values: {
      action: [UPDATE_OFFER_REFRESH_ACTION],
      choice: ["update"],
      name: ["my-draft-name"],
    },
    library,
  });
  assert.equal(submission.result.status, "updated");
  assert.equal(submission.result.entry.version, "1.2.0");
  assert.equal(submission.result.entry.name, "sample-belt");

  const saved = await library.get(initial.entry.id);
  assert.ok(saved);
  assert.equal(saved.version, "1.2.0");
  const parsed = readLibraryBelt(saved.text, saved.origin);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.items.length, 3);
});

test("same-named skills are reconciled independently by repository, path, and commit", async (t) => {
  const library = await createTempLibrary(t);
  const initial = await putBelt(library, baseBelt());
  const orgOne = {
    ...skill("check", "skills/a", COMMIT_B),
    repo: "github.com/org-one/skills",
  };
  const orgTwo = {
    ...skill("check", "skills/b", COMMIT_C),
    repo: "github.com/org-two/skills",
  };
  const additions = [orgOne, orgTwo];
  const rejected = offerBeltUpdate(initial.entry, initial.belt, additions);
  assert.ok(rejected);
  assert.equal(
    rejected.gainedItems.filter(
      (item) => item.kind === "skill" && item.name === "check",
    ).length,
    2,
  );

  const concurrentBelt = baseBelt({
    version: "1.1.0",
    items: [...initial.belt.items, orgTwo],
  });
  const stored = await library.replaceIfUnchanged(
    initial.entry.id,
    initial.entry.text,
    JSON.stringify(concurrentBelt, null, 2),
    initial.entry.origin,
  );
  assert.equal(stored.status, "stored");
  const fresh = offerBeltUpdate(stored.entry, concurrentBelt, additions);
  assert.ok(fresh);
  const reconciliation = reconcileUpdateOffers(rejected, fresh);
  assert.deepEqual(reconciliation.alreadyIncorporated, [
    "check (github.com/org-two/skills/skills/b)",
  ]);
  assert.deepEqual(reconciliation.stillOutstanding, [
    "check (github.com/org-one/skills/skills/a)",
  ]);
  assert.equal(reconciliation.hasRemainingGains, true);
  const html = renderPage(updateOfferRefreshView(reconciliation, fresh));
  assert.match(html, /check \(github\.com\/org-one\/skills\/skills\/a\)/);
  assert.match(html, /check \(github\.com\/org-two\/skills\/skills\/b\)/);
});

test("one changed server tool appears as a new conflict and not as already incorporated", async (t) => {
  const library = await createTempLibrary(t);
  const startBelt = baseBelt({
    items: [toolServer("site-tools", [["inspect", FP_1]])],
  });
  const initial = await putBelt(library, startBelt);

  const additions = [
    toolServer("site-tools", [
      ["check_links", FP_2],
      ["check_images", FP_3],
    ]),
  ];
  const rejected = offerBeltUpdate(initial.entry, initial.belt, additions);
  assert.ok(rejected);

  // Another writer added check_links with a different fingerprint.
  const concurrentBelt = baseBelt({
    version: "1.1.0",
    items: [
      toolServer("site-tools", [
        ["inspect", FP_1],
        ["check_links", FP_4],
      ]),
    ],
  });
  const stored = await library.replaceIfUnchanged(
    initial.entry.id,
    initial.entry.text,
    JSON.stringify(concurrentBelt, null, 2),
    initial.entry.origin,
  );
  assert.equal(stored.status, "stored");

  const fresh = offerBeltUpdate(stored.entry, concurrentBelt, additions);
  assert.ok(fresh);

  const reconciliation = reconcileUpdateOffers(rejected, fresh);
  assert.deepEqual(reconciliation.alreadyIncorporated, []);
  assert.deepEqual(reconciliation.stillOutstanding, [
    "site-tools/check_images",
  ]);
  assert.deepEqual(reconciliation.newConflicts, ["site-tools/check_links"]);
  assert.equal(reconciliation.newBaseVersion, "1.1.0");
  assert.equal(reconciliation.newProposedVersion, "1.2.0");

  const html = renderPage(updateOfferRefreshView(reconciliation, fresh));
  assert.match(html, /New conflicts/);
  assert.match(html, /site-tools\/check_links/);
  assert.match(html, /site-tools\/check_images/);
});

test("an identical tool gain already added by another writer is incorporated", async (t) => {
  const library = await createTempLibrary(t);
  const initial = await putBelt(
    library,
    baseBelt({ items: [toolServer("site-tools", [["inspect", FP_1]])] }),
  );
  const additions = [
    toolServer("site-tools", [["check_links", FP_2]]),
    skill("link-check", "skills/link-check", COMMIT_B),
  ];
  const rejected = offerBeltUpdate(initial.entry, initial.belt, additions);
  assert.ok(rejected);

  const latestBelt = baseBelt({
    version: "1.1.0",
    items: [
      toolServer("site-tools", [
        ["inspect", FP_1],
        ["check_links", FP_2],
      ]),
    ],
  });
  const stored = await library.replaceIfUnchanged(
    initial.entry.id,
    initial.entry.text,
    JSON.stringify(latestBelt, null, 2),
    initial.entry.origin,
  );
  assert.equal(stored.status, "stored");
  const fresh = offerBeltUpdate(stored.entry, latestBelt, additions);
  assert.ok(fresh);

  const result = reconcileUpdateOffers(rejected, fresh);
  assert.deepEqual(result.alreadyIncorporated, ["site-tools/check_links"]);
  assert.deepEqual(result.stillOutstanding, ["link-check"]);
});

test("a same-label skill at a different path is reported as a conflict", async (t) => {
  const library = await createTempLibrary(t);
  const initial = await putBelt(library, baseBelt());
  const additions = [skill("link-check", "skills/link-check", COMMIT_B)];
  const rejected = offerBeltUpdate(initial.entry, initial.belt, additions);
  assert.ok(rejected);
  const latestBelt = baseBelt({
    version: "1.1.0",
    items: [...initial.belt.items],
  });
  const stored = await library.replaceIfUnchanged(
    initial.entry.id,
    initial.entry.text,
    JSON.stringify(latestBelt, null, 2),
    initial.entry.origin,
  );
  assert.equal(stored.status, "stored");
  const fresh = offerBeltUpdate(stored.entry, latestBelt, [
    skill("link-check", "skills/link-check-v2", COMMIT_C),
  ]);
  assert.ok(fresh);
  const result = reconcileUpdateOffers(rejected, fresh);
  assert.deepEqual(result.alreadyIncorporated, []);
  assert.deepEqual(result.stillOutstanding, [
    "link-check (conflicts with a different skill identity)",
  ]);
  assert.equal(result.hasRemainingGains, true);
});

test("same-label changed tool fingerprints stay outstanding with both identities", async (t) => {
  const library = await createTempLibrary(t);
  const startBelt = baseBelt({
    items: [toolServer("site-tools", [["inspect", FP_1]])],
  });
  const initial = await putBelt(library, startBelt);
  const additions = [toolServer("site-tools", [["check_links", FP_2]])];
  const rejected = offerBeltUpdate(initial.entry, initial.belt, additions);
  assert.ok(rejected);
  const latestBelt = baseBelt({
    version: "1.1.0",
    items: [toolServer("site-tools", [["inspect", FP_1]])],
  });
  const stored = await library.replaceIfUnchanged(
    initial.entry.id,
    initial.entry.text,
    JSON.stringify(latestBelt, null, 2),
    initial.entry.origin,
  );
  assert.equal(stored.status, "stored");
  const fresh = offerBeltUpdate(stored.entry, latestBelt, [
    toolServer("site-tools", [["check_links", FP_3]]),
  ]);
  assert.ok(fresh);
  const result = reconcileUpdateOffers(rejected, fresh);
  assert.deepEqual(result.alreadyIncorporated, []);
  assert.deepEqual(result.stillOutstanding, [
    `site-tools/check_links (fingerprint ${FP_2} → ${FP_3})`,
  ]);
  assert.equal(result.hasRemainingGains, true);
});

test("a renamed skill with a changed commit is reported as a conflict by identity", async (t) => {
  const library = await createTempLibrary(t);
  const initial = await putBelt(library, baseBelt());
  const additions = [
    skill("link-check", "skills/link", COMMIT_B),
    skill("other", "skills/other", COMMIT_C),
  ];
  const rejected = offerBeltUpdate(initial.entry, initial.belt, additions);
  assert.ok(rejected);

  const latestBelt = baseBelt({
    version: "1.1.0",
    items: [
      ...initial.belt.items,
      skill("renamed-check", "skills/link", COMMIT_D),
    ],
  });
  const stored = await library.replaceIfUnchanged(
    initial.entry.id,
    initial.entry.text,
    JSON.stringify(latestBelt, null, 2),
    initial.entry.origin,
  );
  assert.equal(stored.status, "stored");

  const fresh = offerBeltUpdate(stored.entry, latestBelt, additions);
  assert.ok(fresh);
  const reconciliation = reconcileUpdateOffers(rejected, fresh);
  assert.deepEqual(reconciliation.alreadyIncorporated, []);
  assert.deepEqual(reconciliation.stillOutstanding, [
    "link-check (conflicts with renamed-check)",
    "other",
  ]);
  assert.deepEqual(reconciliation.newConflicts, ["renamed-check"]);
});

test("same-named skills at different paths do not borrow each other's commit", async (t) => {
  const library = await createTempLibrary(t);
  const initial = await putBelt(library, baseBelt());
  const additions = [skill("link-check", "skills/link-check", COMMIT_B)];
  const rejected = offerBeltUpdate(initial.entry, initial.belt, additions);
  assert.ok(rejected);

  const latestBelt = baseBelt({
    version: "1.1.0",
    items: [skill("link-check", "skills/other-link-check", COMMIT_C)],
  });
  const stored = await library.replaceIfUnchanged(
    initial.entry.id,
    initial.entry.text,
    JSON.stringify(latestBelt, null, 2),
    initial.entry.origin,
  );
  assert.equal(stored.status, "stored");
  const fresh = offerBeltUpdate(stored.entry, latestBelt, additions);
  assert.ok(fresh);

  const result = reconcileUpdateOffers(rejected, fresh);
  assert.deepEqual(result.alreadyIncorporated, []);
  assert.deepEqual(result.stillOutstanding, ["link-check"]);
});

test("a gain blocked by a renamed-skill conflict remains visible by its own label", async (t) => {
  const library = await createTempLibrary(t);
  const initial = await putBelt(library, baseBelt());
  const additions = [
    skill("link-check", "skills/link-check", COMMIT_B),
    skill("tool-b", "skills/x", COMMIT_D),
  ];
  const rejected = offerBeltUpdate(initial.entry, initial.belt, additions);
  assert.ok(rejected);

  const latestBelt = baseBelt({
    version: "1.1.0",
    items: [skill("link-check", "skills/x", COMMIT_C)],
  });
  const stored = await library.replaceIfUnchanged(
    initial.entry.id,
    initial.entry.text,
    JSON.stringify(latestBelt, null, 2),
    initial.entry.origin,
  );
  assert.equal(stored.status, "stored");
  const fresh = offerBeltUpdate(stored.entry, latestBelt, additions);
  assert.ok(fresh);

  const result = reconcileUpdateOffers(rejected, fresh);
  assert.deepEqual(result.stillOutstanding, [
    "link-check",
    "tool-b (conflicts with link-check)",
  ]);
  assert.deepEqual(result.alreadyIncorporated, []);
  assert.deepEqual(result.newConflicts, ["link-check"]);
});

test("a missing refresh does not call absent or renamed skill gains incorporated", async (t) => {
  const library = await createTempLibrary(t);
  const initial = await putBelt(library, baseBelt());
  const additions = [
    skill("link-check", "skills/link-check", COMMIT_B),
    skill("other", "skills/other", COMMIT_C),
  ];
  const rejected = offerBeltUpdate(initial.entry, initial.belt, additions);
  assert.ok(rejected);

  const latestBelt = baseBelt({
    version: "1.1.0",
    items: [skill("renamed-check", "skills/link-check", COMMIT_D)],
  });
  const result = reconcileUpdateOffers(rejected, null, {
    latestBelt,
    latestVersion: "1.1.0",
  });
  assert.deepEqual(result.alreadyIncorporated, []);
  assert.deepEqual(result.stillOutstanding, ["link-check (conflict)", "other"]);
});

test("a missing refresh verifies each proposed tool against the latest belt", async (t) => {
  const library = await createTempLibrary(t);
  const initial = await putBelt(library, baseBelt());
  const rejected = offerBeltUpdate(initial.entry, initial.belt, [
    toolServer("docs-mcp", [
      ["search", FP_1],
      ["read", FP_2],
      ["list", FP_3],
    ]),
    toolServer("other-mcp", [["read", FP_2]]),
  ]);
  assert.ok(rejected);

  const latestBelt = baseBelt({
    items: [
      ...initial.belt.items,
      toolServer("docs-mcp", [
        ["inspect", FP_1],
        ["read", FP_2],
        ["list", FP_4],
      ]),
    ],
  });
  const fresh = offerBeltUpdate(initial.entry, latestBelt, []);
  assert.equal(fresh, null);
  const result = reconcileUpdateOffers(rejected, fresh, { latestBelt });
  assert.deepEqual(result.alreadyIncorporated, ["docs-mcp/read"]);
  assert.deepEqual(result.stillOutstanding, [
    "docs-mcp/search",
    "other-mcp/read",
  ]);
  assert.deepEqual(result.newConflicts, ["docs-mcp/list"]);
  assert.equal(result.hasRemainingGains, false);

  const html = renderPage(updateOfferRefreshView(result, fresh));
  assert.match(html, /docs-mcp\/search/);
  assert.match(html, /No refreshed update available/);
  assert.match(html, /value="update"[^>]*disabled/);
});

test("a version and an empty conflict list cannot confirm missing gains", async (t) => {
  const library = await createTempLibrary(t);
  const initial = await putBelt(library, baseBelt());
  const rejected = offerBeltUpdate(initial.entry, initial.belt, [
    toolServer("docs-mcp", [["search", FP_1]]),
    skill("link-check", "skills/link-check", COMMIT_B),
  ]);
  assert.ok(rejected);

  for (const options of [{}, { latestVersion: "1.0.0", conflicts: [] }]) {
    const result = reconcileUpdateOffers(rejected, null, options);
    assert.deepEqual(result.alreadyIncorporated, []);
    assert.deepEqual(result.stillOutstanding, [
      "docs-mcp/search",
      "link-check",
    ]);
    assert.deepEqual(result.newConflicts, []);
    assert.equal(result.hasRemainingGains, false);
  }
});

test("dropped gains remain visible when another item is still offered", async (t) => {
  const library = await createTempLibrary(t);
  const initial = await putBelt(library, baseBelt());
  const additions = [
    toolServer("docs-mcp", [
      ["search", FP_1],
      ["list", FP_2],
    ]),
    skill("link-check", "skills/link-check", COMMIT_B),
    skill("other", "skills/other", COMMIT_C),
  ];
  const rejected = offerBeltUpdate(initial.entry, initial.belt, additions);
  const latestBelt = baseBelt({
    items: [...initial.belt.items, toolServer("docs-mcp", [["list", FP_3]])],
  });
  const fresh = offerBeltUpdate(initial.entry, latestBelt, [additions[2]]);
  assert.ok(rejected);
  assert.ok(fresh);

  const result = reconcileUpdateOffers(rejected, fresh);
  assert.deepEqual(result.alreadyIncorporated, []);
  assert.deepEqual(result.stillOutstanding, [
    "docs-mcp/search",
    "link-check",
    "other",
  ]);
  assert.deepEqual(result.newConflicts, ["docs-mcp/list"]);
  assert.equal(result.hasRemainingGains, true);
});

test("a conflict is found from the latest belt when no refreshed offer remains", async (t) => {
  const library = await createTempLibrary(t);
  const startBelt = baseBelt({
    items: [toolServer("site-tools", [["inspect", FP_1]])],
  });
  const initial = await putBelt(library, startBelt);
  const additions = [toolServer("site-tools", [["check_links", FP_2]])];
  const rejected = offerBeltUpdate(initial.entry, initial.belt, additions);
  assert.ok(rejected);

  const latestBelt = baseBelt({
    version: "1.1.0",
    items: [
      toolServer("site-tools", [
        ["inspect", FP_1],
        ["check_links", FP_4],
      ]),
    ],
  });
  const stored = await library.replaceIfUnchanged(
    initial.entry.id,
    initial.entry.text,
    JSON.stringify(latestBelt, null, 2),
    initial.entry.origin,
  );
  assert.equal(stored.status, "stored");
  assert.equal(offerBeltUpdate(stored.entry, latestBelt, additions), null);

  const reconciliation = reconcileUpdateOffers(rejected, null, {
    latestBelt,
    latestVersion: stored.entry.version,
  });
  assert.deepEqual(reconciliation.alreadyIncorporated, []);
  assert.deepEqual(reconciliation.newConflicts, ["site-tools/check_links"]);

  const submission = await submitRefreshedUpdateOffer({
    rejected,
    fresh: null,
    latestBelt,
    values: {},
    library,
    options: { latestVersion: stored.entry.version },
  });
  assert.deepEqual(submission.reconciliation.alreadyIncorporated, []);
  assert.deepEqual(submission.reconciliation.newConflicts, [
    "site-tools/check_links",
  ]);
});

test("no refreshed offer does not treat a changed base item as a proposed conflict", async (t) => {
  const library = await createTempLibrary(t);
  const initial = await putBelt(library, baseBelt());
  const additions = [skill("link-check", "skills/link-check", COMMIT_B)];
  const rejected = offerBeltUpdate(initial.entry, initial.belt, additions);
  assert.ok(rejected);

  const latestBelt = baseBelt({
    version: "1.1.0",
    items: [skill("site-check", "skills/site-check", COMMIT_C), ...additions],
  });
  const result = reconcileUpdateOffers(rejected, null, {
    latestBelt,
    latestVersion: "1.1.0",
  });
  assert.deepEqual(result.alreadyIncorporated, ["link-check"]);
  assert.deepEqual(result.stillOutstanding, []);
  assert.deepEqual(result.newConflicts, []);
});

test("no refreshed offer checks only gained tools and preserves their server origin", async (t) => {
  const library = await createTempLibrary(t);
  const startBelt = baseBelt({
    items: [toolServer("site-tools", [["inspect", FP_1]])],
  });
  const initial = await putBelt(library, startBelt);
  const additions = [toolServer("site-tools", [["check_links", FP_2]])];
  const rejected = offerBeltUpdate(initial.entry, initial.belt, additions);
  assert.ok(rejected);

  const latestBelt = baseBelt({
    version: "1.1.0",
    items: [
      toolServer("site-tools", [
        ["inspect", FP_3],
        ["check_links", FP_2],
      ]),
    ],
  });
  const result = reconcileUpdateOffers(rejected, null, {
    latestBelt,
    latestVersion: "1.1.0",
  });
  assert.deepEqual(result.alreadyIncorporated, ["site-tools/check_links"]);
  assert.deepEqual(result.stillOutstanding, []);
  assert.deepEqual(result.newConflicts, []);
});

test("no remaining gain disables update and refuses write attempts", async (t) => {
  const library = await createTempLibrary(t);
  const initial = await putBelt(library, baseBelt());

  const additions = [skill("link-check", "skills/link-check", COMMIT_B)];
  const rejected = offerBeltUpdate(initial.entry, initial.belt, additions);
  assert.ok(rejected);

  // Another writer incorporated the exact same gain.
  const concurrentBelt = baseBelt({
    version: "1.1.0",
    items: [...initial.belt.items, ...additions],
  });
  const stored = await library.replaceIfUnchanged(
    initial.entry.id,
    initial.entry.text,
    JSON.stringify(concurrentBelt, null, 2),
    initial.entry.origin,
  );
  assert.equal(stored.status, "stored");

  const fresh = offerBeltUpdate(stored.entry, concurrentBelt, additions);
  assert.equal(fresh, null);

  const merged = mergeBeltItems(concurrentBelt.items, additions);
  const reconciliation = reconcileUpdateOffers(rejected, null, {
    latestBelt: concurrentBelt,
    latestVersion: stored.entry.version,
    conflicts: merged.conflicts,
  });
  assert.deepEqual(reconciliation.alreadyIncorporated, ["link-check"]);
  assert.deepEqual(reconciliation.stillOutstanding, []);
  assert.deepEqual(reconciliation.newConflicts, []);
  assert.equal(reconciliation.newBaseVersion, "1.1.0");
  assert.equal(reconciliation.newProposedVersion, null);
  assert.equal(reconciliation.hasRemainingGains, false);

  const html = renderPage(
    updateOfferRefreshView(reconciliation, null, { typedName: "keep-me" }),
  );
  assert.match(html, /No update needed/);
  assert.match(html, /value="update"[^>]*disabled/);
  assert.match(html, /name="name" value="keep-me"/);

  const submission = await submitRefreshedUpdateOffer({
    rejected,
    fresh: null,
    latestBelt: concurrentBelt,
    values: {
      action: [UPDATE_OFFER_REFRESH_ACTION],
      choice: ["update"],
      name: ["keep-me"],
    },
    library,
    options: { latestVersion: stored.entry.version },
  });
  assert.equal(submission.result.status, "not-saved");
  assert.equal(submission.typedName, "keep-me");

  const after = await library.get(initial.entry.id);
  assert.equal(after.text, stored.entry.text);
});

test("typed save-as-new name stays editable without carrying forward a previous submit action", async (t) => {
  const library = await createTempLibrary(t);
  const initial = await putBelt(library, baseBelt());

  const additions = [skill("link-check", "skills/link-check", COMMIT_B)];
  const rejected = offerBeltUpdate(initial.entry, initial.belt, additions);
  assert.ok(rejected);

  const concurrentBelt = baseBelt({
    version: "1.1.0",
    items: [
      ...initial.belt.items,
      skill("perf-check", "skills/perf-check", COMMIT_D),
    ],
  });
  const stored = await library.replaceIfUnchanged(
    initial.entry.id,
    initial.entry.text,
    JSON.stringify(concurrentBelt, null, 2),
    initial.entry.origin,
  );
  assert.equal(stored.status, "stored");

  const fresh = offerBeltUpdate(stored.entry, concurrentBelt, additions);
  assert.ok(fresh);
  const reconciliation = reconcileUpdateOffers(rejected, fresh);

  const html = renderPage(
    updateOfferRefreshView(reconciliation, fresh, { typedName: "custom-copy" }),
  );
  assert.match(html, /name="name" value="custom-copy"/);
  // No hidden choice input carrying forward a previous submit action.
  assert.doesNotMatch(html, /<input[^>]*type="hidden"[^>]*name="choice"[^>]*>/);
  assert.match(
    html,
    new RegExp(
      `<input type="hidden" name="action" value="${UPDATE_OFFER_REFRESH_ACTION}">`,
    ),
  );

  // Stale action from previous form is refused with no side effects.
  const staleAction = await submitRefreshedUpdateOffer({
    rejected,
    fresh,
    latestBelt: concurrentBelt,
    values: {
      action: [UPDATE_BELT_ACTION],
      choice: ["save-as-new"],
      name: ["custom-copy"],
    },
    library,
  });
  assert.equal(staleAction.result.status, "not-saved");
  assert.equal(staleAction.typedName, "custom-copy");
  assert.equal((await library.list()).entries.length, 1);

  // Missing choice is refused with no side effects.
  const noChoice = await submitRefreshedUpdateOffer({
    rejected,
    fresh,
    latestBelt: concurrentBelt,
    values: {
      action: [UPDATE_OFFER_REFRESH_ACTION],
      name: ["custom-copy"],
    },
    library,
  });
  assert.equal(noChoice.result.status, "not-saved");
  assert.equal(noChoice.typedName, "custom-copy");
  assert.equal((await library.list()).entries.length, 1);

  // Explicit save-as-new creates a new belt and leaves the original untouched.
  const savedNew = await submitRefreshedUpdateOffer({
    rejected,
    fresh,
    latestBelt: concurrentBelt,
    values: {
      action: [UPDATE_OFFER_REFRESH_ACTION],
      choice: ["save-as-new"],
      name: ["custom-copy"],
    },
    library,
  });
  assert.equal(savedNew.result.status, "saved");
  assert.equal(savedNew.result.entry.name, "custom-copy");

  const originalAfter = await library.get(initial.entry.id);
  assert.ok(originalAfter);
  assert.equal(originalAfter.text, stored.entry.text);
  assert.equal(originalAfter.version, "1.1.0");
  assert.equal((await library.list()).entries.length, 2);
});

test("cancellation leaves the library untouched", async (t) => {
  const library = await createTempLibrary(t);
  const initial = await putBelt(library, baseBelt());

  const additions = [skill("link-check", "skills/link-check", COMMIT_B)];
  const rejected = offerBeltUpdate(initial.entry, initial.belt, additions);
  assert.ok(rejected);

  const concurrentBelt = baseBelt({
    version: "1.1.0",
    items: [
      ...initial.belt.items,
      skill("perf-check", "skills/perf-check", COMMIT_C),
    ],
  });
  const stored = await library.replaceIfUnchanged(
    initial.entry.id,
    initial.entry.text,
    JSON.stringify(concurrentBelt, null, 2),
    initial.entry.origin,
  );
  assert.equal(stored.status, "stored");

  const fresh = offerBeltUpdate(stored.entry, concurrentBelt, additions);
  assert.ok(fresh);

  const cancelled = await submitRefreshedUpdateOffer({
    rejected,
    fresh,
    latestBelt: concurrentBelt,
    values: {
      action: [UPDATE_OFFER_REFRESH_ACTION],
      choice: ["not-now"],
      name: ["unused-name"],
    },
    library,
  });
  assert.equal(cancelled.result.status, "not-saved");
  assert.equal(cancelled.typedName, "unused-name");

  const after = await library.get(initial.entry.id);
  assert.equal(after.text, stored.entry.text);
  assert.equal((await library.list()).entries.length, 1);
});

test("reconcileUpdateOffers rejects mismatched library entries", async (t) => {
  const library = await createTempLibrary(t);
  const first = await putBelt(library, baseBelt({ name: "belt-one" }));
  const second = await putBelt(library, baseBelt({ name: "belt-two" }));

  const rejected = offerBeltUpdate(first.entry, first.belt, [
    skill("link-check", "skills/link-check", COMMIT_B),
  ]);
  const wrongFresh = offerBeltUpdate(second.entry, second.belt, [
    skill("link-check", "skills/link-check", COMMIT_B),
  ]);
  assert.ok(rejected);
  assert.ok(wrongFresh);

  assert.throws(
    () => reconcileUpdateOffers(rejected, wrongFresh),
    /does not match/,
  );
});
