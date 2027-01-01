import assert from "node:assert/strict";
import test from "node:test";
import {
  CATEGORIES,
  entryFromListing,
} from "../packages/core/src/index-entry.ts";
import { auditListingRepresentation } from "../packages/core/src/index-entry-representation-loss.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";

const DESCRIPTION_LIMIT = 2000;
const NAME_LIMIT = 200;
const VERSION_LIMIT = 120;
const PROVIDER_LIMIT = 120;
const LIST_LIMIT = 20;
const LIST_ITEM_LIMIT = 120;
const TASK_PHRASE = "Convert a PDF to text.";
const USE_CASE_PHRASE = "Use this skill when converting a PDF to text.";
const RETAINED_CONTROL_TAG = "convert a PDF to text";
const EMOJI = "🧵";

const EXPECTED_CATEGORIES = [
  "software-development",
  "testing-and-quality",
  "security",
  "infrastructure",
  "data-and-analysis",
  "documents-and-files",
  "design-and-media",
  "writing-and-content",
  "research-and-search",
  "communication",
  "business-and-finance",
  "other",
];

function freezeDeep(value) {
  if (value === null || typeof value !== "object") return value;
  for (const key of Object.keys(value)) {
    freezeDeep(value[key]);
  }
  return Object.freeze(value);
}

function makeListing(overrides = {}) {
  return {
    name: "Neutral Helper",
    listingUrl: "https://catalog.test/neutral-helper",
    repo: "example-org/neutral-helpers",
    path: "skills/neutral-helper",
    sources: ["synthetic-source"],
    ...overrides,
  };
}

function byField(audit) {
  return Object.fromEntries(audit.fields.map((item) => [item.field, item]));
}

function neutralPadding(length) {
  const unit = "alpha ";
  const full = unit.repeat(Math.ceil(length / unit.length));
  return full.slice(0, length);
}

function assertAuditMatchesEntry(audit, listing, entry) {
  assert.equal(audit.converted, true);
  assert.equal(audit.entryId, entry.id);
  assert.equal(audit.conversionError, undefined);
  assert.deepEqual(audit.rejectedLists, []);

  const fields = byField(audit);
  const textChecks = [
    ["name", listing.name, entry.name, NAME_LIMIT],
    ["description", listing.description, entry.description, DESCRIPTION_LIMIT],
    ["version", listing.version, entry.version, VERSION_LIMIT],
    ["provider", listing.provider, entry.provider?.value, PROVIDER_LIMIT],
  ];

  for (const [name, supplied, retained, limit] of textChecks) {
    const record = fields[name];
    assert.equal(record.kind, "text", `${name} kind`);
    assert.equal(record.unit, "code-units", `${name} unit`);
    assert.equal(record.limit, limit, `${name} limit`);

    if (supplied === undefined) {
      assert.equal(record.status, "absent", `${name} status`);
      assert.equal(record.originalCount, null, `${name} originalCount`);
      assert.equal(record.retainedCount, null, `${name} retainedCount`);
      assert.equal(record.droppedCount, 0, `${name} droppedCount`);
      assert.equal(retained, undefined, `${name} retained value`);
    } else if (retained === undefined) {
      assert.equal(record.status, "omitted", `${name} status`);
      assert.equal(
        record.originalCount,
        supplied.length,
        `${name} originalCount`,
      );
      assert.equal(record.retainedCount, 0, `${name} retainedCount`);
      assert.equal(
        record.droppedCount,
        supplied.length,
        `${name} droppedCount`,
      );
    } else if (retained === supplied) {
      assert.equal(record.status, "preserved", `${name} status`);
      assert.equal(
        record.originalCount,
        supplied.length,
        `${name} originalCount`,
      );
      assert.equal(
        record.retainedCount,
        retained.length,
        `${name} retainedCount`,
      );
      assert.equal(record.droppedCount, 0, `${name} droppedCount`);
    } else {
      assert.equal(record.status, "shortened", `${name} status`);
      assert.equal(
        record.originalCount,
        supplied.length,
        `${name} originalCount`,
      );
      assert.equal(
        record.retainedCount,
        retained.length,
        `${name} retainedCount`,
      );
      assert.equal(
        record.droppedCount,
        supplied.length - retained.length,
        `${name} droppedCount`,
      );
      assert.equal(
        retained,
        supplied.slice(0, retained.length),
        `${name} prefix`,
      );
    }
  }

  const listChecks = [
    ["sources", listing.sources, entry.sources.value],
    ["tags", listing.tags, entry.sourceTags],
    ["categories", listing.categories, entry.sourceCategories],
  ];

  for (const [name, supplied, retained] of listChecks) {
    const record = fields[name];
    assert.equal(record.kind, "list", `${name} kind`);
    assert.equal(record.unit, "items", `${name} unit`);
    assert.equal(record.limit, LIST_LIMIT, `${name} limit`);
    assert.equal(
      record.maxItemLength,
      LIST_ITEM_LIMIT,
      `${name} maxItemLength`,
    );

    if (supplied === undefined) {
      assert.equal(record.status, "absent", `${name} status`);
      assert.equal(record.originalCount, null, `${name} originalCount`);
      assert.equal(record.retainedCount, null, `${name} retainedCount`);
      assert.equal(record.droppedCount, 0, `${name} droppedCount`);
      assert.equal(retained, undefined, `${name} retained value`);
    } else {
      assert.equal(record.status, "preserved", `${name} status`);
      assert.equal(
        record.originalCount,
        supplied.length,
        `${name} originalCount`,
      );
      assert.equal(
        record.retainedCount,
        retained.length,
        `${name} retainedCount`,
      );
      assert.equal(record.droppedCount, 0, `${name} droppedCount`);
      assert.deepEqual(retained, supplied, `${name} retained items`);
    }
  }
}

