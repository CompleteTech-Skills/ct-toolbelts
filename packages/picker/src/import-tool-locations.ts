/** Read-only locations for tool names repeated across import servers. */

import type { ImportRow } from "../../core/src/import-preview.ts";
import { el, type ViewNode } from "./picker-view.ts";

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function displayAddress(address: string | null): string {
  return address === null || address.trim().length === 0
    ? "Address not provided"
    : cleanText(address);
}

type ToolLocation = {
  rowIndex: number;
  server: string;
  address: string | null;
  fingerprint: string;
};

/** Show every occurrence of names that appear on more than one server. */
export function importToolLocationsSection(
  rows: readonly ImportRow[],
): ViewNode | null {
  const locationsByName = new Map<string, ToolLocation[]>();
  for (const [rowIndex, row] of rows.entries()) {
    if (row.kind !== "tool") continue;
    const locations = locationsByName.get(row.tool) ?? [];
    locations.push({
      rowIndex,
      server: row.server,
      address: row.address,
      fingerprint: row.fingerprint,
    });
    locationsByName.set(row.tool, locations);
  }

  const repeated = [...locationsByName.entries()].filter(([, locations]) => {
    return new Set(locations.map(({ server }) => server)).size > 1;
  });
  if (repeated.length === 0) return null;

  return el(
    "section",
    {},
    el("h3", {}, "Repeated tool names across servers"),
    el(
      "p",
      {},
      "Each entry points to its original preview row. This list is read-only.",
    ),
    ...repeated.map(([tool, locations]) =>
      el(
        "section",
        {},
        el("h4", {}, cleanText(tool)),
        el(
          "ol",
          {},
          ...locations.map(({ rowIndex, server, address, fingerprint }) =>
            el(
              "li",
              {},
              el(
                "dl",
                {},
                el("dt", {}, "Preview row"),
                el("dd", {}, String(rowIndex + 1)),
                el("dt", {}, "Server"),
                el("dd", {}, cleanText(server)),
                el("dt", {}, "Address"),
                el("dd", {}, displayAddress(address)),
                el("dt", {}, "Fingerprint"),
                el("dd", {}, el("code", {}, cleanText(fingerprint))),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}
