import type { BeltOrigin } from "../../core/src/belt-library.ts";
import type {
  Belt,
  BeltTool,
  ToolServerItem,
} from "../../core/src/belt-reader.ts";
import {
  compareLibraryOriginCopies,
  type LibraryCopyComparisonHandle,
  type LibraryOriginCopyComparison,
  type LibraryOriginCopyState,
} from "../../core/src/library-origin-copy-comparison.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type CopyIdentityRow = {
  readonly origin: BeltOrigin;
  readonly id: string;
  readonly status: LibraryOriginCopyState["status"];
  readonly name?: string;
  readonly version?: string;
  readonly storedAt?: string;
  readonly reason?: string;
};

export type ChangedToolFingerprint = {
  readonly name: string;
  readonly savedFingerprint: string;
  readonly importedFingerprint: string;
};

export type ServerToolDifference = {
  readonly server: string;
  readonly presence: "both" | "saved-only" | "imported-only";
  readonly savedPackage?: string;
  readonly importedPackage?: string;
  readonly savedUrl?: string;
  readonly importedUrl?: string;
  readonly addedInImported: readonly BeltTool[];
  readonly removedFromImported: readonly BeltTool[];
  readonly changedFingerprints: readonly ChangedToolFingerprint[];
  readonly unchangedTools: readonly BeltTool[];
  readonly orderChanged: boolean;
  readonly hasDifferences: boolean;
};

export type LibrarySameLabelCopyComparison = {
  readonly name: string;
  readonly sameLabelAndVersion: boolean;
  readonly sameTimestamp: boolean;
  readonly comparison: LibraryOriginCopyComparison;
  readonly copies: readonly [CopyIdentityRow, CopyIdentityRow];
  readonly servers: readonly ServerToolDifference[];
  readonly hasServerDifferences: boolean;
  readonly view: PickerView;
  readonly element: ViewElement;
};

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function copyIdentityRow(state: LibraryOriginCopyState): CopyIdentityRow {
  if (state.status === "present") {
    return {
      origin: state.origin,
      id: state.id,
      status: state.status,
      name: state.name,
      version: state.version,
      storedAt: state.storedAt,
    };
  }
  if (state.status === "empty") {
    return {
      origin: state.origin,
      id: state.id,
      status: state.status,
      ...(state.storedAt !== undefined ? { storedAt: state.storedAt } : {}),
      reason: state.reason,
    };
  }
  if (state.status === "unreadable") {
    return {
      origin: state.origin,
      id: state.id,
      status: state.status,
      reason: state.reason,
    };
  }
  return {
    origin: state.origin,
    id: state.id,
    status: state.status,
  };
}

function toolServersByName(belt: Belt): Map<string, ToolServerItem> {
  const servers = new Map<string, ToolServerItem>();
  for (const item of belt.items) {
    if (item.kind === "tool") {
      servers.set(item.server, item);
    }
  }
  return servers;
}

function compareServerTools(
  saved: Belt,
  imported: Belt,
): ServerToolDifference[] {
  const savedServers = toolServersByName(saved);
  const importedServers = toolServersByName(imported);
  const serverNames = [
    ...new Set([...savedServers.keys(), ...importedServers.keys()]),
  ].sort(compareText);

  return serverNames.map((server) => {
    const savedServer = savedServers.get(server);
    const importedServer = importedServers.get(server);

    if (!savedServer && importedServer) {
      const addedInImported = [...importedServer.tools].sort((a, b) =>
        compareText(a.name, b.name),
      );
      return {
        server,
        presence: "imported-only",
        ...(importedServer.package !== undefined
          ? { importedPackage: importedServer.package }
          : {}),
        ...(importedServer.url !== undefined
          ? { importedUrl: importedServer.url }
          : {}),
        addedInImported,
        removedFromImported: [],
        changedFingerprints: [],
        unchangedTools: [],
        orderChanged: false,
        hasDifferences: true,
      };
    }

    if (savedServer && !importedServer) {
      const removedFromImported = [...savedServer.tools].sort((a, b) =>
        compareText(a.name, b.name),
      );
      return {
        server,
        presence: "saved-only",
        ...(savedServer.package !== undefined
          ? { savedPackage: savedServer.package }
          : {}),
        ...(savedServer.url !== undefined ? { savedUrl: savedServer.url } : {}),
        addedInImported: [],
        removedFromImported,
        changedFingerprints: [],
        unchangedTools: [],
        orderChanged: false,
        hasDifferences: true,
      };
    }

    const left = savedServer!;
    const right = importedServer!;
    const savedByName = new Map(left.tools.map((tool) => [tool.name, tool]));
    const importedByName = new Map(
      right.tools.map((tool) => [tool.name, tool]),
    );
    const toolNames = [
      ...new Set([...savedByName.keys(), ...importedByName.keys()]),
    ].sort(compareText);

    const addedInImported: BeltTool[] = [];
    const removedFromImported: BeltTool[] = [];
    const changedFingerprints: ChangedToolFingerprint[] = [];
    const unchangedTools: BeltTool[] = [];

    for (const toolName of toolNames) {
      const savedTool = savedByName.get(toolName);
      const importedTool = importedByName.get(toolName);
      if (!savedTool && importedTool) {
        addedInImported.push({ ...importedTool });
      } else if (savedTool && !importedTool) {
        removedFromImported.push({ ...savedTool });
      } else if (savedTool && importedTool) {
        if (savedTool.fingerprint !== importedTool.fingerprint) {
          changedFingerprints.push({
            name: toolName,
            savedFingerprint: savedTool.fingerprint,
            importedFingerprint: importedTool.fingerprint,
          });
        } else {
          unchangedTools.push({ ...savedTool });
        }
      }
    }

    const savedCommon = left.tools
      .map((tool) => tool.name)
      .filter((name) => importedByName.has(name));
    const importedCommon = right.tools
      .map((tool) => tool.name)
      .filter((name) => savedByName.has(name));
    const orderChanged =
      savedCommon.length !== importedCommon.length ||
      savedCommon.some((name, index) => name !== importedCommon[index]);

    const hasDifferences =
      addedInImported.length > 0 ||
      removedFromImported.length > 0 ||
      changedFingerprints.length > 0 ||
      left.package !== right.package ||
      left.url !== right.url;

    return {
      server,
      presence: "both",
      ...(left.package !== undefined ? { savedPackage: left.package } : {}),
      ...(right.package !== undefined
        ? { importedPackage: right.package }
        : {}),
      ...(left.url !== undefined ? { savedUrl: left.url } : {}),
      ...(right.url !== undefined ? { importedUrl: right.url } : {}),
      addedInImported,
      removedFromImported,
      changedFingerprints,
      unchangedTools,
      orderChanged,
      hasDifferences,
    };
  });
}