test("category taxonomy remains unchanged with 12 fixed categories including other", () => {
  assert.deepEqual([...CATEGORIES], EXPECTED_CATEGORIES);
});

test("paired descriptions differing only by task phrase position show exact inference cutoff at description limit", () => {
  const signal = `${TASK_PHRASE} ${USE_CASE_PHRASE}`;
  const beforeDescription = `${signal} ${neutralPadding(DESCRIPTION_LIMIT - signal.length - 1)}`;
  const afterDescription = `${neutralPadding(DESCRIPTION_LIMIT)}. ${signal}`;

  assert.equal(beforeDescription.length, DESCRIPTION_LIMIT);
  assert.ok(afterDescription.length > DESCRIPTION_LIMIT);

  const beforeListing = freezeDeep(
    makeListing({
      description: beforeDescription,
      version: "1.0.0",
      provider: "Example Publisher",
    }),
  );
  const afterListing = freezeDeep(
    makeListing({
      description: afterDescription,
      version: "1.0.0",
      provider: "Example Publisher",
    }),
  );

  const beforeAudit = auditListingRepresentation(beforeListing);
  const afterAudit = auditListingRepresentation(afterListing);
  const beforeEntry = entryFromListing(beforeListing, { mayBeSaved: true });
  const afterEntry = entryFromListing(afterListing, { mayBeSaved: true });

  assertAuditMatchesEntry(beforeAudit, beforeListing, beforeEntry);
  assertAuditMatchesEntry(afterAudit, afterListing, afterEntry);

  assert.equal(byField(beforeAudit).description.status, "preserved");
  assert.deepEqual(beforeAudit.shortenedFields, []);
  assert.equal(byField(afterAudit).description.status, "shortened");
  assert.deepEqual(afterAudit.shortenedFields, ["description"]);
  assert.equal(
    byField(afterAudit).description.retainedCount,
    DESCRIPTION_LIMIT,
  );
  assert.equal(
    byField(afterAudit).description.droppedCount,
    afterDescription.length - DESCRIPTION_LIMIT,
  );
  assert.equal(
    byField(afterAudit).description.surrogateBoundaryAdjusted,
    false,
  );

  const beforeInferred = inferFields(beforeEntry);
  const afterInferred = inferFields(afterEntry);

  // Retained signal before the 2000-code-unit boundary reaches all three inferences.
  assert.deepEqual(beforeInferred.category, {
    value: "documents-and-files",
    origin: "worked-out",
  });
  assert.deepEqual(beforeInferred.tasks, {
    value: [{ verb: "convert", object: "a PDF to text" }],
    origin: "worked-out",
  });
  assert.deepEqual(beforeInferred.useCases, {
    value: ["converting a PDF to text"],
    origin: "worked-out",
  });

  // Dropped tail past the 2000-code-unit boundary cannot reach inference.
  assert.deepEqual(afterInferred.category, {
    value: "other",
    origin: "worked-out",
  });
  assert.equal(afterInferred.tasks, undefined);
  assert.equal(afterInferred.useCases, undefined);

  // Stated metadata remains stated on both accepted entries.
  assert.deepEqual(beforeInferred.provider, {
    value: "Example Publisher",
    origin: "stated",
  });
  assert.deepEqual(afterInferred.provider, {
    value: "Example Publisher",
    origin: "stated",
  });
});

