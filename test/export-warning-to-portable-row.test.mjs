import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  cancelExportPortabilityReview,
  computeExportEntryRevision,
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";
import {
  locateExportWarningsInSelectedBelt,
  renderExportWarningItemLocations,
} from "../packages/picker/src/export-warning-item-locations.ts";
import { buildExportWarningManifestOrder } from "../packages/picker/src/export-warning-manifest-order.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const REPO_PRIVATE = "github.com/example-org/private-skills";
const COMMIT_ALPHA = "1111111111111111111111111111111111111111";
const COMMIT_BETA = "2222222222222222222222222222222222222222";
const FP_LOCAL_SHARED = `sha256:${"a".repeat(64)}`;
const FP_LOCAL_EXTRA = `sha256:${"b".repeat(64)}`;
const FP_ADDRESSED_SHARED = `sha256:${"c".repeat(64)}`;
const ADDRESSED_PACKAGE = "npm:@example-org/addressed-tools@1.2.3";

const SYNTHETIC_VISIBILITY = Object.freeze({
  [REPO_PRIVATE]: "private",
});

const LOCAL_ONLY_SENTINELS = Object.freeze([
  "local-entry-id-synthetic",
  "2026-12-30T10:00:00.000Z",
  "C:/synthetic/local/skills/alpha",
  "synthetic-approval-note",
  "synthetic-trust-setting",
  "synthetic-override-flag",
  "synthetic-secret-placeholder",
]);

function buildAllowedPortableDocument(belt) {
  return {
    format_version: belt.format_version,
    name: belt.name,
    version: belt.version,
    items: belt.items.map((item) => {
      if (item.kind === "skill") {
        return {
          kind: "skill",
          name: item.name,
          repo: item.repo,
          path: item.path,
          commit: item.commit,
        };
      }
      return {
        kind: "tool",
        server: item.server,
        ...(item.package ? { package: item.package } : {}),
        ...(item.url ? { url: item.url } : {}),
        tools: item.tools.map((tool) => ({
          name: tool.name,
          fingerprint: tool.fingerprint,
        })),
      };
    }),
  };
}

function makeSelectedEntry({ includeLocalProvenance = false } = {}) {
  const provenance = includeLocalProvenance
    ? {
        localPath: "C:/synthetic/local/skills/alpha",
        approval: "synthetic-approval-note",
        trust: "synthetic-trust-setting",
        override: "synthetic-override-flag",
        apiKey: "synthetic-secret-placeholder",
      }
    : {};

  return {
    id: "local-entry-id-synthetic",
    origin: "saved",
    name: "export-warning-roundtrip",
    version: "1.0.0",
    storedAt: "2026-12-30T10:00:00.000Z",
    belt: {
      format_version: 1,
      name: "export-warning-roundtrip",
      version: "1.0.0",
      items: [
        {
          kind: "skill",
          name: "shared-label",
          repo: REPO_PRIVATE,
          path: "skills/alpha",
          commit: COMMIT_ALPHA,
          ...(includeLocalProvenance ? { found_on: ["local-machine"] } : {}),
          ...provenance,
        },
        {
          kind: "tool",
          server: "addressless-tools",
          tools: [
            { name: "shared_tool", fingerprint: FP_LOCAL_SHARED },
            { name: "extra_tool", fingerprint: FP_LOCAL_EXTRA },
          ],
          ...provenance,
        },
        {
          kind: "skill",
          name: "shared-label",
          repo: REPO_PRIVATE,
          path: "skills/beta",
          commit: COMMIT_BETA,
          ...provenance,
        },
        {
          kind: "tool",
          server: "addressed-tools",
          package: ADDRESSED_PACKAGE,
          tools: [{ name: "shared_tool", fingerprint: FP_ADDRESSED_SHARED }],
          ...provenance,
        },
      ],
    },
  };
}

