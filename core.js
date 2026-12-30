import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHmac, randomUUID } from 'node:crypto';
import { sendViaConnector } from './connectors.js';

export const TIME_ZONE = 'Asia/Shanghai';
export const KIND_LABEL = { daily: '日报', weekly: '周报' };
export const WEEKDAY_LABEL = { 1: '星期一', 2: '星期二', 3: '星期三', 4: '星期四', 5: '星期五', 6: '星期六', 7: '星期日' };

let packageVersion = '1.4.1';
try {
  const pkg = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
  if (typeof pkg.version === 'string' && pkg.version.trim()) packageVersion = pkg.version.trim();
} catch {
  // Keep the build-time fallback if package metadata cannot be read.
}
export const APP_META = Object.freeze({
  name: '日报周报工作台',
  version: packageVersion,
  copyright: '© 2026 hlup.cn',
});

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FEISHU_RE = /^https:\/\/open\.(?:feishu\.cn|larksuite\.com)\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9_-]+(?:\?.*)?$/;
const DINGTALK_RE = /^https:\/\/oapi\.dingtalk\.com\/robot\/send\?access_token=[A-Za-z0-9_-]+(?:&.*)?$/;
const WECOM_RE = /^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[A-Za-z0-9-]+(?:&.*)?$/;
const COMPLETED_STATUSES = new Set(['completed', 'sending', 'sent', 'simulated', 'send_failed', 'declined']);

export class HubError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'HubError';
    this.code = code;
    this.status = status;
  }
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function safeUserName() {
  try {
    return os.userInfo().username || '员工';
  } catch {
    return '员工';
  }
}

function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch {
    try { fs.rmSync(file, { force: true }); } catch {}
    fs.renameSync(tmp, file);
  }
}

function parseDateString(dateStr) {
  if (!DATE_RE.test(dateStr)) throw new HubError('BAD_DATE', '日期格式应为 YYYY-MM-DD');
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new HubError('BAD_DATE', '日期不存在');
  }
  return { y, m, d, dt };
}

function dateStringFromUtc(dt) {
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function addDays(dateStr, delta) {
  const { dt } = parseDateString(dateStr);
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dateStringFromUtc(dt);
}

export function formatDateLabel(dateStr) {
  const { m, d, dt } = parseDateString(dateStr);
  const wd = dt.getUTCDay() || 7;
  return `${m}月${d}日 ${WEEKDAY_LABEL[wd]}`;
}

export function getZonedParts(now, timeZone = TIME_ZONE) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  const obj = {};
  for (const p of fmt.formatToParts(now)) if (p.type !== 'literal') obj[p.type] = p.value;
  const year = Number(obj.year);
  const month = Number(obj.month);
  const day = Number(obj.day);
  const hour = Number(obj.hour);
  const minute = Number(obj.minute);
  const date = `${year}-${pad2(month)}-${pad2(day)}`;
  const { dt } = parseDateString(date);
  const weekday = dt.getUTCDay() || 7;
  const week = getIsoWeek(date);
  return {
    date, time: `${pad2(hour)}:${pad2(minute)}`, hour, minute, year, month, day, weekday,
    weekKey: week.key, weekYear: week.year, week: week.week,
    dateLabel: formatDateLabel(date),
    weekRangeLabel: week.rangeLabel,
  };
}

export function getIsoWeek(dateStr) {
  const { dt } = parseDateString(dateStr);
  const d = new Date(dt.getTime());
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const isoYear = d.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const week = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  const monday = addDays(dateStr, -(dayNum - 1));
  const sunday = addDays(monday, 6);
  const a = parseDateString(monday);
  const b = parseDateString(sunday);
  const range = a.m === b.m
    ? `${a.m}月${a.d}日—${b.d}日`
    : `${a.m}月${a.d}日—${b.m}月${b.d}日`;
  return { key: `${isoYear}-W${pad2(week)}`, year: isoYear, week, monday, sunday, rangeLabel: range };
}

