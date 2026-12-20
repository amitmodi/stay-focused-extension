# Stay Focused

Stay Focused redirects distracting sites to a work reminder in Chrome and Safari on macOS. Set your current task in the toolbar popup. The reminder displays that task and a **Back to work** button.

The default list covers 190 domains across LinkedIn, YouTube, news and media, shopping, and reviews and dining. Settings let you edit each list or turn a category off. The shopping rules leave AWS and Amazon developer sites available.

## Use it for work

- **Allow LinkedIn today** or **Allow YouTube today** opens that whole site until local midnight. The YouTube pass suspends the video filter and distraction controls. End a pass early from the popup.
- **Allow a news site today** opens the pasted article and allows that publisher and its subdomains until local midnight. The extension saves the publisher and expiry. The article URL stays out of saved settings.
- In YouTube work mode, open a direct video link. Approved videos appear in a player without the feed, recommendations, comments or next-video controls. Finishing a video returns you to the reminder. In-video ads can still appear.
- **Feedback** lets you confirm the decision, report a mistake, or change access for that exact video. The feedback list in Settings supports undo and JSON export. Detected Shorts stay blocked in work mode. The filter can miss longer Shorts opened through watch links.

The default video filter uses official OpenAI channel information and approved links. You can select broader developer topics or block all videos. Local title and channel rules can make mistakes. The cloud classifier remains an offline experiment.

## Install in Chrome

1. Keep this checkout in a permanent folder. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select `extension/`, the directory containing `manifest.json`.
3. Pin **Stay Focused**, enter your task and open a blocked news site to check the reminder.

Use **Reload** on the extension card after updating the checkout. Keep the same folder to preserve the unpacked extension's identity.

## Build and install for Safari

The local build targets macOS 14.2+ and Safari 17.2+. Use a Mac with Node.js 22 and Xcode or the Apple Command Line Tools.

1. Run `npm run package:safari`. Move `dist/safari/Stay Focused.app` to Applications and open it.
2. For the ad hoc build, enable Safari's web developer features under **Settings → Advanced**, then select **Allow unsigned extensions** in the Developer settings. Safari can reset this option after quitting.
3. Enable **Stay Focused** in **Settings → Extensions** and grant access to the sites you want blocked. Open the extension settings and save the enabled lists.
4. Visit a blocked site and verify the reminder. After updates, replace the app at its existing location and check the installed version.

This build is for local development. Store distribution, signing with a developer identity and notarization are separate steps.

## Check every release

Each build writes a [functional checklist](docs/release-checklist.md) beside its ZIP in `dist/`. Package verification checks both blank copies against the template and the extension version. Copy each checklist before testing. Complete one in Chrome and one in Safari on the installed builds before rollout. Record any failed or untested steps privately.

## Privacy

Each browser stores its own settings, exceptions and explicit feedback. The extension keeps no general viewing log. For eligible direct video checks, it requests public title and channel metadata from YouTube's oEmbed endpoint with cookies omitted. The extension requests site permissions for blocking and optional access for additional domains you add.

Feedback can contain the video URL, title, channel, decision and notes. Reports stay in local extension storage until you export them. Treat exports as private. The extension uploads no reports to a model or monitoring service. Review [security and contribution guidance](SECURITY.md) before sharing a patch or reporting an issue.

## Development

Use Node.js 22, Python 3.10+, Git, curl, zip and unzip. Run the security setup in [SECURITY.md](SECURITY.md) in every clone. The main checks use the standard libraries shipped with Node and Python.

```sh
npm run verify
npm run test:security
npm ci --ignore-scripts
./node_modules/.bin/playwright install chromium
npm run test:chromium
npm run package
npm run build:safari
node scripts/verify-packages.mjs
```

On a Mac with macOS 15.4 or later, run `npm run package:safari`, `node scripts/verify-packages.mjs --app` and `npm run test:webkit`. The smoke tests use fresh profiles. Check an installed browser separately before a rollout.

| Directory | Purpose |
| --- | --- |
| `extension/` | Shared extension, site rules, settings and video controls |
| `safari/` | Native Mac app and extension wrapper |
| `scripts/` | Package builders and archive verification |
| `tests/` | Unit tests, fixtures and isolated browser tests |
| `evaluation/` | Offline scoring, synthetic policy examples and optional provider tools |
| `security/` and `.githooks/` | Git privacy checks, static review and merge checks |
| `.github/` | PR template, dependency updates and CI workflows |

The offline example below uses synthetic cases and writes its results under the ignored `evaluation/runs/` directory.

```sh
python3 -m evaluation.pilot baseline --dataset evaluation/focus-contracts-v3.json --split contract
```

Live evaluation requires separate credentials, reviewed inputs and an explicit execution command. Keep real cases in `evaluation/private/`. For the optional Langfuse tools, supply the same `--project-id` independently during planning and publication. No cloud credentials or provider calls are required for CI.

Pull requests run privacy checks, static review, unit tests, Chromium tests and the native Safari build with WebKit tests. Public builds check the archives without uploading the unsigned applications. Store publication is manual. See the [backlog](BACKLOG.md) for the development factory pilot and product work.

## License

Stay Focused uses the [MIT License](LICENSE). Both browser builds include the full notice in **Settings → MIT License**.