function formatCopyStatus(row: CopyIdentityRow): string {
  return row.reason ? `${row.status} (${row.reason})` : row.status;
}

function renderCopiesTable(
  copies: readonly [CopyIdentityRow, CopyIdentityRow],
): ViewElement {
  return el(
    "table",
    { "aria-label": "Library copy identities" },
    el(
      "thead",
      {},
      el(
        "tr",
        {},
        el("th", { scope: "col" }, "Origin"),
        el("th", { scope: "col" }, "ID"),
        el("th", { scope: "col" }, "Status"),
        el("th", { scope: "col" }, "Name"),
        el("th", { scope: "col" }, "Version"),
        el("th", { scope: "col" }, "Stored at"),
      ),
    ),
    el(
      "tbody",
      {},
      ...copies.map((copy) =>
        el(
          "tr",
          {},
          el("td", {}, copy.origin),
          el("td", {}, el("code", {}, copy.id)),
          el("td", {}, formatCopyStatus(copy)),
          el("td", {}, copy.name ?? "Unavailable"),
          el("td", {}, copy.version ?? "Unavailable"),
          el("td", {}, copy.storedAt ?? "Unavailable"),
        ),
      ),
    ),
  );
}

function renderServerSection(server: ServerToolDifference): ViewElement {
  const nodes: ViewNode[] = [el("h3", {}, `Server: ${server.server}`)];

  if (server.presence === "saved-only") {
    nodes.push(el("p", {}, "Only present in the saved copy."));
  } else if (server.presence === "imported-only") {
    nodes.push(el("p", {}, "Only present in the imported copy."));
  } else {
    nodes.push(el("p", {}, "Present in both copies."));
  }

  if (server.savedPackage !== server.importedPackage) {
    nodes.push(
      el(
        "p",
        {},
        `Package changed: ${server.savedPackage ?? "None"} → ${server.importedPackage ?? "None"}`,
      ),
    );
  }
  if (server.savedUrl !== server.importedUrl) {
    nodes.push(
      el(
        "p",
        {},
        `URL changed: ${server.savedUrl ?? "None"} → ${server.importedUrl ?? "None"}`,
      ),
    );
  }

  nodes.push(
    el(
      "p",
      {},
      `Added: ${server.addedInImported.length}, Removed: ${server.removedFromImported.length}, Changed fingerprints: ${server.changedFingerprints.length}, Unchanged: ${server.unchangedTools.length}.`,
    ),
  );

  if (server.orderChanged) {
    nodes.push(
      el(
        "p",
        {},
        "Tool order differs between saved and imported copies, but reordered matching tools remain unchanged.",
      ),
    );
  }

  const rows: ViewElement[] = [];
  for (const tool of server.addedInImported) {
    rows.push(
      el(
        "tr",
        {},
        el("td", {}, "Added"),
        el("td", {}, tool.name),
        el("td", {}, "Not present"),
        el("td", {}, el("code", {}, tool.fingerprint)),
      ),
    );
  }
  for (const tool of server.removedFromImported) {
    rows.push(
      el(
        "tr",
        {},
        el("td", {}, "Removed"),
        el("td", {}, tool.name),
        el("td", {}, el("code", {}, tool.fingerprint)),
        el("td", {}, "Not present"),
      ),
    );
  }
  for (const changed of server.changedFingerprints) {
    rows.push(
      el(
        "tr",
        {},
        el("td", {}, "Changed fingerprint"),
        el("td", {}, changed.name),
        el("td", {}, el("code", {}, changed.savedFingerprint)),
        el("td", {}, el("code", {}, changed.importedFingerprint)),
      ),
    );
  }
  for (const tool of server.unchangedTools) {
    rows.push(
      el(
        "tr",
        {},
        el("td", {}, "Unchanged"),
        el("td", {}, tool.name),
        el("td", {}, el("code", {}, tool.fingerprint)),
        el("td", {}, el("code", {}, tool.fingerprint)),
      ),
    );
  }

  if (rows.length === 0) {
    nodes.push(el("p", {}, "No tools listed for this server."));
  } else {
    nodes.push(
      el(
        "table",
        { "aria-label": `Tools for server ${server.server}` },
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", { scope: "col" }, "Category"),
            el("th", { scope: "col" }, "Tool"),
            el("th", { scope: "col" }, "Saved fingerprint"),
            el("th", { scope: "col" }, "Imported fingerprint"),
          ),
        ),
        el("tbody", {}, ...rows),
      ),
    );
  }

  return el("section", { "aria-label": `Server ${server.server}` }, ...nodes);
}

