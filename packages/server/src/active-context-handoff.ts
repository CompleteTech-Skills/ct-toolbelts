import {
  usageItemId,
  type UsageContextState,
} from "../../core/src/usage-context-bridge.ts";
import type { SessionScoreContext } from "./session-score-input.ts";
import type { LoadedItem } from "./session-state.ts";
import { itemKey } from "./unload-plan.ts";

export type ActiveContextHandoff = {
  context: SessionScoreContext;
  estimates: {
    usageBasis: UsageContextState["usageBasis"];
    contextBasis: UsageContextState["contextBasis"];
    usageEstimate: boolean;
    contextEstimate: boolean;
    estimate: boolean;
  };
};

function sessionItemKey(item: UsageContextState["items"][number]): string {
  if (usageItemId(item) !== item.id) {
    throw new Error(
      `Usage item identity does not match its fields: ${item.id}`,
    );
  }
  const loaded: LoadedItem =
    item.kind === "tool"
      ? {
          kind: "tool",
          server: item.serverId!,
          name: item.name,
          shown: "",
        }
      : { kind: "skill", name: item.name, shown: "" };
  return itemKey(loaded);
}

/**
 * Convert the usage bridge's pre-change observation into the server identity
 * and capacity shape used by projected session scoring.
 */
export function handoffUsageContext(
  state: UsageContextState,
): ActiveContextHandoff {
  const hasMeasurement = state.context.measurement !== undefined;
  const itemKeys = hasMeasurement ? new Map<string, string>() : undefined;
  const definitionAbsentKeySet = new Set<string>();
  for (const item of state.items) {
    const isAbsentTool =
      item.kind === "tool" && item.definitionInContext === false;
    if (!isAbsentTool && !hasMeasurement) continue;
    const key = sessionItemKey(item);
    if (isAbsentTool) {
      definitionAbsentKeySet.add(key);
    }
    if (itemKeys !== undefined) {
      itemKeys.set(item.id, key);
    }
  }
  const definitionAbsentKeys = [...definitionAbsentKeySet];

  let context: SessionScoreContext;
  if (state.context.measurement !== undefined && itemKeys !== undefined) {
    // A tool can still be loaded after its definition leaves context.
    const currentIds = new Set(state.context.items.map((item) => item.id));
    const residentTokens: Record<string, number> = {};
    const capacityOnlyResidents: { key: string; kind: "skill" | "tool" }[] = [];
    for (const resident of state.context.measurement.residentItems) {
      const key = itemKeys.get(resident.id);
      if (key === undefined) {
        throw new Error(`Measured usage item has no identity: ${resident.id}`);
      }
      if (Object.hasOwn(residentTokens, key)) {
        throw new Error(`Duplicate measured session item: ${key}`);
      }
      residentTokens[key] = resident.tokens;
      if (!currentIds.has(resident.id)) {
        capacityOnlyResidents.push({ key, kind: resident.kind });
      }
    }
    context = {
      freeContext: state.context.measurement.freeSpace,
      residentTokens,
      ...(capacityOnlyResidents.length > 0 ? { capacityOnlyResidents } : {}),
      ...(definitionAbsentKeys.length > 0 ? { definitionAbsentKeys } : {}),
    };
  } else if (state.context.available.tokens !== null) {
    context = {
      totalContext: state.context.available.tokens,
      ...(definitionAbsentKeys.length > 0 ? { definitionAbsentKeys } : {}),
    };
  } else {
    context = {
      ...(definitionAbsentKeys.length > 0 ? { definitionAbsentKeys } : {}),
    };
  }

  return {
    context,
    estimates: {
      usageBasis: state.usageBasis,
      contextBasis: state.contextBasis,
      usageEstimate:
        state.usageBasis === "estimated" ||
        state.items.some(
          (item) => item.estimated && (item.inContext || item.resident),
        ),
      contextEstimate: state.contextEstimate,
      estimate: state.estimate,
    },
  };
}