export function weekDatesFor(dateStr) {
  const monday = addDays(dateStr, -((parseDateString(dateStr).dt.getUTCDay() || 7) - 1));
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

function plusDaysIso(dateStr, time, days) {
  return `${addDays(dateStr, days)}T${time}:00+08:00`;
}

export function nextOccurrences(settings, parts, currentReports = {}) {
  let dailyAt;
  if (currentReports.daily) dailyAt = plusDaysIso(parts.date, settings.dailyTime, 1);
  else if (parts.time < settings.dailyTime) dailyAt = plusDaysIso(parts.date, settings.dailyTime, 0);
  else dailyAt = plusDaysIso(parts.date, settings.dailyTime, 1);

  let weeklyAt;
  if (currentReports.weekly) {
    const nextMonday = addDays(parts.date, 8 - parts.weekday);
    weeklyAt = plusDaysIso(addDays(nextMonday, settings.weeklyDay - 1), settings.weeklyTime, 0);
  } else {
    let delta = (settings.weeklyDay - parts.weekday + 7) % 7;
    if (delta === 0 && parts.time >= settings.weeklyTime) delta = 7;
    weeklyAt = plusDaysIso(addDays(parts.date, delta), settings.weeklyTime, 0);
  }
  return { dailyAt, weeklyAt };
}

function weeklyIsDue(parts, settings) {
  if (parts.weekday > settings.weeklyDay) return true;
  if (parts.weekday === settings.weeklyDay && parts.time >= settings.weeklyTime) return true;
  return false;
}

export async function deliverToFeishu(webhook, text, { fetchImpl = globalThis.fetch, timeoutMs = 12000 } = {}) {
  let response;
  try {
    response = await fetchImpl(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ msg_type: 'text', content: { text } }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new Error(`无法连接飞书：${err?.message || err}`);
  }
  let raw = '';
  let data = null;
  try {
    raw = await response.text();
    data = raw ? JSON.parse(raw) : null;
  } catch {
    // Non-JSON replies are reported below without echoing the webhook.
  }
  const code = data?.code ?? data?.StatusCode;
  const ok = response.ok && (code === 0 || code === '0');
  if (!ok) {
    const msg = data?.msg || data?.StatusMessage || `HTTP ${response.status}`;
    throw new Error(`飞书返回失败：${msg}${typeof code === 'number' || typeof code === 'string' ? `（代码 ${code}）` : ''}`);
  }
  return { messageId: data?.data?.message_id || data?.message_id || null, raw: data };
}

export async function deliverToDingTalk(webhook, text, { secret = '', now = Date.now, fetchImpl = globalThis.fetch, timeoutMs = 12000 } = {}) {
  let target = webhook;
  if (secret) {
    let url;
    try {
      url = new URL(webhook);
    } catch {
      throw new Error('钉钉 Webhook 地址格式不正确。');
    }
    const timestamp = String(now());
    const sign = createHmac('sha256', secret).update(`${timestamp}\n${secret}`).digest('base64');
    url.searchParams.set('timestamp', timestamp);
    url.searchParams.set('sign', sign);
    target = url.toString();
  }
  let response;
  try {
    response = await fetchImpl(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ msgtype: 'text', text: { content: text } }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new Error(`无法连接钉钉：${err?.message || err}`);
  }
  let raw = '';
  let data = null;
  try {
    raw = await response.text();
    data = raw ? JSON.parse(raw) : null;
  } catch {
    // Non-JSON replies are reported below without echoing the webhook or its token.
  }
  const code = data?.errcode ?? data?.code;
  const ok = response.ok && (code === 0 || code === '0');
  if (!ok) {
    const msg = data?.errmsg || data?.message || `HTTP ${response.status}`;
    throw new Error(`钉钉返回失败：${msg}${typeof code === 'number' || typeof code === 'string' ? `（代码 ${code}）` : ''}`);
  }
  return { messageId: data?.request_id || data?.data?.messageId || data?.messageId || null, raw: data };
}

export async function deliverToWeCom(webhook, text, { fetchImpl = globalThis.fetch, timeoutMs = 12000 } = {}) {
  let response;
  try {
    response = await fetchImpl(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ msgtype: 'text', text: { content: text } }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new Error(`无法连接企业微信：${err?.message || err}`);
  }
  let raw = '';
  let data = null;
  try {
    raw = await response.text();
    data = raw ? JSON.parse(raw) : null;
  } catch {
    // Non-JSON replies are reported below without echoing the webhook key.
  }
  const code = data?.errcode;
  const ok = response.ok && (code === 0 || code === '0');
  if (!ok) {
    const msg = data?.errmsg || `HTTP ${response.status}`;
    throw new Error(`企业微信返回失败：${msg}${typeof code === 'number' || typeof code === 'string' ? `（代码 ${code}）` : ''}`);
  }
  return { messageId: data?.msgid || data?.request_id || null, raw: data };
}

function noSourceMessage(kind) {
  return kind === 'daily'
    ? '还没有找到今天的工作记录。请先在本页填写并保存「今日工作记录」，再点击「写日报」。'
    : '本周还没有工作记录或已完成的日报。请先填写工作记录，再点击「写周报」。';
}

function deliveryModeFor(channel) {
  if (channel === 'feishu' || channel === 'dingtalk' || channel === 'wecom') return `${channel}-webhook`;
  return channel || 'demo';
}

function deliveryProviderLabel(channel) {
  if (channel === 'dingtalk-connector') return '钉钉连接器';
  if (channel === 'wecom-connector') return '企业微信连接器';
  if (channel === 'feishu-connector') return '飞书连接器';
  if (channel === 'dingtalk-webhook' || channel === 'dingtalk') return '钉钉';
  if (channel === 'wecom-webhook' || channel === 'wecom') return '企业微信';
  if (channel === 'feishu-webhook' || channel === 'feishu') return '飞书';
  return '通知渠道';
}

export const MAX_DELIVERY_MESSAGE_BYTES = 20000;
const TRUNCATION_NOTE = '\n\n（报告较长，已截断；完整版请到日报周报工作台查看。）';

function truncateUtf8(text, maxBytes) {
  if (maxBytes <= 0) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let out = '';
  let used = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch, 'utf8');
    if (used + size > maxBytes) break;
    out += ch;
    used += size;
  }
  return out.trimEnd();
}

export function buildBossReportMessage(report, content) {
  const header = `${report.employeeName || ''}的${KIND_LABEL[report.kind] || '报告'}已完成，请查看。`;
  const body = String(content ?? '').replace(/\r\n/g, '\n').trim();
  if (!body) return header;
  const full = `${header}\n\n${body}`;
  if (Buffer.byteLength(full, 'utf8') <= MAX_DELIVERY_MESSAGE_BYTES) return full;
  const budget = MAX_DELIVERY_MESSAGE_BYTES - Buffer.byteLength(`${header}\n\n${TRUNCATION_NOTE}`, 'utf8');
  if (budget <= 0) return header;
  return `${header}\n\n${truncateUtf8(body, budget)}${TRUNCATION_NOTE}`;
}

const CONNECTOR_CHANNELS = ['dingtalk-connector', 'wecom-connector', 'feishu-connector'];
const ALL_CHANNELS = ['demo', 'feishu', 'dingtalk', 'wecom', ...CONNECTOR_CHANNELS];

export class ReportHub {
  constructor({ workspaceRoot, generateText, sendFeishu = deliverToFeishu, sendDingtalk = deliverToDingTalk, sendWecom = deliverToWeCom, sendConnector = sendViaConnector, now = () => new Date(), logger = console }) {
    if (!workspaceRoot) throw new Error('workspaceRoot is required');
    if (typeof generateText !== 'function') throw new Error('generateText is required');
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.dataDir = path.join(this.workspaceRoot, 'reports');
    this.stateDir = path.join(this.dataDir, '.state');
    this.statePath = path.join(this.stateDir, 'state.json');
    this.generateText = generateText;
    this.sendFeishu = sendFeishu;
    this.sendDingtalk = sendDingtalk;
    this.sendWecom = sendWecom;
    this.sendConnector = sendConnector;
    this.now = now;
    this.logger = logger;
    this._generating = new Set();
    this._sending = new Set();
    this._ticking = false;
    this.state = null;
  }

