import type { BeltList } from "./belt-list.ts";

export type PublicListToolChange = {
  belt: string;
  server: string;
  tool: string;
  change: "added" | "removed" | "changed";
  oldFingerprint?: string;
  newFingerprint?: string;
};

export type PublicListAddressChange = {
  belt: string;
  server: string;
  oldAddress: string;
  newAddress: string;
};

export type PublicListToolDrift = {
  tools: PublicListToolChange[];
  addresses: PublicListAddressChange[];
};

function address(item: { package?: string; url?: string }): string {
  return item.package !== undefined
    ? `package:${item.package}`
    : `url:${item.url}`;
}

function toolServers(list: BeltList) {
  const servers = new Map<
    string,
    Map<string, { address: string; tools: Map<string, string> }>
  >();
  for (const entry of list.belts) {
    const beltServers = new Map<
      string,
      { address: string; tools: Map<string, string> }
    >();
    for (const item of entry.belt.items) {
      if (item.kind !== "tool") continue;
      beltServers.set(item.server, {
        address: address(item),
        tools: new Map(item.tools.map((tool) => [tool.name, tool.fingerprint])),
      });
    }
    servers.set(entry.file, beltServers);
  }
  return servers;
}

export function comparePublicListToolDrift(
  oldList: BeltList,
  newList: BeltList,
): PublicListToolDrift {
  const oldServers = toolServers(oldList);
  const newServers = toolServers(newList);
  const tools: PublicListToolChange[] = [];
  const addresses: PublicListAddressChange[] = [];
  const beltFiles = [
    ...new Set([...oldServers.keys(), ...newServers.keys()]),
  ].sort();

  for (const belt of beltFiles) {
    const oldBeltServers = oldServers.get(belt) ?? new Map();
    const newBeltServers = newServers.get(belt) ?? new Map();
    const serverNames = [
      ...new Set([...oldBeltServers.keys(), ...newBeltServers.keys()]),
    ].sort();
    for (const server of serverNames) {
      const oldServer = oldBeltServers.get(server);
      const newServer = newBeltServers.get(server);
      if (oldServer && newServer && oldServer.address !== newServer.address) {
        addresses.push({
          belt,
          server,
          oldAddress: oldServer.address,
          newAddress: newServer.address,
        });
      }

      const oldTools = oldServer?.tools ?? new Map();
      const newTools = newServer?.tools ?? new Map();
      const toolNames = [
        ...new Set([...oldTools.keys(), ...newTools.keys()]),
      ].sort();
      for (const tool of toolNames) {
        const oldFingerprint = oldTools.get(tool);
        const newFingerprint = newTools.get(tool);
        if (oldFingerprint === newFingerprint) continue;
        tools.push({
          belt,
          server,
          tool,
          change:
            oldFingerprint === undefined
              ? "added"
              : newFingerprint === undefined
                ? "removed"
                : "changed",
          ...(oldFingerprint !== undefined ? { oldFingerprint } : {}),
          ...(newFingerprint !== undefined ? { newFingerprint } : {}),
        });
      }
    }
  }

  return { tools, addresses };
}
