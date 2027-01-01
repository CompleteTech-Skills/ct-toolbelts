import test from "node:test";
import assert from "node:assert/strict";
import { resolvePublisher } from "../packages/core/src/publisher-identity.ts";

const OWNER = Object.freeze({
  status: "found",
  fullName: "acme-org/tool",
  owner: "acme-org",
  ownerId: 101,
  ownerKind: "organization",
});

const PRIMARY = Object.freeze({
  id: "acme",
  name: "Acme",
  organization: "acme-org",
  organizationId: 101,
});

function alternate(overrides = {}) {
  return {
    id: "other",
    name: "Other",
    organization: "other-org",
    organizationId: 202,
    ...overrides,
  };
}

async function evaluate(providers, listing = {}) {
  return resolvePublisher(
    { repo: "github.com/acme-org/tool", ...listing },
    async (repo) => {
      assert.equal(repo, "github.com/acme-org/tool");
      return OWNER;
    },
    providers,
  );
}

test("conflicting provider claims are ambiguous regardless of directory order", async () => {
  const collisions = [
    [PRIMARY, alternate({ name: "Acme" })],
    [PRIMARY, alternate({ id: "acme" })],
    [PRIMARY, alternate({ organization: "acme-org" })],
  ];

  for (const providers of collisions) {
    const forward = await evaluate(providers, { provider: "Acme" });
    const reverse = await evaluate([...providers].reverse(), {
      provider: "Acme",
    });
    assert.equal(forward.status, "unofficial");
    assert.equal(forward.repository, "github.com/acme-org/tool");
    assert.deepEqual(reverse, forward);
  }
});

test("repeated identical entries preserve the unambiguous official match", async () => {
  const verdict = await evaluate([PRIMARY, { ...PRIMARY }], {
    provider: "Acme",
  });
  assert.equal(verdict.status, "official");
  assert.equal(verdict.provider.id, "acme");
  assert.equal(verdict.repository, "github.com/acme-org/tool");
});

test("conflicting organization IDs prevent an official verdict", async () => {
  const providers = [PRIMARY, alternate({ organization: "acme-org" })];
  for (const ordered of [providers, [...providers].reverse()]) {
    const verdict = await evaluate(ordered, {
      provider: "Acme",
      official: { basis: "site badge" },
    });
    assert.equal(verdict.status, "unofficial");
    assert.equal(verdict.repository, "github.com/acme-org/tool");
    assert.match(verdict.reason, /site badge/);
  }
});

test("unrelated entries do not make a unique owner and claim ambiguous", async () => {
  const providers = [PRIMARY, alternate()];
  const forward = await evaluate(providers, { provider: "Acme" });
  const reverse = await evaluate([...providers].reverse(), {
    provider: "Acme",
  });
  assert.equal(forward.status, "official");
  assert.equal(forward.repository, "github.com/acme-org/tool");
  assert.deepEqual(reverse, forward);
});

test("a conflicting name with an official marker remains unofficial", async () => {
  const providers = [PRIMARY, alternate({ name: "Acme" })];
  for (const ordered of [providers, [...providers].reverse()]) {
    const verdict = await evaluate(ordered, {
      provider: "Acme",
      official: { basis: "directory badge" },
    });
    assert.equal(verdict.status, "unofficial");
    assert.equal(verdict.repository, "github.com/acme-org/tool");
    assert.match(verdict.reason, /directory badge/);
  }
});
