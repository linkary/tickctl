# Project conventions

- Keep the CLI as the single interface for both people and agents. Ship the skill with the npm package and test its examples against the installed binary.
- Keep shared skills portable with standard Agent Skills metadata in `SKILL.md`. Document client-specific discovery paths separately.
- Test process cleanup with both exit orders. A child can exit while its descendants still hold the output pipes. Preserve the original timeout or interrupt status through cleanup.
- Persist one canonical schedule and derive native triggers from it. Keep pause state independent of edits. Test scheduler write failures and adjacent unmanaged entries.
- Treat only a verified missing user crontab as empty. BusyBox 1.37 and Cronie use different diagnostics. Preserve all other read errors.
- Verify releases from the packed tarball in an isolated account. `node scripts/test-native.mjs` registers a temporary echo job and checks for an actual scheduled run, pause, update, manual run, resume and removal. Test both macOS launchd and Linux cron.
- Run `npm run pack:release` and `npm run test:package` to verify the minimal public tarball. Publish the tested archive by filename and compare the downloaded bytes after the registry exposes the real version. A staged placeholder is not a completed release.