test("surrogate-pair boundary adjustment trims one extra code unit and still drops tail evidence", () => {
  const description = `${"a".repeat(DESCRIPTION_LIMIT - 1)}${EMOJI} ${TASK_PHRASE}`;
  const listing = freezeDeep(makeListing({ description }));

  const audit = auditListingRepresentation(listing);
  const entry = entryFromListing(listing, { mayBeSaved: true });

  assertAuditMatchesEntry(audit, listing, entry);
  const descAudit = byField(audit).description;
  assert.equal(descAudit.status, "shortened");
  assert.equal(descAudit.retainedCount, DESCRIPTION_LIMIT - 1);
  assert.equal(
    descAudit.droppedCount,
    description.length - (DESCRIPTION_LIMIT - 1),
  );
  assert.equal(descAudit.surrogateBoundaryAdjusted, true);

  const inferred = inferFields(entry);
  assert.deepEqual(inferred.category, {
    value: "other",
    origin: "worked-out",
  });
  assert.equal(inferred.tasks, undefined);
  assert.equal(inferred.useCases, undefined);
});

test("retained tag positive control reaches category inference even when description tail is dropped", () => {
  const tailOnlyDescription = `${neutralPadding(DESCRIPTION_LIMIT)}. ${TASK_PHRASE} ${USE_CASE_PHRASE}`;
  const listingWithTag = freezeDeep(
    makeListing({
      description: tailOnlyDescription,
      tags: [RETAINED_CONTROL_TAG],
    }),
  );
  const listingWithoutTag = freezeDeep(
    makeListing({
      description: tailOnlyDescription,
    }),
  );

  const auditWithTag = auditListingRepresentation(listingWithTag);
  const entryWithTag = entryFromListing(listingWithTag, { mayBeSaved: true });
  const auditWithoutTag = auditListingRepresentation(listingWithoutTag);
  const entryWithoutTag = entryFromListing(listingWithoutTag, {
    mayBeSaved: true,
  });

  assertAuditMatchesEntry(auditWithTag, listingWithTag, entryWithTag);
  assertAuditMatchesEntry(auditWithoutTag, listingWithoutTag, entryWithoutTag);

  assert.equal(byField(auditWithTag).description.status, "shortened");
  assert.equal(byField(auditWithTag).tags.status, "preserved");
  assert.deepEqual(entryWithTag.sourceTags, [RETAINED_CONTROL_TAG]);
  assert.equal(byField(auditWithoutTag).tags.status, "absent");

  const inferredWithTag = inferFields(entryWithTag);
  const inferredWithoutTag = inferFields(entryWithoutTag);

  // Positive control: retained tag drives worked-out category inference.
  assert.deepEqual(inferredWithTag.category, {
    value: "documents-and-files",
    origin: "worked-out",
  });
  assert.deepEqual(inferredWithoutTag.category, {
    value: "other",
    origin: "worked-out",
  });

  // Current inferFields only reads description/name for tasks and description for useCases.
  assert.equal(inferredWithTag.tasks, undefined);
  assert.equal(inferredWithTag.useCases, undefined);
  assert.equal(inferredWithoutTag.tasks, undefined);
  assert.equal(inferredWithoutTag.useCases, undefined);
});

