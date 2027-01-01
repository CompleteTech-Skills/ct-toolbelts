import assert from "node:assert/strict";
import test from "node:test";
import {
  buildExportLicenseReview,
  LINKED_ITEMS_LICENSE_NOTE,
  NO_LICENSE_SUPPLIED_LABEL,
  readDeclaredBeltLicense,
  renderExportLicenseReview,
  reviewExportLicenseWithComparison,
} from "../packages/picker/src/export-license-review.ts";
import {
  cancelExportPortabilityReview,
  computeExportEntryRevision,
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

function makeEntry(overrides = {}) {
  const { belt: beltOverrides, ...rest } = overrides;
  const baseBelt = {
    format_version: 1,
    name: "sample-belt",
    version: "1.2.3",
    license: "CC-BY-4.0",
    items: [
      {
        kind: "skill",
        name: "public-check",
        repo: "github.com/example-org/public-skills",
        path: "skills/public-check",
        commit: COMMIT_A,
      },
      {
        kind: "tool",
        server: "public-tools",
        package: "npm:@example-org/public-tools@1.0.0",
        tools: [{ name: "check_site", fingerprint: FP_1 }],
      },
    ],
    ...beltOverrides,
  };

  return {
    id: "a".repeat(64),
    origin: "saved",
    name: baseBelt.name,
    version: baseBelt.version,
    storedAt: "2026-12-30T10:00:00.000Z",
    belt: baseBelt,
    ...rest,
  };
}

function makeComparison(savedEntry, importedEntry) {
  const toSide = (entry) =>
    entry
      ? {
          status: "present",
          id: entry.id,
          origin: entry.origin,
          name: entry.name,
          version: entry.version,
          storedAt: entry.storedAt,
          belt: entry.belt,
        }
      : { status: "missing" };
  return {
    name: (savedEntry ?? importedEntry).name,
    saved: toSide(savedEntry),
    imported: toSide(importedEntry),
  };
}

test("shows selected origin, belt version, and exact declared license without mutating entry", () => {
  const entry = makeEntry({
    origin: "imported",
    id: "b".repeat(64),
    belt: { version: "2.4.0", license: "Apache-2.0 WITH LLVM-exception" },
    version: "2.4.0",
  });
  const snapshot = structuredClone(entry);

  const preflight = reviewExportPortability({
    entry,
    repositoryVisibility: {
      "github.com/example-org/public-skills": "public",
    },
  });
  const licenseReview = buildExportLicenseReview(entry, preflight);
  const view = renderExportLicenseReview(licenseReview);
  const html = renderNodes(view.body);

  assert.equal(licenseReview.status, "clear");
  assert.equal(licenseReview.exported, false);
  assert.equal(licenseReview.readOnly, true);
  assert.equal(licenseReview.entryOrigin, "imported");
  assert.equal(licenseReview.entryVersion, "2.4.0");
  assert.equal(licenseReview.license.status, "declared");
  assert.equal(licenseReview.license.value, "Apache-2.0 WITH LLVM-exception");
  assert.equal(licenseReview.license.label, "Apache-2.0 WITH LLVM-exception");
  assert.equal(licenseReview.linkedItemsNote, LINKED_ITEMS_LICENSE_NOTE);
  assert.equal(preflight.entryLicense, "Apache-2.0 WITH LLVM-exception");

  assert.match(licenseReview.plainText, /Selected origin: imported/);
  assert.match(licenseReview.plainText, /Belt version: 2\.4\.0/);
  assert.match(
    licenseReview.plainText,
    /Belt license: Apache-2\.0 WITH LLVM-exception/,
  );
  assert.ok(licenseReview.plainText.includes(LINKED_ITEMS_LICENSE_NOTE));
  assert.match(html, /imported/);
  assert.match(html, /2\.4\.0/);
  assert.match(html, /Apache-2\.0 WITH LLVM-exception/);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<a\b/i);
  assert.deepEqual(entry, snapshot);
  assert.equal(Object.isFrozen(licenseReview), true);
});

test("missing or blank license clearly indicates no license was supplied", () => {
  const omittedBelt = {
    format_version: 1,
    name: "no-license-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "public-check",
        repo: "github.com/example-org/public-skills",
        path: "skills/public-check",
        commit: COMMIT_A,
      },
    ],
  };
  const entry = makeEntry({
    name: "no-license-belt",
    version: "1.0.0",
    belt: omittedBelt,
  });
  delete entry.belt.license;

  const preflight = reviewExportPortability({
    entry,
    repositoryVisibility: {
      "github.com/example-org/public-skills": "public",
    },
  });
  const licenseReview = buildExportLicenseReview(entry, preflight);
  const view = renderExportLicenseReview(licenseReview);
  const html = renderNodes(view.body);

  assert.equal(preflight.entryLicense, null);
  assert.equal(licenseReview.license.status, "not_supplied");
  assert.equal(licenseReview.license.value, null);
  assert.equal(licenseReview.license.label, NO_LICENSE_SUPPLIED_LABEL);
  assert.ok(licenseReview.plainText.includes(NO_LICENSE_SUPPLIED_LABEL));
  assert.ok(html.includes(NO_LICENSE_SUPPLIED_LABEL));

  assert.deepEqual(readDeclaredBeltLicense("   "), {
    status: "not_supplied",
    value: null,
    label: NO_LICENSE_SUPPLIED_LABEL,
  });
});

