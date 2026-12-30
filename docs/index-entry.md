# Index entries

An entry describes one skill, tool or belt for local search. `id` is its stable index key and `name` is its display name. `description` and `version` are optional. `kind` identifies the item. `tasks` are short verb and object pairs; `taskText` renders `convert` and `a PDF to text` as “convert a PDF to text”. `category` is one fixed primary category. `useCases` are short search phrases. `provider` names the publisher. `sources` records where the listing came from. Each of those six descriptive fields is marked `stated` when the source says it, or `worked-out` when a person derives it. `sourceTags` and `sourceCategories` preserve listing labels. `private` identifies personal items; `mayBeSaved` records whether saving is allowed.

Listing conversion encodes the complete repo and path or listing URL in the ID as a tagged JSON array prefixed by `skill:`. The tags distinguish repo/path identities from listing URLs, and JSON string escaping preserves component boundaries. It rejects an ID longer than 500 characters instead of truncating it.

Listing sources, tags and categories are preserved in full. Conversion rejects lists with more than 20 labels or labels longer than 120 characters; sources must also be non-empty. Display text may be shortened to fit its field limits.

The category is chosen by the item's main job. Use the closest one only when it clearly fits; otherwise use `other`.

| Category               | Boundary and example                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------- |
| `software-development` | Creates or changes software; example: scaffold a web app.                               |
| `testing-and-quality`  | Checks correctness or quality; example: run a test suite.                               |
| `security`             | Finds or reduces security risk; example: scan dependencies for vulnerabilities.         |
| `infrastructure`       | Runs or configures compute and networks; example: provision a server.                   |
| `data-and-analysis`    | Computes or interprets datasets; example: summarize a CSV.                              |
| `documents-and-files`  | Reads, transforms or organizes files; example: convert a PDF to text.                   |
| `design-and-media`     | Produces or edits visual, audio or video media; example: resize an image.               |
| `writing-and-content`  | Drafts or edits prose and other authored content; example: edit a product announcement. |
| `research-and-search`  | Finds and gathers information; example: search papers for a topic.                      |
| `communication`        | Sends or manages exchanges between people; example: draft a reply to a customer.        |
| `business-and-finance` | Supports business operations or money decisions; example: prepare an expense report.    |
| `other`                | No category above clearly describes the main job; example: control a room's thermostat. |

## Sorting worksheet

Sort the same listings independently. Record a short reason when choices differ, then compare.

| Listing | Person 1 category | Person 1 reason | Person 2 category | Person 2 reason | Agreed category |
| ------- | ----------------- | --------------- | ----------------- | --------------- | --------------- |
|         |                   |                 |                   |                 |                 |
|         |                   |                 |                   |                 |                 |
|         |                   |                 |                   |                 |                 |

The fifty-listing check across the four sources and the two-person agreement have not been done. They remain open acceptance criteria.
