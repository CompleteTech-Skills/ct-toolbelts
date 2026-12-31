import assert from "node:assert/strict";
import test from "node:test";
import { createServerOfferKeyboardDetails } from "../packages/adapters/pi/src/server-offer-keyboard-details.ts";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import {
  readServerOfferChoices,
  SERVER_OFFER_REVIEW_ACTION,
} from "../packages/picker/src/server-offer-details.ts";

const tab = "\t";
const enter = "\r";
const esc = "\x1b";
const down = "\x1b[B";
const up = "\x1b[A";
const url = `https://tools.example.test/${"segment/".repeat(22)}last-item`;

function server(server, origin, ...names) {
  return {
    kind: "tool",
    server,
    ...origin,
    tools: names.map((name) => ({
      name,
      fingerprint: `sha256:${"a".repeat(64)}`,
    })),
  };
}

function inventory() {
  return {
    belt: {
      format_version: 1,
      name: "sample",
      version: "1.0.0",
      items: [
        server(
          "search",
          { package: "npm:@example/search@1.2.3-beta.2+build.5" },
          "lookup",
          "index",
        ),
        server("search-v2", { url }, "lookup"),
        server("local", {}, "read"),
        {
          kind: "skill",
          name: "notes",
          repo: "github.com/example/skills",
          path: "notes",
          commit: "a".repeat(40),
        },
      ],
    },
    known: [{ server: "local" }],
  };
}

function start(input = inventory()) {
  const intents = [];
  const screen = createServerOfferKeyboardDetails(input, (intent) =>
    intents.push(intent),
  );
  const press = (...keys) => keys.forEach((key) => screen.handleInput(key));
  const text = () => screen.render(500).join("\n");
  // Traverse actual Pi rows, including those with repeated tool names.
  function focus(label) {
    const rows = screen
      .render(500)
      .filter((line) => /^[> ] \[[ x]\]/.test(line));
    const from = rows.findIndex((row) => row.startsWith(">"));
    const to = rows.findIndex((row) => row.includes(label));
    assert.ok(from >= 0 && to >= 0, `Could not focus ${label}`);
    for (let i = 0; i < Math.abs(to - from); i++) press(to > from ? down : up);
    assert.ok(
      screen
        .render(500)
        .some((line) => line.startsWith(">") && line.includes(label)),
    );
  }
  return { screen, intents, press, text, focus };
}

test("walks the supplied execution details and pages through the full address without answering", () => {
  const { screen, press, text, focus, intents } = start();
  assert.match(text(), /Review only/);
  assert.match(text(), /Package .*@example\/search/);
  assert.match(text(), /Version .*1\.2\.3-beta\.2\+build\.5/);
  assert.match(
    text(),
    /Would run locally .*npx --yes @example\/search@1\.2\.3-beta\.2\+build\.5/,
  );
  assert.match(text(), /Would contact .*tools\.example\.test/);
  assert.match(text(), /Affected tools .*search .*lookup, index/);
  assert.match(text(), /Affected tools .*search-v2 .*lookup/);
  press(tab);
  focus("HTTPS address");
  press(" ");
  const page = () => {
    const lines = screen.render(24);
    assert.ok(lines.every((line) => line.length <= 24));
    assert.match(lines[0], /Row details/);
    return lines
      .filter((line) => line.startsWith("  "))
      .map((line) => line.slice(2))
      .join("");
  };
  const first = page();
  press(tab, enter, enter, " ");
  assert.equal(page(), first);
  let content = first;
  for (let i = 0; i < 4 && !content.includes("last-item"); i++) {
    press("\x1b[6~");
    content += page();
  }
  assert.ok(content.includes(url));
  press("\x1b[H");
  assert.equal(page(), first);
  press(esc);
  assert.match(text(), /^> \[ \] HTTPS address/m);
  focus("Would run locally");
  press(" ");
  assert.match(text(), /npx --yes/);
  press(esc);
  assert.deepEqual(intents, []);
});

test("simulates a refusal separately from an unanswered offer and returns only parsed proposals", () => {
  const input = inventory();
  const before = structuredClone(input);
  const { press, text, focus, intents } = start(input);
  press(tab);
  focus("Simulate refusal of search-v2");
  press(" ");
  assert.match(text(), /search-v2 .*Refused/);
  assert.match(text(), /search .*Unanswered/);
  assert.match(text(), /Remaining belt .*1 skill, 1 tool$/m);
  assert.match(text(), /Skill .*notes/);
  assert.match(text(), /Already present .*local .*read/);
  assert.doesNotMatch(text(), /Already present .*search/);
  press(" ");
  assert.match(text(), /search-v2 .*Unanswered/);
  press(" ", tab, enter);
  assert.match(text(), /Confirm/);
  assert.deepEqual(intents, []);
  press(enter, enter, enter, esc);
  const plan = planServerOffers(
    input.belt.items.filter((item) => item.kind === "tool"),
    input.known,
  );
  const expected = readServerOfferChoices(
    { action: [SERVER_OFFER_REVIEW_ACTION], "offer-1": ["refuse"] },
    plan,
  );
  assert.deepEqual(intents, [
    { type: "review", proposedOnly: true, choices: expected.choices },
  ]);
  assert.deepEqual(input, before);
});

