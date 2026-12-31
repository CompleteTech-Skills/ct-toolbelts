import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { serverOfferSourceIdentity } from "../packages/picker/src/server-offer-details.ts";
import { serverOfferExecutionSummary } from "../packages/picker/src/server-offer-execution-summary.ts";

function choiceFor(offer, index, decision) {
  return {
    index,
    server: offer.server,
    kind: offer.kind,
    source: serverOfferSourceIdentity(offer),
    decision,
  };
}

test("separates program launches and HTTPS contacts with exact details and repeated tool names", () => {
  const offers = [
    {
      server: "local-files",
      kind: "runs-program",
      package: "@example/files",
      version: "1.4.2",
      command: ["npx", "--yes", "@example/files@1.4.2"],
      tools: ["read_file", "read_file", "list_dir"],
    },
    {
      server: "remote-docs",
      kind: "contacts-address",
      url: "https://docs.example.test/mcp?v=2",
      host: "docs.example.test",
      tools: ["search_docs", "search_docs"],
    },
  ];
  const choices = [
    choiceFor(offers[0], 0, "add"),
    choiceFor(offers[1], 1, "refuse"),
  ];

  const summary = serverOfferExecutionSummary(offers, choices);
  assert.equal(summary.readOnly, true);
  assert.equal(summary.proposedOnly, true);
  assert.deepEqual(summary.counts, {
    total: 2,
    proposedAdd: 1,
    refused: 1,
    unanswered: 0,
    programLaunches: 1,
    addressContacts: 1,
    staleChoicesIgnored: 0,
  });
  assert.deepEqual(summary.sharedDestinations, []);
  assert.equal(summary.programLaunches.length, 1);
  assert.equal(summary.addressContacts.length, 1);
  assert.deepEqual(summary.programLaunches[0].tools, [
    "read_file",
    "read_file",
    "list_dir",
  ]);
  assert.deepEqual(summary.addressContacts[0].tools, [
    "search_docs",
    "search_docs",
  ]);
  assert.equal(summary.programLaunches[0].status, "proposed-add");
  assert.equal(summary.addressContacts[0].status, "refused");

  const html = renderNodes(summary.view.body);
  const programStart = html.indexOf("<h2>Proposed program launches</h2>");
  const contactStart = html.indexOf("<h2>Proposed HTTPS address contacts</h2>");
  assert.ok(programStart >= 0 && contactStart > programStart);

  const programSection = html.slice(programStart, contactStart);
  const contactSection = html.slice(contactStart);

  assert.match(programSection, /<code>@example\/files<\/code>/);
  assert.match(programSection, /<code>1\.4\.2<\/code>/);
  assert.match(
    programSection,
    /Proposed to add \(program not yet run or installed\)/,
  );
  assert.equal(
    (programSection.match(/<code>read_file<\/code>/g) ?? []).length,
    2,
  );
  assert.doesNotMatch(programSection, /docs\.example\.test/);

  assert.match(
    contactSection,
    /<code>https:\/\/docs\.example\.test\/mcp\?v=2<\/code>/,
  );
  assert.match(contactSection, /Refused \(explicitly declined\)/);
  assert.equal(
    (contactSection.match(/<code>search_docs<\/code>/g) ?? []).length,
    2,
  );
  assert.doesNotMatch(contactSection, /@example\/files/);

  // Strictly read-only: no interactive controls, scripts, or clickable links.
  assert.doesNotMatch(html, /<form|<button|<input|<select|<script|<a\s/i);
  assert.match(
    html,
    /Read-only preview\. Nothing is installed, executed, or contacted, no credentials are collected, and no settings are changed\./,
  );
});

test("distinguishes unanswered offers from explicit refusals when two servers share a destination", () => {
  const sharedUrl = "https://shared.example.test/mcp";
  const offers = [
    {
      server: "shared-a",
      kind: "contacts-address",
      url: sharedUrl,
      host: "shared.example.test",
      tools: ["alpha"],
    },
    {
      server: "shared-b",
      kind: "contacts-address",
      url: sharedUrl,
      host: "shared.example.test",
      tools: ["beta"],
    },
    {
      server: "shared-c",
      kind: "contacts-address",
      url: sharedUrl,
      host: "shared.example.test",
      tools: ["gamma"],
    },
  ];
  const choices = [
    choiceFor(offers[0], 0, "refuse"),
    choiceFor(offers[2], 2, "add"),
  ];

  const summary = serverOfferExecutionSummary(offers, choices);
  assert.deepEqual(summary.counts, {
    total: 3,
    proposedAdd: 1,
    refused: 1,
    unanswered: 1,
    programLaunches: 0,
    addressContacts: 3,
    staleChoicesIgnored: 0,
  });
  assert.deepEqual(summary.sharedDestinations, [sharedUrl]);
  assert.equal(summary.addressContacts[0].status, "refused");
  assert.equal(summary.addressContacts[1].status, "unanswered");
  assert.equal(summary.addressContacts[2].status, "proposed-add");

  const html = renderNodes(summary.view.body);
  assert.match(html, /Multiple servers share a destination\./);
  assert.match(
    html,
    /Offer 1: shared-a[\s\S]*Refused \(explicitly declined\)[\s\S]*<code>alpha<\/code>/,
  );
  assert.match(
    html,
    /Offer 2: shared-b[\s\S]*Unanswered \(no choice recorded\)[\s\S]*<code>beta<\/code>/,
  );
  assert.match(
    html,
    /Offer 3: shared-c[\s\S]*Proposed to add \(address not yet contacted\)[\s\S]*<code>gamma<\/code>/,
  );
});

