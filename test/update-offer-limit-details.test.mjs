import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import {
  updateOfferLimitDetails,
  updateOfferLimitDetailsView,
} from "../packages/picker/src/update-offer-limit-details.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const FP = (char) => `sha256:${char.repeat(64)}`;
const skill = (index) => ({
  kind: "skill",
  name: `skill-${index}`,
  repo: "github.com/example-org/skills",
  path: `skills/skill-${index}`,
  commit: "a".repeat(40),
});
const tool = (name, fingerprint = "1") => ({
  name,
  fingerprint: FP(fingerprint),
});
const server = (name, tools) => ({
  kind: "tool",
  server: name,
  package: `npm:@example-org/${name}@1.0.0`,
  tools,
});
const belt = (items) => ({
  format_version: 1,
  name: "capacity-test",
  version: "1.0.0",
  items,
});
const entry = (original) => ({
  id: "capacity-test",
  name: original.name,
  version: original.version,
  origin: "saved",
  storedAt: "2026-12-30T00:00:00.000Z",
  text: JSON.stringify(original, null, 2),
});

async function assertReaderCounts(original, offer, want) {
  const schema = JSON.parse(
    await readFile(
      new URL("../packages/core/src/belt.schema.json", import.meta.url),
      "utf8",
    ),
  );
  const limits = updateOfferLimitDetails(original, offer);
  const originalRead = readBelt(JSON.stringify(original), "local");
  const candidateRead = readBelt(
    JSON.stringify({ ...original, items: offer.items }),
    "local",
  );
  assert.equal(originalRead.ok, true);
  assert.equal(limits.topLevel.limit, schema.properties.items.maxItems);
  assert.equal(
    limits.servers[0]?.limit,
    schema.$defs.toolServer.properties.tools.maxItems,
  );
  assert.equal(
    limits.topLevel.original,
    originalRead.ok ? originalRead.belt.items.length : -1,
  );
  assert.equal(candidateRead.ok, want.candidateAccepted);
  assert.deepEqual(limits, want.details);
  return limits;
}

test("full belt gaining a sibling tool shows item and server counts separately", async () => {
  const original = belt([
    server("site-tools", [tool("tool-0")]),
    ...Array.from({ length: 49 }, (_, index) => skill(index)),
  ]);
  const offer = offerBeltUpdate(entry(original), original, [
    server("site-tools", [tool("tool-1", "2")]),
  ]);
  assert.ok(offer);

  await assertReaderCounts(original, offer, {
    candidateAccepted: true,
    details: {
      topLevel: { original: 50, offered: 50, limit: 50, exceeded: false },
      servers: [
        {
          name: "site-tools",
          originalTools: 1,
          offeredTools: 2,
          limit: 50,
          exceeded: false,
        },
      ],
      exceeded: [],
    },
  });
});

test("full server explains tool overflow without claiming a top-level item overflow", async () => {
  const original = belt([
    server(
      "site-tools",
      Array.from({ length: 50 }, (_, i) => tool(`tool-${i}`)),
    ),
  ]);
  const offer = offerBeltUpdate(entry(original), original, [
    server("site-tools", [tool("tool-new", "2")]),
  ]);
  assert.ok(offer);

  await assertReaderCounts(original, offer, {
    candidateAccepted: false,
    details: {
      topLevel: { original: 1, offered: 1, limit: 50, exceeded: false },
      servers: [
        {
          name: "site-tools",
          originalTools: 50,
          offeredTools: 51,
          limit: 50,
          exceeded: true,
        },
      ],
      exceeded: ["server-tools:site-tools"],
    },
  });
});

test("existing tool conflicts stay separate from capacity overflow counts", () => {
  const original = belt([
    server(
      "site-tools",
      Array.from({ length: 50 }, (_, i) =>
        tool(`tool-${i}`, i === 0 ? "1" : "2"),
      ),
    ),
  ]);
  const offer = offerBeltUpdate(entry(original), original, [
    server("site-tools", [tool("tool-0", "3"), tool("tool-new", "4")]),
  ]);
  assert.ok(offer);
  assert.deepEqual(offer.conflicts, ["site-tools/tool-0"]);
  const details = updateOfferLimitDetails(original, offer);
  assert.deepEqual(details.exceeded, ["server-tools:site-tools"]);
  assert.equal(details.servers[0]?.offeredTools, 51);
});

test("duplicate gains count once and fit within the actual merged candidate", async () => {
  const original = belt([server("site-tools", [tool("tool-0")])]);
  const offer = offerBeltUpdate(entry(original), original, [
    server("site-tools", [tool("tool-1", "2")]),
    server("site-tools", [tool("tool-1", "2")]),
  ]);
  assert.ok(offer);
  assert.deepEqual(offer.gained, ["site-tools/tool-1"]);

  await assertReaderCounts(original, offer, {
    candidateAccepted: true,
    details: {
      topLevel: { original: 1, offered: 1, limit: 50, exceeded: false },
      servers: [
        {
          name: "site-tools",
          originalTools: 1,
          offeredTools: 2,
          limit: 50,
          exceeded: false,
        },
      ],
      exceeded: [],
    },
  });
});

test("reports simultaneous top-level and server overflows as distinct exceeded counts", async () => {
  const original = belt([
    server(
      "site-tools",
      Array.from({ length: 50 }, (_, i) => tool(`tool-${i}`)),
    ),
    ...Array.from({ length: 49 }, (_, index) => skill(index)),
  ]);
  const offer = offerBeltUpdate(entry(original), original, [
    server("site-tools", [tool("tool-new", "2")]),
    server("new-tools", [tool("new-tool", "3")]),
  ]);
  assert.ok(offer);

  await assertReaderCounts(original, offer, {
    candidateAccepted: false,
    details: {
      topLevel: { original: 50, offered: 51, limit: 50, exceeded: true },
      servers: [
        {
          name: "site-tools",
          originalTools: 50,
          offeredTools: 51,
          limit: 50,
          exceeded: true,
        },
        {
          name: "new-tools",
          originalTools: 0,
          offeredTools: 1,
          limit: 50,
          exceeded: false,
        },
      ],
      exceeded: ["belt-items", "server-tools:site-tools"],
    },
  });
});

test("capacity explanation view distinguishes item usage from named server tool usage", () => {
  const original = belt([server("site-tools", [tool("check")])]);
  const offer = offerBeltUpdate(entry(original), original, [
    server("site-tools", [tool("publish", "2")]),
  ]);
  assert.ok(offer);
  const html = renderPage(updateOfferLimitDetailsView(original, offer));
  assert.match(html, /Belt items: 1 → 1 of 50/);
  assert.match(html, /site-tools: named tools 1 → 2 of 50/);
});