  _defaultState() {
    return {
      version: 1,
      settings: {
        employeeName: safeUserName(),
        bossName: '老板',
        dailyTime: '18:00',
        weeklyDay: 5,
        weeklyTime: '17:00',
        timezone: TIME_ZONE,
        notifyChannel: 'demo',
        autoSend: false,
        feishuWebhook: '',
        dingtalkWebhook: '',
        dingtalkSecret: '',
        wecomWebhook: '',
        connectorTarget: '',
        connectorTargetKind: 'person',
      },
      reports: {},
      notifications: [],
      failures: {},
      scheduler: { lastDailyDate: null, lastWeeklyKey: null },
      updatedAt: new Date().toISOString(),
    };
  }

  init() {
    for (const dir of [this.dataDir, this.stateDir, path.join(this.dataDir, 'daily'), path.join(this.dataDir, 'weekly'), path.join(this.dataDir, 'worklog')]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const defaults = this._defaultState();
    if (!fs.existsSync(this.statePath)) {
      this.state = defaults;
      this._saveState();
    } else {
      const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      this.state = {
        ...defaults,
        ...parsed,
        settings: { ...defaults.settings, ...(parsed.settings || {}) },
        reports: parsed.reports || {},
        notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
        failures: parsed.failures || {},
        scheduler: { ...defaults.scheduler, ...(parsed.scheduler || {}) },
      };
      if (parsed.settings && parsed.settings.notifyChannel === undefined) {
        this.state.settings.notifyChannel = this.state.settings.feishuWebhook ? 'feishu' : 'demo';
      }
    }
    // A previous process may have died after persisting the transient "sending" state.
    let repaired = false;
    for (const report of Object.values(this.state.reports)) {
      if (report.status === 'sending') {
        report.status = 'send_failed';
        report.lastError = '上次发送被中断，请点击重试。';
        repaired = true;
      }
    }
    // Older versions only stored a failure marker. Turn a currently relevant
    // failure into an inbox reminder once, so a missed scheduled report is not
    // silently lost when the workbench was closed.
    let reminderAdded = false;
    const nowParts = getZonedParts(this.now(), TIME_ZONE);
    const activeIds = new Set([`daily:${nowParts.date}`, `weekly:${nowParts.weekKey}`]);
    for (const [reportId, failure] of Object.entries(this.state.failures)) {
      if (!failure || !activeIds.has(reportId)) continue;
      const kind = reportId.startsWith('daily:') ? 'daily' : 'weekly';
      const existingReport = this.state.reports[reportId];
      if (existingReport && COMPLETED_STATUSES.has(existingReport.status)) continue;
      if (!this.state.notifications.some((n) => n.reportId === reportId && n.type === 'reminder' && !n.resolvedAt)) {
        this._rememberReminder(reportId, kind, failure);
        reminderAdded = true;
      }
    }
    if (repaired || reminderAdded) this._saveState();
  }

  _saveState() {
    this.state.updatedAt = this.now().toISOString();
    atomicWrite(this.statePath, JSON.stringify(this.state, null, 2) + '\n');
  }

  _rel(file) {
    return path.relative(this.workspaceRoot, file).replaceAll('\\', '/');
  }

  _dateFile(date) {
    return path.join(this.dataDir, 'worklog', `${date}.md`);
  }

  _reportFile(kind, period) {
    return path.join(this.dataDir, kind, `${period}.md`);
  }

  _readWorklog(date) {
    try { return fs.readFileSync(this._dateFile(date), 'utf8'); } catch { return ''; }
  }

  _rememberReminder(reportId, kind, failure) {
    const label = KIND_LABEL[kind] || '报告';
    const name = this.state.settings.employeeName;
    const missingSource = failure.code === 'NO_WORKLOG';
    const text = missingSource
      ? `${name}的${label}还没写成：缺少工作记录。请补充工作记录后重新生成。`
      : `${name}的${label}还没写成：${failure.message} 请打开工作台重试。`;
    let item = this.state.notifications.find((n) => n.reportId === reportId && n.type === 'reminder' && !n.resolvedAt);
    if (!item) {
      item = { id: randomUUID(), reportId, kind, type: 'reminder' };
      this.state.notifications.push(item);
    }
    Object.assign(item, {
      text,
      createdAt: failure.at || this.now().toISOString(),
      read: false,
      action: missingSource ? 'worklog' : 'generate',
      code: failure.code || null,
      resolvedAt: null,
    });
    return item;
  }

  _resolveReminders(reportId, at) {
    for (const n of this.state.notifications) {
      if (n.reportId === reportId && n.type === 'reminder' && !n.resolvedAt) {
        n.read = true;
        n.resolvedAt = at;
      }
    }
  }

  _rememberDeliveryReminder(report) {
    const label = KIND_LABEL[report.kind] || '报告';
    const provider = deliveryProviderLabel(report.delivery?.channel);
    const name = report.employeeName || this.state.settings.employeeName;
    const exhausted = (Number(report.autoRetryCount) || 0) >= 3 || !report.nextAutoRetryAt;
    const reason = report.lastError || '未知错误';
    let item = this.state.notifications.find((n) => n.reportId === report.id && n.type === 'reminder' && !n.resolvedAt);
    if (!item) {
      item = { id: randomUUID(), reportId: report.id, kind: report.kind, type: 'reminder' };
      this.state.notifications.push(item);
    }
    Object.assign(item, {
      text: exhausted
        ? `${name}的${label}自动发送到${provider}失败：${reason} 自动重试已用完，请打开工作台手动重试。`
        : `${name}的${label}自动发送到${provider}失败：${reason} 系统会自动重试，也可打开工作台手动重试。`,
      createdAt: this.now().toISOString(),
      read: false,
      action: 'retry',
      code: 'AUTO_SEND_FAILED',
      resolvedAt: null,
    });
    return item;
  }

  _armAutoRetry(report) {
    const count = Number(report.autoRetryCount) || 0;
    if (count >= 3) {
      report.nextAutoRetryAt = null;
      return false;
    }
    const delayMinutes = 2 ** count; // after attempts 1, 2, 3: retry in 1, 2, 4 minutes
    report.autoRetryCount = count + 1;
    report.nextAutoRetryAt = new Date(this.now().getTime() + delayMinutes * 60000).toISOString();
    return true;
  }

  _activeChannel() {
    const s = this.state.settings;
    if (CONNECTOR_CHANNELS.includes(s.notifyChannel) && s.connectorTarget) return s.notifyChannel;
    if (s.notifyChannel === 'feishu' && s.feishuWebhook) return 'feishu';
    if (s.notifyChannel === 'dingtalk' && s.dingtalkWebhook) return 'dingtalk';
    if (s.notifyChannel === 'wecom' && s.wecomWebhook) return 'wecom';
    return 'demo';
  }

  _publicSettings() {
    const s = this.state.settings;
    const webhook = s.feishuWebhook || '';
    const channel = this._activeChannel();
    return {
      employeeName: s.employeeName,
      bossName: s.bossName,
      dailyTime: s.dailyTime,
      weeklyDay: s.weeklyDay,
      weeklyTime: s.weeklyTime,
      timezone: s.timezone,
      notifyChannel: channel,
      autoSend: Boolean(s.autoSend),
      feishuConfigured: Boolean(webhook),
      feishuHint: webhook ? `…${webhook.slice(-6)}` : '',
      dingtalkConfigured: Boolean(s.dingtalkWebhook),
      dingtalkSecretConfigured: Boolean(s.dingtalkSecret),
      wecomConfigured: Boolean(s.wecomWebhook),
      connectorTarget: s.connectorTarget || '',
      connectorTargetKind: s.connectorTargetKind || 'person',
      deliveryMode: deliveryModeFor(channel),
    };
  }

  publicReport(r) {
    const kindLabel = KIND_LABEL[r.kind];
    const statusLabel = {
      completed: r.consent === 'pending' ? '待你同意' : '已完成',
      sending: '发送中…',
      sent: r.approvedVia === 'auto' ? '已自动发送给老板' : '已发送给老板',
      simulated: '演示发送 · 未真实外发',
      send_failed: r.approvedVia === 'auto' && r.nextAutoRetryAt ? '自动发送失败 · 将重试' : '发送失败 · 可重试',
      declined: '已暂不发送',
    }[r.status] || r.status;
    return {
      id: r.id, kind: r.kind, kindLabel, period: r.period, title: r.title, subtitle: r.subtitle,
      dateLabel: r.dateLabel || r.subtitle, status: r.status, statusLabel, consent: r.consent,
      createdAt: r.createdAt, completedAt: r.completedAt, approvedAt: r.approvedAt || null,
      declinedAt: r.declinedAt || null, sentAt: r.sentAt || null, delivery: r.delivery || null,
      lastError: r.lastError || null, file: r.file,
      contentAvailable: Boolean(r.file && fs.existsSync(path.join(this.workspaceRoot, r.file))),
      employeeName: r.employeeName,
      approvalSource: r.approvedVia || null,
      autoSent: r.approvedVia === 'auto',
      autoRetryCount: r.autoRetryCount || 0,
      nextAutoRetryAt: r.nextAutoRetryAt || null,
    };
  }

  getPublicState(now = this.now()) {
    const p = getZonedParts(now, TIME_ZONE);
    const current = {
      daily: `daily:${p.date}`,
      weekly: `weekly:${p.weekKey}`,
    };
    const currentReports = {};
    for (const kind of ['daily', 'weekly']) {
      const id = current[kind];
      if (this.state.reports[id]) currentReports[kind] = this.state.reports[id];
    }
    const reports = Object.values(this.state.reports)
      .sort((a, b) => String(b.completedAt || b.createdAt || '').localeCompare(String(a.completedAt || a.createdAt || '')))
      .map((r) => this.publicReport(r));
    const next = nextOccurrences(this.state.settings, p, currentReports);
    const failures = {};
    for (const kind of ['daily', 'weekly']) {
      if (this.state.failures[current[kind]]) failures[kind] = this.state.failures[current[kind]];
    }
    return {
      now: now.toISOString(),
      today: p.date,
      todayLabel: p.dateLabel,
      weekKey: p.weekKey,
      weekLabel: `${p.weekYear}年第${p.week}周 · ${p.weekRangeLabel}`,
      current,
      settings: this._publicSettings(),
      reports,
      currentReports: Object.fromEntries(Object.entries(currentReports).map(([k, r]) => [k, this.publicReport(r)])),
      failures,
      notifications: [...this.state.notifications]
        .filter((n) => !(n.type === 'reminder' && (n.resolvedAt || (n.reportId !== current.daily && n.reportId !== current.weekly))))
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, 40),
      worklog: { date: p.date, dateLabel: p.dateLabel, text: this._readWorklog(p.date) },
      schedule: { dailyAt: next.dailyAt, weeklyAt: next.weeklyAt, timezone: TIME_ZONE },
      deliveryMode: deliveryModeFor(this._activeChannel()),
      meta: APP_META,
    };
  }

