import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CONNECTOR_PROVIDERS = ['dingtalk', 'wecom', 'feishu'];

const META = {
  dingtalk: { label: '钉钉', env: 'DSH_REPORT_HUB_DWS_CLI' },
  wecom: { label: '企业微信', env: 'DSH_REPORT_HUB_WECOM_CLI' },
  feishu: { label: '飞书', env: 'DSH_REPORT_HUB_LARK_CLI' },
};

const DEFAULT_STATUS_TTL_MS = 15000;
const MAX_TARGET_LENGTH = 80;
const MAX_MESSAGE_BYTES = 20000;

function stripAnsi(value) {
  return String(value ?? '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/^\uFEFF/, '');
}

export function parseJsonLoose(value) {
  const text = stripAnsi(value).trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    // Some connectors print an informational line before or after their JSON.
  }
  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== '{' && text[start] !== '[') continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === '{' || ch === '[') depth += 1;
      else if (ch === '}' || ch === ']') {
        depth -= 1;
        if (depth === 0) {
          try {
            return JSON.parse(text.slice(start, i + 1));
          } catch {
            break;
          }
        }
      }
    }
  }
  return null;
}

function isFile(file, fsImpl = fs) {
  try {
    return fsImpl.statSync(file).isFile();
  } catch {
    return false;
  }
}

