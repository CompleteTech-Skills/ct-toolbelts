import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { disambiguateMergedListingNames } from "../packages/core/src/merge-name-disambiguation.ts";
import { explainMergedSkillOrigins } from "../packages/core/src/merge-origin-partition-explanation.ts";

const repo = "github.com/example/checks";
const name = "link-check";

function listing(source, slug, fields) {
  return {
    source,
    listingUrl: `https://${source}.example/${slug}`,
    name,
    contentHash: "shared-contents",
    ...fields,
  };
}

function urls(listings) {
  return listings.map((listing) => listing.listingUrl).sort();
}

function checkStage(listings, expected) {
  const merged = mergeListings(listings);
  const labelled = disambiguateMergedListingNames(structuredClone(merged));
  const explanations = explainMergedSkillOrigins(listings);

  assert.deepEqual(
    labelled.map(({ label, disambiguation, ...group }) => group),
    merged,
    "adding labels must preserve every merged field",
  );
  assert.equal(merged.length, expected.length);
  assert.equal(explanations.length, expected.length);
  assert.equal(new Set(labelled.map((row) => row.label)).size, expected.length);
  assert.deepEqual(urls(merged.flatMap((row) => row.listings)), urls(listings));

  const byUrl = new Map();
  for (const row of labelled) {
    for (const url of urls(row.listings)) byUrl.set(url, row);
  }

  for (const group of expected) {
    const { members, path, label, disambiguation = "origin" } = group;
    const row = byUrl.get(members[0].listingUrl);
    const foundOn = members.map((member) => member.source).sort();
    const origin = path === null ? null : { repo, path };
    assert.deepEqual(urls(row.listings), urls(members));
    assert.deepEqual(row.foundOn, foundOn);
    assert.deepEqual(row.origin, origin);
    assert.equal(row.name, group.name ?? name);
    assert.equal(row.disambiguation, disambiguation);
    assert.equal(row.label, label ?? `${name} — uncertain origin (${row.id})`);

    // IDs connect the two views within a stage. A renamed listing can change its ID.
    const explanation = explanations.find((item) => item.id === row.id);
    assert.deepEqual(explanation, {
      id: row.id,
      name: row.name,
      foundOn,
      origin: origin
        ? { status: "resolved", ...origin, foundOn }
        : { status: "unresolved", reason: "no-original-repository", foundOn },
      evidence: {
        chosenOriginSites: origin ? foundOn : [],
        contentMatchSites: origin ? [] : foundOn,
        explicitOrigins: origin ? [{ ...origin, sites: foundOn }] : [],
        refAndPathMatches: [],
      },
    });
  }
  return byUrl;
}

test("a shared hash stays ambiguous until the folder is known, then a rename shortens the other skill's label", () => {
  const path = "packs/web/skills/links";
  const nested = {
    members: [
      listing("beacon", "web", { repo: repo.toUpperCase(), path }),
      listing("compass", "web", { repo, path }),
      listing("delta", "web", { repo, path }),
    ],
    path,
    label: "link-check — web/skills/links",
  };
  const standard = {
    members: [listing("beacon", "standard", { repo, path: "skills/links" })],
    path: "skills/links",
    label: "link-check — skills/links",
  };
  const root = {
    members: [
      listing("beacon", "root", { repo, path: ".", contentHash: "root" }),
    ],
    path: ".",
    label: "link-check — (repository root)",
  };
  const known = [...nested.members, ...standard.members, ...root.members];
  const hidden = listing("atlas", "mirror");
  const before = checkStage(
    [...known, hidden],
    [
      nested,
      standard,
      root,
      { members: [hidden], path: null, disambiguation: "uncertain" },
    ],
  );

  const revealed = {
    ...hidden,
    repo: "github.com/Example/Checks",
    path: standard.path,
  };
  const resolved = checkStage(
    [...known, revealed],
    [nested, { ...standard, members: [...standard.members, revealed] }, root],
  );

  // Atlas sorts first, so changing this one listing changes the group's display name.
  const renamed = { ...revealed, name: "quick-check" };
  const after = checkStage(
    [...known, renamed],
    [
      { ...nested, label: "link-check — links" },
      {
        ...standard,
        members: [...standard.members, renamed],
        name: "quick-check",
        label: "quick-check",
        disambiguation: "none",
      },
      root,
    ],
  );

  const webUrl = nested.members[0].listingUrl;
  assert.deepEqual(resolved.get(webUrl), before.get(webUrl));
  assert.deepEqual(after.get(webUrl), {
    ...resolved.get(webUrl),
    label: "link-check — links",
  });
});
