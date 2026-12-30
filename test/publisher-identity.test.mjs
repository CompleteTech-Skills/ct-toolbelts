import test from "node:test";
import assert from "node:assert/strict";
import {
  KNOWN_PROVIDERS,
  resolvePublisher,
} from "../packages/core/src/publisher-identity.ts";

function found(overrides = {}) {
  return {
    status: "found",
    fullName: "anthropics/skills",
    owner: "anthropics",
    ownerId: 76263028,
    ownerKind: "organization",
    ...overrides,
  };
}

test("KNOWN_PROVIDERS contains the reviewed frozen list", () => {
  assert.ok(Object.isFrozen(KNOWN_PROVIDERS));
  assert.deepEqual(KNOWN_PROVIDERS, [
    {
      id: "anthropic",
      name: "Anthropic",
      organization: "anthropics",
      organizationId: 76263028,
    },
    {
      id: "openai",
      name: "OpenAI",
      organization: "openai",
      organizationId: 14957082,
    },
    {
      id: "github",
      name: "GitHub",
      organization: "github",
      organizationId: 9919,
    },
    {
      id: "microsoft",
      name: "Microsoft",
      organization: "microsoft",
      organizationId: 6154722,
    },
    {
      id: "vercel",
      name: "Vercel",
      organization: "vercel",
      organizationId: 14985020,
    },
    {
      id: "supabase",
      name: "Supabase",
      organization: "supabase",
      organizationId: 54469796,
    },
    {
      id: "hugging-face",
      name: "Hugging Face",
      organization: "huggingface",
      organizationId: 25720743,
    },
  ]);
  for (const provider of KNOWN_PROVIDERS) {
    assert.ok(Object.isFrozen(provider));
  }
});

test("official verdict when owner, id, kind match and provider agrees or is blank", async () => {
  for (const providerClaim of [
    undefined,
    "",
    "   ",
    "anthropic",
    "ANTHROPIC",
    "Anthropic",
    "anthropics",
    "ANTHROPICS",
  ]) {
    const verdict = await resolvePublisher(
      { repo: "github.com/anthropics/skills", provider: providerClaim },
      async () => found(),
    );
    assert.equal(verdict.status, "official", String(providerClaim));
    assert.equal(verdict.provider.id, "anthropic");
    assert.equal(verdict.repository, "github.com/anthropics/skills");
    assert.equal(verdict.movedFrom, null);
    assert.ok(Object.isFrozen(verdict.provider));
  }
});

test("claims Anthropic from another organization is unofficial", async () => {
  const verdict = await resolvePublisher(
    {
      repo: "github.com/someone-else/anthropic-skills",
      provider: "Anthropic",
    },
    async () =>
      found({
        fullName: "someone-else/anthropic-skills",
        owner: "someone-else",
        ownerId: 123456,
        ownerKind: "organization",
      }),
  );
  assert.equal(verdict.status, "unofficial");
  assert.equal(verdict.organization, "someone-else");
  assert.equal(verdict.repository, "github.com/someone-else/anthropic-skills");
  assert.equal(verdict.movedFrom, null);
  assert.match(verdict.reason, /disagrees/i);
  assert.match(verdict.reason, /Anthropic/);
});

test("Cyrillic look-alike owner never matches", async () => {
  const cyrillicOwner = "\u0430nthropics"; // Cyrillic small letter a
  const fromLookup = await resolvePublisher(
    { repo: "github.com/other/skills", provider: "Anthropic" },
    async () =>
      found({
        fullName: `${cyrillicOwner}/skills`,
        owner: cyrillicOwner,
        ownerId: 76263028,
        ownerKind: "organization",
      }),
  );
  assert.equal(fromLookup.status, "unofficial");
  assert.equal(fromLookup.organization, cyrillicOwner);

  let lookUpCalled = false;
  const fromRepo = await resolvePublisher(
    { repo: `github.com/${cyrillicOwner}/skills`, provider: "Anthropic" },
    async () => {
      lookUpCalled = true;
      return found();
    },
  );
  assert.equal(fromRepo.status, "unknown");
  assert.equal(lookUpCalled, false);
});

test("non-ASCII case-fold look-alike and untrimmed provider never match", async () => {
  // Kelvin sign (U+212A) folds to 'k' under toLowerCase, long s (U+017F) folds to 's'
  const kelvinResult = await resolvePublisher(
    { repo: "github.com/anthropics/skills", provider: "anthropic" },
    async () =>
      found({
        fullName: "anthropic\u017f/skills",
        owner: "anthropic\u017f",
        ownerId: 76263028,
        ownerKind: "organization",
      }),
  );
  assert.equal(kelvinResult.status, "unofficial");

  const paddedProvider = await resolvePublisher(
    { repo: "github.com/anthropics/skills", provider: " anthropic " },
    async () => found(),
  );
  assert.equal(paddedProvider.status, "unofficial");
  assert.match(paddedProvider.reason, /disagrees/i);
});

test("same organization name with another id is unofficial", async () => {
  const verdict = await resolvePublisher(
    { repo: "github.com/anthropics/skills", provider: "Anthropic" },
    async () =>
      found({
        fullName: "anthropics/skills",
        owner: "anthropics",
        ownerId: 99999999,
        ownerKind: "organization",
      }),
  );
  assert.equal(verdict.status, "unofficial");
  assert.equal(verdict.organization, "anthropics");
  assert.equal(verdict.repository, "github.com/anthropics/skills");
  assert.equal(verdict.movedFrom, null);
  assert.match(verdict.reason, /99999999/);
  assert.match(verdict.reason, /76263028/);
});

