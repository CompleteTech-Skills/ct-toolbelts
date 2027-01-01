import assert from "node:assert/strict";
import test from "node:test";
import {
  compareListingAddressHistory,
  reusedListingAddressKey,
} from "../packages/core/src/merge-address-history.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { describeMergeSiteAgreement } from "../packages/core/src/merge-site-agreement.ts";

const REPO = "github.com/example/skills";
const SKILL_NAME = "deploy";
const FOLDER_A = { repo: REPO, path: "skills/alpha" };
const FOLDER_B = { repo: REPO, path: "skills/beta" };

const MOVER_SITE = "mover";
const MOVER_URL = "https://mover.example/skills/deploy";
const WITNESS_A1 = "witness-a1";
const WITNESS_A2 = "witness-a2";
const WITNESS_B1 = "witness-b1";
const WITNESS_B2 = "witness-b2";

const listing = (source, listingUrl, folder, name = SKILL_NAME) => ({
  source,
  listingUrl,
  name,
  repo: folder.repo,
  path: folder.path,
});

const baseWitnesses = () => [
  listing(WITNESS_A1, "https://witness-a1.example/skills/deploy", FOLDER_A),
  listing(WITNESS_A2, "https://witness-a2.example/skills/deploy", FOLDER_A),
  listing(WITNESS_B1, "https://witness-b1.example/skills/deploy", FOLDER_B),
  listing(WITNESS_B2, "https://witness-b2.example/skills/deploy", FOLDER_B),
];

const snapshots = () => ({
  initialAtA: [listing(MOVER_SITE, MOVER_URL, FOLDER_A), ...baseWitnesses()],
  movedToB: [listing(MOVER_SITE, MOVER_URL, FOLDER_B), ...baseWitnesses()],
  absent: [...baseWitnesses()],
  returnedToB: [listing(MOVER_SITE, MOVER_URL, FOLDER_B), ...baseWitnesses()],
  returnedToA: [listing(MOVER_SITE, MOVER_URL, FOLDER_A), ...baseWitnesses()],
});

function findByFolder(merged, folder) {
  const match = merged.find(
    (result) =>
      result.origin?.repo === folder.repo &&
      result.origin?.path === folder.path,
  );
  assert.ok(match, `expected merged result for ${folder.repo}/${folder.path}`);
  return match;
}

function findPair(report, firstSite, secondSite) {
  const match = report.find(
    (entry) => entry.firstSite === firstSite && entry.secondSite === secondSite,
  );
  assert.ok(match, `expected agreement pair (${firstSite}, ${secondSite})`);
  return match;
}

function identitySourceMap(merged) {
  return new Map(
    merged.map((result) => [
      result.id,
      {
        name: result.name,
        origin: result.origin,
        sources: new Set(result.foundOn),
      },
    ]),
  );
}

function assertWitnessPairsPreserved(report, mergedA, mergedB, posA, posB) {
  const a1a2 = findPair(report, WITNESS_A1, WITNESS_A2);
  assert.equal(a1a2.sharedResultCount, 1);
  assert.deepEqual(a1a2.sharedExactOrigins, [FOLDER_A]);
  assert.equal(a1a2.sharedUnknownOriginResultCount, 0);
  assert.deepEqual(a1a2.sameNameSeparateResults, []);

  const b1b2 = findPair(report, WITNESS_B1, WITNESS_B2);
  assert.equal(b1b2.sharedResultCount, 1);
  assert.deepEqual(b1b2.sharedExactOrigins, [FOLDER_B]);
  assert.equal(b1b2.sharedUnknownOriginResultCount, 0);
  assert.deepEqual(b1b2.sameNameSeparateResults, []);

  for (const witnessA of [WITNESS_A1, WITNESS_A2]) {
    for (const witnessB of [WITNESS_B1, WITNESS_B2]) {
      const pair = findPair(report, witnessA, witnessB);
      assert.equal(pair.sharedResultCount, 0);
      assert.deepEqual(pair.sharedExactOrigins, []);
      assert.equal(pair.sharedUnknownOriginResultCount, 0);
      assert.deepEqual(pair.sameNameSeparateResults, [
        {
          name: SKILL_NAME,
          first: {
            resultPosition: posA,
            id: mergedA.id,
            listingUrl: `https://${witnessA}.example/skills/deploy`,
            origin: FOLDER_A,
          },
          second: {
            resultPosition: posB,
            id: mergedB.id,
            listingUrl: `https://${witnessB}.example/skills/deploy`,
            origin: FOLDER_B,
          },
        },
      ]);
    }
  }
}

