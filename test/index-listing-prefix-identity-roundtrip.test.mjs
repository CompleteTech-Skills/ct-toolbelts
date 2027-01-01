import assert from "node:assert/strict";
import test from "node:test";
import { checkListing } from "../packages/connectors/src/connector-contract.ts";
import {
  checkIndexEntry,
  entryFromListing,
  listingTextPrefix,
} from "../packages/core/src/index-entry.ts";

const NAME_LIMIT = 200;
const SUPPLEMENTARY_CHAR = "🧵";
const SHARED_PREFIX = "a".repeat(NAME_LIMIT - 1);
const OVERFLOW_NAME = `${SHARED_PREFIX}${SUPPLEMENTARY_CHAR} suffix`;
const EXACT_PREFIX_NAME = SHARED_PREFIX;

function makeRawListing(source, overrides) {
  return {
    source,
    scores: [],
    ...overrides,
  };
}

function toIndexInput(listing, sources = [listing.source]) {
  return {
    name: listing.name,
    listingUrl: listing.listingUrl,
    sources,
    ...(listing.provider === undefined ? {} : { provider: listing.provider }),
    ...(listing.repo === undefined ? {} : { repo: listing.repo }),
    ...(listing.path === undefined ? {} : { path: listing.path }),
    ...(listing.tags === undefined ? {} : { tags: listing.tags }),
    ...(listing.categories === undefined
      ? {}
      : { categories: listing.categories }),
  };
}

test("equal displayed name prefixes keep distinct URL identities and metadata through JSON round-trip", () => {
  assert.equal(SHARED_PREFIX.length, NAME_LIMIT - 1);
  assert.equal(SUPPLEMENTARY_CHAR.length, 2);
  assert.ok(OVERFLOW_NAME.length > NAME_LIMIT);

  const overflowPrefix = listingTextPrefix(OVERFLOW_NAME, NAME_LIMIT);
  const shortPrefix = listingTextPrefix(EXACT_PREFIX_NAME, NAME_LIMIT);
  assert.deepEqual(overflowPrefix, {
    text: SHARED_PREFIX,
    surrogateBoundaryAdjusted: true,
  });
  assert.deepEqual(shortPrefix, {
    text: SHARED_PREFIX,
    surrogateBoundaryAdjusted: false,
  });

  const rawAlpha = makeRawListing("alpha-catalog", {
    name: OVERFLOW_NAME,
    listingUrl: "https://alpha.example/skills/prefix-one",
    provider: "Provider Alpha",
    tags: ["alpha", "shared-prefix"],
    categories: ["documents-and-files"],
  });
  const rawBeta = makeRawListing("beta-catalog", {
    name: EXACT_PREFIX_NAME,
    listingUrl: "https://beta.example/skills/prefix-two",
    provider: "Provider Beta",
    tags: ["beta", "shared-prefix"],
    categories: ["security"],
  });

  // Pass the unclipped names directly through entryFromListing and checkIndexEntry
  // so entryFromListing itself performs the surrogate-safe display-limit trim.
  const directAlpha = checkIndexEntry(
    entryFromListing(toIndexInput(rawAlpha), {
      mayBeSaved: true,
      private: false,
    }),
  );
  const directBeta = checkIndexEntry(
    entryFromListing(toIndexInput(rawBeta), {
      mayBeSaved: false,
      private: true,
    }),
  );

  // Also confirm connector validation yields the same displayed names and entries.
  const checkedAlpha = checkListing(rawAlpha);
  const checkedBeta = checkListing(rawBeta);
  assert.ok(checkedAlpha);
  assert.ok(checkedBeta);
  assert.equal(checkedAlpha.name, SHARED_PREFIX);
  assert.equal(checkedBeta.name, SHARED_PREFIX);
  assert.ok(!checkedAlpha.name.includes("\uFFFD"));
  assert.ok(!checkedBeta.name.includes("\uFFFD"));

  const connectorAlpha = checkIndexEntry(
    entryFromListing(toIndexInput(checkedAlpha), {
      mayBeSaved: true,
      private: false,
    }),
  );
  const connectorBeta = checkIndexEntry(
    entryFromListing(toIndexInput(checkedBeta), {
      mayBeSaved: false,
      private: true,
    }),
  );
  assert.deepEqual(connectorAlpha, directAlpha);
  assert.deepEqual(connectorBeta, directBeta);

  const roundAlpha = checkIndexEntry(JSON.parse(JSON.stringify(directAlpha)));
  const roundBeta = checkIndexEntry(JSON.parse(JSON.stringify(directBeta)));

  assert.equal(roundAlpha.name, SHARED_PREFIX);
  assert.equal(roundBeta.name, SHARED_PREFIX);
  assert.equal(roundAlpha.name, roundBeta.name);
  assert.equal(
    roundAlpha.id,
    `skill:${JSON.stringify(["url", rawAlpha.listingUrl])}`,
  );
  assert.equal(
    roundBeta.id,
    `skill:${JSON.stringify(["url", rawBeta.listingUrl])}`,
  );
  assert.notEqual(roundAlpha.id, roundBeta.id);

  assert.deepEqual(roundAlpha.provider, {
    value: "Provider Alpha",
    origin: "stated",
  });
  assert.deepEqual(roundBeta.provider, {
    value: "Provider Beta",
    origin: "stated",
  });
  assert.deepEqual(roundAlpha.category, {
    value: "documents-and-files",
    origin: "stated",
  });
  assert.deepEqual(roundBeta.category, {
    value: "security",
    origin: "stated",
  });
  assert.equal(roundAlpha.category.origin, "stated");
  assert.equal(roundBeta.category.origin, "stated");
  assert.deepEqual(roundAlpha.sourceCategories, ["documents-and-files"]);
  assert.deepEqual(roundBeta.sourceCategories, ["security"]);
  assert.deepEqual(roundAlpha.sourceTags, ["alpha", "shared-prefix"]);
  assert.deepEqual(roundBeta.sourceTags, ["beta", "shared-prefix"]);
  assert.deepEqual(roundAlpha.sources, {
    value: ["alpha-catalog"],
    origin: "stated",
  });
  assert.deepEqual(roundBeta.sources, {
    value: ["beta-catalog"],
    origin: "stated",
  });
  assert.equal(roundAlpha.private, false);
  assert.equal(roundAlpha.mayBeSaved, true);
  assert.equal(roundBeta.private, true);
  assert.equal(roundBeta.mayBeSaved, false);
  assert.equal(Object.hasOwn(roundAlpha, "tasks"), false);
  assert.equal(Object.hasOwn(roundBeta, "tasks"), false);
  assert.equal(Object.hasOwn(roundAlpha, "useCases"), false);
  assert.equal(Object.hasOwn(roundBeta, "useCases"), false);
});

