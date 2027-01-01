import type { SkillItem, ToolServerItem } from "../../core/src/belt-reader.ts";
import type {
  ApprovalDecision,
  ScanEvidence,
} from "../../core/src/approval-decisions.ts";
import type { ScanReport } from "../../core/src/scan-runner.ts";
import type { CachedSkillFolder } from "../../core/src/skill-folder-cache.ts";
import type { LoadedItem } from "./session-state.ts";
import { describeSkill, type DeliveredSkill } from "./skill-delivery.ts";

export type Prepared = {
  ready: LoadedItem[];
  failed: { label: string; status: "failed" | "waiting"; reason: string }[];
  release(): Promise<void>;
};

/**
 * Something prepared for a belt. The person can still refuse the belt, so
 * nothing is written before "keep" is called for an item that loaded.
 */
export type PreparedForBelt = Prepared & {
  /** Records one loaded item, and saves what the person allowed for it. */
  keep(label: string): Promise<void>;
};

type PreparationFailure = Prepared["failed"][number];

function statusFor(decision: ApprovalDecision): "failed" | "waiting" {
  return decision.outcome === "approval-required" ? "waiting" : "failed";
}

function errorReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function prepared(
  ready: LoadedItem[],
  failed: PreparationFailure[],
  releaseAdded: () => void,
): Prepared {
  let released = false;
  return {
    ready,
    failed,
    async release() {
      if (released) return;
      released = true;
      releaseAdded();
    },
  };
}

export async function prepareSkill(
  item: SkillItem,
  deps: {
    decide(
      operation: "download" | "load",
      item: SkillItem,
      scan: ScanEvidence,
    ): Promise<ApprovalDecision>;
    download(item: SkillItem): Promise<CachedSkillFolder>;
    scan(folder: CachedSkillFolder): Promise<ScanReport>;
    reader: {
      add(s: DeliveredSkill): void;
      get(name: string): DeliveredSkill | undefined;
      remove(name: string): void;
    };
    isLoaded(name: string): boolean;
  },
): Promise<Prepared> {
  let wasLoaded = false;
  let added = false;
  let previous: DeliveredSkill | undefined;
  try {
    wasLoaded = deps.isLoaded(item.name);
    const downloadDecision = await deps.decide("download", item, "missing");
    if (
      downloadDecision.outcome !== "allowed" &&
      downloadDecision.outcome !== "soft-warning"
    )
      return prepared(
        [],
        [
          {
            label: item.name,
            status: statusFor(downloadDecision),
            reason: downloadDecision.reason,
          },
        ],
        () => {},
      );

    const folder = await deps.download(item);
    const report = await deps.scan(folder);
    if (report.evidence === "failed")
      return prepared(
        [],
        [
          {
            label: item.name,
            status: "failed",
            reason: "The security scan failed; the item is paused.",
          },
        ],
        () => {},
      );
    if (folder.identity.commit !== item.commit)
      return prepared(
        [],
        [
          {
            label: item.name,
            status: "failed",
            reason:
              "Downloaded folder commit does not match the belt item commit.",
          },
        ],
        () => {},
      );

    const loadDecision = await deps.decide("load", item, report.evidence);
    if (
      loadDecision.outcome !== "allowed" &&
      loadDecision.outcome !== "soft-warning"
    )
      return prepared(
        [],
        [
          {
            label: item.name,
            status: statusFor(loadDecision),
            reason: loadDecision.reason,
          },
        ],
        () => {},
      );

    const delivered = await describeSkill(item.name, folder);
    if (loadDecision.outcome === "soft-warning")
      delivered.shown = `Warning: updated since approval. ${delivered.shown}`;
    previous = deps.reader.get(item.name);
    deps.reader.add(delivered);
    added = !wasLoaded;
    const ready: LoadedItem[] = [
      { kind: "skill", name: delivered.name, shown: delivered.shown },
    ];
    return prepared(ready, [], () => {
      if (added) deps.reader.remove(item.name);
      else if (previous) deps.reader.add(previous);
    });
  } catch (error) {
    if (added) deps.reader.remove(item.name);
    else if (previous) deps.reader.add(previous);
    return prepared(
      [],
      [{ label: item.name, status: "failed", reason: errorReason(error) }],
      () => {},
    );
  }
}

export async function prepareTools(
  item: ToolServerItem,
  deps: {
    load(
      server: string,
      tools: { name: string; fingerprint: string }[],
    ): Promise<{
      items: { kind: "tool"; name: string; shown: string }[];
      missing: string[];
      held: string[];
    }>;
    unload(key: string): void;
    isLoaded(key: string): boolean;
    listLoaded(): string[];
  },
): Promise<Prepared> {
  const loadedBefore = new Set(deps.listLoaded());
  const added = new Set<string>();
  const collectNewLoads = () => {
    for (const key of deps.listLoaded()) {
      if (!loadedBefore.has(key)) added.add(key);
    }
  };
  try {
    const result = await deps.load(item.server, item.tools);
    collectNewLoads();
    const requested = new Set(
      item.tools.map((tool) => `${item.server}/${tool.name}`),
    );
    const requestedNames = new Set(item.tools.map((tool) => tool.name));
    const unexpectedStatus = [...result.missing, ...result.held].find(
      (name) => !requestedNames.has(name),
    );
    if (unexpectedStatus)
      throw new Error(
        `Tool ${unexpectedStatus} was returned but was not requested.`,
      );
    const unexpected = result.items.find((tool) => !requested.has(tool.name));
    if (unexpected)
      throw new Error(
        `Tool ${unexpected.name} was returned but was not requested.`,
      );

    const ready: LoadedItem[] = result.items.map((tool) => {
      const key = tool.name;
      return {
        kind: "tool",
        server: item.server,
        name: tool.name.slice(item.server.length + 1),
        shown: tool.shown,
      };
    });
    const failed: PreparationFailure[] = [
      ...result.missing.map((name) => ({
        label: `${item.server}/${name}`,
        status: "failed" as const,
        reason: "Tool is missing from the server.",
      })),
      ...result.held.map((name) => ({
        label: `${item.server}/${name}`,
        status: "waiting" as const,
        reason: "Tool is held pending approval.",
      })),
    ];
    return prepared(ready, failed, () => {
      for (const key of added) deps.unload(key);
    });
  } catch (error) {
    collectNewLoads();
    return prepared(
      [],
      [{ label: item.server, status: "failed", reason: errorReason(error) }],
      () => {
        for (const key of added) deps.unload(key);
      },
    );
  }
}