/**
 * Build a read-only picker comparison for saved and imported library copies
 * sharing a belt name, keeping origin and ID beside each copy and separating
 * tool membership differences by server.
 */
export async function compareSameLabelLibraryCopiesForPicker(
  library: LibraryCopyComparisonHandle,
  name: string,
): Promise<LibrarySameLabelCopyComparison> {
  const comparison = await compareLibraryOriginCopies(library, name);
  const saved = comparison.saved;
  const imported = comparison.imported;
  const copies: readonly [CopyIdentityRow, CopyIdentityRow] = [
    copyIdentityRow(saved),
    copyIdentityRow(imported),
  ];

  const present =
    saved.status === "present" && imported.status === "present"
      ? { saved, imported }
      : undefined;
  const sameLabelAndVersion = present !== undefined && comparison.sameVersion;
  const sameTimestamp =
    present !== undefined &&
    present.saved.storedAt === present.imported.storedAt;

  const servers = present
    ? compareServerTools(present.saved.belt, present.imported.belt)
    : [];
  const hasServerDifferences = servers.some((server) => server.hasDifferences);

  const summaryNodes: ViewNode[] = [
    el("h2", {}, `Same-label library copies: ${comparison.name}`),
    el(
      "p",
      {},
      "Read-only comparison. Viewing these copies does not write to or change the library.",
    ),
  ];

  if (!present) {
    summaryNodes.push(
      el(
        "p",
        {},
        `Cannot compare tool groups until both copies are readable. Saved is ${formatCopyStatus(copies[0])}, imported is ${formatCopyStatus(copies[1])}.`,
      ),
    );
  } else {
    if (sameLabelAndVersion && sameTimestamp) {
      summaryNodes.push(
        el(
          "p",
          {},
          `Both copies share displayed name ${comparison.name}, version ${present.saved.version}, and timestamp ${present.saved.storedAt}. Use origin and ID to tell them apart.`,
        ),
      );
    } else if (sameLabelAndVersion) {
      summaryNodes.push(
        el(
          "p",
          {},
          `Both copies share displayed name ${comparison.name} and version ${present.saved.version}.`,
        ),
      );
    }
    if (hasServerDifferences) {
      summaryNodes.push(
        el("p", {}, "Differences found inside one or more server tool groups."),
      );
    } else if (comparison.status === "exact-match") {
      summaryNodes.push(
        el("p", {}, "Saved and imported copies match byte for byte."),
      );
    } else if (comparison.status === "formatting-only") {
      summaryNodes.push(
        el(
          "p",
          {},
          "Tool membership and fingerprints match across all server groups; only text formatting or comments differ.",
        ),
      );
    } else {
      summaryNodes.push(
        el(
          "p",
          {},
          "Tool membership and fingerprints match across all server groups.",
        ),
      );
    }
  }

  const serverNodes: ViewNode[] = !present
    ? []
    : servers.length === 0
      ? [el("p", {}, "Neither copy contains any tool server groups.")]
      : servers.map(renderServerSection);

  const element = el(
    "section",
    { "aria-label": `Same-label copy comparison for ${comparison.name}` },
    ...summaryNodes,
    renderCopiesTable(copies),
    ...serverNodes,
  );

  const announcement = !present
    ? `Cannot compare ${comparison.name}: saved is ${formatCopyStatus(copies[0])}, imported is ${formatCopyStatus(copies[1])}.`
    : hasServerDifferences
      ? `Found tool differences between saved and imported copies of ${comparison.name}.`
      : `Tool membership and fingerprints match for saved and imported copies of ${comparison.name}.`;

  const view: PickerView = {
    title: `Compare copies: ${comparison.name}`,
    body: [element],
    announcement,
  };

  return {
    name: comparison.name,
    sameLabelAndVersion,
    sameTimestamp,
    comparison,
    copies,
    servers,
    hasServerDifferences,
    view,
    element,
  };
}
