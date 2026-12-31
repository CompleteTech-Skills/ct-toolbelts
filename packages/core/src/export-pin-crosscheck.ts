export type CrosscheckSkill = {
  readonly kind: "skill";
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
};

export type CrosscheckTool = {
  readonly name: string;
  readonly fingerprint: string;
};

export type CrosscheckToolServer = {
  readonly kind: "tool";
  readonly server: string;
  readonly package?: string;
  readonly url?: string;
  readonly tools: readonly CrosscheckTool[];
};

export type CrosscheckItem = CrosscheckSkill | CrosscheckToolServer;

export type CrosscheckBelt = {
  readonly items: readonly CrosscheckItem[];
};

export type CrosscheckSkillId = {
  repo: string;
  path: string;
};

export type CrosscheckToolId = {
  server: string;
  tool: string;
};

export type ServerOriginKind = "package" | "url" | "local";

export type ServerOriginChangeKind =
  "added" | "removed" | "switched" | "changed";

export type ServerOriginChange = {
  server: string;
  from: ServerOriginKind;
  to: ServerOriginKind;
  change: ServerOriginChangeKind;
};

export type ExportPinCrosscheck = {
  matches: boolean;
  missingSkills: CrosscheckSkillId[];
  addedSkills: CrosscheckSkillId[];
  changedCommits: CrosscheckSkillId[];
  missingTools: CrosscheckToolId[];
  addedTools: CrosscheckToolId[];
  changedFingerprints: CrosscheckToolId[];
  changedServerOrigins: ServerOriginChange[];
  localServers: string[];
};

type ServerOrigin =
  | { kind: "local" }
  | { kind: "package"; value: string }
  | { kind: "url"; value: string };

type IndexedBelt = {
  skills: Map<string, { id: CrosscheckSkillId; commit: string }>;
  tools: Map<string, { id: CrosscheckToolId; fingerprint: string }>;
  servers: Map<string, ServerOrigin>;
};

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareSkillIds(
  left: CrosscheckSkillId,
  right: CrosscheckSkillId,
): number {
  return (
    compareText(left.repo, right.repo) || compareText(left.path, right.path)
  );
}

function compareToolIds(
  left: CrosscheckToolId,
  right: CrosscheckToolId,
): number {
  return (
    compareText(left.server, right.server) || compareText(left.tool, right.tool)
  );
}

function skillKey(repo: string, path: string): string {
  return JSON.stringify([repo, path]);
}

function toolKey(server: string, tool: string): string {
  return JSON.stringify([server, tool]);
}

function requireNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

function readServerOrigin(
  item: Record<string, unknown>,
  server: string,
): ServerOrigin {
  const pkg = item.package;
  const url = item.url;
  const hasPackage = pkg !== undefined;
  const hasUrl = url !== undefined;

  if (hasPackage && hasUrl) {
    throw new TypeError(
      `Tool server ${server} must not specify both package and url`,
    );
  }
  if (hasPackage) {
    return {
      kind: "package",
      value: requireNonEmptyString(pkg, `Tool server ${server} package`),
    };
  }
  if (hasUrl) {
    return {
      kind: "url",
      value: requireNonEmptyString(url, `Tool server ${server} url`),
    };
  }
  return { kind: "local" };
}

function indexBelt(belt: CrosscheckBelt, label: string): IndexedBelt {
  if (belt === null || typeof belt !== "object" || !Array.isArray(belt.items)) {
    throw new TypeError(`${label} must be a belt object with an items array`);
  }

  const skills = new Map<string, { id: CrosscheckSkillId; commit: string }>();
  const tools = new Map<
    string,
    { id: CrosscheckToolId; fingerprint: string }
  >();
  const servers = new Map<string, ServerOrigin>();

  for (const rawItem of belt.items) {
    if (rawItem === null || typeof rawItem !== "object") {
      throw new TypeError(`${label} contains a non-object item`);
    }
    const item = rawItem as Record<string, unknown>;

    if (item.kind === "skill") {
      const repo = requireNonEmptyString(item.repo, `${label} skill repo`);
      const path = requireNonEmptyString(item.path, `${label} skill path`);
      const commit = requireNonEmptyString(
        item.commit,
        `${label} skill commit`,
      );
      const key = skillKey(repo, path);
      if (skills.has(key)) {
        throw new TypeError(
          `${label} contains duplicate skill ${repo}/${path}`,
        );
      }
      skills.set(key, { id: { repo, path }, commit });
    } else if (item.kind === "tool") {
      const server = requireNonEmptyString(item.server, `${label} tool server`);
      if (servers.has(server)) {
        throw new TypeError(`${label} contains duplicate server ${server}`);
      }
      const origin = readServerOrigin(item, server);
      servers.set(server, origin);

      if (!Array.isArray(item.tools)) {
        throw new TypeError(
          `${label} tool server ${server} must have a tools array`,
        );
      }
      for (const rawTool of item.tools) {
        if (rawTool === null || typeof rawTool !== "object") {
          throw new TypeError(
            `${label} tool server ${server} contains a non-object tool`,
          );
        }
        const tool = rawTool as Record<string, unknown>;
        const name = requireNonEmptyString(
          tool.name,
          `${label} tool server ${server} tool name`,
        );
        const fingerprint = requireNonEmptyString(
          tool.fingerprint,
          `${label} tool server ${server} tool fingerprint`,
        );
        const key = toolKey(server, name);
        if (tools.has(key)) {
          throw new TypeError(
            `${label} tool server ${server} contains duplicate tool ${name}`,
          );
        }
        tools.set(key, { id: { server, tool: name }, fingerprint });
      }
    } else {
      throw new TypeError(`${label} contains an item with an unsupported kind`);
    }
  }

  return { skills, tools, servers };
}

