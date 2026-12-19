# Security and review

Report vulnerabilities through [GitHub private vulnerability reporting](https://github.com/amitmodi/stay-focused-extension/security/advisories/new). Omit credentials, browsing history and feedback exports. Use synthetic data to illustrate an issue.

## Set up each clone

Use macOS or Linux with Python 3.10+, Git, curl and Node.js 22. Inspect the hooks and installer, then run these commands from the repository root.

```sh
python3 -I security/install.py
python3 -I security/test_check.py
git config --local core.hooksPath .githooks
```

The installer verifies release archives against pinned SHA-256 digests before installing Gitleaks and actionlint under `.tools/`. Use a GitHub no-reply email for Git commits. Keep any previous hook configuration if you need to integrate the checks into an existing hook manager.

## Before sharing changes

1. Stage specific files. Review `git diff --cached` privately, including paths and binary changes.
2. Run `python3 -I security/check.py --staged`. The pre-commit hook checks the index and the commit-msg hook checks the proposed message.
3. Run `python3 -I security/check.py --history HEAD`. The pre-push hook checks every reachable commit for every outgoing branch, including files deleted later. It rejects direct updates to main after the initial infrastructure commit.
4. Keep titles, descriptions, comments and attachments free of private data. Use `python3 -I security/check.py --message PATH` on a saved PR draft before submission. The hosted check can flag submitted text only after it reaches GitHub.

Local hooks can be bypassed. The CI workflow scans the proposed merge and PR history with the base revision's policy. It uses read-only permissions, disables persisted checkout credentials, and runs candidate tests on separate hosted runners. It never needs cloud credentials. Check all workflow edits manually. A PR can change its own workflow. Reviewers must check the commands and results behind each required check.

The path policy rejects unapproved files, symlinks, submodules and large blobs. Only reviewed icon hashes can pass as binary data. Introduce a new path class or icon digest in a separate reviewed policy change before submitting the files. Keep old icon hashes available for historical scans. Rules and Gitleaks catch known patterns. Review the diff for private context, disguised values and new data destinations that automated checks can miss.

## Configure the GitHub repository

After the infrastructure commit initializes the repository, apply `security/protection.json` to the main branch through GitHub's branch protection API. Confirm the API response before relying on enforcement. It requires the four GitHub Actions checks, an up-to-date branch, one independent approval after the latest push, resolved conversations and no administrator bypass. The PR author cannot supply that approval.

Keep repository Actions permissions read-only, restrict collaborators, and enable native secret scanning and push protection if available. No repository secrets are needed. Inspect dependency updates and verify action commit IDs and release digests against upstream before accepting them. Keep new workflows on the pull_request event and never run untrusted changes with privileged credentials.

## Check a merge locally

From a trusted checkout with an authenticated GitHub CLI, run `python3 -I security/merge.py NUMBER`. It checks all four successful jobs for that PR and commit, an up-to-date branch, an independent maintainer's current approval, outstanding changes and unresolved review threads. Drafts stay blocked. The command is read-only by default.

Enable **Keep my email addresses private** in [GitHub email settings](https://github.com/settings/emails) before opening a public PR. This setting applies to the account across repositories. GitHub generates a temporary test merge for each PR. CI verifies its parents and scans the merged files and message. A personal email on that generated identity produces a warning on drafts, fails CI on ready PRs and blocks the local merge command. A personal email in any actual submitted commit fails the history scan.

After an explicit merge decision, adding `--merge` requests a squash merge of that exact head commit. Run this command only from trusted code. It cannot lock the base branch or review state between the last read and the API call. Without branch protection, other Git clients and the GitHub website can bypass this command. Keep branch protection enabled and limit write access.

## If a check fails

Stop before pushing. Remove private material from every affected local commit and rescan. For credentials that reached a remote, revoke or rotate them first. Contact the maintainer privately to coordinate cleanup of Git history, artifacts and logs. Share the affected path and commit ID without copying the value. Keep vulnerabilities and viewing data out of public issues.
