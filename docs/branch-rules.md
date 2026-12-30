# Branch rules

The ruleset requires one approving review and passing required checks before a
pull request can update the default branch. New pushes dismiss stale approvals,
the latest push needs an approval, and review threads must be resolved. The
branch cannot be deleted or force-pushed. No actor can bypass these rules.

This file changes nothing on GitHub until a maintainer imports it under
**Settings, Rules, Rulesets**. The `Belt check` status must exist on `main`
first. Otherwise every pull request waits forever for a check that has never
run.

Because nobody can bypass the rules, a sole maintainer needs a second reviewer
to approve their pull request.

To confirm the rules on GitHub, open a pull request with no review and check
that it cannot merge. Then open or update a pull request so a required check
fails and check that it cannot merge until the check passes. The rules are not
confirmed as active; a maintainer must import them and verify both cases.