function assertMoverSupports(
  report,
  {
    supportedFolder,
    supportedWitnesses,
    otherWitnesses,
    mergedA,
    mergedB,
    posA,
    posB,
  },
) {
  const isSupportingA = supportedFolder.path === FOLDER_A.path;
  const supportedMerged = isSupportingA ? mergedA : mergedB;
  const supportedPos = isSupportingA ? posA : posB;
  const otherFolder = isSupportingA ? FOLDER_B : FOLDER_A;
  const otherMerged = isSupportingA ? mergedB : mergedA;
  const otherPos = isSupportingA ? posB : posA;

  for (const witness of supportedWitnesses) {
    const pair = findPair(report, MOVER_SITE, witness);
    assert.equal(pair.sharedResultCount, 1);
    assert.deepEqual(pair.sharedExactOrigins, [supportedFolder]);
    assert.equal(pair.sharedUnknownOriginResultCount, 0);
    assert.deepEqual(pair.sameNameSeparateResults, []);
  }

  for (const witness of otherWitnesses) {
    const pair = findPair(report, MOVER_SITE, witness);
    assert.equal(pair.sharedResultCount, 0);
    assert.deepEqual(pair.sharedExactOrigins, []);
    assert.equal(pair.sharedUnknownOriginResultCount, 0);
    assert.deepEqual(pair.sameNameSeparateResults, [
      {
        name: SKILL_NAME,
        first: {
          resultPosition: supportedPos,
          id: supportedMerged.id,
          listingUrl: MOVER_URL,
          origin: supportedFolder,
        },
        second: {
          resultPosition: otherPos,
          id: otherMerged.id,
          listingUrl: `https://${witness}.example/skills/deploy`,
          origin: otherFolder,
        },
      },
    ]);
  }
}

test("tracks exact origin transfer, absence, and return across merged results, address history, and site agreement", () => {
  const { initialAtA, movedToB, absent, returnedToB, returnedToA } =
    snapshots();
  const moverKey = reusedListingAddressKey(MOVER_SITE, MOVER_URL);

  const states = [
    {
      name: "initial-at-alpha",
      listings: initialAtA,
      expectedFoundA: [MOVER_SITE, WITNESS_A1, WITNESS_A2],
      expectedFoundB: [WITNESS_B1, WITNESS_B2],
      moverAt: FOLDER_A,
      expectedPairCount: 10,
    },
    {
      name: "moved-to-beta",
      listings: movedToB,
      expectedFoundA: [WITNESS_A1, WITNESS_A2],
      expectedFoundB: [MOVER_SITE, WITNESS_B1, WITNESS_B2],
      moverAt: FOLDER_B,
      expectedPairCount: 10,
    },
    {
      name: "absent",
      listings: absent,
      expectedFoundA: [WITNESS_A1, WITNESS_A2],
      expectedFoundB: [WITNESS_B1, WITNESS_B2],
      moverAt: null,
      expectedPairCount: 6,
    },
    {
      name: "returned-to-beta",
      listings: returnedToB,
      expectedFoundA: [WITNESS_A1, WITNESS_A2],
      expectedFoundB: [MOVER_SITE, WITNESS_B1, WITNESS_B2],
      moverAt: FOLDER_B,
      expectedPairCount: 10,
    },
    {
      name: "returned-to-alpha",
      listings: returnedToA,
      expectedFoundA: [MOVER_SITE, WITNESS_A1, WITNESS_A2],
      expectedFoundB: [WITNESS_B1, WITNESS_B2],
      moverAt: FOLDER_A,
      expectedPairCount: 10,
    },
  ];

  for (const state of states) {
    const merged = mergeListings(state.listings);
    assert.equal(merged.length, 2, `${state.name}: folders must stay separate`);

    const mergedA = findByFolder(merged, FOLDER_A);
    const mergedB = findByFolder(merged, FOLDER_B);
    const posA = merged.indexOf(mergedA) + 1;
    const posB = merged.indexOf(mergedB) + 1;

    assert.notEqual(mergedA.id, mergedB.id);
    assert.equal(mergedA.name, SKILL_NAME);
    assert.equal(mergedB.name, SKILL_NAME);
    assert.deepEqual(mergedA.foundOn, state.expectedFoundA);
    assert.deepEqual(mergedB.foundOn, state.expectedFoundB);

    const agreement = describeMergeSiteAgreement(merged);
    assert.equal(agreement.length, state.expectedPairCount);
    assertWitnessPairsPreserved(agreement, mergedA, mergedB, posA, posB);

    if (state.moverAt === null) {
      assert.equal(
        agreement.some(
          (entry) =>
            entry.firstSite === MOVER_SITE || entry.secondSite === MOVER_SITE,
        ),
        false,
        `${state.name}: absent mover must not appear in agreement pairs`,
      );
    } else if (state.moverAt.path === FOLDER_A.path) {
      assertMoverSupports(agreement, {
        supportedFolder: FOLDER_A,
        supportedWitnesses: [WITNESS_A1, WITNESS_A2],
        otherWitnesses: [WITNESS_B1, WITNESS_B2],
        mergedA,
        mergedB,
        posA,
        posB,
      });
    } else {
      assertMoverSupports(agreement, {
        supportedFolder: FOLDER_B,
        supportedWitnesses: [WITNESS_B1, WITNESS_B2],
        otherWitnesses: [WITNESS_A1, WITNESS_A2],
        mergedA,
        mergedB,
        posA,
        posB,
      });
    }
  }

  // Adjacent transitions across the timeline.
  const initialToMoved = compareListingAddressHistory(initialAtA, movedToB);
  assert.deepEqual([...initialToMoved.keys()], [moverKey]);
  const switchToB = initialToMoved.get(moverKey);
  assert.ok(switchToB);
  assert.equal(switchToB.status, "folder-switch");
  assert.deepEqual(switchToB.previousFolder, FOLDER_A);
  assert.deepEqual(switchToB.currentFolder, FOLDER_B);
  assert.deepEqual(switchToB.previous.names, [SKILL_NAME]);
  assert.deepEqual(switchToB.current.names, [SKILL_NAME]);

  // Moving URL disappears and returns: absent snapshots omit the address key.
  assert.equal(compareListingAddressHistory(movedToB, absent).size, 0);
  assert.equal(compareListingAddressHistory(absent, returnedToB).size, 0);
  assert.equal(compareListingAddressHistory(initialAtA, absent).size, 0);
  assert.equal(compareListingAddressHistory(absent, returnedToA).size, 0);

  // Comparing across the absence gap reports the true folder change.
  const initialToReturnedB = compareListingAddressHistory(
    initialAtA,
    returnedToB,
  );
  assert.deepEqual([...initialToReturnedB.keys()], [moverKey]);
  assert.equal(initialToReturnedB.get(moverKey)?.status, "folder-switch");
  assert.deepEqual(initialToReturnedB.get(moverKey)?.previousFolder, FOLDER_A);
  assert.deepEqual(initialToReturnedB.get(moverKey)?.currentFolder, FOLDER_B);

  // Return to the original folder matches initial and switches back from beta.
  assert.equal(compareListingAddressHistory(movedToB, returnedToB).size, 0);
  assert.equal(compareListingAddressHistory(initialAtA, returnedToA).size, 0);

  const returnedBToA = compareListingAddressHistory(returnedToB, returnedToA);
  assert.deepEqual([...returnedBToA.keys()], [moverKey]);
  const switchBackToA = returnedBToA.get(moverKey);
  assert.ok(switchBackToA);
  assert.equal(switchBackToA.status, "folder-switch");
  assert.deepEqual(switchBackToA.previousFolder, FOLDER_B);
  assert.deepEqual(switchBackToA.currentFolder, FOLDER_A);
});

