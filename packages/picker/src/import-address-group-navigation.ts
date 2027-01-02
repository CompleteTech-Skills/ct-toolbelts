/** Keyboard-accessible navigation over importServerAddressInventory groups. */

import { createHash } from "node:crypto";
import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
  type ImportPreviewResult,
  type ImportReviewActionResult,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  importServerAddressInventory,
  resolveImportServerAddressInventoryRow,
  type ImportServerAddressInventory,
  type ImportServerAddressInventoryGroup,
  type ImportServerAddressInventoryTool,
} from "./import-server-address-inventory.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export const IMPORT_ADDRESS_GROUP_SELECT_ACTION = "import-address-group-select";
export const IMPORT_ADDRESS_GROUP_JUMP_ACTION = "import-address-group-jump";
export const IMPORT_ADDRESS_GROUP_RETURN_ACTION = "import-address-group-return";
export const IMPORT_ADDRESS_GROUP_OVERVIEW_ACTION =
  "import-address-group-overview";

export type ImportAddressNavigationServer = {
  readonly name: string;
  readonly tools: readonly Readonly<ImportServerAddressInventoryTool>[];
};

export type ImportAddressNavigationGroup = {
  /** Deterministic identifier tied to this group's inventory identity. */
  readonly id: string;
  /** One-based position of this group in the inventory. */
  readonly groupPosition: number;
  /** Exact nonblank address from importServerAddressInventory; null means addressless. */
  readonly address: string | null;
  /** Display label distinguishing shared addresses and separate addressless servers. */
  readonly label: string;
  readonly serverCount: number;
  readonly toolCount: number;
  readonly servers: readonly ImportAddressNavigationServer[];
};

export type ImportAddressGroupNavigationOptions = ImportReviewScreenOptions & {
  /** Currently selected address group ID from this preview, if any. */
  selectedGroupId?: string | null;
  /** Zero-based row index of the jumped tool row within the selected group, if any. */
  selectedRowIndex?: number | null;
};

