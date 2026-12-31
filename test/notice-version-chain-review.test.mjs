import test from "node:test";
import assert from "node:assert/strict";
import { reviewNoticeVersionChains } from "../packages/picker/src/notice-version-chain-review.ts";

const revision = (char) => char.repeat(40);
const skillNotice = (
  previousVersion,
  currentVersion,
  changesUrl = "https://example.test/compare",
) => ({
  kind: "skill",
  name: "shared skill",
  server: null,
  previousVersion,
  currentVersion,
  changesUrl,
  changedFields: [],
  text: "existing skill notice",
});
const toolNotice = (server, previousVersion, currentVersion) => ({
  kind: "tool",
  name: "lookup",
  server,
  previousVersion,
  currentVersion,
  changesUrl: null,
  changedFields: ["description"],
  text: "existing tool notice",
});
const oneChain = (observations) => reviewNoticeVersionChains(observations)[0];

test("keeps consecutive observations in supplied order and retains original notices", () => {
  const first = skillNotice(revision("a"), revision("b"));
  const second = skillNotice(revision("b"), revision("c"));
  const chain = oneChain([
    { operation: "load", folder: "skills/shared", notice: first },
    { operation: "load", folder: "skills/shared", notice: second },
  ]);

  assert.deepEqual(
    chain.entries.map((entry) => entry.notice),
    [first, second],
  );
  assert.deepEqual(
    chain.entries.map((entry) => entry.breakBefore),
    [null, null],
  );
  assert.equal(chain.entries[0].notice.previousVersion, revision("a"));
  assert.equal(chain.entries[0].notice.changesUrl, first.changesUrl);
});

test("marks skipped revisions without constructing a comparison across the gap", () => {
  const first = skillNotice(revision("a"), revision("b"));
  const second = skillNotice(revision("c"), revision("d"));
  const chain = oneChain([
    { operation: "load", folder: "skills/shared", notice: first },
    { operation: "load", folder: "skills/shared", notice: second },
  ]);

  assert.deepEqual(chain.entries[1].breakBefore, {
    expectedVersion: revision("b"),
    observedPreviousVersion: revision("c"),
  });
  assert.equal(chain.entries[1].notice.previousVersion, revision("c"));
  assert.equal(chain.entries[1].notice.currentVersion, revision("d"));
  assert.equal(chain.entries[1].notice.changesUrl, second.changesUrl);
});

test("accepts a return to an earlier version as a continuous observed step", () => {
  const chain = oneChain([
    {
      operation: "load",
      folder: "skills/shared",
      notice: skillNotice(revision("a"), revision("b")),
    },
    {
      operation: "load",
      folder: "skills/shared",
      notice: skillNotice(revision("b"), revision("a")),
    },
  ]);

  assert.deepEqual(
    chain.entries.map((entry) => entry.breakBefore),
    [null, null],
  );
  assert.equal(chain.entries[1].notice.currentVersion, revision("a"));
});

test("separates same named tools on different servers and separates operations", () => {
  const observations = [
    {
      operation: "load",
      notice: toolNotice("server-a", "sha256:a", "sha256:b"),
    },
    {
      operation: "load",
      notice: toolNotice("server-b", "sha256:c", "sha256:d"),
    },
    {
      operation: "download",
      notice: toolNotice("server-a", "sha256:e", "sha256:f"),
    },
    {
      operation: "load",
      notice: toolNotice("server-a", "sha256:b", "sha256:g"),
    },
  ];

  const chains = reviewNoticeVersionChains(observations);
  assert.deepEqual(
    chains.map(({ server, operation, entries }) => [
      server,
      operation,
      entries.length,
    ]),
    [
      ["server-a", "load", 2],
      ["server-b", "load", 1],
      ["server-a", "download", 1],
    ],
  );
  assert.equal(chains[0].entries[1].breakBefore, null);
});

test("keeps a skill notice with no comparison link unchanged", () => {
  const notice = skillNotice(revision("a"), revision("b"), null);
  const chain = oneChain([
    { operation: "unload", folder: "skills/no-link", notice },
  ]);

  assert.equal(chain.entries[0].notice, notice);
  assert.equal(chain.entries[0].notice.changesUrl, null);
  assert.equal(chain.entries[0].breakBefore, null);
});