  updateSettings(input = {}) {
    const prev = this.state.settings;
    const next = { ...prev };
    if (input.employeeName !== undefined) {
      const v = String(input.employeeName).trim();
      if (!v || v.length > 40) throw new HubError('BAD_NAME', '员工姓名不能为空，且不能超过 40 个字。');
      next.employeeName = v;
    }
    if (input.bossName !== undefined) {
      const v = String(input.bossName).trim();
      if (!v || v.length > 40) throw new HubError('BAD_NAME', '老板称呼不能为空，且不能超过 40 个字。');
      next.bossName = v;
    }
    if (input.dailyTime !== undefined) {
      const v = String(input.dailyTime).trim();
      if (!TIME_RE.test(v)) throw new HubError('BAD_TIME', '日报完成时间格式应为 HH:mm。');
      next.dailyTime = v;
    }
    if (input.weeklyTime !== undefined) {
      const v = String(input.weeklyTime).trim();
      if (!TIME_RE.test(v)) throw new HubError('BAD_TIME', '周报完成时间格式应为 HH:mm。');
      next.weeklyTime = v;
    }
    if (input.weeklyDay !== undefined) {
      const n = Number(input.weeklyDay);
      if (!Number.isInteger(n) || n < 1 || n > 7) throw new HubError('BAD_WEEKDAY', '周报完成日应为星期一到星期日。');
      next.weeklyDay = n;
    }
    if (input.notifyChannel !== undefined) {
      if (!ALL_CHANNELS.includes(input.notifyChannel)) throw new HubError('BAD_CHANNEL', '通知渠道只能是本地演示、钉钉/企业微信/飞书连接器或群机器人。');
      next.notifyChannel = input.notifyChannel;
    }
    if (input.autoSend !== undefined) {
      if (typeof input.autoSend !== 'boolean') throw new HubError('BAD_AUTO_SEND', '自动发送开关必须是布尔值。');
      next.autoSend = input.autoSend;
    }
    if (input.clearFeishu === true) {
      next.feishuWebhook = '';
      if (next.notifyChannel === 'feishu') { next.notifyChannel = 'demo'; next.autoSend = false; }
    } else if (typeof input.feishuWebhook === 'string' && input.feishuWebhook.trim()) {
      const v = input.feishuWebhook.trim();
      if (!FEISHU_RE.test(v)) {
        throw new HubError('BAD_WEBHOOK', '请输入飞书自定义机器人的 Webhook 地址（https://open.feishu.cn/open-apis/bot/v2/hook/…）。');
      }
      next.feishuWebhook = v;
      if (input.notifyChannel === undefined) next.notifyChannel = 'feishu';
    }
    if (input.clearDingtalk === true) {
      next.dingtalkWebhook = '';
      next.dingtalkSecret = '';
      if (next.notifyChannel === 'dingtalk') { next.notifyChannel = 'demo'; next.autoSend = false; }
    } else {
      if (typeof input.dingtalkWebhook === 'string' && input.dingtalkWebhook.trim()) {
        const v = input.dingtalkWebhook.trim();
        if (!DINGTALK_RE.test(v)) {
          throw new HubError('BAD_WEBHOOK', '请输入钉钉群自定义机器人的 Webhook 地址（https://oapi.dingtalk.com/robot/send?access_token=…）。');
        }
        next.dingtalkWebhook = v;
        if (input.notifyChannel === undefined) next.notifyChannel = 'dingtalk';
      }
      if (input.dingtalkSecret !== undefined) {
        const v = String(input.dingtalkSecret).trim();
        if (v && !/^SEC[0-9A-Za-z]+$/.test(v)) {
          throw new HubError('BAD_SECRET', '钉钉加签密钥应以 SEC 开头；如果机器人只用了自定义关键词，加签密钥可以留空。');
        }
        next.dingtalkSecret = v;
      }
    }
    if (input.clearWecom === true) {
      next.wecomWebhook = '';
      if (next.notifyChannel === 'wecom') { next.notifyChannel = 'demo'; next.autoSend = false; }
    } else if (typeof input.wecomWebhook === 'string' && input.wecomWebhook.trim()) {
      const v = input.wecomWebhook.trim();
      if (!WECOM_RE.test(v)) {
        throw new HubError('BAD_WEBHOOK', '请输入企业微信群机器人的 Webhook 地址（https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…）。');
      }
      next.wecomWebhook = v;
      if (input.notifyChannel === undefined) next.notifyChannel = 'wecom';
    }
    if (input.clearConnector === true) {
      next.connectorTarget = '';
      next.connectorTargetKind = 'person';
      if (CONNECTOR_CHANNELS.includes(next.notifyChannel)) { next.notifyChannel = 'demo'; next.autoSend = false; }
    } else {
      if (input.connectorTarget !== undefined) {
        const v = String(input.connectorTarget ?? '').trim();
        if (v.length > 80) throw new HubError('BAD_CONNECTOR_TARGET', '连接器收件人或群名称不能超过 80 个字。');
        next.connectorTarget = v;
      }
      if (input.connectorTargetKind !== undefined) {
        if (!['person', 'group'].includes(input.connectorTargetKind)) {
          throw new HubError('BAD_CONNECTOR_KIND', '连接器收件人类型只能是个人单聊或群聊。');
        }
        next.connectorTargetKind = input.connectorTargetKind;
      }
    }
    if (next.notifyChannel === 'feishu' && !next.feishuWebhook) throw new HubError('WEBHOOK_REQUIRED', '已选择飞书通知，请先填写并保存飞书群机器人 Webhook。');
    if (next.notifyChannel === 'dingtalk' && !next.dingtalkWebhook) throw new HubError('WEBHOOK_REQUIRED', '已选择钉钉通知，请先填写并保存钉钉群机器人 Webhook。');
    if (next.notifyChannel === 'wecom' && !next.wecomWebhook) throw new HubError('WEBHOOK_REQUIRED', '已选择企业微信通知，请先填写并保存企业微信群机器人 Webhook。');
    if (next.notifyChannel === 'feishu-connector') {
      if (input.connectorTargetKind === 'person') {
        throw new HubError('BAD_CONNECTOR_KIND', '当前版本飞书连接器只支持发送到群聊；请把收件人类型改为群聊，或改用飞书群机器人 Webhook。');
      }
      next.connectorTargetKind = 'group';
    }
    if (CONNECTOR_CHANNELS.includes(next.notifyChannel)) {
      if (!next.connectorTarget) {
        throw new HubError('CONNECTOR_TARGET_REQUIRED', '已选择 DSH 连接器通知，请先填写并保存收件人或群名称。');
      }
      if (next.notifyChannel === 'feishu-connector' && next.connectorTarget.length > 64) {
        throw new HubError('BAD_CONNECTOR_TARGET', '飞书群名称不能超过 64 个字，请使用飞书里的完整唯一群名。');
      }
      if (next.notifyChannel === 'wecom-connector' && next.connectorTargetKind === 'group' && next.connectorTarget === '我') {
        throw new HubError('BAD_CONNECTOR_TARGET', '企业微信群聊目标不能填“我”，请填写最近会话里的完整群名，或把收件人类型改为单聊。');
      }
    }
    if (next.autoSend && next.notifyChannel === 'demo') {
      if (input.autoSend === true) {
        throw new HubError('CHANNEL_REQUIRED', '自动发送需要先选择并保存有效的通知渠道：DSH 钉钉/企业微信/飞书连接器，或对应的群机器人 Webhook。');
      }
      next.autoSend = false;
    }
    this.state.settings = next;
    this._saveState();
    return this._publicSettings();
  }

