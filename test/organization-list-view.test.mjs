import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import { organizationListView } from "../packages/picker/src/organization-list-view.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

test("empty own organization list states that no provider is automatic", () => {
  const rendered = renderUpdate(organizationListView(noOrganizations));
  assert.match(rendered.main, /no organizations are marked as yours/i);
  assert.match(
    rendered.main,
    /no provider is automatically considered your own/i,
  );
  assert.doesNotMatch(
    rendered.main,
    /membership confirmed|could not be checked/i,
  );
  assert.doesNotMatch(rendered.main, /<form|<button/i);
});

test("mixed membership records show each state and approval scope without actions", () => {
  const records = [
    { login: "confirmed-lab", membership: "confirmed" },
    { login: "unchecked-team", membership: "unchecked" },
  ];
  const rendered = renderUpdate(organizationListView(records));

  assert.match(rendered.main, /confirmed-lab/i);
  assert.match(rendered.main, /membership confirmed/i);
  assert.match(rendered.main, /unchecked-team/i);
  assert.match(rendered.main, /membership could not be checked/i);
  assert.match(rendered.main, /new downloads and updates/i);
  assert.match(rendered.main, /organization approval choice/i);
  assert.doesNotMatch(rendered.main, /<form|<button|name="action"/i);
});

test("rerendering after a record is removed clears its name and warning", () => {
  const records = [
    { login: "confirmed-lab", membership: "confirmed" },
    { login: "unchecked-team", membership: "unchecked" },
  ];
  renderUpdate(organizationListView(records));

  const nextRecords = records.filter(
    (record) => record.login !== "unchecked-team",
  );
  const rendered = renderUpdate(organizationListView(nextRecords));
  assert.match(rendered.main, /confirmed-lab/i);
  assert.doesNotMatch(rendered.main, /unchecked-team|could not be checked/i);
  assert.match(rendered.main, /membership confirmed/i);
});
