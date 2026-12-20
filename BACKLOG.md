# Stay Focused backlog

## Development factory pilot

Try a repeatable path from a small feature request to a tested build. Start with one reversible improvement to the YouTube feedback controls.

1. Write a short issue with the user problem, acceptance criteria, privacy impact and rollback plan.
2. Implement it on a short-lived Git branch. Add a failing regression case first for a bug.
3. Open a draft PR. Run the history scan, extension review, unit tests and browser checks. Require an independent review of the latest changes.
4. After merge, build both browser packages from the same commit. Verify checksums and test on one opted-in profile before expanding the rollout.
5. Collect explicit feedback, rehearse a rollback and file the next small improvement. Keep store publication and any wider rollout under human control.

For three successive changes, record elapsed time from issue acceptance to a verified build, time from PR opening to first review, failed checks, regressions and rollbacks. Compare the results before automating more steps. Decide on release channels, feature flags and a rollback owner during the pilot.

## Product and operations

- [ ] Fix intermittent blank tabs in Safari after direct address entry. Compare repeated visits to YouTube Home and Times of India with clicks on the same links. Both paths must show the work reminder without revealing the blocked page.
- [ ] Connect a masked cloud classifier behind a backend. Keep credentials out of browser code. Validate latency, model fallback and blocking behavior during outages.
- [ ] Improve detection of Shorts opened through regular watch links. Test podcasts, interviews and technical content outside the user's work goals.
- [ ] Evaluate corrected decisions against a separate holdout. Preserve the original labels and distinguish assisted review from independent review.
- [ ] Design opt-in Langfuse monitoring with minimal trace data, short-lived session identifiers, a retention policy and human review.
- [ ] Investigate ad controls separately from distraction filtering.
- [x] Adopt the MIT License and include the notice in both browser builds.
- [ ] Simplify Chrome installation and sign and notarize the macOS app. Plan the browser store releases.
