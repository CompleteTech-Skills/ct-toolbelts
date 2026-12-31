import test from "node:test";
import assert from "node:assert/strict";
import { summarizeUsageErrorRecoverySpans } from "../packages/core/src/usage-error-recovery-spans.ts";

const skill = (tokens) => ({
  kind: "skill",
  name: "guide",
  tokens,
  loaded: true,
  resident: false,
});

const tool = (serverId, tokens) => ({
  kind: "tool",
  serverId,
  name: "run",
  tokens,
  loaded: true,
  resident: false,
  inContext: true,
  definitionInContext: true,
});

test("tracks expansions, partial tool lookups, unload, and unresolved empty readings", () => {
  const summary = summarizeUsageErrorRecoverySpans({
    events: [
      { kind: "skill", name: "guide", event: "loaded", text: "abc" },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: "d",
        textMode: "additional",
      },
      {
        kind: "tool",
        serverId: "server-a",
        name: "run",
        event: "definition-shown",
        text: "abcde",
        codeMode: true,
      },
      {
        kind: "tool",
        serverId: "server-b",
        name: "run",
        event: "definition-shown",
        text: "abcdefgh",
      },
      { kind: "tool", serverId: "server-a", name: "run", event: "called" },
      { kind: "tool", serverId: "server-a", name: "run", event: "unloaded" },
      { kind: "skill", name: "guide", event: "called" },
    ],
    measurements: [
      { afterEvent: 1, reported: [skill(2)] },
      { afterEvent: 2, reported: [skill(1)] },
      {
        afterEvent: 4,
        reported: [skill(1), tool("server-a", 3), tool("server-b", 2)],
      },
      { afterEvent: 5, reported: null },
      {
        afterEvent: 6,
        reported: [skill(1), tool("server-a", 2), tool("server-b", 2)],
      },
      { afterEvent: 7, reported: [] },
    ],
  });

  assert.deepEqual(summary.spans, [
    {
      identity: { kind: "skill", name: "guide" },
      episode: 1,
      firstDisagreement: {
        afterEvent: 1,
        kind: "token-mismatch",
        estimatedTokens: 1,
        reportedTokens: 2,
      },
      lastDisagreement: {
        afterEvent: 1,
        kind: "token-mismatch",
        estimatedTokens: 1,
        reportedTokens: 2,
      },
      nextConfirmedMatch: 2,
    },
    {
      identity: { kind: "tool", serverId: "server-a", name: "run" },
      episode: 1,
      firstDisagreement: {
        afterEvent: 4,
        kind: "token-mismatch",
        estimatedTokens: 2,
        reportedTokens: 3,
      },
      lastDisagreement: {
        afterEvent: 4,
        kind: "token-mismatch",
        estimatedTokens: 2,
        reportedTokens: 3,
      },
      nextConfirmedMatch: 6,
    },
    {
      identity: { kind: "skill", name: "guide" },
      episode: 2,
      firstDisagreement: { afterEvent: 7, kind: "estimated-only" },
      lastDisagreement: { afterEvent: 7, kind: "estimated-only" },
      nextConfirmedMatch: null,
    },
    {
      identity: { kind: "tool", serverId: "server-a", name: "run" },
      episode: 2,
      firstDisagreement: { afterEvent: 7, kind: "estimated-only" },
      lastDisagreement: { afterEvent: 7, kind: "estimated-only" },
      nextConfirmedMatch: null,
    },
    {
      identity: { kind: "tool", serverId: "server-b", name: "run" },
      episode: 1,
      firstDisagreement: { afterEvent: 7, kind: "estimated-only" },
      lastDisagreement: { afterEvent: 7, kind: "estimated-only" },
      nextConfirmedMatch: null,
    },
  ]);
});

test("a missing measurement between mismatches does not confirm recovery", () => {
  const summary = summarizeUsageErrorRecoverySpans({
    events: [
      { kind: "skill", name: "guide", event: "loaded", text: "abcd" },
      { kind: "skill", name: "guide", event: "called" },
      { kind: "skill", name: "guide", event: "called" },
    ],
    measurements: [
      { afterEvent: 1, reported: [skill(2)] },
      { afterEvent: 2, reported: null },
      { afterEvent: 3, reported: [skill(3)] },
    ],
  });

  assert.deepEqual(summary.spans, [
    {
      identity: { kind: "skill", name: "guide" },
      episode: 1,
      firstDisagreement: {
        afterEvent: 1,
        kind: "token-mismatch",
        estimatedTokens: 1,
        reportedTokens: 2,
      },
      lastDisagreement: {
        afterEvent: 3,
        kind: "token-mismatch",
        estimatedTokens: 1,
        reportedTokens: 3,
      },
      nextConfirmedMatch: null,
    },
  ]);
});

test("confirms each item's recovery while another item still disagrees", () => {
  const summary = summarizeUsageErrorRecoverySpans({
    events: [
      { kind: "skill", name: "guide", event: "loaded", text: "abcd" },
      {
        kind: "tool",
        serverId: "server-a",
        name: "run",
        event: "definition-shown",
        text: "abcdefgh",
      },
      { kind: "skill", name: "guide", event: "called" },
      { kind: "skill", name: "guide", event: "called" },
    ],
    measurements: [
      { afterEvent: 2, reported: [skill(1), tool("server-a", 5)] },
      { afterEvent: 3, reported: [skill(9), tool("server-a", 2)] },
      { afterEvent: 4, reported: [skill(1), tool("server-a", 7)] },
    ],
  });

  assert.deepEqual(
    summary.spans.map(
      ({
        identity,
        episode,
        firstDisagreement,
        lastDisagreement,
        nextConfirmedMatch,
      }) => ({
        identity,
        episode,
        firstDisagreement: firstDisagreement.afterEvent,
        lastDisagreement: lastDisagreement.afterEvent,
        nextConfirmedMatch,
      }),
    ),
    [
      {
        identity: { kind: "tool", serverId: "server-a", name: "run" },
        episode: 1,
        firstDisagreement: 2,
        lastDisagreement: 2,
        nextConfirmedMatch: 3,
      },
      {
        identity: { kind: "skill", name: "guide" },
        episode: 1,
        firstDisagreement: 3,
        lastDisagreement: 3,
        nextConfirmedMatch: 4,
      },
      {
        identity: { kind: "tool", serverId: "server-a", name: "run" },
        episode: 2,
        firstDisagreement: 4,
        lastDisagreement: 4,
        nextConfirmedMatch: null,
      },
    ],
  );
});
