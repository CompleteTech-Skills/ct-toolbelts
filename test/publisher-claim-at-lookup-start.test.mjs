import assert from "node:assert/strict";
import test from "node:test";
import { resolvePublisher } from "../packages/core/src/publisher-identity.ts";

function deferred() {
  let resolvePromise;
  let rejectPromise;
  const promise = new Promise((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

function cloneListing(listing) {
  return {
    ...(listing.repo !== undefined ? { repo: listing.repo } : {}),
    ...(listing.provider !== undefined ? { provider: listing.provider } : {}),
    ...(listing.official !== undefined
      ? { official: { basis: listing.official.basis } }
      : {}),
  };
}

function cloneProviders(providers) {
  return providers.map((entry) => ({
    id: entry.id,
    name: entry.name,
    organization: entry.organization,
    organizationId: entry.organizationId,
  }));
}

function makeFound(overrides = {}) {
  return {
    status: "found",
    fullName: "acme-org/tool",
    owner: "acme-org",
    ownerId: 10101,
    ownerKind: "organization",
    ...overrides,
  };
}

function makeAcmeProviders() {
  return [
    {
      id: "acme",
      name: "Acme Corp",
      organization: "acme-org",
      organizationId: 10101,
    },
    {
      id: "beta",
      name: "Beta Labs",
      organization: "beta-org",
      organizationId: 20202,
    },
  ];
}

test("swapping listing claims while lookup is pending keeps the original verdict", async (t) => {
  await t.test(
    "official listing stays official if claim and marker are tampered before resolution",
    async () => {
      const listing = {
        repo: "github.com/anthropics/skills",
        provider: "Anthropic",
      };
      const originalListing = cloneListing(listing);
      const owner = makeFound({
        fullName: "anthropics/skills",
        owner: "anthropics",
        ownerId: 76263028,
      });

      const pending = deferred();
      let lookedUpRepo = null;
      const inFlight = resolvePublisher(listing, (repo) => {
        lookedUpRepo = repo;
        return pending.promise;
      });

      assert.equal(lookedUpRepo, "github.com/anthropics/skills");

      listing.repo = "github.com/openai/skills";
      listing.provider = "OpenAI";
      listing.official = { basis: "late site badge" };

      pending.resolve(owner);

      const [verdict, isolated] = await Promise.all([
        inFlight,
        resolvePublisher(originalListing, async () => owner),
      ]);

      assert.equal(verdict.status, "official");
      assert.equal(verdict.provider.id, "anthropic");
      assert.deepEqual(verdict, isolated);
    },
  );

  await t.test(
    "conflicting claim at start stays unofficial even if corrected before resolution",
    async () => {
      const listing = {
        repo: "github.com/anthropics/skills",
        provider: "OpenAI",
        official: { basis: "initial badge" },
      };
      const originalListing = cloneListing(listing);
      const owner = makeFound({
        fullName: "anthropics/skills",
        owner: "anthropics",
        ownerId: 76263028,
      });

      const pending = deferred();
      const inFlight = resolvePublisher(listing, () => pending.promise);

      listing.provider = "Anthropic";
      listing.official.basis = "rewritten badge";
      delete listing.official;

      pending.resolve(owner);

      const [verdict, isolated] = await Promise.all([
        inFlight,
        resolvePublisher(originalListing, async () => owner),
      ]);

      assert.equal(verdict.status, "unofficial");
      assert.match(verdict.reason, /OpenAI/);
      assert.deepEqual(verdict, isolated);
    },
  );

  await t.test(
    "unofficial listing preserves original provider claim and official marker basis",
    async () => {
      const listing = {
        repo: "github.com/community/cool-skill",
        provider: "Anthropic",
        official: { basis: "directory badge" },
      };
      const originalListing = cloneListing(listing);
      const owner = makeFound({
        fullName: "community/cool-skill",
        owner: "community",
        ownerId: 55555,
      });

      const pending = deferred();
      const inFlight = resolvePublisher(listing, () => pending.promise);

      listing.provider = "";
      listing.official.basis = "mutated badge";

      pending.resolve(owner);

      const [verdict, isolated] = await Promise.all([
        inFlight,
        resolvePublisher(originalListing, async () => owner),
      ]);

      assert.equal(verdict.status, "unofficial");
      assert.match(verdict.reason, /Anthropic/);
      assert.match(verdict.reason, /directory badge/);
      assert.doesNotMatch(verdict.reason, /mutated badge/);
      assert.deepEqual(verdict, isolated);
    },
  );

  await t.test(
    "omitted provider at start is unaffected by a late conflicting claim",
    async () => {
      const listing = {
        repo: "github.com/anthropics/skills",
      };
      const originalListing = cloneListing(listing);
      const owner = makeFound({
        fullName: "anthropics/skills",
        owner: "anthropics",
        ownerId: 76263028,
      });

      const pending = deferred();
      const inFlight = resolvePublisher(listing, () => pending.promise);

      listing.provider = "OpenAI";
      listing.official = { basis: "injected badge" };

      pending.resolve(owner);

      const [verdict, isolated] = await Promise.all([
        inFlight,
        resolvePublisher(originalListing, async () => owner),
      ]);

      assert.equal(verdict.status, "official");
      assert.equal(verdict.provider.id, "anthropic");
      assert.deepEqual(verdict, isolated);
    },
  );
});

test("mutating directory rows or the directory array while lookup is pending does not alter the outcome", async (t) => {
  await t.test(
    "mutating a matching directory row and clearing the array keeps the original official verdict",
    async () => {
      const listing = {
        repo: "github.com/acme-org/tool",
        provider: "Acme Corp",
      };
      const providers = makeAcmeProviders();
      const originalListing = cloneListing(listing);
      const originalProviders = cloneProviders(providers);
      const owner = makeFound();

      const pending = deferred();
      const inFlight = resolvePublisher(
        listing,
        () => pending.promise,
        providers,
      );

      providers[0].id = "hijacked";
      providers[0].name = "Hijacked Inc";
      providers[0].organization = "hijacked-org";
      providers[0].organizationId = 99999;
      providers.push({
        id: "conflict",
        name: "Acme Corp",
        organization: "acme-org",
        organizationId: 88888,
      });
      providers.splice(0, providers.length);

      pending.resolve(owner);

      const [verdict, isolated] = await Promise.all([
        inFlight,
        resolvePublisher(originalListing, async () => owner, originalProviders),
      ]);

      assert.equal(verdict.status, "official");
      assert.deepEqual(verdict.provider, originalProviders[0]);
      assert.ok(Object.isFrozen(verdict.provider));
      assert.deepEqual(verdict, isolated);
    },
  );

  await t.test(
    "mutating a mismatched directory row to match during lookup cannot promote an unofficial listing",
    async () => {
      const listing = {
        repo: "github.com/acme-org/tool",
        provider: "Acme Corp",
        official: { basis: "site badge" },
      };
      const providers = [
        {
          id: "acme",
          name: "Acme Corp",
          organization: "acme-org",
          organizationId: 99999,
        },
      ];
      const originalListing = cloneListing(listing);
      const originalProviders = cloneProviders(providers);
      const owner = makeFound();

      const pending = deferred();
      const inFlight = resolvePublisher(
        listing,
        () => pending.promise,
        providers,
      );

      providers[0].organizationId = 10101;

      pending.resolve(owner);

      const [verdict, isolated] = await Promise.all([
        inFlight,
        resolvePublisher(originalListing, async () => owner, originalProviders),
      ]);

      assert.equal(verdict.status, "unofficial");
      assert.match(verdict.reason, /99999/);
      assert.deepEqual(verdict, isolated);
    },
  );

  await t.test(
    "removing a conflicting directory entry during lookup keeps the conflicting claim unofficial",
    async () => {
      const listing = {
        repo: "github.com/acme-org/tool",
        provider: "Acme Corp",
      };
      const providers = [
        ...makeAcmeProviders(),
        {
          id: "acme-conflict",
          name: "Acme Corp",
          organization: "other-org",
          organizationId: 30303,
        },
      ];
      const originalListing = cloneListing(listing);
      const originalProviders = cloneProviders(providers);
      const owner = makeFound();

      const pending = deferred();
      const inFlight = resolvePublisher(
        listing,
        () => pending.promise,
        providers,
      );

      providers[2].name = "Unrelated";
      providers.pop();

      pending.resolve(owner);

      const [verdict, isolated] = await Promise.all([
        inFlight,
        resolvePublisher(originalListing, async () => owner, originalProviders),
      ]);

      assert.equal(verdict.status, "unofficial");
      assert.match(verdict.reason, /conflicting/i);
      assert.deepEqual(verdict, isolated);
    },
  );
});

test("simulating a rename or move between start and completion stays tied to the original inputs", async (t) => {
  await t.test(
    "repo moved into a known org keeps movedFrom and official status despite in-flight mutations",
    async () => {
      const listing = {
        repo: "github.com/old-org/legacy-tool",
        provider: "Acme Corp",
      };
      const providers = makeAcmeProviders();
      const originalListing = cloneListing(listing);
      const originalProviders = cloneProviders(providers);
      const renamedOwner = makeFound({
        fullName: "acme-org/renamed-tool",
        owner: "acme-org",
        ownerId: 10101,
      });

      const pending = deferred();
      const inFlight = resolvePublisher(
        listing,
        () => pending.promise,
        providers,
      );

      listing.repo = "github.com/acme-org/renamed-tool";
      listing.provider = "Beta Labs";
      providers[0].organization = "renamed-acme-org";

      pending.resolve(renamedOwner);

      const [verdict, isolated] = await Promise.all([
        inFlight,
        resolvePublisher(
          originalListing,
          async () => renamedOwner,
          originalProviders,
        ),
      ]);

      assert.equal(verdict.status, "official");
      assert.equal(verdict.repository, "github.com/acme-org/renamed-tool");
      assert.equal(verdict.movedFrom, "github.com/old-org/legacy-tool");
      assert.deepEqual(verdict.provider, originalProviders[0]);
      assert.deepEqual(verdict, isolated);
    },
  );

  await t.test(
    "repo moved out of a known org keeps moved-out attribution even if org row is renamed in place",
    async () => {
      const listing = {
        repo: "github.com/acme-org/tool",
        provider: "Acme Corp",
        official: { basis: "catalog badge" },
      };
      const providers = makeAcmeProviders();
      const originalListing = cloneListing(listing);
      const originalProviders = cloneProviders(providers);
      const movedOutOwner = makeFound({
        fullName: "new-org/renamed-tool",
        owner: "new-org",
        ownerId: 40404,
      });

      const pending = deferred();
      const inFlight = resolvePublisher(
        listing,
        () => pending.promise,
        providers,
      );

      listing.repo = "github.com/new-org/renamed-tool";
      listing.provider = "";
      listing.official.basis = "altered badge";
      providers[0].organization = "other-org";
      providers.push({
        id: "new",
        name: "New Org",
        organization: "new-org",
        organizationId: 40404,
      });

      pending.resolve(movedOutOwner);

      const [verdict, isolated] = await Promise.all([
        inFlight,
        resolvePublisher(
          originalListing,
          async () => movedOutOwner,
          originalProviders,
        ),
      ]);

      assert.equal(verdict.status, "unofficial");
      assert.equal(verdict.repository, "github.com/new-org/renamed-tool");
      assert.equal(verdict.movedFrom, "github.com/acme-org/tool");
      assert.match(verdict.reason, /moved out/i);
      assert.match(verdict.reason, /acme-org/);
      assert.match(verdict.reason, /catalog badge/);
      assert.deepEqual(verdict, isolated);
    },
  );

  await t.test(
    "same-org rename with a conflicting claim at start stays unofficial even if claim is fixed in flight",
    async () => {
      const listing = {
        repo: "github.com/acme-org/old-tool",
        provider: "Beta Labs",
      };
      const providers = makeAcmeProviders();
      const originalListing = cloneListing(listing);
      const originalProviders = cloneProviders(providers);
      const renamedOwner = makeFound({
        fullName: "acme-org/new-tool",
        owner: "acme-org",
        ownerId: 10101,
      });

      const pending = deferred();
      const inFlight = resolvePublisher(
        listing,
        () => pending.promise,
        providers,
      );

      listing.repo = "github.com/acme-org/new-tool";
      listing.provider = "Acme Corp";

      pending.resolve(renamedOwner);

      const [verdict, isolated] = await Promise.all([
        inFlight,
        resolvePublisher(
          originalListing,
          async () => renamedOwner,
          originalProviders,
        ),
      ]);

      assert.equal(verdict.status, "unofficial");
      assert.equal(verdict.repository, "github.com/acme-org/new-tool");
      assert.equal(verdict.movedFrom, "github.com/acme-org/old-tool");
      assert.match(verdict.reason, /Beta Labs/);
      assert.deepEqual(verdict, isolated);
    },
  );
});

test("unavailable, not-found, and failing deferred lookups stay unknown despite mutations", async () => {
  const outcomes = [
    {
      label: "unavailable",
      settle: (pending) => pending.resolve({ status: "unavailable" }),
      isolatedLookUp: async () => ({ status: "unavailable" }),
    },
    {
      label: "not-found",
      settle: (pending) => pending.resolve({ status: "not-found" }),
      isolatedLookUp: async () => ({ status: "not-found" }),
    },
    {
      label: "rejected",
      settle: (pending) => pending.reject(new Error("offline fixture failure")),
      isolatedLookUp: async () => {
        throw new Error("offline fixture failure");
      },
    },
  ];

  for (const outcome of outcomes) {
    const listing = {
      repo: "github.com/acme-org/tool",
      provider: "Acme Corp",
      official: { basis: "site badge" },
    };
    const providers = makeAcmeProviders();
    const originalListing = cloneListing(listing);
    const originalProviders = cloneProviders(providers);

    const pending = deferred();
    const inFlight = resolvePublisher(
      listing,
      () => pending.promise,
      providers,
    );

    listing.repo = "github.com/beta-org/other";
    listing.provider = "Beta Labs";
    listing.official.basis = "mutated";
    providers[0].organizationId = 99999;
    providers.length = 0;

    outcome.settle(pending);

    const [verdict, isolated] = await Promise.all([
      inFlight,
      resolvePublisher(
        originalListing,
        outcome.isolatedLookUp,
        originalProviders,
      ),
    ]);

    assert.equal(verdict.status, "unknown", outcome.label);
    assert.deepEqual(verdict, isolated, outcome.label);
  }
});

test("overlapping lookups on shared mutable objects and synchronous lookup mutations stay isolated", async () => {
  const sharedListing = {
    repo: "github.com/acme-org/tool",
    provider: "Acme Corp",
  };
  const sharedProviders = makeAcmeProviders();

  const snapshotOneListing = cloneListing(sharedListing);
  const snapshotOneProviders = cloneProviders(sharedProviders);
  const ownerOne = makeFound();

  const firstPending = deferred();
  const firstCall = resolvePublisher(
    sharedListing,
    () => {
      // Mutate synchronously inside lookUp before returning the promise.
      sharedListing.provider = "Beta Labs";
      sharedProviders[0].organizationId = 77777;
      return firstPending.promise;
    },
    sharedProviders,
  );

  // Prepare a distinct second listing state on the same shared objects.
  sharedListing.repo = "github.com/beta-org/skill";
  sharedListing.provider = "Beta Labs";
  sharedListing.official = { basis: "second badge" };
  const snapshotTwoListing = cloneListing(sharedListing);
  const snapshotTwoProviders = cloneProviders(sharedProviders);
  const ownerTwo = makeFound({
    fullName: "beta-org/skill",
    owner: "beta-org",
    ownerId: 20202,
  });

  const secondPending = deferred();
  const secondCall = resolvePublisher(
    sharedListing,
    () => secondPending.promise,
    sharedProviders,
  );

  // Mutate shared state once more before either lookup resolves.
  sharedListing.provider = "Acme Corp";
  sharedListing.official.basis = "third badge";
  sharedProviders[1].organizationId = 88888;
  sharedProviders.length = 0;

  secondPending.resolve(ownerTwo);
  firstPending.resolve(ownerOne);

  const [firstVerdict, secondVerdict, isolatedFirst, isolatedSecond] =
    await Promise.all([
      firstCall,
      secondCall,
      resolvePublisher(
        snapshotOneListing,
        async () => ownerOne,
        snapshotOneProviders,
      ),
      resolvePublisher(
        snapshotTwoListing,
        async () => ownerTwo,
        snapshotTwoProviders,
      ),
    ]);

  assert.equal(firstVerdict.status, "official");
  assert.deepEqual(firstVerdict.provider, snapshotOneProviders[0]);
  assert.deepEqual(firstVerdict, isolatedFirst);

  assert.equal(secondVerdict.status, "official");
  assert.deepEqual(secondVerdict.provider, snapshotTwoProviders[1]);
  assert.deepEqual(secondVerdict, isolatedSecond);
});
