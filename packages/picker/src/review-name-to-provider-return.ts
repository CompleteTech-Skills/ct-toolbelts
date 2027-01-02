/** Read-only navigation between displayed names and outstanding provider items. */
import { isDeepStrictEqual } from "node:util";
import { beltApprovalView, type ApprovalRequest } from "./belt-approval.ts";
import {
  BELT_REVIEW_NAME_FOCUS_ACTION,
  BELT_REVIEW_NAME_NEXT_ACTION,
  BELT_REVIEW_NAME_PREVIOUS_ACTION,
  createBeltReviewNameDirectory,
  type BeltReviewNameDirectory,
  type BeltReviewNameDirectoryState,
  type BeltReviewNameOccurrence,
} from "./belt-review-name-directory.ts";
import {
  BELT_REVIEW_PROVIDER_FOCUS_ACTION,
  BELT_REVIEW_PROVIDER_NEXT_ACTION,
  BELT_REVIEW_PROVIDER_PREVIOUS_ACTION,
  createBeltReviewProviderNavigation,
  type BeltReviewProviderGroup,
  type BeltReviewProviderNavigationState,
} from "./belt-review-provider-navigation.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

function providerLinks(
  view: PickerView,
  directory: BeltReviewNameDirectoryState,
  providers: BeltReviewProviderNavigationState,
): PickerView {
  const rows = new Map(directory.occurrences.map((row) => [row.targetId, row]));
  const groups = new Map(providers.groups.map((group) => [group.key, group]));

  // Attach a separate form to each directory target, outside its focus form.
  function visit(node: ViewNode): ViewNode {
    if (typeof node === "string") return node;
    const row =
      typeof node.attrs.id === "string" ? rows.get(node.attrs.id) : undefined;
    if (!row) return { ...node, children: node.children.map(visit) };
    const group = groups.get(row.providerKey);
    const link = group
      ? actionForm(
          BELT_REVIEW_PROVIDER_FOCUS_ACTION,
          {
            request: directory.requestId,
            occurrence: row.key,
            group: group.targetId,
          },
          el(
            "button",
            { type: "submit", id: row.targetId + "-provider" },
            `Inspect ${group.label} (${group.count} outstanding) — ${row.kind} ${row.name}, ${row.identityLabel}`,
          ),
        )
      : el("p", {}, `${row.providerLabel} has no outstanding items.`);
    return { ...node, children: [...node.children, link] };
  }
  return { ...view, body: view.body.map(visit) };
}

function details(row: BeltReviewNameOccurrence): ViewNode[] {
  return [
    el("p", {}, "Version: ", row.version),
    el("p", {}, "Trust: ", row.trust),
    el(
      "p",
      {},
      "Flags: ",
      row.flags.length ? row.flags.join(", ") : "No flags",
    ),
    el("p", {}, "Status: ", row.statusLabel),
  ];
}

function providerView(
  directory: BeltReviewNameDirectoryState,
  providers: BeltReviewProviderNavigationState,
): PickerView {
  const row = directory.focusedOccurrence!;
  const group = providers.groups[providers.focusedIndex];
  const rows = new Map(directory.occurrences.map((entry) => [entry.id, entry]));
  const request = providers.requestId;
  const controls: ViewNode[] = [];
  if (providers.focusedIndex > 0) {
    controls.push(
      actionForm(
        BELT_REVIEW_PROVIDER_PREVIOUS_ACTION,
        { request },
        el("button", { type: "submit" }, "Previous provider group"),
      ),
    );
  }
  if (providers.focusedIndex + 1 < providers.groups.length) {
    controls.push(
      actionForm(
        BELT_REVIEW_PROVIDER_NEXT_ACTION,
        { request },
        el("button", { type: "submit" }, "Next provider group"),
      ),
    );
  }
  const heading = `${group.label} (${group.count} outstanding)`;
  return {
    title: `Review providers for ${directory.belt}`,
    announcement: `${heading}. Group ${providers.focusedIndex + 1} of ${providers.groups.length}.`,
    body: [
      el(
        "section",
        { "aria-label": "Directory occurrence" },
        // Match the directory button's ID and form fields for keyboard focus restoration.
        actionForm(
          BELT_REVIEW_NAME_FOCUS_ACTION,
          { request, occurrence: row.key },
          el(
            "button",
            { type: "submit", id: row.targetId + "-focus" },
            `Return to ${row.kind} ${row.name} — ${row.providerLabel}, ${row.identityLabel}`,
          ),
        ),
        ...(row.pending && row.providerKey === group.key ? [] : details(row)),
      ),
      el(
        "section",
        { "aria-label": "Outstanding items" },
        el(
          "h2",
          { id: group.targetId, tabindex: "-1", "aria-current": "true" },
          heading,
        ),
        ...controls,
        ...group.items.map(({ id }) => {
          const entry = rows.get(id)!;
          return el(
            "section",
            {},
            el(
              "h3",
              {},
              entry.kind,
              " ",
              entry.name,
              " — ",
              entry.identityLabel,
            ),
            ...details(entry),
          );
        }),
      ),
    ],
  };
}

function validPost(
  values: ActionValues,
  requestId: string,
  ...fields: string[]
): boolean {
  const keys = ["action", "request", ...fields];
  return (
    Object.keys(values).length === keys.length &&
    keys.every(
      (name) =>
        Object.hasOwn(values, name) &&
        Array.isArray(values[name]) &&
        values[name].length === 1 &&
        typeof values[name][0] === "string",
    ) &&
    values.request[0] === requestId
  );
}