  setWorklog(date, text) {
    parseDateString(String(date));
    const value = String(text ?? '');
    if (value.length > 20000) throw new HubError('WORKLOG_TOO_LONG', '工作记录最多 20,000 个字符。');
    const file = this._dateFile(date);
    if (!value.trim()) {
      fs.rmSync(file, { force: true });
      return { date, text: '' };
    }
    const normalized = value.replace(/\r\n/g, '\n').trimEnd() + '\n';
    atomicWrite(file, normalized);
    return { date, text: normalized };
  }

  appendWorklog(date, text) {
    parseDateString(String(date));
    const value = String(text ?? '').replace(/\r\n/g, '\n').trim();
    if (!value) throw new HubError('EMPTY_WORKLOG', '要追加的工作记录不能为空。');
    const additions = value.split('\n').map((line) => line.trim()).filter(Boolean)
      .map((line) => /^[-*]\s+/.test(line) ? line : `- ${line}`);
    const existing = this._readWorklog(date).replace(/\r\n/g, '\n').trimEnd();
    const combined = `${existing ? `${existing}\n` : ''}${additions.join('\n')}\n`;
    return this.setWorklog(date, combined);
  }

  _buildPrompt(kind, parts) {
    if (kind === 'daily') {
      const raw = this._readWorklog(parts.date).trim();
      if (!raw) throw new HubError('NO_WORKLOG', noSourceMessage('daily'), 422);
      const prompt = [
        '请根据下面的今日工作记录，写一份简洁、专业、可直接发送的中文日报。',
        '要求：',
        '1. 只使用给定材料，不编造数字、成果、姓名、日期或计划；没有的信息写“待补充”。',
        '2. 用 Markdown 二级标题（##）和小列表组织，通常包含：今日完成、进展与产出、问题与风险、明日计划。材料没有对应内容时，用“待补充”说明。',
        '3. 语言简洁，突出可交付结果；不要输出代码围栏、主标题、问候语或额外解释。',
        '',
        `【日期】${parts.dateLabel}`,
        '【今日工作记录】',
        raw,
      ].join('\n');
      return {
        system: '你是一名严谨、克制的中文职场写作助手。你的唯一信息来源是用户提供的工作记录；绝不虚构事实。',
        prompt,
        meta: { kind, dates: [parts.date], dateLabel: parts.dateLabel, weekLabel: '', dayCount: 1 },
      };
    }

    const dates = weekDatesFor(parts.date).filter((d) => d <= parts.date);
    const sections = [];
    const usedDates = new Set();
    for (const d of dates) {
      const raw = this._readWorklog(d).trim();
      if (raw) {
        sections.push(`【工作记录 · ${formatDateLabel(d)} · ${d}】\n${raw}`);
        usedDates.add(d);
      }
    }
    for (const d of dates) {
      const r = this.state.reports[`daily:${d}`];
      if (!r || !['completed', 'sending', 'sent', 'simulated', 'send_failed', 'declined'].includes(r.status)) continue;
      try {
        const content = fs.readFileSync(path.join(this.workspaceRoot, r.file), 'utf8').trim();
        if (content) {
          sections.push(`【已完成的日报 · ${formatDateLabel(d)} · ${d}】\n${content}`);
          usedDates.add(d);
        }
      } catch { /* A missing daily file simply contributes no source. */ }
    }
    if (!sections.length) throw new HubError('NO_WORKLOG', noSourceMessage('weekly'), 422);
    const dayCount = usedDates.size;
    const prompt = [
      '请根据下面本周已提供的工作记录与已完成日报，归纳一份简洁、专业、可直接发送的中文周报。',
      '要求：',
      '1. 只使用给定材料，不编造数字、成果、姓名、日期或计划；材料没有的信息写“待补充”。',
      '2. 合并重复事项，但不要夸大覆盖范围：只统计实际提供的记录；未提供的日期不代表没有工作，也不得替员工编造。',
      '3. 用 Markdown 二级标题（##）和小列表组织，通常包含：本周完成、重点成果、问题与风险、下周计划。材料没有对应内容时，用“待补充”说明。',
      '4. 不要输出代码围栏、主标题、问候语或额外解释。',
      '',
      `【周期】${parts.weekYear}年第${parts.week}周（${parts.weekRangeLabel}）`,
      `【已提供记录的天数】${dayCount} 天`,
      sections.join('\n\n'),
    ].join('\n');
    return {
      system: '你是一名严谨、克制的中文职场写作助手。你的唯一信息来源是用户提供的工作记录和日报；绝不虚构事实。',
      prompt,
      meta: { kind, dates: [...usedDates], dateLabel: parts.dateLabel, weekLabel: `${parts.weekYear}年第${parts.week}周 · ${parts.weekRangeLabel}`, dayCount },
    };
  }

