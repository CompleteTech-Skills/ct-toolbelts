import type { SourceEntry } from "../../connectors/src/source-list.ts";

export function enabledLabel(entry: SourceEntry): string {
  if (!entry.enabled) return "Disabled";
  if (entry.connector === "lobehub") {
    return "Disabled by default (separate opt-in required)";
  }
  return "Enabled";
}