test("identical stored evidence produces identical inferences across different dropped tails", () => {
  const sharedPrefix = neutralPadding(DESCRIPTION_LIMIT);
  const firstListing = freezeDeep(
    makeListing({
      description: `${sharedPrefix}. ${TASK_PHRASE} ${USE_CASE_PHRASE}`,
    }),
  );
  const secondListing = freezeDeep(
    makeListing({
      description: `${sharedPrefix}. Scan dependencies for vulnerabilities. Use this skill when auditing security.`,
    }),
  );

  const firstAudit = auditListingRepresentation(firstListing);
  const secondAudit = auditListingRepresentation(secondListing);
  const firstEntry = entryFromListing(firstListing, { mayBeSaved: true });
  const secondEntry = entryFromListing(secondListing, { mayBeSaved: true });

  assertAuditMatchesEntry(firstAudit, firstListing, firstEntry);
  assertAuditMatchesEntry(secondAudit, secondListing, secondEntry);

  assert.equal(firstEntry.description, secondEntry.description);
  assert.deepEqual(firstEntry, secondEntry);

  const firstInferred = inferFields(firstEntry);
  const secondInferred = inferFields(secondEntry);
  assert.deepEqual(firstInferred, secondInferred);
  assert.deepEqual(firstInferred.category, {
    value: "other",
    origin: "worked-out",
  });
  assert.equal(firstInferred.tasks, undefined);
  assert.equal(firstInferred.useCases, undefined);
});

test("omitted whitespace-only metadata matches absent evidence and cannot reappear as stated data", () => {
  const omittedListing = freezeDeep(
    makeListing({
      description: "   \t\n  ",
      version: "   ",
      provider: "\n\t",
      categories: ["other"],
    }),
  );
  const absentListing = freezeDeep(
    makeListing({
      categories: ["other"],
    }),
  );

  const omittedAudit = auditListingRepresentation(omittedListing);
  const absentAudit = auditListingRepresentation(absentListing);
  const omittedEntry = entryFromListing(omittedListing, { mayBeSaved: true });
  const absentEntry = entryFromListing(absentListing, { mayBeSaved: true });

  assertAuditMatchesEntry(omittedAudit, omittedListing, omittedEntry);
  assertAuditMatchesEntry(absentAudit, absentListing, absentEntry);

  assert.deepEqual(omittedAudit.omittedFields, [
    "description",
    "version",
    "provider",
  ]);
  assert.deepEqual(absentAudit.omittedFields, []);

  assert.deepEqual(omittedEntry, absentEntry);
  assert.equal(omittedEntry.description, undefined);
  assert.equal(omittedEntry.version, undefined);
  assert.equal(omittedEntry.provider, undefined);
  assert.equal(omittedEntry.category, undefined);
  assert.deepEqual(omittedEntry.sourceCategories, ["other"]);

  const omittedInferred = inferFields(omittedEntry);
  const absentInferred = inferFields(absentEntry);
  assert.deepEqual(omittedInferred, absentInferred);
  assert.equal(omittedInferred.description, undefined);
  assert.equal(omittedInferred.version, undefined);
  assert.equal(omittedInferred.provider, undefined);
  assert.deepEqual(omittedInferred.category, {
    value: "other",
    origin: "worked-out",
  });
});

test("shortened name drops tail evidence before name-based task and category inference", () => {
  const retainedName = `Neutral ${neutralPadding(NAME_LIMIT - 8)}`;
  const longNameListing = freezeDeep(
    makeListing({
      name: `${retainedName} convert PDF document`,
    }),
  );
  const shortNameListing = freezeDeep(
    makeListing({
      name: "Convert PDF document",
    }),
  );

  const longAudit = auditListingRepresentation(longNameListing);
  const longEntry = entryFromListing(longNameListing, { mayBeSaved: true });
  const shortAudit = auditListingRepresentation(shortNameListing);
  const shortEntry = entryFromListing(shortNameListing, { mayBeSaved: true });

  assertAuditMatchesEntry(longAudit, longNameListing, longEntry);
  assertAuditMatchesEntry(shortAudit, shortNameListing, shortEntry);

  assert.equal(byField(longAudit).name.status, "shortened");
  assert.equal(byField(longAudit).name.retainedCount, NAME_LIMIT);
  assert.equal(byField(shortAudit).name.status, "preserved");

  const longInferred = inferFields(longEntry);
  const shortInferred = inferFields(shortEntry);

  assert.deepEqual(shortInferred.category, {
    value: "documents-and-files",
    origin: "worked-out",
  });
  assert.deepEqual(shortInferred.tasks, {
    value: [{ verb: "convert", object: "PDF document" }],
    origin: "worked-out",
  });

  assert.deepEqual(longInferred.category, {
    value: "other",
    origin: "worked-out",
  });
  assert.equal(longInferred.tasks, undefined);
});

