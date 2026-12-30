import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ReportHub, HubError, APP_META } from './core.js';
import { getConnectorStatuses } from './connectors.js';

export const name = 'dsh-report-hub';
export const inject = ['webServer', 'llm', 'tools'];

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROUTE = '/report-hub';
const HTML = fs.readFileSync(path.join(PLUGIN_DIR, 'workbench.html'), 'utf8');
const MAX_BODY = 1024 * 1024;

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendHtml(res) {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
  });
  res.end(HTML);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HubError('BODY_TOO_LARGE', '提交的内容过大。', 413);
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HubError('BAD_JSON', '提交的数据不是有效的 JSON。', 400);
  }
}

function createLlmGenerator(ctx) {
  return async ({ system, prompt }) => {
    const llm = ctx.get('llm');
    const selection = ctx.get('agentDefaultModel')?.currentSelection?.();
    if (!llm) throw new Error('当前 DSH 未提供模型服务。');
    if (!selection?.provider || !selection?.model) {
      throw new Error('当前 DSH 尚未配置默认模型，请先在界面中选择默认模型。');
    }
    const options = {
      provider: selection.provider,
      model: selection.model,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      maxTokens: 1800,
      temperature: 0.2,
    };
    if (selection.reasoningEffort !== undefined) options.reasoningEffort = selection.reasoningEffort;
    let text = '';
    for await (const chunk of llm.stream(options)) {
      if (chunk.type === 'text-delta') text += chunk.text;
      if (chunk.type === 'finish') {
        if (chunk.reason?.kind === 'error') throw new Error(chunk.reason.failure?.message || '模型调用失败。');
        if (chunk.reason?.kind === 'aborted') throw new Error('模型调用已取消。');
      }
    }
    return text;
  };
}

function toolText(value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }];
}

function compactReport(r) {
  return {
    id: r.id, kind: r.kind, kindLabel: r.kindLabel, title: r.title, subtitle: r.subtitle,
    status: r.status, statusLabel: r.statusLabel, consent: r.consent, file: r.file,
    delivery: r.delivery ? { channel: r.delivery.channel, status: r.delivery.status, error: r.delivery.error || null } : null,
    lastError: r.lastError || null,
  };
}

function compactState(s) {
  return {
    now: s.now, today: s.today, todayLabel: s.todayLabel, weekKey: s.weekKey, weekLabel: s.weekLabel,
    settings: s.settings,
    currentReports: {
      daily: s.currentReports.daily ? compactReport(s.currentReports.daily) : null,
      weekly: s.currentReports.weekly ? compactReport(s.currentReports.weekly) : null,
    },
    failures: s.failures,
    pendingConsents: s.reports.filter((r) => r.status === 'completed' && r.consent === 'pending').map(compactReport),
    recentReports: s.reports.slice(0, 12).map(compactReport),
    reminders: s.notifications.filter((n) => n.type === 'reminder').slice(0, 8),
    worklog: { date: s.worklog.date, dateLabel: s.worklog.dateLabel, hasContent: Boolean(s.worklog.text.trim()), characters: s.worklog.text.length },
    nextRuns: s.schedule,
    deliveryMode: s.deliveryMode,
  };
}

function readBundledSkill(slug) {
  const raw = fs.readFileSync(path.join(PLUGIN_DIR, 'skills', slug, 'SKILL.md'), 'utf8');
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) throw new Error(`bundled skill ${slug} has no frontmatter`);
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const item = line.match(/^([a-zA-Z][\w-]*):\s*(.*)$/);
    if (item) meta[item[1]] = item[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return { name: meta.name, description: meta.description, whenToUse: meta.whenToUse, content: match[2].trim() };
}

export function registerBundledSkills(ctx) {
  const skills = ctx.get('skills');
  if (!skills) return;
  for (const slug of ['write-daily-weekly-report', 'send-report-to-boss']) {
    try {
      const skill = readBundledSkill(slug);
      if (!skill.name || !skill.description) throw new Error('missing name or description');
      ctx.effect(() => skills.register({
        name: skill.name,
        description: skill.description,
        whenToUse: skill.whenToUse || undefined,
        content: skill.content,
        metadata: { bundledBy: name },
      }));
    } catch (err) {
      console.warn?.(`[report-hub] bundled skill ${slug} not registered:`, err?.message || err);
    }
  }
}