  async generateReport(kind, { trigger = 'manual', now = this.now() } = {}) {
    if (!KIND_LABEL[kind]) throw new HubError('BAD_KIND', '报告类型只能是 daily 或 weekly。');
    const parts = getZonedParts(now, TIME_ZONE);
    const id = kind === 'daily' ? `daily:${parts.date}` : `weekly:${parts.weekKey}`;
    const existing = this.state.reports[id];
    if (existing && COMPLETED_STATUSES.has(existing.status)) {
      return { report: this.publicReport(existing), alreadyCompleted: true };
    }
    if (this._generating.has(kind)) throw new HubError('GENERATING', '这份报告正在生成，请稍候。', 409);
    this._generating.add(kind);
    let failureRecorded = false;
    try {
      const request = this._buildPrompt(kind, parts);
      let text;
      try {
        text = await this.generateText(request);
      } catch (err) {
        throw new HubError('AI_FAILED', `AI 生成失败：${err?.message || err}`, 502);
      }
      text = String(text || '').trim();
      const fenced = text.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
      if (fenced) text = fenced[1].trim();
      if (text.length < 20) throw new HubError('AI_EMPTY', 'AI 没有返回可用的报告内容，请重试。', 502);

      const name = this.state.settings.employeeName;
      const isDaily = kind === 'daily';
      const title = `${name}的${KIND_LABEL[kind]}`;
      const subtitle = isDaily ? parts.dateLabel : `${parts.weekYear}年第${parts.week}周 · ${parts.weekRangeLabel}`;
      const file = this._reportFile(kind, isDaily ? parts.date : parts.weekKey);
      let content;
      if (isDaily) {
        content = `# ${name}的日报\n\n> ${parts.dateLabel}\n\n${text}\n`;
      } else {
        content = `# ${name}的周报\n\n> ${parts.weekYear}年第${parts.week}周 · ${parts.weekRangeLabel}\n> 数据范围：已提供的 ${request.meta.dayCount} 天记录\n\n${text}\n`;
      }
      atomicWrite(file, content);
      const completedAt = this.now().toISOString();
      const record = {
        id, kind, period: isDaily ? parts.date : parts.weekKey, title, subtitle,
        dateLabel: parts.dateLabel, file: this._rel(file), status: 'completed', consent: 'pending',
        employeeName: name, createdAt: completedAt, completedAt, consentRequestedAt: completedAt,
        approvedAt: null, declinedAt: null, sentAt: null, delivery: null, lastError: null,
        trigger, sourceDays: request.meta.dayCount,
      };
      this.state.reports[id] = record;
      delete this.state.failures[id];
      this._resolveReminders(id, completedAt);
      this.state.notifications.push({
        id: randomUUID(), reportId: id, kind, type: 'completion', text: `${name}的${KIND_LABEL[kind]}已完成，请点击查看！`,
        createdAt: completedAt, read: false,
      });
      this._saveState();
      let autoSendAttempted = false;
      if (this.state.settings.autoSend && this._activeChannel() !== 'demo') {
        autoSendAttempted = true;
        try {
          await this.approveReport(id, { source: 'auto' });
        } catch (autoErr) {
          this.logger.warn?.('[report-hub] automatic send failed to start:', autoErr?.message || autoErr);
        }
      }
      return { report: this.publicReport(this.state.reports[id] || record), alreadyCompleted: false, autoSendAttempted };
    } catch (err) {
      const failure = {
        at: this.now().toISOString(),
        code: err?.code || 'GENERATION_FAILED',
        message: err?.message || String(err),
        trigger,
      };
      this.state.failures[id] = failure;
      this._rememberReminder(id, kind, failure);
      this._saveState();
      failureRecorded = true;
      throw err;
    } finally {
      this._generating.delete(kind);
      void failureRecorded;
    }
  }

