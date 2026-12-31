/** Read-only address grouping for the tools in one import preview. */

import type { ImportRow } from "../../core/src/import-preview.ts";
import {
  importPreviewBinding,
  type ImportPreviewResult,
} from "./import-review-screen.ts";

export type ImportServerAddressInventoryTool = {
  /** Zero-based position in the complete preview rows array. */
  rowIndex: number;
  tool: string;
  fingerprint: string;
};

export type ImportServerAddressInventoryServer = {
  name: string;
  tools: ImportServerAddressInventoryTool[];
};

export type ImportServerAddressInventoryGroup = {
  /** Exact nonblank address supplied by the preview; null means addressless. */
  address: string | null;
  servers: ImportServerAddressInventoryServer[];
};

export type ImportServerAddressInventory = {
  previewId: string;
  /** Inspecting this inventory does not approve any item. */
  approval: "none";
  groups: ImportServerAddressInventoryGroup[];
};

function suppliedAddress(address: string | null): string | null {
  return address === null || address.trim().length === 0 ? null : address;
}

/** Group tool rows by exact address while preserving source row positions. */
export function importServerAddressInventory(
  preview: ImportPreviewResult,
): ImportServerAddressInventory {
  const groups: ImportServerAddressInventoryGroup[] = [];
  const addressedGroups = new Map<string, ImportServerAddressInventoryGroup>();
  const addresslessGroups = new Map<
    string,
    ImportServerAddressInventoryGroup
  >();

  for (const [rowIndex, row] of preview.rows.entries()) {
    if (row.kind !== "tool") continue;
    const address = suppliedAddress(row.address);
    let group =
      address === null
        ? addresslessGroups.get(row.server)
        : addressedGroups.get(address);
    if (group === undefined) {
      group = { address, servers: [] };
      groups.push(group);
      if (address === null) addresslessGroups.set(row.server, group);
      else addressedGroups.set(address, group);
    }

    let server = group.servers.find(({ name }) => name === row.server);
    if (server === undefined) {
      server = { name: row.server, tools: [] };
      group.servers.push(server);
    }
    server.tools.push({
      rowIndex,
      tool: row.tool,
      fingerprint: row.fingerprint,
    });
  }

  return {
    previewId: importPreviewBinding(preview),
    approval: "none",
    groups,
  };
}

/** Return the original row only while the inventory's preview binding matches. */
export function resolveImportServerAddressInventoryRow(
  inventory: ImportServerAddressInventory,
  preview: ImportPreviewResult,
  rowIndex: number,
): ImportRow | null {
  if (
    inventory.previewId !== importPreviewBinding(preview) ||
    !Number.isInteger(rowIndex) ||
    rowIndex < 0 ||
    rowIndex >= preview.rows.length
  ) {
    return null;
  }
  return preview.rows[rowIndex] ?? null;
}