test("distinguishes omitted license field from a different license on a saved namesake", () => {
  const savedWithLicense = makeEntry({
    id: "1".repeat(64),
    origin: "saved",
    belt: { license: "CC-BY-4.0" },
  });
  const importedOmitted = makeEntry({
    id: "2".repeat(64),
    origin: "imported",
    belt: { version: "1.2.4" },
    version: "1.2.4",
  });
  delete importedOmitted.belt.license;

  const omittedComparison = makeComparison(savedWithLicense, importedOmitted);
  const omittedSnapshot = structuredClone(omittedComparison);
  const omittedReview = reviewExportLicenseWithComparison(
    omittedComparison,
    "imported",
    {
      repositoryVisibility: {
        "github.com/example-org/public-skills": "public",
      },
    },
  );
  assert.ok(omittedReview);
  assert.equal(omittedReview.licenseComparison.relation, "omitted_on_selected");
  assert.match(omittedReview.licenseComparison.message, /omits/i);
  assert.match(omittedReview.licenseComparison.message, /CC-BY-4\.0/);
  assert.doesNotMatch(
    omittedReview.licenseComparison.message,
    /different license/i,
  );
  assert.deepEqual(omittedComparison, omittedSnapshot);

  const importedDifferent = makeEntry({
    id: "3".repeat(64),
    origin: "imported",
    belt: { version: "1.2.4", license: "MIT" },
    version: "1.2.4",
  });
  const diffComparison = makeComparison(savedWithLicense, importedDifferent);
  const diffReview = reviewExportLicenseWithComparison(
    diffComparison,
    "imported",
    {
      repositoryVisibility: {
        "github.com/example-org/public-skills": "public",
      },
    },
  );
  assert.ok(diffReview);
  assert.equal(diffReview.licenseComparison.relation, "different");
  assert.match(diffReview.licenseComparison.message, /different license/i);
  assert.match(diffReview.licenseComparison.message, /MIT/);
  assert.match(diffReview.licenseComparison.message, /CC-BY-4\.0/);

  const savedOmitted = makeEntry({
    id: "4".repeat(64),
    origin: "saved",
  });
  delete savedOmitted.belt.license;
  const bothOmittedReview = reviewExportLicenseWithComparison(
    makeComparison(savedOmitted, importedOmitted),
    "imported",
  );
  assert.ok(bothOmittedReview);
  assert.equal(bothOmittedReview.licenseComparison.relation, "both_omitted");

  const counterpartOmittedReview = reviewExportLicenseWithComparison(
    makeComparison(savedOmitted, importedDifferent),
    "imported",
  );
  assert.ok(counterpartOmittedReview);
  assert.equal(
    counterpartOmittedReview.licenseComparison.relation,
    "omitted_on_counterpart",
  );

  const sameLicenseReview = reviewExportLicenseWithComparison(
    makeComparison(
      savedWithLicense,
      makeEntry({
        id: "5".repeat(64),
        origin: "imported",
        belt: { license: "CC-BY-4.0" },
      }),
    ),
    "imported",
  );
  assert.ok(sameLicenseReview);
  assert.equal(sameLicenseReview.licenseComparison.relation, "matches");
});

test("refresh where only the license changes invalidates prior review and shows updated license", () => {
  const before = makeEntry({ belt: { license: "MIT" } });
  const afterChanged = makeEntry({ belt: { license: "BSD-3-Clause" } });
  const afterRemoved = makeEntry();
  delete afterRemoved.belt.license;

  const firstReview = reviewExportPortability({
    entry: before,
    repositoryVisibility: {
      "github.com/example-org/public-skills": "public",
    },
  });

  assert.notEqual(
    computeExportEntryRevision(before),
    computeExportEntryRevision(afterChanged),
  );
  assert.notEqual(
    computeExportEntryRevision(before),
    computeExportEntryRevision(afterRemoved),
  );

  const staleCheck = verifyExportPreflightRevision(firstReview, afterChanged);
  assert.equal(staleCheck.ok, false);
  assert.equal(staleCheck.reason, "entry_replaced");

  const staleLicenseReview = buildExportLicenseReview(
    afterChanged,
    firstReview,
  );
  assert.equal(staleLicenseReview.status, "stale");
  assert.equal(staleLicenseReview.exported, false);
  assert.equal(staleLicenseReview.warnings.length, 0);
  assert.equal(staleLicenseReview.license.value, "BSD-3-Clause");
  assert.match(staleLicenseReview.plainText, /Belt license: BSD-3-Clause/);
  assert.match(staleLicenseReview.summary, /changed after this review/i);

  const removedLicenseReview = buildExportLicenseReview(
    afterRemoved,
    firstReview,
  );
  assert.equal(removedLicenseReview.status, "stale");
  assert.equal(removedLicenseReview.license.status, "not_supplied");
  assert.equal(removedLicenseReview.license.label, NO_LICENSE_SUPPLIED_LABEL);

  const refreshedPreflight = reviewExportPortability({
    entry: afterChanged,
    repositoryVisibility: {
      "github.com/example-org/public-skills": "public",
    },
  });
  const refreshedLicenseReview = buildExportLicenseReview(
    afterChanged,
    refreshedPreflight,
  );
  assert.equal(refreshedLicenseReview.status, "clear");
  assert.equal(refreshedLicenseReview.license.value, "BSD-3-Clause");
});