export type ImportAddressGroupNavigationActionResult =
  | ImportReviewActionResult
  | {
      readonly status: "group-selected";
      readonly previewId: string;
      readonly group: ImportAddressNavigationGroup;
      readonly groups: readonly ImportAddressNavigationGroup[];
      readonly view: PickerView;
    }
  | {
      readonly status: "row-selected";
      readonly previewId: string;
      readonly group: ImportAddressNavigationGroup;
      readonly rowIndex: number;
      /** One-based position in the complete preview rows array. */
      readonly rowPosition: number;
      readonly row: Extract<ImportRow, { kind: "tool" }>;
      readonly groups: readonly ImportAddressNavigationGroup[];
      readonly view: PickerView;
    }
  | {
      readonly status: "overview";
      readonly previewId: string;
      readonly groups: readonly ImportAddressNavigationGroup[];
      readonly view: PickerView;
    }
  | {
      readonly status: "refreshed";
      readonly reason: "invalid-group" | "invalid-row";
      readonly message: string;
      readonly view: PickerView;
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function pluralize(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function nonblankSingleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  if (!Array.isArray(entry) || entry.length !== 1) return null;
  const value = entry[0];
  if (typeof value !== "string" || value.trim().length === 0) return null;
  return value;
}

function parseNonNegativeInteger(value: string | null): number | null {
  if (value === null || !/^\d+$/u.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return null;
  return parsed;
}

function resolvePreviewId(
  preview: ImportPreviewResult,
  options?: ImportReviewScreenOptions,
): string {
  if (options?.previewId !== undefined && options.previewId.trim().length > 0) {
    return options.previewId;
  }
  return importPreviewBinding(preview);
}

function groupLabel(group: ImportServerAddressInventoryGroup): string {
  if (group.address !== null) {
    return cleanText(group.address);
  }
  const serverNames = group.servers
    .map((server) => cleanText(server.name))
    .join(", ");
  return serverNames.length > 0
    ? `Address not provided (${serverNames})`
    : "Address not provided";
}

function groupIdFor(
  previewBinding: string,
  groupPosition: number,
  group: ImportServerAddressInventoryGroup,
): string {
  const hash = createHash("sha256")
    .update(previewBinding)
    .update("\0")
    .update(String(groupPosition))
    .update("\0")
    .update(group.address ?? "addressless");
  for (const server of group.servers) {
    hash.update("\0").update("server").update("\0").update(server.name);
    for (const tool of server.tools) {
      hash
        .update("\0")
        .update(String(tool.rowIndex))
        .update("\0")
        .update(tool.tool)
        .update("\0")
        .update(tool.fingerprint);
    }
  }
  return hash.digest("hex");
}

function toNavigationGroups(
  inventory: ImportServerAddressInventory,
): readonly ImportAddressNavigationGroup[] {
  return Object.freeze(
    inventory.groups.map((group, index) => {
      const groupPosition = index + 1;
      const servers: readonly ImportAddressNavigationServer[] = Object.freeze(
        group.servers.map((server) =>
          Object.freeze({
            name: server.name,
            tools: Object.freeze(
              server.tools.map((tool) => Object.freeze({ ...tool })),
            ),
          }),
        ),
      );
      const toolCount = servers.reduce(
        (sum, server) => sum + server.tools.length,
        0,
      );
      return Object.freeze({
        id: groupIdFor(inventory.previewId, groupPosition, group),
        groupPosition,
        address: group.address,
        label: groupLabel(group),
        serverCount: servers.length,
        toolCount,
        servers,
      });
    }),
  );
}

/** Build ordered keyboard-navigation groups from importServerAddressInventory. */
export function buildImportAddressNavigationGroups(
  preview: ImportPreviewResult,
): readonly ImportAddressNavigationGroup[] {
  return toNavigationGroups(importServerAddressInventory(preview));
}

function findToolInGroup(
  group: ImportAddressNavigationGroup,
  rowIndex: number,
): {
  server: ImportAddressNavigationServer;
  tool: Readonly<ImportServerAddressInventoryTool>;
} | null {
  for (const server of group.servers) {
    for (const tool of server.tools) {
      if (tool.rowIndex === rowIndex) {
        return { server, tool };
      }
    }
  }
  return null;
}

function renderSelectedRowPanel(
  preview: ImportPreviewResult,
  group: ImportAddressNavigationGroup,
  totalGroups: number,
  rowIndex: number,
  row: Extract<ImportRow, { kind: "tool" }>,
  previewId: string,
): ViewElement {
  const rowPosition = rowIndex + 1;
  const totalRows = preview.rows.length;
  const beltVersion = cleanText(preview.belt.version);
  const addressText =
    row.address === null || row.address.trim().length === 0
      ? "Address not provided"
      : cleanText(row.address);

  return el(
    "div",
    { "aria-label": "Selected tool row position" },
    el(
      "h4",
      { id: "selected-address-row", tabindex: "-1" },
      `Preview row ${rowPosition} of ${totalRows}: ${cleanText(row.tool)} on ${cleanText(row.server)}`,
    ),
    el(
      "dl",
      {},
      el("dt", {}, "Belt"),
      el("dd", {}, `${cleanText(preview.belt.name)} version ${beltVersion}`),
      el("dt", {}, "Address group"),
      el(
        "dd",
        {},
        `${group.groupPosition} of ${totalGroups}: `,
        el("code", {}, group.label),
      ),
      el("dt", {}, "Server"),
      el("dd", {}, cleanText(row.server)),
      el("dt", {}, "Tool"),
      el("dd", {}, cleanText(row.tool)),
      el("dt", {}, "Address"),
      el("dd", {}, addressText),
      el("dt", {}, "Fingerprint"),
      el("dd", {}, el("code", {}, cleanText(row.fingerprint))),
      el("dt", {}, "Review position"),
      el("dd", {}, `Preview row ${rowPosition} of ${totalRows}`),
    ),
    actionForm(
      IMPORT_ADDRESS_GROUP_RETURN_ACTION,
      { previewId, groupId: group.id },
      el(
        "button",
        { type: "submit", id: "address-group-return-button" },
        `Return to address group ${group.groupPosition}: ${group.label}`,
      ),
    ),
    actionForm(
      IMPORT_ADDRESS_GROUP_OVERVIEW_ACTION,
      { previewId },
      el(
        "button",
        { type: "submit", id: "address-group-overview-button" },
        "Return to address groups",
      ),
    ),
  );
}

function renderSelectedGroupPanel(
  preview: ImportPreviewResult,
  group: ImportAddressNavigationGroup,
  totalGroups: number,
  selectedRowIndex: number | null,
  previewId: string,
): ViewElement {
  const totalRows = preview.rows.length;
  const beltVersion = cleanText(preview.belt.version);

  const serverItems: ViewNode[] = group.servers.map((server) =>
    el(
      "li",
      {},
      el(
        "h5",
        {},
        `Server: ${cleanText(server.name)} (${pluralize(server.tools.length, "tool", "tools")})`,
      ),
      el(
        "ul",
        {},
        ...server.tools.map((tool) => {
          const rowPosition = tool.rowIndex + 1;
          const isCurrentRow = selectedRowIndex === tool.rowIndex;
          const buttonAttrs: Record<string, string | true> = {
            type: "submit",
            id: `address-group-jump-${group.groupPosition}-${rowPosition}`,
          };
          if (isCurrentRow) {
            buttonAttrs["aria-current"] = "true";
          }
          const buttonLabel = isCurrentRow
            ? `Viewing preview row ${rowPosition} of ${totalRows}: ${cleanText(tool.tool)}`
            : `Jump to preview row ${rowPosition} of ${totalRows}: ${cleanText(tool.tool)}`;

          return el(
            "li",
            {},
            el(
              "span",
              {},
              `Row ${rowPosition} of ${totalRows}: `,
              el("code", {}, cleanText(tool.tool)),
              " (fingerprint ",
              el("code", {}, cleanText(tool.fingerprint)),
              ") ",
            ),
            actionForm(
              IMPORT_ADDRESS_GROUP_JUMP_ACTION,
              {
                previewId,
                groupId: group.id,
                rowIndex: String(tool.rowIndex),
              },
              el("button", buttonAttrs, buttonLabel),
            ),
          );
        }),
      ),
    ),
  );

  return el(
    "div",
    { "aria-label": "Selected address group details" },
    el(
      "h4",
      { id: "selected-address-group", tabindex: "-1" },
      `Address group ${group.groupPosition} of ${totalGroups}: ${group.label}`,
    ),
    el(
      "p",
      {},
      `Belt ${cleanText(preview.belt.name)} version ${beltVersion}: ${pluralize(group.serverCount, "server", "servers")}, ${pluralize(group.toolCount, "tool", "tools")}.`,
    ),
    el("ul", {}, ...serverItems),
    actionForm(
      IMPORT_ADDRESS_GROUP_OVERVIEW_ACTION,
      { previewId },
      el(
        "button",
        { type: "submit", id: "address-group-overview-button" },
        "Return to address groups",
      ),
    ),
  );
}

function renderGroupListItem(
  group: ImportAddressNavigationGroup,
  totalGroups: number,
  selectedGroupId: string | null,
  previewId: string,
): ViewNode {
  const isSelected = selectedGroupId === group.id;
  const buttonAttrs: Record<string, string | true> = {
    type: "submit",
    id: `address-group-select-${group.groupPosition}`,
  };
  if (isSelected) {
    buttonAttrs["aria-current"] = "true";
  }

  return el(
    "li",
    {},
    el(
      "span",
      {},
      `Group ${group.groupPosition} of ${totalGroups}: `,
      el("code", {}, group.label),
      ` (${pluralize(group.serverCount, "server", "servers")}, ${pluralize(group.toolCount, "tool", "tools")}) `,
    ),
    actionForm(
      IMPORT_ADDRESS_GROUP_SELECT_ACTION,
      { previewId, groupId: group.id },
      el(
        "button",
        buttonAttrs,
        isSelected
          ? `Viewing group ${group.groupPosition}: ${group.label}`
          : `Inspect group ${group.groupPosition}: ${group.label}`,
      ),
    ),
  );
}

function renderAddressGroupsSection(
  preview: ImportPreviewResult,
  groups: readonly ImportAddressNavigationGroup[],
  selectedGroup: ImportAddressNavigationGroup | null,
  selectedRow: {
    rowIndex: number;
    row: Extract<ImportRow, { kind: "tool" }>;
  } | null,
  previewId: string,
): ViewElement {
  const children: ViewNode[] = [
    el("h3", { id: "address-groups-heading" }, "Tool address groups"),
    el(
      "p",
      {},
      `Browse ${pluralize(groups.length, "address group", "address groups")} from this preview without downloading, installing, or approving anything. Version ${cleanText(preview.belt.version)} remains bound to this preview.`,
    ),
    el(
      "ul",
      {},
      ...groups.map((group) =>
        renderGroupListItem(
          group,
          groups.length,
          selectedGroup?.id ?? null,
          previewId,
        ),
      ),
    ),
  ];

  if (selectedGroup !== null && selectedRow !== null) {
    children.push(
      renderSelectedRowPanel(
        preview,
        selectedGroup,
        groups.length,
        selectedRow.rowIndex,
        selectedRow.row,
        previewId,
      ),
    );
  } else if (selectedGroup !== null) {
    children.push(
      renderSelectedGroupPanel(
        preview,
        selectedGroup,
        groups.length,
        null,
        previewId,
      ),
    );
  }

  return el(
    "section",
    { "aria-labelledby": "address-groups-heading" },
    ...children,
  );
}

function isPreviewItemsHeading(node: ViewNode): boolean {
  if (typeof node === "string") return false;
  if (node.tag !== "h3") return false;
  const first = node.children[0];
  return typeof first === "string" && first.startsWith("Preview items (");
}

function isFormNode(node: ViewNode): boolean {
  return typeof node !== "string" && node.tag === "form";
}

function highlightPreviewRow(
  nodes: readonly ViewNode[],
  rowPosition: number,
): readonly ViewNode[] {
  return nodes.map((node) => {
    if (typeof node === "string" || node.tag !== "table") return node;
    return {
      ...node,
      children: node.children.map((child) => {
        if (typeof child === "string" || child.tag !== "tbody") return child;
        return {
          ...child,
          children: child.children.map((rowNode, index) => {
            if (typeof rowNode === "string" || index + 1 !== rowPosition) {
              return rowNode;
            }
            return {
              ...rowNode,
              attrs: {
                ...rowNode.attrs,
                id: `preview-row-${rowPosition}`,
                tabindex: "-1",
                "aria-current": "true",
              },
            };
          }),
        };
      }),
    };
  });
}

/**
 * Render an ImportResult with keyboard-accessible navigation over
 * importServerAddressInventory groups while preserving the full ordered preview,
 * version details, and continue/cancel controls.
 */
export function importAddressGroupNavigationView(
  result: ImportResult,
  options?: ImportAddressGroupNavigationOptions,
): PickerView {
  const baseView = importReviewView(result, options);
  if (result.status !== "preview") {
    return baseView;
  }

  const inventory = importServerAddressInventory(result);
  const groups = toNavigationGroups(inventory);
  if (groups.length === 0) {
    return baseView;
  }

  const previewId = resolvePreviewId(result, options);
  const selectedGroup =
    typeof options?.selectedGroupId === "string" &&
    options.selectedGroupId.trim().length > 0
      ? (groups.find((group) => group.id === options.selectedGroupId) ?? null)
      : null;

  let selectedRow: {
    rowIndex: number;
    row: Extract<ImportRow, { kind: "tool" }>;
  } | null = null;

  if (
    selectedGroup !== null &&
    typeof options?.selectedRowIndex === "number" &&
    Number.isInteger(options.selectedRowIndex)
  ) {
    const member = findToolInGroup(selectedGroup, options.selectedRowIndex);
    const resolved =
      member !== null
        ? resolveImportServerAddressInventoryRow(
            inventory,
            result,
            options.selectedRowIndex,
          )
        : null;
    if (resolved !== null && resolved.kind === "tool") {
      selectedRow = { rowIndex: options.selectedRowIndex, row: resolved };
    }
  }

  const section = renderAddressGroupsSection(
    result,
    groups,
    selectedGroup,
    selectedRow,
    previewId,
  );

  const baseBody =
    selectedRow !== null
      ? highlightPreviewRow(baseView.body, selectedRow.rowIndex + 1)
      : baseView.body;
  const body = [...baseBody];
  let insertAt = body.findIndex(isPreviewItemsHeading);
  if (insertAt < 0) {
    insertAt = body.findIndex(isFormNode);
  }
  if (insertAt < 0) {
    insertAt = body.length;
  }
  body.splice(insertAt, 0, section);

  const beltName = cleanText(result.belt.name);
  const beltVersion = cleanText(result.belt.version);
  let announcement = baseView.announcement;

  if (selectedGroup !== null && selectedRow !== null) {
    const rowPosition = selectedRow.rowIndex + 1;
    announcement = `Preview row ${rowPosition} of ${result.rows.length}: tool ${cleanText(selectedRow.row.tool)} on server ${cleanText(selectedRow.row.server)} from group ${selectedGroup.groupPosition} of ${groups.length} (${selectedGroup.label}) in ${beltName} version ${beltVersion}.`;
  } else if (selectedGroup !== null) {
    announcement = `Address group ${selectedGroup.groupPosition} of ${groups.length}: ${selectedGroup.label} in ${beltName} version ${beltVersion} (${pluralize(selectedGroup.serverCount, "server", "servers")}, ${pluralize(selectedGroup.toolCount, "tool", "tools")}).`;
  }

  return {
    title: baseView.title,
    body,
    announcement,
  };
}

/**
 * Handle address-group selection, row jump, return, and overview actions while
 * preserving importPreviewBinding checks and delegating continue/cancel actions
 * to readImportReviewAction.
 */
export function readImportAddressGroupNavigationAction(
  values: ActionValues,
  result: ImportResult,
  options?: ImportAddressGroupNavigationOptions,
): ImportAddressGroupNavigationActionResult {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const delegated = readImportReviewAction(values, result, options);
    if (delegated.status === "refreshed") {
      return {
        ...delegated,
        view: importAddressGroupNavigationView(result, {
          ...options,
          selectedGroupId: null,
          selectedRowIndex: null,
          notice: delegated.message,
        }),
      };
    }
    return delegated;
  }

  const action = nonblankSingleValue(values, "action");
  if (
    action === IMPORT_REVIEW_CONTINUE_ACTION ||
    action === IMPORT_REVIEW_CANCEL_ACTION
  ) {
    const delegated = readImportReviewAction(values, result, options);
    if (delegated.status === "continue") {
      return delegated;
    }
    return {
      ...delegated,
      view: importAddressGroupNavigationView(result, {
        ...options,
        selectedGroupId: null,
        selectedRowIndex: null,
        notice: delegated.message,
      }),
    };
  }

  if (
    action !== IMPORT_ADDRESS_GROUP_SELECT_ACTION &&
    action !== IMPORT_ADDRESS_GROUP_JUMP_ACTION &&
    action !== IMPORT_ADDRESS_GROUP_RETURN_ACTION &&
    action !== IMPORT_ADDRESS_GROUP_OVERVIEW_ACTION
  ) {
    const message = "The submitted action is not valid.";
    return {
      status: "refreshed",
      reason: "invalid-action",
      message,
      view: importAddressGroupNavigationView(result, {
        ...options,
        selectedGroupId: null,
        selectedRowIndex: null,
        notice: message,
      }),
    };
  }

  if (result.status !== "preview") {
    const message = "Only a valid import preview can navigate address groups.";
    return {
      status: "refreshed",
      reason: "not-previewable",
      message,
      view: importReviewView(result, { ...options, notice: message }),
    };
  }

  const expectedId = resolvePreviewId(result, options);
  const submittedId = nonblankSingleValue(values, "previewId");
  if (submittedId === null || submittedId !== expectedId) {
    const message =
      "This action does not match the current preview. Review the list again before continuing.";
    return {
      status: "refreshed",
      reason: "invalid-preview-binding",
      message,
      view: importAddressGroupNavigationView(result, {
        ...options,
        selectedGroupId: null,
        selectedRowIndex: null,
        notice: message,
      }),
    };
  }

  const inventory = importServerAddressInventory(result);
  const groups = toNavigationGroups(inventory);

  if (action === IMPORT_ADDRESS_GROUP_OVERVIEW_ACTION) {
    const notice = `Returned to address groups for ${cleanText(result.belt.name)} version ${cleanText(result.belt.version)}.`;
    return {
      status: "overview",
      previewId: expectedId,
      groups,
      view: importAddressGroupNavigationView(result, {
        ...options,
        selectedGroupId: null,
        selectedRowIndex: null,
        notice,
      }),
    };
  }

  const requestedGroupId = nonblankSingleValue(values, "groupId");
  const group =
    requestedGroupId !== null
      ? (groups.find((entry) => entry.id === requestedGroupId) ?? null)
      : null;

  if (group === null) {
    const message =
      "The selected address group is not in the current preview. Choose a group from the updated list.";
    return {
      status: "refreshed",
      reason: "invalid-group",
      message,
      view: importAddressGroupNavigationView(result, {
        ...options,
        selectedGroupId: null,
        selectedRowIndex: null,
        notice: message,
      }),
    };
  }

  if (
    action === IMPORT_ADDRESS_GROUP_SELECT_ACTION ||
    action === IMPORT_ADDRESS_GROUP_RETURN_ACTION
  ) {
    const notice =
      action === IMPORT_ADDRESS_GROUP_RETURN_ACTION
        ? `Returned to address group ${group.groupPosition} of ${groups.length}: ${group.label}.`
        : null;
    return {
      status: "group-selected",
      previewId: expectedId,
      group,
      groups,
      view: importAddressGroupNavigationView(result, {
        ...options,
        selectedGroupId: group.id,
        selectedRowIndex: null,
        notice,
      }),
    };
  }

  const rowIndex = parseNonNegativeInteger(
    nonblankSingleValue(values, "rowIndex"),
  );
  const member = rowIndex !== null ? findToolInGroup(group, rowIndex) : null;
  const resolved =
    rowIndex !== null && member !== null
      ? resolveImportServerAddressInventoryRow(inventory, result, rowIndex)
      : null;

  if (rowIndex === null || resolved === null || resolved.kind !== "tool") {
    const message =
      "The selected tool row is not in this address group for the current preview.";
    return {
      status: "refreshed",
      reason: "invalid-row",
      message,
      view: importAddressGroupNavigationView(result, {
        ...options,
        selectedGroupId: group.id,
        selectedRowIndex: null,
        notice: message,
      }),
    };
  }

  return {
    status: "row-selected",
    previewId: expectedId,
    group,
    rowIndex,
    rowPosition: rowIndex + 1,
    row: resolved,
    groups,
    view: importAddressGroupNavigationView(result, {
      ...options,
      selectedGroupId: group.id,
      selectedRowIndex: rowIndex,
    }),
  };
}

export { importPreviewBinding };