function runPreflightThenExport(entry, { signal } = {}) {
  const events = [];
  const review = reviewExportPortability({
    entry,
    repositoryVisibility: SYNTHETIC_VISIBILITY,
    signal,
  });
  events.push({
    step: "preflight",
    status: review.status,
    exported: review.exported,
  });

  const located = locateExportWarningsInSelectedBelt(review, entry);
  events.push({
    step: "locate",
    status: located.status,
    exported: located.exported,
  });

  const check = verifyExportPreflightRevision(review, entry);
  events.push({ step: "verify", ok: check.ok, exported: check.exported });

  if (!check.ok) {
    return { events, review, located, check, exportedText: null };
  }

  const exportedText = `${JSON.stringify(buildAllowedPortableDocument(entry.belt), null, 2)}\n`;
  events.push({ step: "output", exported: true });
  return { events, review, located, check, exportedText };
}

test("warned entries remain identifiable by folder, pin, server, and tool identity", () => {
  const entry = makeSelectedEntry();
  const outcome = runPreflightThenExport(entry);

  assert.equal(outcome.review.status, "warnings");
  assert.equal(outcome.located.status, "matched");
  assert.equal(outcome.check.ok, true);
  assert.equal(typeof outcome.exportedText, "string");

  assert.deepEqual(
    outcome.events.map((event) => event.step),
    ["preflight", "locate", "verify", "output"],
  );
  assert.equal(outcome.events[0].exported, false);
  assert.equal(outcome.events[1].exported, false);
  assert.equal(outcome.events[2].exported, false);
  assert.equal(outcome.events[3].exported, true);

  // Full belt with the addressless server parses in local mode and is rejected in portable mode.
  const localParsed = readBelt(outcome.exportedText, "local");
  assert.equal(localParsed.ok, true);
  const portableAttempt = readBelt(outcome.exportedText, "portable");
  assert.equal(portableAttempt.ok, false);
  if (!localParsed.ok) return;

  assert.deepEqual(
    outcome.located.locations.map((location) => location.itemPosition),
    [1, 2, 3],
  );

  for (const location of outcome.located.locations) {
    const parsedItem = localParsed.belt.items[location.itemPosition - 1];
    assert.ok(parsedItem);
    const { warning } = location;

    if (warning.code === "private_repository_skill") {
      assert.equal(parsedItem.kind, "skill");
      assert.equal(parsedItem.name, warning.skillName);
      assert.equal(parsedItem.repo, warning.repo);
      assert.equal(parsedItem.path, warning.path);
      assert.equal(parsedItem.commit, warning.commit);
      assert.equal(location.skill?.folder, parsedItem.path);
      assert.equal(location.skill?.pin, parsedItem.commit);
      assert.equal(location.skill?.visibility, "private");
    } else if (warning.code === "non_portable_server_origin") {
      assert.equal(parsedItem.kind, "tool");
      assert.equal(parsedItem.server, warning.server);
      assert.equal(parsedItem.package, undefined);
      assert.equal(parsedItem.url, undefined);
      const positionedTools = location.affectedToolPositions.map(
        (pos) => parsedItem.tools[pos - 1],
      );
      assert.deepEqual(
        positionedTools.map((tool) => tool?.name),
        ["shared_tool", "extra_tool"],
      );
      assert.deepEqual(
        positionedTools.map((tool) => tool?.fingerprint),
        [FP_LOCAL_SHARED, FP_LOCAL_EXTRA],
      );
    } else {
      assert.fail(`unexpected warning code: ${warning.code}`);
    }
  }

  // Same skill label resolves to two distinct private folders and pins.
  const skillLocations = outcome.located.locations.filter(
    (location) => location.skill !== null,
  );
  assert.deepEqual(
    skillLocations.map((location) => [
      location.warning.skillName,
      location.skill.folder,
      location.skill.pin,
    ]),
    [
      ["shared-label", "skills/alpha", COMMIT_ALPHA],
      ["shared-label", "skills/beta", COMMIT_BETA],
    ],
  );

  // Addressed server sharing "shared_tool" is not warned and keeps its own fingerprint.
  const addressedItem = localParsed.belt.items[3];
  assert.equal(addressedItem.kind, "tool");
  assert.equal(addressedItem.server, "addressed-tools");
  assert.equal(addressedItem.package, ADDRESSED_PACKAGE);
  assert.deepEqual(addressedItem.tools, [
    { name: "shared_tool", fingerprint: FP_ADDRESSED_SHARED },
  ]);
  assert.equal(
    outcome.located.locations.some(
      (location) =>
        location.warning.code === "non_portable_server_origin" &&
        location.warning.server === "addressed-tools",
    ),
    false,
  );
});