test("rejected listings stay distinguishable from absent fields and produce no entry for inference", () => {
  const rejectedCases = [
    {
      label:
        "empty sources with supplied description and absent optional fields",
      listing: makeListing({
        sources: [],
        description: TASK_PHRASE,
      }),
      expectedRejectedFields: ["name", "description", "sources"],
      expectedAbsentFields: ["version", "provider", "tags", "categories"],
      expectedListReason: { field: "sources", reason: "empty-list" },
    },
    {
      label: "too many tags with supplied provider and absent version",
      listing: makeListing({
        provider: "Example Publisher",
        tags: Array.from({ length: LIST_LIMIT + 1 }, (_, i) => `tag-${i}`),
      }),
      expectedRejectedFields: ["name", "provider", "sources", "tags"],
      expectedAbsentFields: ["description", "version", "categories"],
      expectedListReason: { field: "tags", reason: "too-many-items" },
    },
    {
      label: "overlong tag item with supplied categories",
      listing: makeListing({
        tags: ["x".repeat(LIST_ITEM_LIMIT + 1)],
        categories: ["documents-and-files"],
      }),
      expectedRejectedFields: ["name", "sources", "tags", "categories"],
      expectedAbsentFields: ["description", "version", "provider"],
      expectedListReason: { field: "tags", reason: "item-too-long" },
    },
  ];

  for (const testCase of rejectedCases) {
    const listing = freezeDeep(testCase.listing);
    assert.throws(
      () => entryFromListing(listing, { mayBeSaved: true }),
      TypeError,
      testCase.label,
    );

    const audit = auditListingRepresentation(listing);
    assert.equal(audit.converted, false, testCase.label);
    assert.equal(typeof audit.conversionError, "string", testCase.label);
    assert.ok(audit.conversionError.length > 0, testCase.label);
    assert.deepEqual(audit.shortenedFields, [], testCase.label);
    assert.deepEqual(audit.omittedFields, [], testCase.label);

    const fields = byField(audit);
    for (const fieldName of testCase.expectedRejectedFields) {
      const record = fields[fieldName];
      assert.equal(
        record.status,
        "rejected",
        `${testCase.label}: ${fieldName}`,
      );
      assert.notEqual(
        record.originalCount,
        null,
        `${testCase.label}: ${fieldName} originalCount`,
      );
      assert.equal(
        record.retainedCount,
        0,
        `${testCase.label}: ${fieldName} retainedCount`,
      );
      assert.equal(
        record.droppedCount,
        record.originalCount,
        `${testCase.label}: ${fieldName} droppedCount`,
      );
    }

    for (const fieldName of testCase.expectedAbsentFields) {
      const record = fields[fieldName];
      assert.equal(record.status, "absent", `${testCase.label}: ${fieldName}`);
      assert.equal(
        record.originalCount,
        null,
        `${testCase.label}: ${fieldName} originalCount`,
      );
      assert.equal(
        record.retainedCount,
        null,
        `${testCase.label}: ${fieldName} retainedCount`,
      );
      assert.equal(
        record.droppedCount,
        0,
        `${testCase.label}: ${fieldName} droppedCount`,
      );
    }

    const rejectedList = audit.rejectedLists.find(
      (item) => item.field === testCase.expectedListReason.field,
    );
    assert.ok(rejectedList, `${testCase.label}: rejected list record`);
    assert.ok(
      rejectedList.reasons.includes(testCase.expectedListReason.reason),
      `${testCase.label}: reason ${testCase.expectedListReason.reason}`,
    );
    assert.equal(rejectedList.retainedCount, 0, testCase.label);
  }
});
