import beltSchema from "../../core/src/belt.schema.json" with { type: "json" };
import type {
  Availability,
  LoadableItem,
  UnavailableReason,
} from "../../core/src/unavailable-items.ts";

// Use the picker reasons, since the longer check messages can include repository details.
const reasons: Record<UnavailableReason, string> = {
  "repo-no-access": "Repository not accessible",
  "repo-not-checked": "Repository access could not be checked",
  "server-without-address": "Local server not present and has no address",
  "server-presence-not-checked": "Local server presence could not be checked",
};

// checkAvailability also accepts items that haven't passed the belt reader.
function beltField(field: { pattern: string; maxLength?: number }) {
  const pattern = new RegExp(field.pattern);
  return (value: string) =>
    typeof value === "string" &&
    (field.maxLength === undefined || value.length <= field.maxLength) &&
    pattern.test(value)
      ? value
      : "[omitted]";
}

const name = beltField(beltSchema.$defs.name);
const folder = beltField(beltSchema.$defs.skill.properties.path);
const toolName = beltField(beltSchema.$defs.tool.properties.name);

/** Return one line per unavailable entry, or an empty string after full recovery. */
export function recipientUnavailableCopy(
  availability: Readonly<Availability<LoadableItem>>,
): string {
  return availability.unavailable
    .map(({ item, tools, reason }) => {
      const subject =
        item.kind === "skill"
          ? `Skill ${name(item.name)} (${folder(item.path)})`
          : `Server ${name(item.server)} (${tools.map(toolName).join(", ")})`;
      return `${subject} — ${reasons[reason]}`;
    })
    .join("\n");
}