test("repository and distinct folder evidence supersede URL-based identities without merging equal names", () => {
  const sharedRepo = "github.com/example/shared-skills";
  const baseAlpha = {
    source: "alpha-catalog",
    name: OVERFLOW_NAME,
    listingUrl: "https://alpha.example/skills/prefix-one",
    provider: "Provider Alpha",
    tags: ["alpha", "folder-a"],
    categories: ["documents-and-files"],
    scores: [],
  };
  const baseBeta = {
    source: "beta-catalog",
    name: EXACT_PREFIX_NAME,
    listingUrl: "https://beta.example/skills/prefix-two",
    provider: "Provider Beta",
    tags: ["beta", "folder-b"],
    categories: ["other"],
    scores: [],
  };

  // Before folder evidence exists (or with repo alone), entries stay URL-keyed.
  const urlAlpha = checkIndexEntry(
    entryFromListing(toIndexInput(baseAlpha), {
      mayBeSaved: true,
      private: false,
    }),
  );
  const partialRepoBeta = checkListing({ ...baseBeta, repo: sharedRepo });
  assert.ok(partialRepoBeta);
  const urlBeta = checkIndexEntry(
    entryFromListing(toIndexInput(partialRepoBeta), {
      mayBeSaved: false,
      private: true,
    }),
  );
  assert.equal(
    urlBeta.id,
    `skill:${JSON.stringify(["url", baseBeta.listingUrl])}`,
  );

  // When both repo and distinct folder path become available, identities switch to repo-keyed entries.
  const repoListingAlpha = checkListing({
    ...baseAlpha,
    repo: sharedRepo,
    path: "skills/alpha",
  });
  const repoListingBeta = checkListing({
    ...baseBeta,
    repo: sharedRepo,
    path: "skills/beta",
  });
  assert.ok(repoListingAlpha);
  assert.ok(repoListingBeta);

  const repoAlpha = checkIndexEntry(
    JSON.parse(
      JSON.stringify(
        entryFromListing(toIndexInput(repoListingAlpha), {
          mayBeSaved: true,
          private: false,
        }),
      ),
    ),
  );
  const repoBeta = checkIndexEntry(
    JSON.parse(
      JSON.stringify(
        entryFromListing(toIndexInput(repoListingBeta), {
          mayBeSaved: false,
          private: true,
        }),
      ),
    ),
  );

  assert.equal(repoAlpha.name, SHARED_PREFIX);
  assert.equal(repoBeta.name, SHARED_PREFIX);
  assert.equal(
    repoAlpha.id,
    `skill:${JSON.stringify(["repo", sharedRepo, "skills/alpha"])}`,
  );
  assert.equal(
    repoBeta.id,
    `skill:${JSON.stringify(["repo", sharedRepo, "skills/beta"])}`,
  );
  assert.notEqual(repoAlpha.id, repoBeta.id);
  assert.notEqual(repoAlpha.id, urlAlpha.id);
  assert.notEqual(repoBeta.id, urlBeta.id);

  assert.deepEqual(repoAlpha.provider, {
    value: "Provider Alpha",
    origin: "stated",
  });
  assert.deepEqual(repoBeta.provider, {
    value: "Provider Beta",
    origin: "stated",
  });
  assert.deepEqual(repoAlpha.category, {
    value: "documents-and-files",
    origin: "stated",
  });
  assert.equal(repoBeta.category, undefined);
  assert.deepEqual(repoAlpha.sourceCategories, ["documents-and-files"]);
  assert.deepEqual(repoBeta.sourceCategories, ["other"]);
  assert.deepEqual(repoAlpha.sourceTags, ["alpha", "folder-a"]);
  assert.deepEqual(repoBeta.sourceTags, ["beta", "folder-b"]);
  assert.equal(repoAlpha.private, false);
  assert.equal(repoAlpha.mayBeSaved, true);
  assert.equal(repoBeta.private, true);
  assert.equal(repoBeta.mayBeSaved, false);
});
