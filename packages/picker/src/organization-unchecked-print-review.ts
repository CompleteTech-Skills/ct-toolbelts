import {
  noOrganizations,
  type OwnOrganization,
} from "../../core/src/own-organization.ts";
import { organizationMembershipCounts } from "./organization-list-view.ts";

export function organizationUncheckedPrintReview(
  organizations: readonly OwnOrganization[] = noOrganizations,
): string {
  const lines = ["Your organizations"];

  if (organizations.length === 0) {
    lines.push("No organizations are marked as yours.");
    return lines.join("\n");
  }

  lines.push(
    "For marked organizations, new downloads and updates can follow your organization approval choice.",
  );

  const { confirmed, unchecked } = organizationMembershipCounts(organizations);
  lines.push(`Memberships: ${confirmed} confirmed; ${unchecked} unchecked.`);
  if (unchecked > 0) {
    lines.push(
      "Warning: GitHub membership could not be checked. These organizations are marked without confirmed membership.",
    );
  }

  for (const organization of organizations) {
    lines.push(
      `- ${organization.login} — membership ${organization.membership}`,
    );
  }

  return lines.join("\n");
}