test("an add draft still needs setup and cancellation returns no choices", () => {
  const input = inventory();
  input.belt.items = [
    server("image", { package: "oci:example.test/team/image@2.7.8" }, "lookup"),
  ];
  const { press, text, focus, intents } = start(input);
  assert.match(text(), /docker run --rm -i example\.test\/team\/image:2\.7\.8/);
  press(tab);
  focus("Propose adding image");
  press(" ");
  assert.match(text(), /Needs separate setup/);
  focus("Simulate refusal of image");
  press(" ");
  assert.doesNotMatch(text(), /Needs separate setup/);
  assert.match(text(), /No belt items remain/);
  press(tab, enter, esc);
  assert.deepEqual(intents, []);
  press(esc, esc, enter, enter);
  assert.deepEqual(intents, [{ type: "cancel" }]);
});

test("refresh during inspection retires the old source and keeps only matching proposals after reordering", () => {
  const input = inventory();
  const { screen, press, text, focus, intents } = start(input);
  press(tab);
  focus("Propose adding search-v2");
  press(" ");
  focus("Simulate refusal of search");
  press(" ");
  focus("HTTPS address");
  press(" ");
  assert.ok(text().includes(url));
  input.belt.items[1].url = "https://new.example.test/mcp";
  input.belt.items.reverse();
  screen.refresh(input);
  assert.match(text(), /Review the refreshed offers/);
  assert.ok(!text().includes(url));
  assert.match(text(), /new\.example\.test/);
  assert.match(text(), /search-v2 .*Unanswered/);
  assert.match(text(), /search .*Refused/);
  press(enter, enter);
  assert.deepEqual(intents, []);
  press(tab, tab, enter, enter);
  assert.deepEqual(
    intents[0].choices.map((c) => [c.server, c.decision]),
    [
      ["search-v2", "unanswered"],
      ["search", "refuse"],
    ],
  );
});

test("a changed tool definition cancels a pending return and requires a new proposal", () => {
  const input = inventory();
  const { screen, press, focus, intents } = start(input);
  press(tab);
  focus("Propose adding search");
  press(" ", tab, enter);
  input.belt.items[0].tools[0].fingerprint = `sha256:${"b".repeat(64)}`;
  screen.refresh(input);
  press(enter);
  assert.deepEqual(intents, []);
  press(tab);
  focus("Propose adding search-v2");
  press(" ", tab, enter, enter);
  assert.deepEqual(
    intents[0].choices.map((c) => c.decision),
    ["unanswered", "add"],
  );
});

test("an unknown addressless server is inspectable but has no choice, a known one remains", () => {
  const input = inventory();
  input.belt.items = [
    server("offline", {}, "lookup"),
    server("local", {}, "read"),
  ];
  const { press, text, focus, intents } = start(input);
  assert.match(
    text(),
    /Blocked .*offline .*lookup\) because no package or HTTPS address/i,
  );
  assert.match(text(), /Already present .*local .*read/);
  assert.doesNotMatch(
    text(),
    /Propose adding|Simulate refusal|Would run|Would contact/,
  );
  press(tab);
  focus("Blocked");
  press(" ");
  assert.match(text(), /Row details/);
  press(esc, tab, enter, enter);
  assert.deepEqual(intents, []);
});

test("a blocked name conflict cannot take the place of a withdrawn offer", () => {
  const input = inventory();
  const { screen, press, text, focus, intents } = start(input);
  press(tab);
  focus("Propose adding search");
  press(" ");
  focus("Package");
  press(" ");
  input.known.push({ server: "search", package: "npm:@example/other@1.0.0" });
  screen.refresh(input);
  assert.match(text(), /Blocked .*search .*different address/);
  assert.doesNotMatch(text(), /Propose adding search$/m);
  assert.doesNotMatch(text(), /@example\/search/);
  press(tab);
  focus("Blocked");
  press(" ", enter, enter, esc);
  assert.deepEqual(intents, []);
  focus("Simulate refusal of search-v2");
  press(" ", tab, enter, enter);
  assert.deepEqual(
    intents[0].choices.map(({ index, server, decision }) => [
      index,
      server,
      decision,
    ]),
    [[0, "search-v2", "refuse"]],
  );
});