test("changed choices update the preview without mutating previous inputs or results", () => {
  const offers = [
    {
      server: "tool-runner",
      kind: "runs-program",
      package: "@example/runner",
      version: "0.9.0",
      command: ["npx", "--yes", "@example/runner@0.9.0"],
      tools: ["run_check"],
    },
  ];
  const initialChoices = [choiceFor(offers[0], 0, "add")];
  const first = serverOfferExecutionSummary(offers, initialChoices);

  const updatedChoices = [choiceFor(offers[0], 0, "refuse")];
  const second = serverOfferExecutionSummary(offers, updatedChoices);
  const third = serverOfferExecutionSummary(offers);

  assert.equal(first.programLaunches[0].status, "proposed-add");
  assert.equal(second.programLaunches[0].status, "refused");
  assert.equal(third.programLaunches[0].status, "unanswered");
  assert.equal(first.counts.proposedAdd, 1);
  assert.equal(second.counts.refused, 1);
  assert.equal(third.counts.unanswered, 1);
  assert.equal(initialChoices[0].decision, "add");
  assert.equal(updatedChoices[0].decision, "refuse");
});

test("stale selections cannot be presented as decisions for changed or new offers", () => {
  const oldProgram = {
    server: "runner",
    kind: "runs-program",
    package: "@example/runner",
    version: "1.0.0",
    command: ["npx", "--yes", "@example/runner@1.0.0"],
    tools: ["run"],
  };
  const newProgramVersion = {
    ...oldProgram,
    version: "1.0.1",
    command: ["npx", "--yes", "@example/runner@1.0.1"],
  };
  const newProgramTools = {
    ...oldProgram,
    tools: ["run", "write_file"],
  };
  const oldRemote = {
    server: "remote",
    kind: "contacts-address",
    url: "https://old.example.test/mcp",
    host: "old.example.test",
    tools: ["fetch"],
  };
  const newRemote = {
    ...oldRemote,
    url: "https://new.example.test/mcp",
    host: "new.example.test",
  };
  const renamedServer = {
    ...oldRemote,
    server: "remote-v2",
  };

  const staleCases = [
    {
      label: "changed version",
      offers: [newProgramVersion],
      choices: [choiceFor(oldProgram, 0, "add")],
    },
    {
      label: "changed tools",
      offers: [newProgramTools],
      choices: [choiceFor(oldProgram, 0, "add")],
    },
    {
      label: "changed HTTPS URL",
      offers: [newRemote],
      choices: [choiceFor(oldRemote, 0, "add")],
    },
    {
      label: "renamed server",
      offers: [renamedServer],
      choices: [choiceFor(oldRemote, 0, "refuse")],
    },
    {
      label: "shifted index",
      offers: [oldProgram, oldRemote],
      choices: [choiceFor(oldRemote, 0, "add")],
    },
    {
      label: "duplicate conflicting choices",
      offers: [oldProgram],
      choices: [
        choiceFor(oldProgram, 0, "add"),
        choiceFor(oldProgram, 0, "refuse"),
      ],
    },
    {
      label: "invalid decision value",
      offers: [oldProgram],
      choices: [choiceFor(oldProgram, 0, "always-allow")],
    },
  ];

  for (const item of staleCases) {
    const summary = serverOfferExecutionSummary(item.offers, item.choices);
    assert.equal(summary.counts.proposedAdd, 0, item.label);
    assert.equal(summary.counts.refused, 0, item.label);
    assert.equal(summary.counts.unanswered, item.offers.length, item.label);
    assert.ok(summary.counts.staleChoicesIgnored >= 1, item.label);
    const html = renderNodes(summary.view.body);
    assert.match(
      html,
      /stale or conflicting selection|did not match this offer and was ignored/i,
      item.label,
    );
  }

  // Extra orphaned choice beyond the offer list is ignored and counted.
  const orphaned = serverOfferExecutionSummary(
    [oldProgram],
    [choiceFor(oldProgram, 0, "add"), choiceFor(oldRemote, 1, "add")],
  );
  assert.equal(orphaned.counts.proposedAdd, 1);
  assert.equal(orphaned.counts.staleChoicesIgnored, 1);
});

test("handles empty offer list and sanitizes control and HTML characters", () => {
  const empty = serverOfferExecutionSummary([]);
  assert.deepEqual(empty.counts, {
    total: 0,
    proposedAdd: 0,
    refused: 0,
    unanswered: 0,
    programLaunches: 0,
    addressContacts: 0,
    staleChoicesIgnored: 0,
  });
  const emptyHtml = renderNodes(empty.view.body);
  assert.equal((emptyHtml.match(/<p>None\.<\/p>/g) ?? []).length, 2);

  const sanitized = serverOfferExecutionSummary([
    {
      server: "srv\u202e<tag>",
      kind: "runs-program",
      package: "@scope/pkg\u0007",
      version: "1.0.0\u0000",
      command: ["run\u0000", "<script>"],
      tools: ["tool\u202e\"'&"],
    },
  ]);
  const html = renderNodes(sanitized.view.body);
  assert.equal(html.includes("\u202e"), false);
  assert.equal(html.includes("\u0007"), false);
  assert.equal(html.includes("\u0000"), false);
  assert.match(html, /&lt;tag&gt;/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /&quot;&#39;&amp;/);
});
