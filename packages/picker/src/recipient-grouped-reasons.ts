import type {
  Availability,
  LoadableItem,
  UnavailableReason,
} from "../../core/src/unavailable-items.ts";

export type RecipientUnavailableGroup =
  | {
      reason: UnavailableReason;
      kind: "repository";
      repositories: {
        repo: string;
        folders: { name: string; path: string }[];
      }[];
    }
  | {
      reason: UnavailableReason;
      kind: "server";
      servers: { server: string; tools: string[] }[];
    };

export type RecipientGroupedReasons = {
  unavailable: RecipientUnavailableGroup[];
  availableCount: number;
  unavailableCount: number;
  choices: Availability<LoadableItem>["choices"];
  summary: string;
};

const reasonOrder: UnavailableReason[] = [
  "repo-no-access",
  "repo-not-checked",
  "server-without-address",
  "server-presence-not-checked",
];

const reasonLabels: Record<UnavailableReason, string> = {
  "repo-no-access": "Repository access unavailable",
  "repo-not-checked": "Repository access could not be checked",
  "server-without-address": "Local server not present and has no address",
  "server-presence-not-checked": "Local server presence could not be checked",
};

const choiceLabels = {
  "load-all": "load all items",
  "load-rest": "load remaining items",
  cancel: "cancel import",
} as const;

/** Group the exact omissions reported by checkAvailability without changing choices. */
export function groupRecipientUnavailableReasons<T extends LoadableItem>(
  availability: Availability<T>,
): RecipientGroupedReasons {
  const unavailable: RecipientUnavailableGroup[] = [];

  for (const reason of reasonOrder) {
    const entries = availability.unavailable.filter(
      (entry) => entry.reason === reason,
    );
    if (entries.length === 0) continue;

    if (reason.startsWith("repo-")) {
      const repositories = new Map<
        string,
        { repo: string; folders: { name: string; path: string }[] }
      >();
      for (const entry of entries) {
        if (entry.item.kind !== "skill") continue;
        let repository = repositories.get(entry.item.repo);
        if (repository === undefined) {
          repository = { repo: entry.item.repo, folders: [] };
          repositories.set(entry.item.repo, repository);
        }
        repository.folders.push({
          name: entry.item.name,
          path: entry.item.path,
        });
      }
      unavailable.push({
        reason,
        kind: "repository",
        repositories: [...repositories.values()],
      });
      continue;
    }

    const servers = new Map<string, { server: string; tools: string[] }>();
    for (const entry of entries) {
      if (entry.item.kind !== "tool") continue;
      let server = servers.get(entry.item.server);
      if (server === undefined) {
        server = { server: entry.item.server, tools: [] };
        servers.set(entry.item.server, server);
      }
      server.tools.push(...entry.tools);
    }
    unavailable.push({
      reason,
      kind: "server",
      servers: [...servers.values()],
    });
  }

  const unavailableCount = availability.unavailable.length;
  const availableCount = availability.available.length;
  const omissions = unavailable.map((group) => {
    const count =
      group.kind === "repository"
        ? group.repositories.reduce((sum, repo) => sum + repo.folders.length, 0)
        : group.servers.length;
    return `${count} ${count === 1 ? "item" : "items"}: ${reasonLabels[group.reason]}`;
  });
  const omissionText =
    omissions.length === 0 ? "No items are omitted" : omissions.join("; ");
  const choiceText = availability.choices.map((choice) => choiceLabels[choice]);
  const summary = `${omissionText}. ${availableCount} items remain available; choices: ${choiceText.join(", ")}.`;

  return {
    unavailable,
    availableCount,
    unavailableCount,
    choices: [...availability.choices],
    summary,
  };
}
