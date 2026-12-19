# Stay Focused development

Keep the unpacked Chrome extension at `extension/`. Safari builds use that same source and the native wrapper in `safari/`. Keep browser fixtures under `tests/browser/`, unit tests under `tests/`, packaging under `scripts/`, and reusable offline evaluation code under `evaluation/`.

## Before editing

Read the issue and relevant tests. Use a short-lived Git branch and open a draft pull request against `main`. Preserve the user's working files, settings, manual exceptions and review history. Keep each change small enough to revert on its own.

## Privacy and review

- Read [SECURITY.md](SECURITY.md) before staging or packaging. Install the hooks in each clone. Stage specific paths and review the staged diff. Never bypass a failed check.
- Use synthetic examples. Keep real reviews, browsing history, provider receipts, exported feedback, screenshots and local configuration outside Git and CI. Keep credentials out of the extension and PR text.
- Keep network requests and host access narrow. Explain any new permission, storage field or data destination in the PR. Give changes to workflows, scanners, credentials and release tooling an independent review.
- Run `npm run verify` and the affected browser tests. For Safari changes, build the app and run the WebKit smoke test on a Mac. Report untested paths explicitly. An isolated browser test does not establish activation in a user's profile.
- No live model calls, telemetry uploads, account changes, public releases or store submissions during routine checks.

## Delivery

List test evidence and rollback steps in the PR. Resolve review comments and rerun checks after the last change. Use the merge check in [SECURITY.md](SECURITY.md) from a trusted checkout. Merge only through a reviewed PR. Keep the backlog in [BACKLOG.md](BACKLOG.md).