function registerReportTools(ctx, hub) {
  const tools = ctx.get('tools');
  if (!tools) {
    console.warn?.('[report-hub] tools service unavailable; agent tools were not registered.');
    return;
  }
  const objectOutput = () => ({
    schema: { type: 'object', additionalProperties: true },
    render: (_args, value) => toolText(value),
  });
  const defs = [
    {
      name: 'report_hub_status',
      description: 'Read the local daily/weekly report workbench state: current period reports, which reports await the employee\'s own consent, reminders, worklog availability, schedule, and delivery mode. Read-only. Never grants consent.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: objectOutput(),
      execute: async () => compactState(hub.getPublicState()),
      isConcurrencySafe: () => true,
      presentCall: () => ({ card: 'generic', title: '查看日报周报状态', kind: 'read' }),
    },
    {
      name: 'report_hub_save_worklog',
      description: 'Save work-log facts explicitly provided by the employee into reports/worklog/YYYY-MM-DD.md for the local daily/weekly report workbench. Never invent facts. Saving a worklog does not complete a report, approve it, or send it. Use the employee\'s local date in Asia/Shanghai; omit date for today.',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Local date in YYYY-MM-DD. Omit for today.' },
          text: { type: 'string', description: 'Verbatim or conservatively cleaned work-log facts from the employee. Empty text clears that day.' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      output: objectOutput(),
      execute: async (args) => {
        const state = hub.getPublicState();
        const date = args.date || state.worklog.date;
        const saved = hub.setWorklog(date, args.text);
        return { saved: true, date: saved.date, characters: saved.text.length, file: `reports/worklog/${saved.date}.md` };
      },
      presentCall: () => ({ card: 'generic', title: '保存工作记录', kind: 'edit' }),
    },
    {
      name: 'report_hub_append_worklog',
      description: 'Append new work-log facts explicitly provided by the employee to reports/worklog/YYYY-MM-DD.md without overwriting earlier notes. Use this for conversational "记录/追加" commands and DSH chat shortcuts. Never invent facts. Appending a worklog does not complete a report, approve it, or send it. Use the employee\'s local date in Asia/Shanghai; omit date for today.',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Local date in YYYY-MM-DD. Omit for today.' },
          text: { type: 'string', description: 'New work-log facts from the employee. Each non-empty line is appended as a bullet; existing notes are preserved.' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      output: objectOutput(),
      execute: async (args) => {
        const state = hub.getPublicState();
        const date = args.date || state.worklog.date;
        const saved = hub.appendWorklog(date, args.text);
        return { appended: true, date: saved.date, characters: saved.text.length, file: `reports/worklog/${saved.date}.md` };
      },
      presentCall: () => ({ card: 'generic', title: '追加工作记录', kind: 'edit' }),
    },
    {
      name: 'report_hub_generate',
      description: 'Immediately generate and save the current daily or weekly report in the local report workbench using ONLY reports/worklog and this week\'s completed daily reports. Sending follows the employee\'s saved setting: if autoSend is enabled, the pre-authorized workbench sends after generating; otherwise the report waits for the employee to personally click Agree. This tool can never grant consent itself; report the returned status truthfully.',
      parameters: {
        type: 'object',
        properties: { kind: { type: 'string', enum: ['daily', 'weekly'], description: 'daily = today\'s daily report; weekly = current week\'s report.' } },
        required: ['kind'],
        additionalProperties: false,
      },
      output: objectOutput(),
      timeoutMs: 240000,
      execute: async (args) => {
        const result = await hub.generateReport(args.kind, { trigger: 'agent' });
        return {
          alreadyCompleted: result.alreadyCompleted,
          report: compactReport(result.report),
          message: result.alreadyCompleted
            ? 'The current period report already exists; nothing was regenerated.'
            : result.report.status === 'sent'
              ? `${result.report.title}已完成，并已按员工的预先授权自动发送给老板。`
              : result.report.status === 'send_failed'
                ? `${result.report.title}已完成，但发送没有成功；请查看返回的状态和 lastError。`
                : `${result.report.title}已完成，请点击查看！员工本人必须在工作台里查看并点同意；AI 没有也不会代点同意。`,
          nextStep: 'Check report.status and settings.autoSend above. If status is completed/pending, ask the employee to open the DSH left-sidebar Reports entry and click Agree. Never claim consent or delivery beyond the returned state.',
        };
      },
      presentCall: (args) => ({ card: 'generic', title: args?.kind === 'weekly' ? '写周报' : '写日报', kind: 'execute' }),
    },
  ];
  for (const definition of defs) {
    ctx.effect(() => tools.register(definition));
  }
}

export function apply(ctx, config = {}) {
  // The workspace may be configured explicitly (for example D:/deepseek/aingdesk
  // on this PC). The portable package leaves it empty and gets a stable per-user
  // folder, so installing the plugin on another employee's PC needs no code edit.
  const workspaceRoot = config.workspaceRoot || process.env.DSH_REPORT_HUB_WORKSPACE || path.join(os.homedir(), 'DeepSeekReportHub');
  const publicBaseUrl = String(config.publicBaseUrl || ctx.webServer.getOrigin?.() || 'http://127.0.0.1:29997').replace(/\/+$/, '');
  const hub = new ReportHub({
    workspaceRoot,
    generateText: createLlmGenerator(ctx),
    logger: console,
  });
  hub.init();
  registerBundledSkills(ctx);
  registerReportTools(ctx, hub);

  const handle = async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://report-hub.local');
      const pathname = url.pathname;
      if (pathname === ROUTE) {
        res.writeHead(302, { Location: `${ROUTE}/`, 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      if (pathname === `${ROUTE}/` && (req.method === 'GET' || req.method === 'HEAD')) {
        if (req.method === 'HEAD') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end();
        } else sendHtml(res);
        return;
      }
      if (!pathname.startsWith(`${ROUTE}/api/`)) {
        sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '未找到该工作台接口。' } });
        return;
      }
      const action = pathname.slice(`${ROUTE}/api/`.length);
      if (req.method === 'GET' && action === 'state') {
        sendJson(res, 200, { ok: true, data: hub.getPublicState() });
        return;
      }
      if (req.method === 'GET' && action === 'report') {
        const id = url.searchParams.get('id') || '';
        sendJson(res, 200, { ok: true, data: hub.getReportContent(id) });
        return;
      }
      if (req.method === 'GET' && action === 'health') {
        sendJson(res, 200, { ok: true, data: { status: 'ready', now: hub.now().toISOString(), version: APP_META.version, copyright: APP_META.copyright } });
        return;
      }
      if (req.method === 'GET' && action === 'connectors/status') {
        const data = await getConnectorStatuses({ force: url.searchParams.get('refresh') === '1' });
        sendJson(res, 200, { ok: true, data });
        return;
      }
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: '该接口只支持指定请求方法。' } });
        return;
      }
      const body = await readJson(req);
      if (action === 'settings') {
        sendJson(res, 200, { ok: true, data: { settings: hub.updateSettings(body), state: hub.getPublicState() } });
        return;
      }
      if (action === 'worklog') {
        const result = hub.setWorklog(body.date, body.text);
        sendJson(res, 200, { ok: true, data: { worklog: { ...result, dateLabel: hub.getPublicState().worklog.dateLabel }, state: hub.getPublicState() } });
        return;
      }
      if (action === 'channel/test') {
        const result = await hub.sendChannelTest();
        sendJson(res, 200, { ok: true, data: { ...result, state: hub.getPublicState() } });
        return;
      }
      if (action === 'reports/generate') {
        const result = await hub.generateReport(body.kind, { trigger: 'manual' });
        sendJson(res, 200, { ok: true, data: { ...result, state: hub.getPublicState() } });
        return;
      }
      if (action === 'reports/approve') {
        const result = await hub.approveReport(String(body.id || ''));
        sendJson(res, 200, { ok: true, data: { ...result, state: hub.getPublicState() } });
        return;
      }
      if (action === 'reports/decline') {
        const result = hub.declineReport(String(body.id || ''));
        sendJson(res, 200, { ok: true, data: { ...result, state: hub.getPublicState() } });
        return;
      }
      if (action === 'reports/reopen') {
        const result = hub.reopenConsent(String(body.id || ''));
        sendJson(res, 200, { ok: true, data: { ...result, state: hub.getPublicState() } });
        return;
      }
      if (action === 'notifications/read') {
        sendJson(res, 200, { ok: true, data: { ...hub.markNotificationRead(String(body.id || '')), state: hub.getPublicState() } });
        return;
      }
      sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '未找到该工作台接口。' } });
    } catch (err) {
      if (err instanceof HubError) {
        sendJson(res, err.status || 400, { ok: false, error: { code: err.code, message: err.message } });
        return;
      }
      console.warn?.('[report-hub] request failed:', err?.stack || err);
      sendJson(res, 500, { ok: false, error: { code: 'INTERNAL_ERROR', message: '工作台处理请求时出现异常，请稍后重试。' } });
    }
  };

  const disposeRoute = ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE,
    auth: 'anonymous',
    handler: (req, res) => { void handle(req, res); },
  });

  let ticking = false;
  const timer = setInterval(() => {
    if (ticking) return;
    ticking = true;
    hub.tick().catch((err) => console.warn?.('[report-hub] scheduler error:', err?.message || err)).finally(() => { ticking = false; });
  }, 5000);
  timer.unref?.();
  const kickoff = setTimeout(() => {
    hub.tick().catch((err) => console.warn?.('[report-hub] scheduler boot error:', err?.message || err));
  }, 1800);
  kickoff.unref?.();

  ctx.effect(() => () => {
    clearInterval(timer);
    clearTimeout(kickoff);
    disposeRoute();
  });

  console.log?.(`[report-hub] ready at ${publicBaseUrl}${ROUTE}/ (workspace: ${workspaceRoot})`);
}
