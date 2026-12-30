import type { SourceEntry } from "../../connectors/src/source-list.ts";

export function enabledLabel(
  entry: SourceEntry,
  optIns: ReadonlySet<string> = new Set(),
): string {
  if (!entry.enabled) return "Disabled";
  if (entry.connector === "lobehub") {
    if (optIns.has(entry.id)) return "Enabled while the opt-in remains on";
    return "Disabled by default (separate opt-in required)";
  }
  return "Enabled";
}

export function activeEnabledLabel(entry: SourceEntry): string {
  return entry.enabled ? "Enabled" : "Disabled";
}