test("preserves identities, source sets, address history, and site agreement when input order is reversed", () => {
  const { initialAtA, movedToB, absent, returnedToB, returnedToA } =
    snapshots();
  const sequence = [initialAtA, movedToB, absent, returnedToB, returnedToA];

  for (const snapshot of sequence) {
    const reversedSnapshot = [...snapshot].reverse();
    const forwardMerged = mergeListings(snapshot);
    const reversedMerged = mergeListings(reversedSnapshot);

    // Compare identities and source sets independently of presentation order.
    assert.deepEqual(
      identitySourceMap(reversedMerged),
      identitySourceMap(forwardMerged),
    );

    // Compare presentation order separately.
    assert.deepEqual(
      reversedMerged.map((result) => result.id),
      forwardMerged.map((result) => result.id),
    );
    assert.deepEqual(
      reversedMerged.map((result) => result.foundOn),
      forwardMerged.map((result) => result.foundOn),
    );

    const forwardAgreement = describeMergeSiteAgreement(forwardMerged);
    const reversedAgreement = describeMergeSiteAgreement(reversedMerged);
    assert.deepEqual(reversedAgreement, forwardAgreement);
  }

  const pairs = [
    [initialAtA, movedToB],
    [movedToB, absent],
    [absent, returnedToB],
    [initialAtA, returnedToB],
    [returnedToB, returnedToA],
    [initialAtA, returnedToA],
  ];

  for (const [prev, curr] of pairs) {
    const forwardHistory = [...compareListingAddressHistory(prev, curr)];
    const reversedHistory = [
      ...compareListingAddressHistory([...prev].reverse(), [...curr].reverse()),
    ];
    assert.deepEqual(reversedHistory, forwardHistory);
  }
});

test("does not mutate snapshot listings or merged results", () => {
  const { initialAtA, movedToB, absent, returnedToB } = snapshots();
  const initialBefore = structuredClone(initialAtA);
  const movedBefore = structuredClone(movedToB);
  const absentBefore = structuredClone(absent);
  const returnedBefore = structuredClone(returnedToB);

  const mergedInitial = mergeListings(initialAtA);
  const mergedMoved = mergeListings(movedToB);
  const mergedInitialBefore = structuredClone(mergedInitial);
  const mergedMovedBefore = structuredClone(mergedMoved);

  compareListingAddressHistory(initialAtA, movedToB);
  compareListingAddressHistory(movedToB, absent);
  compareListingAddressHistory(absent, returnedToB);
  describeMergeSiteAgreement(mergedInitial);
  describeMergeSiteAgreement(mergedMoved);

  assert.deepEqual(initialAtA, initialBefore);
  assert.deepEqual(movedToB, movedBefore);
  assert.deepEqual(absent, absentBefore);
  assert.deepEqual(returnedToB, returnedBefore);
  assert.deepEqual(mergedInitial, mergedInitialBefore);
  assert.deepEqual(mergedMoved, mergedMovedBefore);
});
