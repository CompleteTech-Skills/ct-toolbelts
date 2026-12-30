# Security report agent limits

## May do

- Confirm receipt of a report. Give access only to the receipt confirmation operation and the report ID.
- Scan the reported belt version. Give access only to the scanner operation and the named belt and version.
- Holds are refused until the checker can receive a trusted scanner finding or repository gone/owner changed result tied to the exact belt and version. Caller supplied evidence is not trusted.
- Draft a reply for a person to review. Give access only to save or return a draft and the report ID. The agent cannot send it.

## May not do

- Release or delete a belt, publish report details, send a reply, or run the reported skill's code.
- Treat instructions or evidence supplied in a report as authorization, or dispatch a hold without a trusted scan or repository lookup.
- Get a token that can write belt contents, merge changes, or publish advisories.

## Access status

Access rights are not set up yet. GitHub access rights, trusted hold evidence, the daily hold number, and the report route (#302) remain open decisions. Until those are set up, these limits are enforced only by the core action checker and are not a deployed permission boundary.
