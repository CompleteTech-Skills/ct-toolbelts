import {
  noOrganizations,
  type OwnOrganization,
} from "../../core/src/own-organization.ts";
import { el, type PickerView } from "./picker-view.ts";

export function organizationListView(
  organizations: readonly OwnOrganization[] = noOrganizations,
): PickerView {
  const body = [
    el("p", {}, "This is the current list of organizations marked as yours."),
  ];

  if (organizations.length === 0) {
    body.push(
      el(
        "p",
        {},
        "No organizations are marked as yours. No provider is automatically considered your own.",
      ),
    );
    return {
      title: "Your organizations",
      body,
      announcement:
        "No organizations are marked as yours. No provider is automatically considered your own.",
    };
  }

  body.push(
    el(
      "p",
      {},
      "For marked organizations, new downloads and updates can follow your organization approval choice.",
    ),
    el(
      "ul",
      {},
      ...organizations.map((organization) =>
        el(
          "li",
          {},
          el("strong", {}, organization.login),
          organization.membership === "confirmed"
            ? " — GitHub membership confirmed."
            : " — GitHub membership could not be checked (unchecked).",
        ),
      ),
    ),
  );

  return {
    title: "Your organizations",
    body,
    announcement: `Showing ${organizations.length} marked ${organizations.length === 1 ? "organization" : "organizations"}.`,
  };
}
