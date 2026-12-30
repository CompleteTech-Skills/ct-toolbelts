# Private Report Downtime Replay

This fixture compares two explicit delivery assumptions after the maintainer's
worker shuts down and loses all in-memory state. It uses synthetic report IDs
and harmless text, then sends observations through the existing `sortReports`
function.

| Fixture assumption                    | Reports observed after restart                                        | Compared with uninterrupted run                 |
| ------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------- |
| Delivery only while connected         | `report-before`, `report-after`                                       | Missing `report-during-a` and `report-during-b` |
| Retained inbox readable after restart | `report-before`, `report-during-a`, `report-during-b`, `report-after` | No missing IDs                                  |

The retained inbox is read twice in overlapping reads to represent concurrent
replay. Sorting their combined observations yields each report ID once. The
two distinct downtime reports both identify `sample-belt` version `1.0.0` and
the same skill, so the sorter groups them into one case while preserving both
IDs. The connected-only case has the same belt/version case identity but lacks
the two reports that arrived while disconnected.

This is a fixture comparison, not a test of a real inbox or delivery service.
It does not establish whether retention is available or durable, what minimum
access is needed to read and protect reports, or whether any route can operate
at zero cost. Route selection and completion of the related issue remain open.

Run the focused test with:

```sh
node --experimental-strip-types --test --test-concurrency=1 test/report-downtime-replay.test.mjs
```