  async tick(now = this.now()) {
    if (this._ticking) return;
    this._ticking = true;
    try {
      const p = getZonedParts(now, TIME_ZONE);
      const s = this.state.settings;
      if (p.time >= s.dailyTime && this.state.scheduler.lastDailyDate !== p.date) {
        this.state.scheduler.lastDailyDate = p.date;
        this._saveState();
        if (!this.state.reports[`daily:${p.date}`]) {
          try { await this.generateReport('daily', { trigger: 'schedule', now }); }
          catch (err) { this.logger.warn?.('[report-hub] scheduled daily report failed:', err?.message || err); }
        }
      }
      if (weeklyIsDue(p, s) && this.state.scheduler.lastWeeklyKey !== p.weekKey) {
        this.state.scheduler.lastWeeklyKey = p.weekKey;
        this._saveState();
        if (!this.state.reports[`weekly:${p.weekKey}`]) {
          try { await this.generateReport('weekly', { trigger: 'schedule', now }); }
          catch (err) { this.logger.warn?.('[report-hub] scheduled weekly report failed:', err?.message || err); }
        }
      }
      await this._retryDueAutoSends(now);
    } finally {
      this._ticking = false;
    }
  }

  async _retryDueAutoSends(now = this.now()) {
    if (!this.state.settings.autoSend || this._activeChannel() === 'demo') return;
    const due = Object.values(this.state.reports)
      .filter((r) => r.approvedVia === 'auto' && r.status === 'send_failed' && r.nextAutoRetryAt && Date.parse(r.nextAutoRetryAt) <= now.getTime())
      .sort((a, b) => String(a.nextAutoRetryAt).localeCompare(String(b.nextAutoRetryAt)))
      .slice(0, 3);
    for (const report of due) {
      report.nextAutoRetryAt = null;
      this._saveState();
      try {
        await this.approveReport(report.id);
      } catch (err) {
        this.logger.warn?.('[report-hub] automatic retry failed:', err?.message || err);
      }
    }
  }

  async _sendCurrent(report) {
    const nowIso = this.now().toISOString();
    const employeeName = report.employeeName || this.state.settings.employeeName;
    const channel = this._activeChannel();
    if (channel === 'demo') {
      let message = `${employeeName}的${KIND_LABEL[report.kind]}已完成，请查看。`;
      try {
        message = buildBossReportMessage({ ...report, employeeName }, fs.readFileSync(path.join(this.workspaceRoot, report.file), 'utf8'));
      } catch {
        // The report body may be missing after manual file changes; the demo preview keeps the short notice.
      }
      report.delivery = { channel: 'demo', status: 'simulated', format: 'full', preview: message, attemptedAt: nowIso, error: null };
      report.status = 'simulated';
      report.sentAt = null;
      report.lastError = null;
      return;
    }
    const channelName = deliveryModeFor(channel);
    const provider = deliveryProviderLabel(channelName);
    try {
      const content = fs.readFileSync(path.join(this.workspaceRoot, report.file), 'utf8');
      const message = buildBossReportMessage({ ...report, employeeName }, content);
      const result = await this._deliverActive(message);
      report.status = 'sent';
      report.sentAt = this.now().toISOString();
      report.lastError = null;
      report.delivery = { channel: channelName, status: 'sent', format: 'full', messageId: result?.messageId || null, attemptedAt: nowIso, error: null };
    } catch (err) {
      report.status = 'send_failed';
      report.lastError = `${provider}通知发送失败：${err?.message || err}`;
      report.delivery = { channel: channelName, status: 'failed', attemptedAt: nowIso, error: report.lastError };
    }
  }

