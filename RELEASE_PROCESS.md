# Release Delivery

## Local delivery after each update

1. Preserve existing work and review all changes intended for the release.
2. Increment the patch version (or the appropriate larger version) in
   `package.json` and `package-lock.json`. Never reuse a published version.
3. Update `RELEASE_NOTES.md`, run `npm run check`, relevant UI tests, and
   `node scripts/verify-release.cjs`.
4. Run `npm run package:mac` and verify the installation as described below.
   Finish with the local verification and installation results.

## GitHub delivery on explicit request

Only publish when the user explicitly requests a release for this update.
That request applies to one release. A push to `main` automatically publishes
the build, so it requires the same request as a tag, manual workflow run, or
GitHub Release.

1. Review changes since the last published release. Check the remote main
   branch, latest stable version and tags. Verify the release version is newer
   and unused, and that the release notes cover the accumulated local changes.
2. Commit the reviewed source and push it to `origin/main`. Do not force-push.
3. The release workflow builds Windows and macOS, verifies the Windows
   installer against `latest.yml`, uploads all assets to a draft release,
   then publishes it as latest. Wait for this workflow to finish.
4. Verify the release tag, source commit, Windows EXE, macOS DMG,
   `latest.yml`, and EXE blockmap. Report the published release URL.

Never replace an EXE without regenerating and rechecking its matching
`latest.yml` and blockmap. Never overwrite an already published release.
Never commit account sessions, collection data, API keys, build caches, or
GitHub credentials.

Locally, `npm run package:mac` stages an arm64 app in a temporary directory,
replaces the single installation in `/Applications` and launches an isolated
preview. Do not distribute or launch `.app` copies from `release/`.

Windows and Developer ID-signed macOS installs use `electron-updater`.
Scheduled checks also download available updates; installation still requires
confirmation and is blocked while capture, automation or AI analysis is active.
Configure GitHub Actions secrets `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD` and
variable `MAC_CSC_NAME` for signed macOS releases. The signed job publishes a ZIP,
its blockmap, `latest-mac.yml`, and a DMG; verify their hashes before publication.
Without the identity, CI publishes only the macOS installer. Ad-hoc installations
must upgrade manually from the official release page; never bypass Gatekeeper.

Versions before v2.0.6 require one manual upgrade to enable in-app updates.
