import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = (relative) => path.join(root, ...relative.split('/'));
const read = (relative) => fs.readFileSync(file(relative), 'utf8');
const json = (relative) => JSON.parse(read(relative));

test('package declares the optional AI-HUB extension, host data allow-list, and package metadata export', () => {
  const pkg = json('package.json');
  assert.equal(pkg.name, 'dsh-report-hub');
  assert.equal(pkg.dshMobileExtensions, 'extensions');
  assert.deepEqual(pkg.dshMobileDataServices, [{ service: 'dsh-report-hub', allow: ['/report-hub/api/'] }]);
  assert.ok(pkg.files.includes('extensions/**'), 'extensions directory must ship with the plugin');
  assert.equal(pkg.exports['./package.json'], './package.json', 'mobile extension scanning needs package.json exported');
  assert.equal(pkg.version, '1.4.1');
  assert.match(pkg.description, /日报周报插件/);
});

test('AI-HUB extension manifest is installable, self-contained, and exposes a right-sidebar entry', () => {
  const manifest = json('extensions/report-hub/manifest.json');
  assert.equal(manifest.apiVersion, '1');
  assert.ok(manifest.name && manifest.version && manifest.description);
  assert.equal(manifest.main, 'index.html');
  assert.equal(manifest.name, manifest.entry.name);
  assert.equal(manifest.entry.icon, true);
  assert.equal(manifest.toolbar[0].id, 'refresh');
  const html = read('extensions/report-hub/index.html');
  assert.ok(html.includes('viewport') && html.includes('width=device-width'), 'page must declare a mobile viewport');
  assert.ok(fs.statSync(file('extensions/report-hub/index.html')).size < 8 * 1024 * 1024);
  assert.ok(fs.statSync(file('extensions/report-hub/icon.png')).size > 1000);
  assert.equal(/<script[^>]+\bsrc\s*=/i.test(html), false, 'mobile page must not load external scripts');
  assert.equal(/<link[^>]+\bhref\s*=\s*["']https?:/i.test(html), false, 'mobile page must not load external styles');
  assert.ok(html.includes('--dsh-theme-background') && html.includes('--dsh-theme-text'), 'mobile page must follow AI-HUB theme variables');
  assert.ok(html.includes('--dsh-safe-bottom'), 'mobile page must respect the safe area');
  assert.ok(html.includes('hlup.cn'), 'mobile footer must show the copyright owner');
});

test('mobile UI talks to the desktop workbench only through the host bridge and allowed API paths', () => {
  const html = read('extensions/report-hub/index.html');
  assert.ok(html.includes("const SERVICE = 'dsh-report-hub'"));
  assert.ok(html.includes("const PREFIX = '/report-hub/api/'"));
  assert.ok(html.includes("typeof window.__dshHostFetch !== 'function'"), 'page must detect a missing AI-HUB bridge');
  assert.ok(html.includes('window.__dshHostFetch(SERVICE, PREFIX + path, init)'), 'all API requests must use the explicit host bridge');
  assert.equal(/\bfetch\s*\(\s*['"]\/api\//.test(html), false, 'mobile page must not rely on direct /api interception for the report-hub prefix');
  const calls = [...html.matchAll(/\bapi\('([^']+)'/g)].map((match) => match[1]);
  const allowed = new Set(['state', 'worklog', 'reports/generate', 'reports/approve', 'reports/decline', 'reports/reopen', 'notifications/read', 'settings', 'report?id=']);
  assert.ok(calls.length >= 8, 'expected mobile page to call workbench APIs');
  for (const call of calls) {
    assert.ok([...allowed].some((prefix) => call === prefix || call.startsWith(prefix)), `unexpected mobile API path: ${call}`);
  }
  const apiSource = read('index.js');
  for (const route of ['state', 'worklog', 'reports/generate', 'reports/approve', 'reports/decline', 'reports/reopen', 'notifications/read', 'settings']) {
    assert.ok(apiSource.includes(`'${route}'`), `host API route missing: ${route}`);
  }
});

test('desktop quick actions, keyboard save, and dynamic footer copyright are present', () => {
  const html = read('workbench.html');
  for (const quick of ['data-quick="worklog"', 'data-quick="daily"', 'data-quick="weekly"', 'data-quick="settings"']) {
    assert.ok(html.includes(quick), `desktop quick action missing: ${quick}`);
  }
  assert.ok(html.includes("event.key === 'Enter'") && html.includes('saveWorklog();'), 'Ctrl/Cmd+Enter save handler missing');
  assert.ok(html.includes('id="footer-version"') && html.includes('id="footer-copyright"'));
  assert.ok(html.includes('hlup.cn'));
  assert.ok(html.includes("meta.version || '1.4.1'") && html.includes("meta.copyright || '© 2026 hlup.cn'"), 'desktop footer must use shared metadata');
  assert.ok(html.includes('对方会看到（通知 + 完整正文）'), 'desktop consent preview must disclose the full report body');
  assert.ok(html.includes("report.delivery?.format === 'full'"), 'legacy sends without the full-body marker must not claim a full-report delivery');
  assert.ok(html.includes('class="btn btn-coral btn-send"') && html.includes('正在发送完整'), 'pending send must keep a stable button width and show a progress message');
  const client = read('client.js');
  assert.equal(client.includes('dsh-rh-barTitle'), false, 'embedded panel bar must not render the duplicate title');
  assert.ok(client.includes('dsh-rh-open') && client.includes('M14 4h6v6M20 4l-9 9'), 'embedded panel must render the styled external-link button');
  assert.ok(client.includes('justify-content: flex-end'), 'the external-link button must be right-aligned');
  const mobileHtml = read('extensions/report-hub/index.html');
  assert.ok(mobileHtml.includes('对方会看到（通知 + 完整正文）'), 'mobile consent preview must disclose the full report body');
  assert.ok(mobileHtml.includes("report.delivery?.format === 'full'"), 'mobile must distinguish legacy sends from full-report deliveries');
  assert.ok(mobileHtml.includes('sheet-progress') && mobileHtml.includes('正在发送完整'), 'mobile pending send must show a progress message');
  assert.ok(mobileHtml.includes("meta.version || '1.4.1'"));
});

test('skills document connector-independent quick commands and the append tool', () => {
  const skill = read('skills/write-daily-weekly-report/SKILL.md');
  assert.ok(skill.includes('report_hub_append_worklog'));
  assert.ok(skill.includes('任意 DSH 对话入口'));
  assert.ok(skill.includes('不要求安装 AI-HUB'));
  assert.ok(skill.includes('不能代为同意'));
  assert.ok(read('index.js').includes("name: 'report_hub_append_worklog'"));
  assert.ok(read('index.js').includes('appendWorklog'));
});
