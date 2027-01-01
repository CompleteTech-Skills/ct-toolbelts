import assert from "node:assert/strict";
import test from "node:test";
import { summarizeConnectorTotalHistory } from "../packages/core/src/connector-total-history.ts";

const listing = (name) => ({
  source: "synthetic.example",
  name,
  listingUrl: `https://example.test/${name}`,
  scores: [],
});
const page = (results, { total, dropped = 0, more = false } = {}) => ({
  ok: true,
  results,
  dropped,
  more,
  ...(total === undefined ? {} : { total }),
});
const interrupted = {
  ok: false,
  kind: "offline",
  message: "synthetic interruption",
};

test("keeps absent totals, exact zero, empty final pages, dropped rows, and count changes distinct", () => {
  const summary = summarizeConnectorTotalHistory([
    {
      query: "alpha",
      page: 1,
      result: page([listing("a")], {
        total: { count: 5, exact: false },
        dropped: 2,
        more: true,
      }),
    },
    {
      query: "alpha",
      page: 2,
      result: page([], { total: { count: 0, exact: true } }),
    },
    { query: "beta", page: 1, result: page([], { more: false }) },
  ]);

  assert.deepEqual(summary, [
    {
      query: "alpha",
      pages: [
        {
          page: 1,
          total: { count: 5, exact: false },
          returned: 1,
          dropped: 2,
          more: true,
        },
        {
          page: 2,
          total: { count: 0, exact: true },
          returned: 0,
          dropped: 0,
          more: false,
        },
      ],
      changes: [
        {
          page: 2,
          kind: "revised",
          previous: { count: 5, exact: false },
          current: { count: 0, exact: true },
        },
        {
          page: 2,
          kind: "became-exact",
          previous: { count: 5, exact: false },
          current: { count: 0, exact: true },
        },
      ],
    },
    {
      query: "beta",
      pages: [{ page: 1, total: null, returned: 0, dropped: 0, more: false }],
      changes: [],
    },
  ]);
});

test("does not infer missing listings or report an interrupted replay as a total revision", () => {
  const summary = summarizeConnectorTotalHistory([
    {
      query: "q",
      page: 1,
      result: page([listing("a")], {
        total: { count: 10, exact: false },
        more: true,
      }),
    },
    { query: "q", page: 2, result: interrupted },
  ]);
  assert.deepEqual(summary, [
    {
      query: "q",
      pages: [
        {
          page: 1,
          total: { count: 10, exact: false },
          returned: 1,
          dropped: 0,
          more: true,
        },
        { page: 2, total: null, returned: null, dropped: null, more: null },
      ],
      changes: [],
    },
  ]);
});

test("keeps interleaved query histories independent and observes exactification", () => {
  const summary = summarizeConnectorTotalHistory([
    {
      query: "first",
      page: 1,
      result: page([], { total: { count: 3, exact: false }, more: true }),
    },
    {
      query: "second",
      page: 1,
      result: page([], { total: { count: 8, exact: false }, more: true }),
    },
    {
      query: "first",
      page: 2,
      result: page([], { total: { count: 3, exact: true } }),
    },
    {
      query: "second",
      page: 2,
      result: page([], { total: { count: 7, exact: false }, more: true }),
    },
  ]);
  assert.deepEqual(summary[0].changes, [
    {
      page: 2,
      kind: "became-exact",
      previous: { count: 3, exact: false },
      current: { count: 3, exact: true },
    },
  ]);
  assert.deepEqual(summary[1].changes, [
    {
      page: 2,
      kind: "revised",
      previous: { count: 8, exact: false },
      current: { count: 7, exact: false },
    },
  ]);
});