/**
 * One controller per review. Only the name directory moves its cursor, so
 * browsing other providers never overwrites the occurrence to return to.
 * Use reviewView to include the existing decision forms once.
 */
export function createReviewNameToProviderReturn(
  initialRequest: ApprovalRequest,
) {
  let request = structuredClone(initialRequest);
  let directory = createBeltReviewNameDirectory(request);
  let providers = createBeltReviewProviderNavigation(request);
  let mode: "directory" | "provider" = "directory";
  let message: string | null = null;

  function state() {
    const names = directory.state();
    const groups = providers.state();
    return Object.freeze({
      readOnly: true,
      mode,
      directory: names,
      providers: groups,
      returnOccurrence: mode === "provider" ? names.focusedOccurrence : null,
      focusedTargetId:
        mode === "provider" ? groups.focusedTargetId : names.focusedTargetId,
      message,
    });
  }

  function view(): PickerView {
    const names = directory.state();
    const groups = providers.state();
    const current =
      mode === "provider"
        ? providerView(names, groups)
        : providerLinks(directory.view(), names, groups);
    if (!message) return current;
    return {
      ...current,
      body: [el("p", {}, message), ...current.body],
      announcement: message,
    };
  }

  const reviewView: BeltReviewNameDirectory["reviewView"] = (
    choices = [],
    details,
  ) => {
    const approval = beltApprovalView(request, choices, details);
    const navigation = view();
    return {
      title: approval.title,
      body: [...navigation.body, ...approval.body],
      announcement: navigation.announcement ?? approval.announcement,
    };
  };

  function inspect(group: BeltReviewProviderGroup) {
    providers.handle({
      action: [BELT_REVIEW_PROVIDER_FOCUS_ACTION],
      request: [request.requestId],
      group: [group.targetId],
    });
    mode = "provider";
  }

  function handle(values: ActionValues): PickerView {
    const action = values?.action?.[0];
    const { requestId } = request;
    const names = directory.state();
    if (
      action === BELT_REVIEW_NAME_FOCUS_ACTION &&
      validPost(values, requestId, "occurrence")
    ) {
      const key = values.occurrence[0];
      if (mode === "provider" && key !== names.focusedKey) return view();
      if (!names.occurrences.some((row) => row.key === key)) return view();
      directory.handle(values);
      mode = "directory";
    } else if (
      mode === "directory" &&
      action === BELT_REVIEW_PROVIDER_FOCUS_ACTION &&
      validPost(values, requestId, "occurrence", "group")
    ) {
      const row = names.occurrences.find(
        (entry) => entry.key === values.occurrence[0],
      );
      const group = providers
        .state()
        .groups.find((candidate) => candidate.key === row?.providerKey);
      if (!row || !group || group.targetId !== values.group[0]) return view();
      directory.handle({
        action: [BELT_REVIEW_NAME_FOCUS_ACTION],
        request: [requestId],
        occurrence: [row.key],
      });
      inspect(group);
    } else if (
      mode === "directory" &&
      (action === BELT_REVIEW_NAME_NEXT_ACTION ||
        action === BELT_REVIEW_NAME_PREVIOUS_ACTION) &&
      validPost(values, requestId)
    ) {
      directory.handle(values);
    } else if (
      mode === "provider" &&
      (action === BELT_REVIEW_PROVIDER_NEXT_ACTION ||
        action === BELT_REVIEW_PROVIDER_PREVIOUS_ACTION) &&
      validPost(values, requestId)
    ) {
      providers.handle(values);
    } else {
      return view();
    }
    message = null;
    return view();
  }

  function refresh(nextRequest: ApprovalRequest): PickerView {
    const next = structuredClone(nextRequest);
    const { returnOccurrence: previous, providers: priorGroups } = state();
    if (next.belt !== request.belt) {
      directory = createBeltReviewNameDirectory(next);
      providers = createBeltReviewProviderNavigation(next);
      request = next;
      mode = "directory";
      message = "The belt changed. Select an item in the new directory.";
      return view();
    }
    // The directory rejects duplicate identities before committing its refresh.
    directory.refresh(next);
    providers.refresh(next);
    request = next;
    message = null;
    if (previous) {
      const current = directory.state().focusedOccurrence;
      const label = `${previous.kind} "${previous.name}" (${previous.identityLabel})`;
      if (
        !current ||
        current.id !== previous.id ||
        current.kind !== previous.kind ||
        !isDeepStrictEqual(current.identity, previous.identity)
      ) {
        message = `The original ${label} is no longer in this review. ${current ? "Choose another occurrence in the directory." : "The directory is empty."}`;
      } else if (current.version !== previous.version) {
        message = `The version of ${label} changed. Review the updated directory entry.`;
      } else if (
        priorGroups.focusedKey === previous.providerKey ||
        providers.state().focusedKey !== priorGroups.focusedKey
      ) {
        // Follow a reassigned item unless the person deliberately moved on
        // to another group which is still available after the refresh.
        const group = providers
          .state()
          .groups.find((entry) => entry.key === current.providerKey);
        if (group) inspect(group);
        else
          message = `${current.providerLabel} has no outstanding items. Returned to ${label}.`;
      }
      if (message) mode = "directory";
    }
    return view();
  }

  return { state, view, reviewView, handle, refresh };
}