test("long license label is preserved verbatim in plain text and rendered view", () => {
  const longLicense = `Custom-License-Ref-${"A".repeat(109)}`;
  assert.equal(longLicense.length, 128);

  const entry = makeEntry({ belt: { license: longLicense } });
  const preflight = reviewExportPortability({
    entry,
    repositoryVisibility: {
      "github.com/example-org/public-skills": "public",
    },
  });
  const licenseReview = buildExportLicenseReview(entry, preflight);
  const html = renderNodes(renderExportLicenseReview(licenseReview).body);

  assert.equal(licenseReview.license.value, longLicense);
  assert.equal(licenseReview.license.label, longLicense);
  assert.ok(licenseReview.plainText.includes(`Belt license: ${longLicense}`));
  assert.ok(html.includes(longLicense));
});

test("mixed belt preserves ordinary warning order alongside license details", () => {
  const entry = makeEntry({
    name: "mixed-belt",
    belt: {
      name: "mixed-belt",
      version: "3.1.0",
      license: "CC-BY-SA-4.0",
      items: [
        {
          kind: "skill",
          name: "private-skill",
          repo: "github.com/example-org/private-skills",
          path: "skills/private-skill",
          commit: COMMIT_A,
        },
        {
          kind: "tool",
          server: "local-helper",
          tools: [
            { name: "read_local", fingerprint: FP_1 },
            { name: "write_local", fingerprint: FP_2 },
          ],
        },
      ],
    },
    version: "3.1.0",
  });

  const preflight = reviewExportPortability({
    entry,
    repositoryVisibility: {
      "github.com/example-org/private-skills": "private",
    },
  });
  assert.deepEqual(
    preflight.warnings.map((w) => w.code),
    ["private_repository_skill", "non_portable_server_origin"],
  );

  const licenseReview = buildExportLicenseReview(entry, preflight);
  assert.equal(licenseReview.status, "warnings");
  assert.equal(licenseReview.exported, false);
  assert.equal(licenseReview.hasWarnings, true);
  assert.deepEqual(
    licenseReview.warnings.map((w) => w.code),
    ["private_repository_skill", "non_portable_server_origin"],
  );
  assert.deepEqual(
    licenseReview.warnings.map((w) => w.message),
    preflight.warnings.map((w) => w.message),
  );

  const firstIdx = licenseReview.plainText.indexOf(
    preflight.warnings[0].message,
  );
  const secondIdx = licenseReview.plainText.indexOf(
    preflight.warnings[1].message,
  );
  assert.ok(firstIdx > 0 && secondIdx > firstIdx);
});

test("preserves plain text for HTML-sensitive characters and escapes rendered output", () => {
  const license = 'MIT & <custom> "terms"';
  const entry = makeEntry({ belt: { license } });
  const preflight = reviewExportPortability({
    entry,
    repositoryVisibility: {
      "github.com/example-org/public-skills": "public",
    },
  });
  const licenseReview = buildExportLicenseReview(entry, preflight);
  const html = renderNodes(renderExportLicenseReview(licenseReview).body);

  assert.equal(licenseReview.license.value, license);
  assert.ok(licenseReview.plainText.includes(`Belt license: ${license}`));
  assert.doesNotMatch(html, /<custom>/);
  assert.ok(html.includes("&lt;custom&gt;"));
  assert.ok(html.includes("&amp;"));
});

test("cancelled review stays cancelled with no warnings and ignores extra fields", () => {
  const entry = makeEntry({
    belt: {
      license: "MIT",
      api_key: "planted-secret-value",
    },
  });
  const active = reviewExportPortability({
    entry,
    repositoryVisibility: {
      "github.com/example-org/public-skills": "public",
    },
  });
  const cancelled = cancelExportPortabilityReview(active);
  const licenseReview = buildExportLicenseReview(entry, cancelled);

  assert.equal(licenseReview.status, "cancelled");
  assert.equal(licenseReview.exported, false);
  assert.equal(licenseReview.warnings.length, 0);
  assert.equal(licenseReview.license.value, "MIT");
  assert.doesNotMatch(JSON.stringify(licenseReview), /planted-secret-value/);
});