test("portable-valid subset parses in portable mode and preserves same-label folder identity", () => {
  const entry = makeSelectedEntry();
  const portableDoc = buildAllowedPortableDocument({
    ...entry.belt,
    items: entry.belt.items.filter(
      (item) => !(item.kind === "tool" && item.server === "addressless-tools"),
    ),
  });
  const portableEntry = {
    ...entry,
    id: "portable-subset-entry",
    belt: portableDoc,
  };
  const review = reviewExportPortability({
    entry: portableEntry,
    repositoryVisibility: SYNTHETIC_VISIBILITY,
  });
  const located = locateExportWarningsInSelectedBelt(review, portableEntry);
  assert.equal(located.status, "matched");

  const parsed = readBelt(
    `${JSON.stringify(portableDoc, null, 2)}\n`,
    "portable",
  );
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.deepEqual(
    located.locations.map((location) => [
      location.itemPosition,
      location.skill?.folder,
      location.skill?.pin,
    ]),
    [
      [1, "skills/alpha", COMMIT_ALPHA],
      [2, "skills/beta", COMMIT_BETA],
    ],
  );
  for (const location of located.locations) {
    const item = parsed.belt.items[location.itemPosition - 1];
    assert.equal(item.kind, "skill");
    assert.equal(item.name, "shared-label");
    assert.equal(item.path, location.skill.folder);
    assert.equal(item.commit, location.skill.pin);
  }
  assert.equal(parsed.belt.items[2].kind, "tool");
  assert.equal(parsed.belt.items[2].server, "addressed-tools");
  assert.equal(parsed.belt.items[2].tools[0].name, "shared_tool");
});

test("distinguishes belt item positions from flattened manifest tool rows", () => {
  const entry = makeSelectedEntry();
  const review = reviewExportPortability({
    entry,
    repositoryVisibility: SYNTHETIC_VISIBILITY,
  });
  const located = locateExportWarningsInSelectedBelt(review, entry);
  assert.equal(located.status, "matched");
  assert.equal(review.status, "warnings");

  const manifest = buildExportWarningManifestOrder(entry, review);
  assert.equal(entry.belt.items.length, 4);
  assert.equal(manifest.length, 5);

  assert.deepEqual(
    manifest.map((row, rowIndex) => ({
      rowPosition: rowIndex + 1,
      itemPosition: row.itemIndex + 1,
      kind: row.kind,
      identity: row.kind === "skill" ? row.path : `${row.server}/${row.name}`,
      warned: row.warning !== undefined,
    })),
    [
      {
        rowPosition: 1,
        itemPosition: 1,
        kind: "skill",
        identity: "skills/alpha",
        warned: true,
      },
      {
        rowPosition: 2,
        itemPosition: 2,
        kind: "tool",
        identity: "addressless-tools/shared_tool",
        warned: true,
      },
      {
        rowPosition: 3,
        itemPosition: 2,
        kind: "tool",
        identity: "addressless-tools/extra_tool",
        warned: true,
      },
      {
        rowPosition: 4,
        itemPosition: 3,
        kind: "skill",
        identity: "skills/beta",
        warned: true,
      },
      {
        rowPosition: 5,
        itemPosition: 4,
        kind: "tool",
        identity: "addressed-tools/shared_tool",
        warned: false,
      },
    ],
  );

  // skills/beta is belt item 3, not row 3 (row 3 is addressless-tools/extra_tool).
  const betaLocation = located.locations.find(
    (location) => location.skill?.folder === "skills/beta",
  );
  assert.equal(betaLocation?.itemPosition, 3);
  const betaRowIndex = manifest.findIndex(
    (row) => row.kind === "skill" && row.path === "skills/beta",
  );
  assert.equal(betaRowIndex + 1, 4);

  const page = renderPage(renderExportWarningItemLocations(located));
  assert.match(page, /Belt item 1:.*skills\/alpha/);
  assert.match(page, /Belt item 2:.*Affected tool positions: 1, 2\./);
  assert.match(page, /Belt item 3:.*skills\/beta/);
  assert.doesNotMatch(page, /Belt item 4:/);
  assert.doesNotMatch(page, /addressed-tools/);
  assert.doesNotMatch(page, /npm:@example-org\/addressed-tools/);
});

