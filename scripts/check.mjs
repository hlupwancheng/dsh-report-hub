#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = (p) => path.join(root, ...p.split('/'));
const read = (p) => fs.readFileSync(file(p), 'utf8');
const json = (p) => JSON.parse(read(p));

const pkg = json('package.json');
assert.equal(pkg.name, 'dsh-report-hub');
assert.equal(pkg.private, undefined);
assert.equal(pkg.license, 'MIT');
assert.equal(pkg.type, 'module');
assert.match(pkg.engines.dsh, /0\.3/);
assert.match(pkg.engines.dsh, /0\.4\.0-rc\.1/);
assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
assert.equal(pkg.dsh.client.platform, 'web');
assert.equal(pkg.dsh.client.immediately, true);
assert.equal(pkg.repository.url, 'git+https://github.com/hlupwancheng/dsh-report-hub.git');
assert.equal(pkg.bugs.url, 'https://github.com/hlupwancheng/dsh-report-hub/issues');
assert.equal(pkg.dshMobileExtensions, 'extensions');
assert.deepEqual(pkg.dshMobileDataServices, [{ service: 'dsh-report-hub', allow: ['/report-hub/api/'] }]);
assert.equal(pkg.exports['./package.json'], './package.json');
for (const p of ['index.js', 'client.js', 'core.js', 'connectors.js', 'workbench.html', 'cordis.patch.yml', 'icon.svg', 'README.md', 'README.zh.md', 'LICENSE', 'screenshots.json', 'skills', 'extensions/**', 'assets/**/*']) {
  assert.ok(pkg.files.includes(p), `files[] missing ${p}`);
}
for (const p of ['index.js', 'client.js', 'core.js', 'connectors.js', 'workbench.html', 'ctl.py', 'LICENSE', 'icon.svg', 'README.md', 'README.zh.md', 'screenshots.json', 'assets/icon-180.png', 'assets/icon-1024.png', 'extensions/report-hub/manifest.json', 'extensions/report-hub/index.html', 'extensions/report-hub/icon.png']) {
  assert.ok(fs.statSync(file(p)).isFile(), `missing ${p}`);
}
assert.ok(pkg.scripts.test.includes('tests/core.test.mjs'), 'test script must run core tests');
assert.ok(pkg.scripts.test.includes('tests/connectors.test.mjs'), 'test script must run connector tests');
assert.ok(pkg.scripts.test.includes('tests/mobile.test.mjs'), 'test script must run mobile extension tests');
assert.ok(read('client.js').includes("id: 'dsh-report-hub'"), 'client module id must equal npm package name');
const patch = read('cordis.patch.yml');
assert.ok(patch.includes("name: 'dsh-report-hub'"));
assert.ok(patch.includes('config: {}'), 'portable package patch must not contain a local workspace path');
assert.equal(fs.existsSync(file('reports')), false, 'private reports directory must not be in release');
assert.equal(fs.existsSync(file('.state')), false, 'private state directory must not be in release');

