import assert from "node:assert/strict";
import test from "node:test";
import { createConnectorReplayRequestLedger } from "../packages/connectors/src/connector-replay-request-ledger.ts";
import { UnexpectedRequestError } from "../packages/connectors/src/connector-contract.ts";

const request = (url) => ({ method: "GET", url, auth: "none" });
const exchange = (url, answer) => ({
  request: request(url),
  response: { status: 200, body: { answer } },
});
const fetchOptions = { method: "GET", headers: {}, redirect: "error" };

test("diagnoses creator, query, and page changes at the first affected request", async () => {
  const ledger = createConnectorReplayRequestLedger({
    exchanges: [
      exchange(
        "https://skillsmp.com/api/v1/skills/search?q=widgets&creator=first&page=1",
        "first",
      ),
      exchange(
        "https://skillsmp.com/api/v1/skills/search?q=before&creator=alice&page=2",
        "second",
      ),
      exchange(
        "https://skillsmp.com/api/v1/skills/search?q=later&creator=before&page=3",
        "third",
      ),
    ],
  });

  await ledger.fetch(
    "https://skillsmp.com/api/v1/skills/search?q=widgets&creator=first&page=1",
    fetchOptions,
  );
  await assert.rejects(
    ledger.fetch(
      "https://skillsmp.com/api/v1/skills/search?q=after&creator=bob&page=4",
      fetchOptions,
    ),
    UnexpectedRequestError,
  );

  assert.deepEqual(ledger.compare(), {
    equal: false,
    difference: {
      position: 2,
      kind: "request-mismatch",
      dimensions: ["query", "owner", "page"],
    },
  });
});

test("treats equivalent URL encodings as the same creator filter", async () => {
  const ledger = createConnectorReplayRequestLedger({
    exchanges: [
      exchange(
        "https://skillsmp.com/api/v1/skills/search?q=widget%20set&creator=sample%20owner",
        "encoded",
      ),
    ],
  });

  const response = await ledger.fetch(
    "https://skillsmp.com/api/v1/skills/search?creator=sample+owner&q=widget+set",
    fetchOptions,
  );

  assert.equal(await response.text(), JSON.stringify({ answer: "encoded" }));
  assert.deepEqual(ledger.compare(), { equal: true });
});

test("keeps ordinary owner requests and creator presence and multiplicity distinct", async () => {
  const ownerLedger = createConnectorReplayRequestLedger({
    exchanges: [
      exchange(
        "https://skillsmp.com/api/v1/skills/search?q=widgets&owner=alice",
        "owner",
      ),
    ],
  });
  await assert.rejects(
    ownerLedger.fetch(
      "https://skillsmp.com/api/v1/skills/search?q=widgets&owner=bob",
      fetchOptions,
    ),
    UnexpectedRequestError,
  );
  assert.deepEqual(ownerLedger.compare(), {
    equal: false,
    difference: {
      position: 1,
      kind: "request-mismatch",
      dimensions: ["owner"],
    },
  });

  const missingVersusBlank = createConnectorReplayRequestLedger({
    exchanges: [
      exchange(
        "https://skillsmp.com/api/v1/skills/search?q=widgets",
        "missing",
      ),
    ],
  });
  await assert.rejects(
    missingVersusBlank.fetch(
      "https://skillsmp.com/api/v1/skills/search?q=widgets&creator=",
      fetchOptions,
    ),
    UnexpectedRequestError,
  );
  assert.deepEqual(missingVersusBlank.compare(), {
    equal: false,
    difference: {
      position: 1,
      kind: "request-mismatch",
      dimensions: ["owner"],
    },
  });

  const repeated = createConnectorReplayRequestLedger({
    exchanges: [
      exchange(
        "https://skillsmp.com/api/v1/skills/search?q=widgets&creator=alice&creator=bob",
        "repeated",
      ),
    ],
  });
  await assert.rejects(
    repeated.fetch(
      "https://skillsmp.com/api/v1/skills/search?q=widgets&creator=alice",
      fetchOptions,
    ),
    UnexpectedRequestError,
  );
  assert.deepEqual(repeated.compare(), {
    equal: false,
    difference: {
      position: 1,
      kind: "request-mismatch",
      dimensions: ["owner"],
    },
  });
});

test("reports owner and creator parameter renames that replay rejects", async () => {
  for (const [recorded, observed] of [
    ["owner=alice", "creator=alice"],
    ["creator=", "owner="],
  ]) {
    const ledger = createConnectorReplayRequestLedger({
      exchanges: [
        exchange(
          `https://skillsmp.com/api/v1/skills/search?q=widgets&${recorded}`,
          "recorded",
        ),
      ],
    });

    await assert.rejects(
      ledger.fetch(
        `https://skillsmp.com/api/v1/skills/search?q=widgets&${observed}`,
        fetchOptions,
      ),
      UnexpectedRequestError,
    );
    assert.deepEqual(ledger.compare(), {
      equal: false,
      difference: {
        position: 1,
        kind: "request-mismatch",
        dimensions: ["owner"],
      },
    });
  }
});
