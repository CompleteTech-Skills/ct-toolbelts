import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";

function itemId(item) {
  return `${item.kind}:${item.name}`;
}

function tokens(text) {
  return Math.ceil(Array.from(text).length / 4);
}

test("fragment multiplicity survives current replacement, clearing, and reintroduction", () => {
  const shared = "🧭ab"; // 3 Unicode code points; each copy contributes to the skill total.
  const oldGuide = "éxy"; // 3 Unicode code points.
  const revisedGuide = "🌱z"; // 2 Unicode code points.
  const controlText = "Ωpq"; // 3 Unicode code points.

  const stages = [
    {
      label: "load the first file",
      event: {
        kind: "skill",
        name: "atlas",
        event: "loaded",
        text: shared,
        textMode: "additional",
        part: "SKILL.md",
        resident: true,
      },
      expected: [
        { id: "skill:atlas", text: shared, residentTokens: tokens(shared) },
      ],
    },
    {
      label: "repeat the first file without counting its delivery twice",
      event: {
        kind: "skill",
        name: "atlas",
        event: "instructions-read",
        text: shared,
        textMode: "additional",
        part: "SKILL.md",
      },
      expected: [
        { id: "skill:atlas", text: shared, residentTokens: tokens(shared) },
      ],
    },
    {
      label: "read an identical passage from a distinct file",
      event: {
        kind: "skill",
        name: "atlas",
        event: "instructions-read",
        text: shared,
        textMode: "additional",
        part: "references/one.md",
        resident: true,
      },
      expected: [
        {
          id: "skill:atlas",
          text: shared + shared,
          residentTokens: tokens(shared + shared),
        },
      ],
    },
    {
      label: "repeat the second file without adding another copy",
      event: {
        kind: "skill",
        name: "atlas",
        event: "instructions-read",
        text: shared,
        textMode: "additional",
        part: "references/one.md",
      },
      expected: [
        {
          id: "skill:atlas",
          text: shared + shared,
          residentTokens: tokens(shared + shared),
        },
      ],
    },
    {
      label:
        "read a second distinct file and a control skill with matching part names",
      event: [
        {
          kind: "skill",
          name: "atlas",
          event: "instructions-read",
          text: oldGuide,
          textMode: "additional",
          part: "references/guide.md",
          resident: true,
        },
        {
          kind: "skill",
          name: "control",
          event: "loaded",
          text: controlText,
          textMode: "additional",
          part: "SKILL.md",
          resident: true,
        },
        {
          kind: "skill",
          name: "control",
          event: "instructions-read",
          text: controlText,
          textMode: "additional",
          part: "references/one.md",
          resident: true,
        },
      ],
      expected: [
        {
          id: "skill:atlas",
          text: shared + shared + oldGuide,
          residentTokens: tokens(shared + shared + oldGuide),
        },
        {
          id: "skill:control",
          text: controlText + controlText,
          residentTokens: tokens(controlText + controlText),
        },
      ],
    },
    {
      label: "observe the revised contents of the guide file",
      event: {
        kind: "skill",
        name: "atlas",
        event: "instructions-read",
        text: revisedGuide,
        textMode: "additional",
        part: "references/guide.md",
        resident: true,
      },
      expected: [
        {
          id: "skill:atlas",
          text: shared + shared + oldGuide + revisedGuide,
          residentTokens: tokens(shared + shared + oldGuide + revisedGuide),
        },
        {
          id: "skill:control",
          text: controlText + controlText,
          residentTokens: tokens(controlText + controlText),
        },
      ],
    },
    {
      label: "replace accumulated text with a revised current report",
      event: {
        kind: "skill",
        name: "atlas",
        event: "instructions-read",
        text: shared + shared + revisedGuide,
        textMode: "current",
        resident: true,
      },
      expected: [
        {
          id: "skill:atlas",
          text: shared + shared + revisedGuide,
          residentTokens: tokens(shared + shared + revisedGuide),
        },
        {
          id: "skill:control",
          text: controlText + controlText,
          residentTokens: tokens(controlText + controlText),
        },
      ],
    },
    {
      label: "replay each retained file after replacement",
      event: [
        {
          kind: "skill",
          name: "atlas",
          event: "instructions-read",
          text: shared,
          textMode: "additional",
          part: "SKILL.md",
        },
        {
          kind: "skill",
          name: "atlas",
          event: "instructions-read",
          text: shared,
          textMode: "additional",
          part: "references/one.md",
        },
      ],
      expected: [
        {
          id: "skill:atlas",
          text: shared + shared + revisedGuide,
          residentTokens: tokens(shared + shared + revisedGuide),
        },
        {
          id: "skill:control",
          text: controlText + controlText,
          residentTokens: tokens(controlText + controlText),
        },
      ],
    },
    {
      label: "clear the first skill completely",
      event: {
        kind: "skill",
        name: "atlas",
        event: "instructions-read",
        text: "",
        textMode: "current",
        resident: true,
      },
      expected: [
        { id: "skill:atlas", text: "", residentTokens: 0 },
        {
          id: "skill:control",
          text: controlText + controlText,
          residentTokens: tokens(controlText + controlText),
        },
      ],
    },
    {
      label: "reintroduce both identical files and repeat their reads",
      event: [
        {
          kind: "skill",
          name: "atlas",
          event: "instructions-read",
          text: shared,
          textMode: "additional",
          part: "SKILL.md",
          resident: true,
        },
        {
          kind: "skill",
          name: "atlas",
          event: "instructions-read",
          text: shared,
          textMode: "additional",
          part: "SKILL.md",
        },
        {
          kind: "skill",
          name: "atlas",
          event: "instructions-read",
          text: shared,
          textMode: "additional",
          part: "references/one.md",
          resident: true,
        },
        {
          kind: "skill",
          name: "atlas",
          event: "instructions-read",
          text: shared,
          textMode: "additional",
          part: "references/one.md",
        },
      ],
      expected: [
        {
          id: "skill:atlas",
          text: shared + shared,
          residentTokens: tokens(shared + shared),
        },
        {
          id: "skill:control",
          text: controlText + controlText,
          residentTokens: tokens(controlText + controlText),
        },
      ],
    },
  ];

  const events = [];
  for (const stage of stages) {
    events.push(...(Array.isArray(stage.event) ? stage.event : [stage.event]));
    const usage = contextUsage({ events });
    assert.equal(usage.basis, "estimated", stage.label);
    assert.deepEqual(
      usage.items.map((item) => itemId(item)),
      stage.expected.map(({ id }) => id),
      `${stage.label}: item identities`,
    );

    for (const expected of stage.expected) {
      const actual = usage.items.find((item) => itemId(item) === expected.id);
      assert.ok(actual, `${stage.label}: missing ${expected.id}`);
      assert.equal(
        actual.tokens,
        tokens(expected.text),
        `${stage.label}: tokens`,
      );
      assert.equal(
        actual.residentTokens,
        expected.residentTokens,
        `${stage.label}: resident snapshot`,
      );
      assert.equal(actual.resident, true, `${stage.label}: resident state`);
      assert.equal(
        actual.inContext,
        expected.text.length > 0,
        `${stage.label}: context state`,
      );
    }
  }
});