const version = pkg.version;
assert.ok(read('README.md').includes(`**Version:** ${version}`), 'English README version does not match package.json');
assert.ok(read('README.zh.md').includes(`**版本：** ${version}`), 'Chinese README version does not match package.json');
const tarball = `https://github.com/hlupwancheng/dsh-report-hub/releases/download/v${version}/dsh-report-hub-${version}.tgz`;
for (const doc of ['README.md', 'README.zh.md']) {
  assert.ok(read(doc).includes(tarball), `${doc} must link to the matching release tarball`);
}
for (const marker of ['dingtalk-connector', 'wecom-connector', 'feishu-connector']) {
  assert.ok(read('core.js').includes(marker), `core.js missing connector channel ${marker}`);
  assert.ok(read('workbench.html').includes(marker), `workbench.html missing connector channel ${marker}`);
}
assert.ok(read('connectors.js').includes('sendViaConnector'), 'connectors.js must export the delivery adapter');
assert.ok(read('workbench.html').includes('connector-fields'), 'workbench must expose connector settings');
assert.ok(read('workbench.html').includes('refresh-connectors'), 'workbench must expose connector status refresh');
assert.ok(read('workbench.html').includes('footer-copyright') && read('workbench.html').includes('hlup.cn'), 'workbench footer must expose the shared hlup.cn copyright');
for (const quick of ['data-quick="worklog"', 'data-quick="daily"', 'data-quick="weekly"', 'data-quick="settings"']) {
  assert.ok(read('workbench.html').includes(quick), `workbench missing quick action ${quick}`);
}
assert.ok(read('workbench.html').includes("event.key === 'Enter'"), 'workbench must support keyboard worklog saving');
assert.ok(read('index.js').includes("name: 'report_hub_append_worklog'"), 'index.js must register the append-worklog command tool');
assert.ok(read('client.js').includes('ICON_DATA_URI') && read('icon.svg').includes('data:image/png;base64,'), 'sidebar and plugin icons must use the new embedded artwork');
assert.match(pkg.description, /日报周报插件/, 'package description shown by DSH plugin manager must be Chinese');
const core = read('core.js');
assert.ok(core.includes('buildBossReportMessage') && core.includes("fs.readFileSync(path.join(this.workspaceRoot, report.file), 'utf8')"), 'boss delivery must include the saved full report body');
assert.ok(core.includes('MAX_DELIVERY_MESSAGE_BYTES'), 'delivery must enforce a message size limit');
assert.ok(core.includes("format: 'full'"), 'new sends must record the full-report delivery format');
assert.ok(read('workbench.html').includes('对方会看到（通知 + 完整正文）'), 'desktop consent dialog must disclose the full report body');
assert.ok(read('workbench.html').includes("report.delivery?.format === 'full'"), 'desktop must not label legacy sends as full-report deliveries');
assert.ok(read('workbench.html').includes('btn-send') && read('workbench.html').includes('正在发送完整'), 'desktop send button must stay stable and show progress while waiting');
const client = read('client.js');
assert.equal(client.includes('dsh-rh-barTitle'), false, 'embedded panel bar must not render the duplicate title');
assert.ok(client.includes('dsh-rh-open') && client.includes('justify-content: flex-end') && client.includes('M14 4h6v6M20 4l-9 9'), 'embedded panel must render the right-aligned styled external-link button');
const mobileManifest = json('extensions/report-hub/manifest.json');
assert.equal(mobileManifest.apiVersion, '1');
assert.equal(mobileManifest.main, 'index.html');
assert.equal(mobileManifest.entry.name, '日报周报');
assert.equal(mobileManifest.entry.slot, 'normal');
const mobileHtml = read('extensions/report-hub/index.html');
assert.ok(mobileHtml.includes('hlup.cn') && mobileHtml.includes('__dshHostFetch'), 'mobile extension must expose the footer and use the AI-HUB host bridge');
assert.ok(mobileHtml.includes('对方会看到（通知 + 完整正文）'), 'mobile consent dialog must disclose the full report body');

const shots = json('screenshots.json');
assert.ok(Array.isArray(shots) && shots.length >= 1 && shots.length <= 8);
for (const p of shots) {
  assert.ok(!p.startsWith('/') && !p.includes('..'));
  assert.ok(fs.statSync(file(p)).size > 1000, `screenshot missing/empty: ${p}`);
}
const submissionPath = 'submission/data/plugins/hlupwancheng__dsh-report-hub.yml';
const submission = read(submissionPath);
for (const expected of [
  'url: https://github.com/hlupwancheng/dsh-report-hub',
  'name: hlupwancheng/dsh-report-hub',
  'category: workflow',
  'description:',
  '  en:',
  '  zh:',
  'icon: https://raw.githubusercontent.com/hlupwancheng/dsh-report-hub/main/assets/icon-180.png',
  `tarball: ${tarball}`,
]) {
  assert.ok(submission.includes(expected), `submission YAML missing: ${expected}`);
}
const skills = ['write-daily-weekly-report', 'send-report-to-boss'];
for (const slug of skills) {
  const body = read(`skills/${slug}/SKILL.md`);
  assert.ok(body.startsWith('---\n'));
  assert.ok(body.includes(`name: ${slug}`));
  assert.ok(/description: .+/.test(body));
  assert.ok(body.includes('连接器'), `${slug} must describe connector delivery`);
}
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'dist', 'submission', 'scripts'].includes(entry.name)) continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else if (/\.(md|js|mjs|json|yml|html|py|cjs)$/.test(entry.name)) {
      const text = fs.readFileSync(p, 'utf8');
      assert.equal(text.includes('\u6881\u4e07\u6210'), false, `personal name leaked into ${path.relative(root, p)}`);
      assert.equal(/agent_reports|access_token=[A-Za-z0-9_-]{20,}/.test(text) && !p.endsWith('core.test.mjs'), false, `possible credential in ${path.relative(root, p)}`);
    }
  }
}
walk(root);
console.log('Marketplace preflight passed:', pkg.name + '@' + pkg.version);