function classifyOriginChange(
  server: string,
  selected: ServerOrigin,
  proposed: ServerOrigin,
): ServerOriginChange | "local" | undefined {
  if (selected.kind === "local" && proposed.kind === "local") {
    return "local";
  }
  if (selected.kind === "local" && proposed.kind !== "local") {
    return { server, from: "local", to: proposed.kind, change: "added" };
  }
  if (selected.kind !== "local" && proposed.kind === "local") {
    return { server, from: selected.kind, to: "local", change: "removed" };
  }
  if (selected.kind !== proposed.kind) {
    return {
      server,
      from: selected.kind,
      to: proposed.kind,
      change: "switched",
    };
  }
  if (
    selected.kind !== "local" &&
    proposed.kind !== "local" &&
    selected.value !== proposed.value
  ) {
    return {
      server,
      from: selected.kind,
      to: proposed.kind,
      change: "changed",
    };
  }
  return undefined;
}

export function crosscheckExportPins(
  selected: CrosscheckBelt,
  proposed: CrosscheckBelt,
): ExportPinCrosscheck {
  const left = indexBelt(selected, "selected");
  const right = indexBelt(proposed, "proposed");

  const missingSkills: CrosscheckSkillId[] = [];
  const addedSkills: CrosscheckSkillId[] = [];
  const changedCommits: CrosscheckSkillId[] = [];

  for (const [key, entry] of left.skills) {
    const other = right.skills.get(key);
    if (other === undefined) {
      missingSkills.push({ repo: entry.id.repo, path: entry.id.path });
    } else if (entry.commit !== other.commit) {
      changedCommits.push({ repo: entry.id.repo, path: entry.id.path });
    }
  }
  for (const [key, entry] of right.skills) {
    if (!left.skills.has(key)) {
      addedSkills.push({ repo: entry.id.repo, path: entry.id.path });
    }
  }

  const missingTools: CrosscheckToolId[] = [];
  const addedTools: CrosscheckToolId[] = [];
  const changedFingerprints: CrosscheckToolId[] = [];

  for (const [key, entry] of left.tools) {
    const other = right.tools.get(key);
    if (other === undefined) {
      missingTools.push({ server: entry.id.server, tool: entry.id.tool });
    } else if (entry.fingerprint !== other.fingerprint) {
      changedFingerprints.push({
        server: entry.id.server,
        tool: entry.id.tool,
      });
    }
  }
  for (const [key, entry] of right.tools) {
    if (!left.tools.has(key)) {
      addedTools.push({ server: entry.id.server, tool: entry.id.tool });
    }
  }

  const changedServerOrigins: ServerOriginChange[] = [];
  const localServers: string[] = [];

  for (const [server, selectedOrigin] of left.servers) {
    const proposedOrigin = right.servers.get(server);
    if (proposedOrigin === undefined) continue;
    const outcome = classifyOriginChange(
      server,
      selectedOrigin,
      proposedOrigin,
    );
    if (outcome === "local") {
      localServers.push(server);
    } else if (outcome !== undefined) {
      changedServerOrigins.push(outcome);
    }
  }

  missingSkills.sort(compareSkillIds);
  addedSkills.sort(compareSkillIds);
  changedCommits.sort(compareSkillIds);
  missingTools.sort(compareToolIds);
  addedTools.sort(compareToolIds);
  changedFingerprints.sort(compareToolIds);
  changedServerOrigins.sort((a, b) => compareText(a.server, b.server));
  localServers.sort(compareText);

  const matches =
    missingSkills.length === 0 &&
    addedSkills.length === 0 &&
    changedCommits.length === 0 &&
    missingTools.length === 0 &&
    addedTools.length === 0 &&
    changedFingerprints.length === 0 &&
    changedServerOrigins.length === 0;

  return {
    matches,
    missingSkills,
    addedSkills,
    changedCommits,
    missingTools,
    addedTools,
    changedFingerprints,
    changedServerOrigins,
    localServers,
  };
}
