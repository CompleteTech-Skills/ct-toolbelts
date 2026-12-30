import test from "node:test";
import assert from "node:assert/strict";
import {
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { serverOfferRemainderPreview } from "../packages/picker/src/server-offer-remainder-preview.ts";

const fingerprint = `sha256:${"a".repeat(64)}`;

function skill(name) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit: "0123456789abcdef0123456789abcdef01234567",
    found_on: ["catalog"],
  };
}

function server(name, packageName, tools) {
  return {
    kind: "tool",
    server: name,
    package: packageName,
    tools: tools.map((tool) => ({ name: tool, fingerprint })),
  };
}

function values(choices) {
  return {
    action: [SERVER_OFFER_REVIEW_ACTION],
    ...Object.fromEntries(
      choices.map((choice, index) => [serverOfferFieldName(index), [choice]]),
    ),
  };
}

function mixedBelt() {
  return {
    format_version: 1,
    name: "sample-belt",
    version: "1.0.0",
    description: "Original imported belt",
    tasks: ["review offers"],
    items: [
      skill("site-check"),
      server("existing", "npm:@example-org/existing@1.0.0", ["read_file"]),
      server("declined", "npm:@example-org/declined@1.0.0", [
        "write_note",
        "delete_note",
      ]),
      {
        kind: "tool",
        server: "pending",
        url: "https://pending.example.test/mcp",
        tools: [{ name: "fetch_status", fingerprint }],
      },
    ],
  };
}

test("previews individual available, excluded, and pending tools in original order", () => {
  const belt = mixedBelt();
  const original = structuredClone(belt);
  const result = serverOfferRemainderPreview({
    belt,
    known: [{ server: "existing", package: "npm:@example-org/existing@1.0.0" }],
    values: values(["refuse"]),
  });

  assert.equal(result.status, "proposed");
  assert.equal(result.proposedOnly, true);
  assert.deepEqual(result.available, [
    { itemIndex: 1, server: "existing", tool: "read_file" },
  ]);
  assert.deepEqual(
    result.excluded.map(({ server, reason, tools }) => ({
      server,
      reason,
      tools,
    })),
    [
      {
        server: "declined",
        reason: "refused",
        tools: ["write_note", "delete_note"],
      },
    ],
  );
  assert.deepEqual(
    result.pending.map(({ server, tools }) => ({ server, tools })),
    [{ server: "pending", tools: ["fetch_status"] }],
  );
  assert.deepEqual(
    result.remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `server:${item.server}`,
    ),
    ["skill:site-check", "server:existing"],
  );

  const html = renderPage(result.view);
  assert.match(html, /Available tools/);
  assert.match(html, /write_note/);
  assert.match(html, /delete_note/);
  assert.match(html, /refused/);
  assert.match(html, /fetch_status/);
  assert.match(html, /still remains pending|no answer yet/i);
  assert.deepEqual(belt, original);
});

test("cancelling a preview leaves the original belt for corrected choices", () => {
  const belt = mixedBelt();
  const original = structuredClone(belt);

  // A preview is only a proposal. Dropping it (cancel) performs no write.
  const cancelledPreview = serverOfferRemainderPreview({
    belt,
    known: [{ server: "existing", package: "npm:@example-org/existing@1.0.0" }],
    values: values(["refuse"]),
  });
  assert.equal(cancelledPreview.status, "proposed");
  assert.deepEqual(belt, original);

  // A revised choice is interpreted against that same original belt.
  const corrected = serverOfferRemainderPreview({
    belt,
    known: [{ server: "existing", package: "npm:@example-org/existing@1.0.0" }],
    values: values(["add"]),
  });
  assert.equal(corrected.status, "proposed");
  assert.deepEqual(
    corrected.needsSetup.map(({ server, tools }) => ({ server, tools })),
    [{ server: "declined", tools: ["write_note", "delete_note"] }],
  );
  assert.deepEqual(
    corrected.remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `server:${item.server}`,
    ),
    ["skill:site-check", "server:existing"],
  );
  assert.deepEqual(belt, original);
});

test("shows an explicit empty remainder when every offered server is declined", () => {
  const belt = {
    format_version: 1,
    name: "all-offers",
    version: "1.0.0",
    items: [
      server("one", "npm:@example-org/one@1.0.0", ["first"]),
      server("two", "npm:@example-org/two@1.0.0", ["second"]),
    ],
  };
  const result = serverOfferRemainderPreview({
    belt,
    known: [],
    values: values(["refuse", "refuse"]),
  });

  assert.equal(result.status, "proposed");
  assert.equal(result.emptyRemainder, true);
  assert.deepEqual(result.available, []);
  assert.match(renderPage(result.view), /Empty remainder/);
  assert.match(renderPage(result.view), /leaves no belt items to load/);
});
