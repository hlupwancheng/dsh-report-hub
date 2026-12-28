# Release checklist

Release source directory for `hlupwancheng/dsh-report-hub`. The initial release is published as a GitHub repository with a prebuilt tarball attached to the `v1.2.0` GitHub Release; npm publication is optional and not required by the market.

1. Create the public GitHub repository `hlupwancheng/dsh-report-hub`; push this directory's `main` branch and add the `dsh-plugin` topic. The one-day repository age requirement applies before the community catalog PR.
2. From this directory run `node scripts/check.mjs` and `node tests/core.test.mjs` (15 tests).
3. Publish to npm (if not logged in, run `npm login` first): `npm publish --access public`. Then verify `npm view dsh-report-hub dist-tags.latest repository.url dist.tarball`. Pin `dsh-report-hub@1.2.0` when testing immediately because pnpm may skip releases less than 24 hours old.
4. After the repository is at least one day old and npm serves the package, fork `awesome-dsh-plugin/awesome-dsh-plugin`, copy `submission/data/plugins/hlupwancheng__dsh-report-hub.yml` into its `data/plugins/`, and open a PR. Only that one file is needed.
5. In DSH Desktop, verify the market card, install, left-sidebar entry, channel selection, Send test message, and pre-authorized automatic sending on the released package.

No credentials are stored in this directory. The plugin package has no install scripts or native dependencies.