test("warnings precede output and preflight results never carry serialized content", () => {
  const entry = makeSelectedEntry();
  const review = reviewExportPortability({
    entry,
    repositoryVisibility: SYNTHETIC_VISIBILITY,
  });
  const located = locateExportWarningsInSelectedBelt(review, entry);

  assert.equal(review.exported, false);
  assert.equal(located.exported, false);
  for (const field of [
    "yaml",
    "json",
    "text",
    "serialized",
    "content",
    "belt",
  ]) {
    assert.equal(field in review, false);
    assert.equal(field in located, false);
  }
});

test("cancellation produces no locations and no output", () => {
  const entry = makeSelectedEntry();

  // Case 1: aborted before review starts.
  const controller = new AbortController();
  controller.abort();
  const aborted = runPreflightThenExport(entry, { signal: controller.signal });
  assert.equal(aborted.review.status, "cancelled");
  assert.equal(aborted.review.warnings.length, 0);
  assert.equal(aborted.located.status, "cancelled");
  assert.deepEqual(aborted.located.locations, []);
  assert.equal(aborted.check.ok, false);
  assert.equal(aborted.check.reason, "cancelled");
  assert.equal(aborted.exportedText, null);
  assert.equal(
    aborted.events.some((event) => event.step === "output"),
    false,
  );

  // Case 2: cancelled after review ran.
  const initialReview = reviewExportPortability({
    entry,
    repositoryVisibility: SYNTHETIC_VISIBILITY,
  });
  const cancelledReview = cancelExportPortabilityReview(initialReview);
  const cancelledLocated = locateExportWarningsInSelectedBelt(
    cancelledReview,
    entry,
  );
  assert.equal(cancelledLocated.status, "cancelled");
  assert.deepEqual(cancelledLocated.locations, []);
  assert.equal(cancelledLocated.exported, false);

  const cancelledPage = renderPage(
    renderExportWarningItemLocations(cancelledLocated),
  );
  assert.doesNotMatch(cancelledPage, /Belt item [1-4]/);
  assert.doesNotMatch(cancelledPage, /skills\/alpha/);
  assert.doesNotMatch(cancelledPage, /skills\/beta/);
  assert.doesNotMatch(cancelledPage, /addressless-tools/);
  assert.doesNotMatch(cancelledPage, /shared_tool/);
});

test("local provenance and extra private metadata stay out of revisions, warnings, and export", () => {
  const plain = makeSelectedEntry({ includeLocalProvenance: false });
  const enriched = makeSelectedEntry({ includeLocalProvenance: true });

  assert.equal(
    computeExportEntryRevision(plain),
    computeExportEntryRevision(enriched),
  );

  const outcome = runPreflightThenExport(enriched);
  assert.equal(outcome.review.status, "warnings");
  assert.equal(outcome.located.status, "matched");
  assert.equal(typeof outcome.exportedText, "string");

  const rendered = renderPage(
    renderExportWarningItemLocations(outcome.located),
  );
  const reviewText = JSON.stringify(outcome.review);
  const locatedText = JSON.stringify(outcome.located);

  for (const sentinel of LOCAL_ONLY_SENTINELS) {
    assert.equal(outcome.exportedText.includes(sentinel), false);
    assert.equal(rendered.includes(sentinel), false);
  }
  for (const extraField of [
    "localPath",
    "approval",
    "trust",
    "override",
    "apiKey",
    "found_on",
  ]) {
    assert.equal(outcome.exportedText.includes(extraField), false);
    assert.equal(reviewText.includes(extraField), false);
    assert.equal(locatedText.includes(extraField), false);
  }
  assert.equal(outcome.exportedText.includes("local-machine"), false);
  assert.equal(outcome.exportedText.includes("storedAt"), false);
});
