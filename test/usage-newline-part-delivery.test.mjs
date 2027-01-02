import assert from "node:assert/strict";
import test from "node:test";
import { estimateLineEndingEffects } from "../packages/core/src/estimate-line-ending-effects.ts";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";

function codePoints(text) {
  return [...text].length;
}

function rounded(text) {
  return Math.ceil(codePoints(text) / 4);
}

function splitDelivery(text) {
  const parts = [];
  let chunk = "";
  for (const character of text) {
    if (character === "\r" || character === "\n") {
      if (chunk !== "") parts.push(chunk);
      parts.push(character);
      chunk = "";
    } else chunk += character;
  }
  if (chunk !== "") parts.push(chunk);
  return parts;
}

function skill(name, text, textMode, part) {
  return {
    kind: "skill",
    name,
    event: "instructions-read",
    text,
    textMode,
    ...(part === undefined ? {} : { part }),
  };
}

function verifyTrace(events, checkpoints) {
  const traced = contextUsage({ events, trace: true });
  assert.equal(traced.basis, "estimated");
  assert.equal(traced.eventTrace.length, events.length);

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    const row = traced.eventTrace[index];
    const before = contextUsage({ events: events.slice(0, index) }).items.find(
      (item) => item.name === event.name,
    );
    const after = contextUsage({
      events: events.slice(0, index + 1),
    }).items.find((item) => item.name === event.name);
    assert.equal(
      row.beforeTokens,
      before?.tokens ?? 0,
      `trace before ${index}`,
    );
    assert.equal(row.afterTokens, after.tokens, `trace after ${index}`);
    assert.equal(row.tokenDelta, row.afterTokens - row.beforeTokens);
  }

  for (const checkpoint of checkpoints) {
    const usage = contextUsage({ events: events.slice(0, checkpoint.end + 1) });
    const expected = checkpoint.currentByName;
    assert.deepEqual(
      Object.fromEntries(usage.items.map((item) => [item.name, item.tokens])),
      Object.fromEntries(
        Object.entries(expected).map(([name, text]) => [name, rounded(text)]),
      ),
      checkpoint.label,
    );
    assert.equal(
      usage.items.reduce((total, item) => total + item.tokens, 0),
      Object.values(expected).reduce((total, text) => total + rounded(text), 0),
      `${checkpoint.label}: current total`,
    );
    assert.equal(
      traced.eventTrace
        .slice(checkpoint.start, checkpoint.end + 1)
        .filter((row) => row.name === events[checkpoint.end].name)
        .reduce((delta, row) => delta + row.tokenDelta, 0),
      rounded(expected[events[checkpoint.end].name] ?? "") -
        rounded(checkpoint.beforeByName[events[checkpoint.end].name] ?? ""),
      `${checkpoint.label}: completing trace delta`,
    );
  }
}

test("synthetic equivalent LF and CRLF file deliveries match context usage traces", () => {
  // Synthetic text covers all four code point remainders, a supplementary
  // character, blank lines, and both final newline forms.
  const fixtures = [
    { name: "file-r0", text: "a😀\n\n" },
    { name: "file-r1", text: "ab😀\n\n" },
    { name: "file-r2", text: "abc😀\n\n" },
    { name: "file-r3", text: "😀\n\n" },
  ];
  assert.deepEqual(
    fixtures.map(({ text }) => codePoints(text) % 4).sort(),
    [0, 1, 2, 3],
  );
  const noFinalNewline = "a\n😀";

  const pairs = [
    ...fixtures.map(({ name, text }) => ({
      id: name,
      lfText: text,
      crlfText: text.replaceAll("\n", "\r\n"),
    })),
    {
      id: "file-no-final-newline",
      lfText: noFinalNewline,
      crlfText: noFinalNewline.replaceAll("\n", "\r\n"),
    },
  ];
  for (const pair of pairs) {
    assert.equal(pair.lfText.replaceAll("\n", "\r\n"), pair.crlfText);
  }
  const effects = estimateLineEndingEffects(pairs);
  assert.equal(effects.items.length, pairs.length);
  assert.ok(effects.items.every((item) => item.estimateBasis === "synthetic"));

  for (const newline of ["\n", "\r\n"]) {
    const events = [];
    const checkpoints = [];
    const current = {};
    const documentFor = (text) =>
      newline === "\n" ? text : text.replaceAll("\n", "\r\n");
    const deliver = (name, text, mode) => {
      const beforeByName = { ...current };
      const start = events.length;
      const document = documentFor(text);
      if (mode === "whole") {
        events.push(skill(name, document, "current"));
      } else {
        for (const [partIndex, partText] of splitDelivery(document).entries()) {
          events.push(
            skill(name, partText, "additional", `${name}:part:${partIndex}`),
          );
        }
      }
      current[name] = document;
      checkpoints.push({
        end: events.length - 1,
        start,
        label: `${JSON.stringify(newline)} ${name} ${mode}`,
        beforeByName,
        currentByName: { ...current },
      });
    };

    deliver(fixtures[0].name, fixtures[0].text, "whole");
    deliver("interleaved", "other\nitem", "whole");

    const multipart = fixtures[1];
    const beforeMultipart = { ...current };
    const multipartStart = events.length;
    const multipartText = documentFor(multipart.text);
    const multipartParts = splitDelivery(multipartText);
    assert.ok(
      newline === "\n" ||
        multipartParts.some(
          (part, index) => part === "\r" && multipartParts[index + 1] === "\n",
        ),
      "CRLF delivery splits carriage return and newline across identified parts",
    );
    for (const [partIndex, partText] of multipartParts.entries()) {
      events.push(
        skill(
          multipart.name,
          partText,
          "additional",
          `${multipart.name}:part:${partIndex}`,
        ),
      );
    }
    current[multipart.name] = multipartText;
    checkpoints.push({
      end: events.length - 1,
      start: multipartStart,
      label: `${JSON.stringify(newline)} ${multipart.name} split delivery`,
      beforeByName: beforeMultipart,
      currentByName: { ...current },
    });
    const repeatedIndex = 2;
    const repeatStart = events.length;
    events.push(
      skill(
        multipart.name,
        multipartParts[repeatedIndex],
        "additional",
        `${multipart.name}:part:${repeatedIndex}`,
      ),
    );
    checkpoints.push({
      end: events.length - 1,
      start: repeatStart,
      label: `${JSON.stringify(newline)} repeated part`,
      beforeByName: { ...current },
      currentByName: { ...current },
    });

    for (const fixture of fixtures.slice(2))
      deliver(fixture.name, fixture.text, "whole");
    deliver("file-no-final-newline", noFinalNewline, "whole");
    deliver(fixtures[0].name, "z\n", "whole");
    verifyTrace(events, checkpoints);
  }
});
