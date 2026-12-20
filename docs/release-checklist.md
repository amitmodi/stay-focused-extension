# Functional release checklist

Keep a private copy for each browser and build. Record the commit, browser version and date. Rebuilding replaces the blank copies in `dist/`. Keep personal task text, screenshots and browsing history out of the release record.

## Check the installed extension

- [ ] Install the candidate over the previous build in a test profile. Check the version in the toolbar popup. Confirm the saved task and custom exceptions survived the update.
- [ ] Use a test profile with the default site lists and no active day passes. The popup says **Blocking is on** and YouTube says **Work videos**. Resolve any **Access needed** warning before testing.

## Open each link in a new tab

- [ ] [TechCrunch](https://techcrunch.com/), [CNN](https://www.cnn.com/) and [Times of India](https://timesofindia.indiatimes.com/us) each show **Get back to work**. Reload one tab and confirm the reminder still shows the saved task.
- [ ] [Amazon](https://www.amazon.com/), [Yelp](https://www.yelp.com/) and [LinkedIn](https://www.linkedin.com/feed/) each show the reminder.
- [ ] [AWS](https://aws.amazon.com/) opens normally.
- [ ] [YouTube Home](https://www.youtube.com/) and [Shorts](https://www.youtube.com/shorts/) both show the reminder.
- [ ] Enter `https://www.youtube.com/` and `https://timesofindia.indiatimes.com/us` directly in the address bar in separate new tabs. Repeat both checks. Each tab must show **Get back to work** and the **Back to work** button. A blank tab fails this check.
- [ ] Play [OpenAI DevDay](https://www.youtube.com/watch?v=U9mJuUkhUzk). The keynote plays for at least five seconds with no feed, recommendations or comments. Seek near the end and confirm the next video never starts.
- [ ] Use **Allow a news site today** for TechCrunch. Confirm it opens while CNN stays blocked. Choose **Block now** beside TechCrunch and confirm the reminder returns.

## Before rollout

- [ ] Reopen the test browser and repeat the news and AWS checks. For a local Safari build, record any need to restore **Allow unsigned extensions** after quitting.
- [ ] Confirm the automated checks passed for this commit. Record a pass, failure or blocker for every manual check. A sign-in challenge or a stalled player leaves playback unverified.

Hold rollout until both browsers pass. If a check fails, restore the previous package at the same path, preserve the profile and repeat the failed check.