test("user account with matching name and id is unofficial", async () => {
  const verdict = await resolvePublisher(
    { repo: "github.com/anthropics/skills", provider: "Anthropic" },
    async () =>
      found({
        fullName: "anthropics/skills",
        owner: "anthropics",
        ownerId: 76263028,
        ownerKind: "user",
      }),
  );
  assert.equal(verdict.status, "unofficial");
  assert.equal(verdict.organization, null);
  assert.equal(verdict.repository, "github.com/anthropics/skills");
  assert.equal(verdict.movedFrom, null);
  assert.match(verdict.reason, /user/i);
});

test("repo moved into known organization is official with movedFrom", async () => {
  const verdict = await resolvePublisher(
    { repo: "github.com/old-org/old-skills", provider: "Anthropic" },
    async () =>
      found({
        fullName: "anthropics/skills",
        owner: "anthropics",
        ownerId: 76263028,
        ownerKind: "organization",
      }),
  );
  assert.equal(verdict.status, "official");
  assert.equal(verdict.provider.id, "anthropic");
  assert.equal(verdict.repository, "github.com/anthropics/skills");
  assert.equal(verdict.movedFrom, "github.com/old-org/old-skills");
});

test("repo moved out of known organization is unofficial with movedFrom", async () => {
  const verdict = await resolvePublisher(
    { repo: "github.com/anthropics/skills", provider: "Anthropic" },
    async () =>
      found({
        fullName: "new-org/skills",
        owner: "new-org",
        ownerId: 424242,
        ownerKind: "organization",
      }),
  );
  assert.equal(verdict.status, "unofficial");
  assert.equal(verdict.organization, "new-org");
  assert.equal(verdict.repository, "github.com/new-org/skills");
  assert.equal(verdict.movedFrom, "github.com/anthropics/skills");
  assert.match(verdict.reason, /moved out/i);
  assert.match(verdict.reason, /anthropics/);
});

test("official marker on repo outside known organizations is unofficial", async () => {
  const verdict = await resolvePublisher(
    {
      repo: "github.com/community/cool-skill",
      official: { basis: "site badge" },
    },
    async () =>
      found({
        fullName: "community/cool-skill",
        owner: "community",
        ownerId: 55555,
        ownerKind: "organization",
      }),
  );
  assert.equal(verdict.status, "unofficial");
  assert.equal(verdict.organization, "community");
  assert.equal(verdict.repository, "github.com/community/cool-skill");
  assert.equal(verdict.movedFrom, null);
  assert.match(verdict.reason, /disagrees/i);
  assert.match(verdict.reason, /site badge/);
});

test("provider claim disagreeing with known organization is unofficial", async () => {
  const verdict = await resolvePublisher(
    { repo: "github.com/anthropics/skills", provider: "OpenAI" },
    async () => found(),
  );
  assert.equal(verdict.status, "unofficial");
  assert.equal(verdict.organization, "anthropics");
  assert.equal(verdict.repository, "github.com/anthropics/skills");
  assert.equal(verdict.movedFrom, null);
  assert.match(verdict.reason, /OpenAI/);
  assert.match(verdict.reason, /disagrees/i);
});

test("lookup throws, not-found or unavailable returns unknown", async () => {
  const cases = [
    async () => {
      throw new Error("network down");
    },
    async () => ({ status: "not-found" }),
    async () => ({ status: "unavailable" }),
  ];
  for (const lookUp of cases) {
    const verdict = await resolvePublisher(
      { repo: "github.com/anthropics/skills", provider: "Anthropic" },
      lookUp,
    );
    assert.equal(verdict.status, "unknown");
    assert.ok(verdict.reason.length > 0);
  }
});

test("missing or malformed repo returns unknown with no lookup", async () => {
  let calls = 0;
  const lookUp = async () => {
    calls += 1;
    return found();
  };
  for (const repo of [
    undefined,
    "",
    "anthropics/skills",
    "https://github.com/anthropics/skills",
    "github.com/anthropics",
    "github.com/anthropics/",
    "github.com/anthropics/skills/extra",
    "github.com/anthropics/.",
    "github.com/anthropics/..",
    "github.com/anthropics/skills\n",
    " github.com/anthropics/skills ",
    "github.com/-bad/skills",
    "github.com/bad-/skills",
  ]) {
    const verdict = await resolvePublisher({ repo }, lookUp);
    assert.equal(verdict.status, "unknown", String(repo));
    assert.ok(verdict.reason.length > 0);
  }
  assert.equal(calls, 0);
});

test("accepts custom providers list", async () => {
  const custom = [
    {
      id: "acme",
      name: "Acme Corp",
      organization: "acme-org",
      organizationId: 10101,
    },
  ];
  const official = await resolvePublisher(
    { repo: "github.com/Acme-Org/tool", provider: "acme corp" },
    async () =>
      found({
        fullName: "github.com/acme-org/tool",
        owner: "acme-org",
        ownerId: 10101,
        ownerKind: "organization",
      }),
    custom,
  );
  assert.equal(official.status, "official");
  assert.equal(official.provider.id, "acme");
  assert.equal(official.repository, "github.com/acme-org/tool");
  assert.equal(official.movedFrom, null);

  const notInCustom = await resolvePublisher(
    { repo: "github.com/anthropics/skills" },
    async () => found(),
    custom,
  );
  assert.equal(notInCustom.status, "unofficial");
});