function directories(dir, fsImpl = fs) {
  try {
    return fsImpl.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

function versionOf(value) {
  return String(value).match(/\d+/g)?.map(Number) || [];
}

function compareVersionDescending(a, b) {
  const av = versionOf(a);
  const bv = versionOf(b);
  const length = Math.max(av.length, bv.length);
  for (let i = 0; i < length; i += 1) {
    const delta = (bv[i] || 0) - (av[i] || 0);
    if (delta) return delta;
  }
  return String(a).localeCompare(String(b));
}

function profileDirectories(env, homeDir, fsImpl) {
  const dirs = [];
  const add = (dir) => {
    if (dir && !dirs.some((existing) => path.resolve(existing) === path.resolve(dir)) && fsImpl.existsSync(dir)) dirs.push(dir);
  };
  if (env.DSH_PROFILE_DIR) add(path.resolve(String(env.DSH_PROFILE_DIR)));
  const dshHomes = [];
  if (env.DSH_HOME) dshHomes.push(path.resolve(String(env.DSH_HOME)));
  dshHomes.push(path.join(homeDir, '.dsh'));
  for (const home of [...new Set(dshHomes)]) {
    const profiles = path.join(home, 'profiles');
    const names = directories(profiles, fsImpl).sort((a, b) => {
      if (a === 'desktop') return -1;
      if (b === 'desktop') return 1;
      return a.localeCompare(b);
    });
    for (const name of names) add(path.join(profiles, name));
  }
  return dirs;
}

function firstBinary(dir, names, fsImpl) {
  for (const name of names) {
    const candidate = path.join(dir, name);
    if (isFile(candidate, fsImpl)) return candidate;
  }
  return null;
}

function findDingtalkCli(dshHome, platform, fsImpl) {
  const roots = [
    path.join(dshHome, 'cache', 'dingtalk', 'desktop'),
    path.join(dshHome, 'cache', 'dingtalk'),
  ];
  const names = platform === 'win32' ? ['dws.exe', 'dws'] : ['dws', 'dws.exe'];
  const candidates = [];
  for (const root of roots) {
    const direct = firstBinary(root, names, fsImpl);
    if (direct) candidates.push(direct);
    for (const entry of directories(root, fsImpl)) {
      if (!entry.toLowerCase().includes('dws')) continue;
      const base = path.join(root, entry);
      const found = firstBinary(base, names, fsImpl) || firstBinary(path.join(base, 'bin'), names, fsImpl);
      if (found) candidates.push(found);
    }
  }
  return [...new Set(candidates)].sort((a, b) => compareVersionDescending(a, b))[0] || null;
}

/**
 * Locate the CLIs that DSH itself installed for its connectors. No connector
 * credentials are read here; the CLI processes use the same sign-in as DSH.
 */
export function discoverConnectorClis({
  env = process.env,
  platform = process.platform,
  homeDir = os.homedir(),
  fsImpl = fs,
} = {}) {
  const result = { dingtalk: null, wecom: null, feishu: null };
  const overrideKeys = {
    dingtalk: 'DSH_REPORT_HUB_DWS_CLI',
    wecom: 'DSH_REPORT_HUB_WECOM_CLI',
    feishu: 'DSH_REPORT_HUB_LARK_CLI',
  };
  for (const provider of CONNECTOR_PROVIDERS) {
    const override = env[overrideKeys[provider]];
    if (override && String(override).trim()) result[provider] = String(override).trim();
  }

  const profiles = profileDirectories(env, homeDir, fsImpl);
  if (!result.feishu) {
    const names = platform === 'win32' ? ['lark-cli.exe', 'lark-cli'] : ['lark-cli', 'lark-cli.exe'];
    for (const profile of profiles) {
      const found = firstBinary(path.join(profile, 'node_modules', '@larksuite', 'cli', 'bin'), names, fsImpl);
      if (found) { result.feishu = found; break; }
    }
  }
  if (!result.wecom) {
    const names = platform === 'win32' ? ['wecom-cli.exe', 'wecom-cli'] : ['wecom-cli', 'wecom-cli.exe'];
    for (const profile of profiles) {
      const scope = path.join(profile, 'node_modules', '@wecom');
      const packages = ['cli', ...directories(scope, fsImpl).filter((name) => name.startsWith('cli-'))];
      for (const packageName of packages) {
        const found = firstBinary(path.join(scope, packageName, 'bin'), names, fsImpl);
        if (found) { result.wecom = found; break; }
      }
      if (result.wecom) break;
    }
  }
  if (!result.dingtalk) {
    const homes = [];
    if (env.DSH_HOME) homes.push(path.resolve(String(env.DSH_HOME)));
    homes.push(path.join(homeDir, '.dsh'));
    for (const home of [...new Set(homes)]) {
      const found = findDingtalkCli(home, platform, fsImpl);
      if (found) { result.dingtalk = found; break; }
    }
  }

  // Last resort: a user may have the connector CLI on PATH. A spawn ENOENT
  // later is reported as "not installed" instead of being mistaken for auth.
  if (!result.feishu) result.feishu = platform === 'win32' ? 'lark-cli.exe' : 'lark-cli';
  if (!result.wecom) result.wecom = platform === 'win32' ? 'wecom-cli.exe' : 'wecom-cli';
  if (!result.dingtalk) result.dingtalk = platform === 'win32' ? 'dws.exe' : 'dws';
  return result;
}

function defaultRun(command, args, { timeoutMs = 20000, env = process.env } = {}) {
  return new Promise((resolve) => {
    execFile(command, args, {
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024,
      encoding: 'utf8',
      env: { ...process.env, ...(env || {}) },
    }, (error, stdout, stderr) => {
      resolve({
        code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
        errorCode: error && typeof error.code === 'string' ? error.code : null,
        timedOut: Boolean(error?.killed),
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
      });
    });
  });
}

async function invoke(run, command, args, { timeoutMs = 20000, env } = {}) {
  try {
    const raw = await run(command, args, { timeoutMs, env });
    if (!raw || typeof raw !== 'object') {
      return { code: 1, errorCode: 'EMPTY_RESULT', timedOut: false, stdout: '', stderr: '' };
    }
    return {
      code: Number.isInteger(raw.code) ? raw.code : (raw.ok === false ? 1 : 0),
      errorCode: raw.errorCode || (raw.spawnError && String(raw.spawnError)) || null,
      timedOut: Boolean(raw.timedOut),
      stdout: String(raw.stdout ?? ''),
      stderr: String(raw.stderr ?? ''),
    };
  } catch (error) {
    return {
      code: 1,
      errorCode: typeof error?.code === 'string' ? error.code : 'EXEC_ERROR',
      timedOut: Boolean(error?.timedOut || error?.killed),
      stdout: '',
      stderr: String(error?.message || ''),
    };
  }
}

function sanitizeMessage(value) {
  return String(value ?? '')
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\b(?:ou|oc|om|on|of|ofg|cli|ding|wo)_[A-Za-z0-9_-]{3,}\b/gi, '[已隐藏]')
    .replace(/\b\d{12,}\b/g, '[已隐藏]')
    .replace(/\b[a-f0-9]{24,}\b/gi, '[已隐藏]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

function diagnostic(result, provider) {
  const label = META[provider].label;
  if (result.errorCode === 'ENOENT') {
    return `未找到${label}连接器，请先在 DSH 的插件页安装并连接${label}插件。`;
  }
  if (result.timedOut || result.errorCode === 'ETIMEDOUT') {
    return `${label}连接器响应超时，请稍后重试。`;
  }
  if (result.errorCode === 'EPERM' || result.errorCode === 'EACCES') {
    return `无法启动${label}连接器（系统权限被阻止）。请允许 DSH 启动连接器后重试，或改用对应平台的群机器人 Webhook 兜底。`;
  }
  const stdout = stripAnsi(result.stdout).trim();
  const stderr = stripAnsi(result.stderr).trim();
  const parsed = parseJsonLoose(stdout) || parseJsonLoose(stderr);
  const errorObject = parsed && typeof parsed.error === 'object' && parsed.error ? parsed.error : null;
  const code = errorObject?.code ?? parsed?.errcode ?? parsed?.code ?? parsed?.StatusCode ?? null;
  const reason = errorObject?.reason ?? parsed?.reason ?? '';
  const subtype = errorObject?.subtype ?? parsed?.subtype ?? '';
  const type = errorObject?.type ?? parsed?.type ?? '';
  let message = errorObject?.message || (typeof parsed?.error === 'string' ? parsed.error : '')
    || parsed?.message || parsed?.msg || parsed?.errmsg || parsed?.error_description || '';
  if (!message) {
    message = (stderr || stdout).split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      .filter((line) => !/^[{}[\],]+$/.test(line)).slice(-1)[0] || '';
  }
  const lowered = `${message} ${reason} ${subtype}`.toLowerCase();

  if (provider === 'feishu' && (code === 21001 || errorObject?.code === 21001 || type === 'policy' || subtype === 'access_denied' || /data security policy|platform policy|21001/.test(lowered))) {
    return '飞书平台数据安全策略阻止了该操作（21001）。请检查飞书插件授权或企业数据安全设置，或改用飞书群机器人 Webhook 兜底。';
  }
  if (provider === 'wecom' && (code === 853004 || /cli token expired|token expired/.test(lowered))) {
    return '企业微信连接器登录已过期，请到 DSH 的插件页重新连接企业微信。';
  }
  if (reason === 'confirmation_required' || /confirmation[_ ]required|无法交互确认|confirmation required/.test(lowered)) {
    return '连接器仍在等待员工确认，本次发送没有执行。请重新点同意，或开启预先授权的自动发送后重试。';
  }
  if (/unauthorized|not logged in|未登录|未授权|missing access token|invalid token|token expired/.test(lowered) || code === 401 || code === 99991663) {
    return `请先在 DSH 的插件页连接${label}，并确认登录仍然有效。`;
  }
  if (/multiple|ambiguous|多个|多人|多候选|candidate|候选/.test(lowered)) {
    return `${label}里找到了多个同名目标或候选，请把收件人/群名称改成唯一的名称后再试。`;
  }
  if (/not found|no such|不存在|找不到|no result|not match/.test(lowered)) {
    return `${label}里没有找到这个收件人或会话，请检查名称、群成员关系或最近会话范围。`;
  }
  if (message) {
    const safe = sanitizeMessage(message);
    if (safe) return `${label}连接器返回失败${code !== null && code !== undefined ? `（代码 ${sanitizeMessage(code)}）` : ''}：${safe}`;
  }
  return `${label}连接器返回失败${code !== null && code !== undefined ? `（代码 ${sanitizeMessage(code)}）` : ''}，请检查 DSH 中的连接器状态后重试。`;
}

function hasErrorPayload(parsed) {
  if (!parsed || typeof parsed !== 'object') return false;
  if (parsed.error) return true;
  if (parsed.ok === false || parsed.success === false) return true;
  const code = parsed.errcode ?? parsed.code ?? parsed.StatusCode;
  return code !== undefined && code !== null && code !== 0 && code !== '0';
}

function feishuIdentities(parsed) {
  const identities = parsed?.identities || parsed?.data?.identities || {};
  const botReady = identities?.bot?.available === true && identities?.bot?.status === 'ready';
  const userReady = identities?.user?.available === true && identities?.user?.status === 'ready';
  return { botReady, userReady };
}

function wecomStatus(authResult) {
  if (authResult.errorCode === 'ENOENT') return 'missing';
  const lines = stripAnsi(authResult.stdout).trim().toLowerCase().split(/\r?\n/).map((line) => line.trim());
  if (authResult.code === 0 && lines.includes('authorized')) return 'authorized';
  if (lines.includes('unauthorized')) return 'unauthorized';
  return 'unknown';
}

async function checkDingtalkStatus(cli, run, env) {
  const base = { provider: 'dingtalk', label: '钉钉', connected: false };
  const result = await invoke(run, cli, ['auth', 'status', '--readonly', '--format', 'json'], { timeoutMs: 15000, env });
  if (result.errorCode === 'ENOENT') {
    return { ...base, available: false, message: '未检测到 DSH 钉钉插件，请先在 DSH 的插件页连接钉钉。' };
  }
  const parsed = parseJsonLoose(result.stdout) || parseJsonLoose(result.stderr);
  if (result.code === 0 && parsed && parsed.success !== false && parsed.authenticated === true) {
    const identity = typeof parsed.user_name === 'string' ? sanitizeMessage(parsed.user_name).slice(0, 40) : '';
    return {
      ...base,
      available: true,
      connected: true,
      identity,
      message: identity ? `已连接：${identity}。可发送私聊或群聊通知。` : '已连接，可发送私聊或群聊通知。',
    };
  }
  if (result.code === 0 && parsed && parsed.authenticated === false) {
    return { ...base, available: true, message: '尚未在 DSH 的钉钉插件页连接钉钉，请先完成连接。' };
  }
  return { ...base, available: true, message: diagnostic(result, 'dingtalk') };
}

async function checkWecomStatus(cli, run, env) {
  const base = { provider: 'wecom', label: '企业微信', connected: false };
  const result = await invoke(run, cli, ['auth', 'show', '--status'], { timeoutMs: 15000, env });
  const status = wecomStatus(result);
  if (status === 'missing') {
    return { ...base, available: false, message: '未检测到 DSH 企业微信插件，请先在 DSH 的插件页连接企业微信。' };
  }
  if (status === 'authorized') {
    return { ...base, available: true, connected: true, message: '已授权，可发送给自己或最近会话。' };
  }
  if (status === 'unauthorized') {
    return { ...base, available: true, message: '尚未在 DSH 的企业微信插件页连接企业微信，请先扫码授权。' };
  }
  return { ...base, available: true, message: diagnostic(result, 'wecom') };
}

async function checkFeishuStatus(cli, run, env) {
  const base = { provider: 'feishu', label: '飞书', connected: false, botReady: false, userReady: false };
  const result = await invoke(run, cli, ['auth', 'status'], { timeoutMs: 15000, env });
  if (result.errorCode === 'ENOENT') {
    return { ...base, available: false, message: '未检测到 DSH 飞书插件，请先在 DSH 的插件页连接飞书。' };
  }
  const parsed = parseJsonLoose(result.stdout) || parseJsonLoose(result.stderr);
  if (result.code === 0 && parsed && !hasErrorPayload(parsed)) {
    const { botReady, userReady } = feishuIdentities(parsed);
    if (botReady || userReady) {
      const message = botReady && userReady
        ? '机器人身份与用户身份均已就绪；发送到群聊时会优先使用用户身份。'
        : userReady
          ? '用户身份已就绪；可向该用户可见的群聊发送。'
          : '机器人身份已就绪，用户身份未登录；当前版本只支持由机器人向它已加入的群聊发送，且受企业数据安全策略限制。';
      return { ...base, available: true, connected: true, botReady, userReady, warning: !userReady, message };
    }
    return { ...base, available: true, message: '尚未在 DSH 的飞书插件页完成登录，请先连接飞书。' };
  }
  return { ...base, available: true, message: diagnostic(result, 'feishu') };
}

function extractWecomIdentityId(parsed) {
  const containers = [];
  const add = (value) => { if (value && typeof value === 'object' && !containers.includes(value)) containers.push(value); };
  add(parsed);
  add(parsed?.data);
  add(parsed?.result);
  const keys = ['userid', 'user_id', 'userid_plain', 'user_id_plain'];
  for (const container of containers) {
    for (const key of keys) {
      const value = container[key];
      if (typeof value === 'string' && value.trim() && !/\s/.test(value.trim())) return value.trim();
    }
  }
  const strings = [];
  const collect = (value, depth = 0) => {
    if (depth > 3) return;
    if (typeof value === 'string') strings.push(value);
    else if (Array.isArray(value)) value.forEach((item) => collect(item, depth + 1));
    else if (value && typeof value === 'object') Object.values(value).forEach((item) => collect(item, depth + 1));
  };
  collect(parsed);
  for (const text of strings) {
    const labeled = text.match(/(?:userid|user_id|用户\s*ID|用户标识)\s*[:：=]\s*["']?([A-Za-z0-9_-]{3,})/i);
    if (labeled) return labeled[1];
    const wo = text.match(/\bwo[A-Za-z0-9_-]{3,}\b/);
    if (wo) return wo[0];
  }
  return null;
}

function sessionList(parsed) {
  if (Array.isArray(parsed?.sessions)) return parsed.sessions;
  if (Array.isArray(parsed?.data?.sessions)) return parsed.data.sessions;
  if (Array.isArray(parsed?.result?.sessions)) return parsed.result.sessions;
  if (Array.isArray(parsed?.data?.items)) return parsed.data.items;
  return [];
}

function assertText(text) {
  const value = String(text ?? '').trim();
  if (!value) throw new Error('报告通知内容为空，不能发送。');
  if (Buffer.byteLength(value, 'utf8') > MAX_MESSAGE_BYTES) throw new Error('报告通知内容过长，超过连接器单条消息上限。');
  return value;
}

function assertTarget(target) {
  const value = String(target ?? '').trim();
  if (!value) throw new Error('还没有填写连接器收件人，请先在工作台保存收件人或群名称。');
  if (value.length > MAX_TARGET_LENGTH) throw new Error(`收件人或群名称不能超过 ${MAX_TARGET_LENGTH} 个字。`);
  return value;
}

function normalizeKind(kind) {
  return kind === 'group' ? 'group' : 'person';
}

async function sendDingtalk({ cli, target, kind, text, run, env }) {
  const toGroup = normalizeKind(kind) === 'group';
  const args = [
    'chat',
    toGroup ? '+send-to-group' : '+dm',
    toGroup ? '--group' : '--to',
    target,
    '--content',
    text,
    '--format',
    'json',
    '--yes',
  ];
  const result = await invoke(run, cli, args, { timeoutMs: 30000, env });
  const parsed = parseJsonLoose(result.stdout) || parseJsonLoose(result.stderr);
  if (result.code !== 0 || !parsed || hasErrorPayload(parsed) || (parsed && typeof parsed === 'object' && parsed.error)) {
    throw new Error(diagnostic(result, 'dingtalk'));
  }
  return { messageId: null, targetLabel: target, kind: toGroup ? 'group' : 'person' };
}

async function sendWecom({ cli, target, kind, text, run, env }) {
  const targetKind = normalizeKind(kind);
  if (targetKind === 'group' && target === '我') {
    throw new Error('群聊目标不能填“我”，请填写最近会话里的完整群名，或把目标类型改为单聊。');
  }
  let chatId = null;
  if (target === '我') {
    const who = await invoke(run, cli, ['identity', 'whoami'], { timeoutMs: 20000, env });
    const whoParsed = parseJsonLoose(who.stdout) || parseJsonLoose(who.stderr);
    if (who.code !== 0 || !whoParsed || hasErrorPayload(whoParsed)) {
      throw new Error(diagnostic(who, 'wecom'));
    }
    chatId = extractWecomIdentityId(whoParsed);
    if (!chatId) {
      throw new Error('企业微信连接器没有返回可用的本人会话信息。请先在企业微信里给机器人发一条消息，然后把目标改为最近会话里的会话名称。');
    }
  } else {
    const list = await invoke(run, cli, ['message', 'aibot', 'sessions', 'list'], { timeoutMs: 20000, env });
    const parsed = parseJsonLoose(list.stdout) || parseJsonLoose(list.stderr);
    if (list.code !== 0 || !parsed || hasErrorPayload(parsed)) {
      throw new Error(diagnostic(list, 'wecom'));
    }
    const sessions = sessionList(parsed);
    const expectedType = targetKind === 'group' ? 'group' : 'single';
    const matches = sessions.filter((session) => {
      const name = typeof session?.chat_name === 'string' ? session.chat_name.trim() : '';
      const type = session?.chat_type;
      return name === target && (!type || type === expectedType);
    });
    if (!matches.length) {
      throw new Error(`企业微信的最近会话里没有名为“${target}”的${targetKind === 'group' ? '群聊' : '单聊'}。请先在企业微信中与该会话有消息往来，或改用企业微信群机器人 Webhook 兜底。`);
    }
    const exactMatches = new Set(matches.map((session) => session.chat_id).filter(Boolean));
    if (matches.length > 1 && exactMatches.size > 1) {
      throw new Error(`企业微信的最近会话里有多个同名会话“${target}”，无法确定发给哪一个。请把会话名称改成唯一名称，或改用 Webhook。`);
    }
    chatId = matches[0]?.chat_id;
    if (!chatId) throw new Error('企业微信连接器没有返回可用的会话信息，请稍后重试。');
  }
  const payload = JSON.stringify({ chat_id: chatId, msg_type: 'markdown', markdown: { content: text } });
  const result = await invoke(run, cli, ['message', 'aibot', 'send', '--json', payload], { timeoutMs: 30000, env });
  const parsed = parseJsonLoose(result.stdout) || parseJsonLoose(result.stderr);
  if (result.code !== 0 || hasErrorPayload(parsed)) {
    throw new Error(diagnostic(result, 'wecom'));
  }
  return { messageId: null, targetLabel: target, kind: targetKind };
}

async function sendFeishu({ cli, target, kind, text, run, env }) {
  if (normalizeKind(kind) !== 'group') {
    throw new Error('当前版本飞书连接器只支持发送到群聊。请把目标类型改为群聊，或改用飞书群机器人 Webhook。');
  }
  const auth = await invoke(run, cli, ['auth', 'status'], { timeoutMs: 15000, env });
  const authParsed = parseJsonLoose(auth.stdout) || parseJsonLoose(auth.stderr);
  if (auth.code !== 0 || !authParsed || hasErrorPayload(authParsed)) {
    throw new Error(diagnostic(auth, 'feishu'));
  }
  const { botReady, userReady } = feishuIdentities(authParsed);
  if (!botReady && !userReady) {
    throw new Error('请先在 DSH 的飞书插件页连接飞书，或改用飞书群机器人 Webhook 兜底。');
  }
  const identity = userReady ? 'user' : 'bot';
  const search = await invoke(run, cli, [
    'im', '+chat-search',
    '--query', target,
    '--disable-search-by-user',
    '--page-all',
    '--page-limit', '5',
    '--as', identity,
    '--format', 'json',
  ], { timeoutMs: 20000, env });
  const searchParsed = parseJsonLoose(search.stdout) || parseJsonLoose(search.stderr);
  if (search.code !== 0 || !searchParsed || hasErrorPayload(searchParsed)) {
    throw new Error(diagnostic(search, 'feishu'));
  }
  const chats = searchParsed?.data?.chats || searchParsed?.data?.items || searchParsed?.chats || searchParsed?.items
    || searchParsed?.data?.data?.chats || [];
  if (!Array.isArray(chats)) throw new Error('飞书连接器返回了无法识别的群列表，请稍后重试或改用 Webhook。');
  const matches = chats.filter((chat) => String(chat?.name ?? chat?.chat_name ?? '').trim() === target);
  const uniqueIds = new Set(matches.map((chat) => chat?.chat_id).filter(Boolean));
  if (!matches.length) {
    throw new Error(`飞书里没有找到名为“${target}”的可见群聊。请确认群名、机器人在该群内且企业权限允许。`);
  }
  if (matches.length > 1 && uniqueIds.size > 1) {
    throw new Error(`飞书里找到了多个同名群聊“${target}”，无法确定发送到哪一个。请把群名称改成唯一名称，或改用 Webhook。`);
  }
  const chatId = matches[0]?.chat_id;
  if (!chatId) throw new Error('飞书连接器没有返回可用的群聊信息，请稍后重试。');
  const send = await invoke(run, cli, [
    'im', '+messages-send',
    '--chat-id', chatId,
    '--markdown', text,
    '--as', identity,
    '--format', 'json',
  ], { timeoutMs: 30000, env });
  const sendParsed = parseJsonLoose(send.stdout) || parseJsonLoose(send.stderr);
  if (send.code !== 0 || !sendParsed || sendParsed.ok !== true || hasErrorPayload(sendParsed)) {
    throw new Error(diagnostic(send, 'feishu'));
  }
  return { messageId: null, targetLabel: target, kind: 'group' };
}

export function createConnectorService({
  run = defaultRun,
  discover = discoverConnectorClis,
  env = process.env,
  platform = process.platform,
  homeDir = os.homedir(),
  now = () => Date.now(),
  statusTtlMs = DEFAULT_STATUS_TTL_MS,
} = {}) {
  let cache = null;
  let inflight = null;

  async function statuses({ force = false } = {}) {
    const timestamp = now();
    if (!force && cache && timestamp - cache.at < statusTtlMs) return cache.value;
    if (inflight) return inflight;
    inflight = (async () => {
      const clis = discover({ env, platform, homeDir });
      const [dingtalk, wecom, feishu] = await Promise.all([
        checkDingtalkStatus(clis.dingtalk, run, env),
        checkWecomStatus(clis.wecom, run, env),
        checkFeishuStatus(clis.feishu, run, env),
      ]);
      const value = {
        checkedAt: new Date(now()).toISOString(),
        dingtalk,
        wecom,
        feishu,
      };
      cache = { at: now(), value };
      return value;
    })();
    try {
      return await inflight;
    } finally {
      inflight = null;
    }
  }

  async function send({ provider, target, text, kind = 'person' } = {}) {
    if (!META[provider]) throw new Error('未知的连接器渠道，请重新选择通知渠道。');
    const cleanTarget = assertTarget(target);
    const cleanText = assertText(text);
    const clis = discover({ env, platform, homeDir });
    const cli = clis[provider];
    const context = { cli, target: cleanTarget, kind: normalizeKind(kind), text: cleanText, run, env };
    if (provider === 'dingtalk') return sendDingtalk(context);
    if (provider === 'wecom') return sendWecom(context);
    return sendFeishu(context);
  }

  return { statuses, send };
}

const defaultService = createConnectorService();

export function getConnectorStatuses(options) {
  return defaultService.statuses(options);
}

export function sendViaConnector(payload) {
  return defaultService.send(payload);
}

export const __testables = {
  extractWecomIdentityId,
  feishuIdentities,
  sanitizeMessage,
  diagnostic,
};
