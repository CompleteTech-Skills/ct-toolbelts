import assert from "node:assert/strict";
import { createReplayFetch } from "../../packages/connectors/src/replay-fetch.ts";
import { checkListing } from "../../packages/connectors/src/connector-contract.ts";

const FAILURE_KINDS = new Set([
  "offline",
  "limit-reached",
  "sign-in-needed",
  "bad-response",
  "not-installed",
]);

/**
 * Assert that a connector factory obeys the shared result contract using only
 * saved synthetic exchanges. Each fixture has name, exchanges, input, and
 * expected fields; expected may be a success result or a failure kind.
 */
export async function assertConnectorConformance({
  createConnector,
  fixtures,
}) {
  assert.equal(
    typeof createConnector,
    "function",
    "connector factory required",
  );
  assert.ok(Array.isArray(fixtures), "fixtures must be an array");

  for (const fixture of fixtures) {
    const label = fixture?.name ?? "<unnamed fixture>";
    assert.equal(typeof label, "string", "fixture name must be text");
    assert.ok(label.length > 0, "fixture name must not be empty");
    const connector = createConnector(createReplayFetch(fixture.exchanges));
    assert.ok(
      connector && typeof connector.search === "function",
      `${label}: connector must expose search()`,
    );
    assert.equal(
      typeof connector.source,
      "string",
      `${label}: connector source must be text`,
    );

    const result = await connector.search(fixture.input);
    const expected = fixture.expected;
    assert.ok(
      result && typeof result === "object",
      `${label}: result must be an object`,
    );

    if (expected.ok === false) {
      assert.equal(result.ok, false, `${label}: expected a failure`);
      assert.ok(
        FAILURE_KINDS.has(expected.kind),
        `${label}: fixture has undocumented failure kind ${expected.kind}`,
      );
      assert.equal(result.kind, expected.kind, `${label}: failure category`);
      assert.equal(
        typeof result.message,
        "string",
        `${label}: failure message must be text`,
      );
      assert.ok(
        result.message.length > 0,
        `${label}: failure message must not be empty`,
      );
      if (expected.retryAt !== undefined)
        assert.equal(result.retryAt, expected.retryAt, `${label}: retryAt`);
      continue;
    }

    assert.equal(result.ok, true, `${label}: expected a successful result`);
    assert.ok(
      Array.isArray(result.results),
      `${label}: results must be an array`,
    );
    assert.equal(
      typeof result.more,
      "boolean",
      `${label}: more must be boolean`,
    );
    assert.equal(
      Number.isInteger(result.dropped) && result.dropped >= 0,
      true,
      `${label}: dropped must be a non-negative integer`,
    );
    if (result.total !== undefined) {
      assert.ok(
        result.total && typeof result.total === "object",
        `${label}: total must be an object`,
      );
      assert.equal(
        Number.isInteger(result.total.count) && result.total.count >= 0,
        true,
        `${label}: total.count must be a non-negative integer`,
      );
      assert.equal(
        typeof result.total.exact,
        "boolean",
        `${label}: total.exact must be boolean`,
      );
    }

    assert.equal(result.more, expected.more, `${label}: pagination more`);
    assert.equal(result.dropped, expected.dropped, `${label}: dropped`);
    assert.deepEqual(
      result.total,
      expected.total,
      `${label}: pagination total`,
    );
    assert.equal(
      result.results.length,
      expected.rows.length,
      `${label}: result row count`,
    );
    for (const [index, row] of result.results.entries()) {
      const rowLabel = `${label} row ${index}`;
      assert.deepEqual(
        checkListing(row),
        row,
        `${rowLabel}: invalid or altered listing`,
      );
      assert.equal(
        row.source,
        connector.source,
        `${rowLabel}: source attribution`,
      );
      const wanted = expected.rows[index];
      for (const field of ["tags", "categories"]) {
        if (Object.hasOwn(wanted, field))
          assert.deepEqual(
            row[field],
            wanted[field],
            `${rowLabel}: preserved ${field}`,
          );
      }
      assert.deepEqual(
        row,
        wanted,
        `${rowLabel}: listing differs from fixture expectation`,
      );
    }
  }
}
