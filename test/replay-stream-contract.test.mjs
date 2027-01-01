import assert from "node:assert/strict";
import test from "node:test";
import { requestJson } from "../packages/connectors/src/connector-contract.ts";

const url = "https://example.com/listings";
const options = { now: () => Date.UTC(2026, 0, 1) };
const encoder = new TextEncoder();

function responseFromChunks(chunks) {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function responseWithInterruptedBody(prefix) {
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(prefix));
        controller.error(new Error("stream interrupted"));
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

test("requestJson reads injected response streams atomically across retries", async () => {
  const listing = { items: [{ name: "café" }] };
  const complete = JSON.stringify(listing);
  const encoded = encoder.encode(complete);
  const multibyteOffset = encoded.indexOf(0xc3);
  assert.notEqual(multibyteOffset, -1);

  const responses = [
    responseFromChunks([
      encoded.slice(0, multibyteOffset + 1),
      encoded.slice(multibyteOffset + 1),
    ]),
    responseWithInterruptedBody('{"items":[{"name":"partial"}'),
    responseFromChunks([encoder.encode('{"items":[{"name":"truncated"}]')]),
    responseFromChunks([encoded]),
  ];
  const fetch = async () => responses.shift();
  const accepted = [];

  const splitCharacter = await requestJson(fetch, url, options);
  assert.deepEqual(splitCharacter, { ok: true, body: listing });
  accepted.push(splitCharacter.body);

  const interrupted = await requestJson(fetch, url, options);
  assert.deepEqual(interrupted, {
    ok: false,
    kind: "offline",
    message: "The source could not be reached.",
  });

  const truncated = await requestJson(fetch, url, options);
  assert.deepEqual(truncated, {
    ok: false,
    kind: "bad-response",
    message: "The source returned an invalid response.",
  });

  const retry = await requestJson(fetch, url, options);
  assert.deepEqual(retry, { ok: true, body: listing });
  accepted.push(retry.body);

  assert.deepEqual(accepted, [listing, listing]);
  assert.equal(responses.length, 0);
});
