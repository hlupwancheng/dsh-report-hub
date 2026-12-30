# Release checklist

Release source directory for `hlupwancheng/dsh-report-hub`. The current release is `v1.4.0`; it is attached as a prebuilt tarball to the GitHub Release. Earlier tags remain published; do not overwrite them. npm publication is optional and is not required by the market listing.

1. Update `package.json` (`version`, `files[]` including `connectors.js`), both READMEs, `README.zh.md`, and `submission/data/plugins/hlupwancheng__dsh-report-hub.yml` so every download URL and description matches the new version.
2. From this directory run:
   - `node scripts/check.mjs`
   - `node tests/core.test.mjs`
   - `node tests/connectors.test.mjs`
   - `node tests/mobile.test.mjs`
   - `npm test` (runs all three suites; currently 36 tests).
3. Build the package with `pnpm pack --pack-destination <output directory>`. Confirm the tarball contains `connectors.js`, `index.js`, `core.js`, `workbench.html`, `extensions/report-hub/`, skills, locales, READMEs, and no private `reports/` state.
4. Create a new GitHub Release tag for the version (`v1.4.0`) and upload the built `.tgz`. Verify the public asset URL and that an isolated DSH 0.4 profile can install it with `dsh plugin add <release tarball URL>`. The package declares `engines.dsh = "^0.3.0-rc.3 || >=0.4.0-rc.1 <0.5.0-0"`.
5. If publishing to npm (optional), sign in first and run `npm publish --access public`, then verify `npm view dsh-report-hub dist-tags.latest repository.url dist.tarball`.
6. Update the marketplace submission branch with the new YAML tarball URL and description, and update the PR title/body if needed. A repository that already passed the one-day age requirement does not re-trigger that check; confirm the new CI run is green before requesting merge.
7. In DSH Desktop, verify the market card, install, left-sidebar entry directly in the DSH main panel, connector status line, connector sending/test message where the account is authorized, Webhook fallback, and pre-authorized automatic sending. Report any connector permission or tenant-policy failure honestly rather than claiming a send succeeded.

No credentials are stored in this directory. The plugin package has no install scripts or native dependencies.