  async _deliverActive(message) {
    const s = this.state.settings;
    const channel = this._activeChannel();
    if (CONNECTOR_CHANNELS.includes(channel)) {
      return this.sendConnector({
        provider: channel.slice(0, -'-connector'.length),
        target: s.connectorTarget,
        kind: s.connectorTargetKind || 'person',
        text: message,
      });
    }
    if (channel === 'dingtalk') return this.sendDingtalk(s.dingtalkWebhook, message, { secret: s.dingtalkSecret || '' });
    if (channel === 'wecom') return this.sendWecom(s.wecomWebhook, message);
    if (channel === 'feishu') return this.sendFeishu(s.feishuWebhook, message);
    throw new HubError('CHANNEL_NOT_CONFIGURED', '还没有保存有效的通知渠道，请先在右侧选择 DSH 连接器或群机器人并保存。', 400);
  }

  async sendChannelTest() {
    const channel = this._activeChannel();
    if (channel === 'demo') {
      throw new HubError('CHANNEL_NOT_CONFIGURED', '还没有保存有效的通知渠道，请先选择 DSH 连接器并填写收件人，或选择群机器人并保存 Webhook。', 400);
    }
    const isConnector = CONNECTOR_CHANNELS.includes(channel);
    const shortLabel = channel.startsWith('dingtalk') ? '钉钉' : channel.startsWith('wecom') ? '企业微信' : '飞书';
    const provider = isConnector ? `${shortLabel}连接器` : shortLabel;
    const message = isConnector
      ? `【测试】${this.state.settings.employeeName}的日报周报工作台已通过 DSH 已登录的${shortLabel}连接器连接。之后经员工同意或预先授权，会通过连接器发送报告完成通知。`
      : `【测试】${this.state.settings.employeeName}的日报周报工作台已连接${shortLabel}群机器人。之后员工点同意，老板会收到报告完成通知。`;
    try {
      const result = await this._deliverActive(message);
      return { channel, provider, text: message, messageId: result?.messageId || null };
    } catch (err) {
      throw new HubError('TEST_SEND_FAILED', `${provider}测试消息发送失败：${err?.message || err}`, 502);
    }
  }

  async approveReport(id, { source = 'employee' } = {}) {
    const report = this.state.reports[id];
    if (!report) throw new HubError('NOT_FOUND', '没有找到这份报告。', 404);
    if (report.status === 'sent') return { report: this.publicReport(report), alreadySent: true };
    if (report.status === 'simulated' && this._activeChannel() === 'demo') {
      return { report: this.publicReport(report), alreadySent: true };
    }
    if (this._sending.has(id) || report.status === 'sending') throw new HubError('SENDING', '正在发送，请稍候。', 409);
    if (report.status === 'completed') {
      if (report.consent !== 'pending') throw new HubError('NOT_PENDING', '这份报告当前不在等待同意。', 409);
      report.consent = 'approved';
      report.approvedAt = this.now().toISOString();
      report.approvedVia = source === 'auto' ? 'auto' : 'employee';
      report.autoRetryCount = 0;
      report.nextAutoRetryAt = null;
    } else if (!['send_failed', 'simulated'].includes(report.status)) {
      if (report.status === 'declined') throw new HubError('DECLINED', '这份报告已选择暂不发送，请先重新发起同意。', 409);
      throw new HubError('NOT_READY', '这份报告尚未完成，不能发送。', 409);
    }
    this._sending.add(id);
    report.status = 'sending';
    report.lastError = null;
    this._saveState();
    try {
      await this._sendCurrent(report);
      if (report.status === 'sent' || report.status === 'simulated') {
        report.autoRetryCount = 0;
        report.nextAutoRetryAt = null;
        this._resolveReminders(report.id, this.now().toISOString());
      } else if (report.status === 'send_failed' && report.approvedVia === 'auto') {
        if (this.state.settings.autoSend) this._armAutoRetry(report);
        else report.nextAutoRetryAt = null;
        this._rememberDeliveryReminder(report);
      }
      this._saveState();
      return { report: this.publicReport(report), alreadySent: false };
    } finally {
      this._sending.delete(id);
    }
  }

  declineReport(id) {
    const report = this.state.reports[id];
    if (!report) throw new HubError('NOT_FOUND', '没有找到这份报告。', 404);
    if (report.status === 'sent' || report.status === 'simulated') throw new HubError('ALREADY_SENT', '这份报告已经发送，不能撤回。', 409);
    if (report.status !== 'completed' || report.consent !== 'pending') throw new HubError('NOT_PENDING', '这份报告当前不在等待同意。', 409);
    report.consent = 'declined';
    report.status = 'declined';
    report.declinedAt = this.now().toISOString();
    this._saveState();
    return { report: this.publicReport(report) };
  }

  reopenConsent(id) {
    const report = this.state.reports[id];
    if (!report) throw new HubError('NOT_FOUND', '没有找到这份报告。', 404);
    if (report.status !== 'declined') throw new HubError('NOT_DECLINED', '只有暂不发送的报告可以重新发起同意。', 409);
    report.consent = 'pending';
    report.status = 'completed';
    report.declinedAt = null;
    report.approvedAt = null;
    this._saveState();
    return { report: this.publicReport(report) };
  }

  getReportContent(id) {
    const report = this.state.reports[id];
    if (!report) throw new HubError('NOT_FOUND', '没有找到这份报告。', 404);
    const full = path.join(this.workspaceRoot, report.file);
    if (!fs.existsSync(full)) throw new HubError('FILE_MISSING', '报告文件不存在，请重新生成。', 404);
    return { report: this.publicReport(report), content: fs.readFileSync(full, 'utf8') };
  }

  markNotificationRead(id) {
    const item = this.state.notifications.find((n) => n.id === id);
    if (item) {
      item.read = true;
      this._saveState();
    }
    return { ok: true };
  }
}
