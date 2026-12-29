import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createConnectorService,
  discoverConnectorClis,
  parseJsonLoose,
  __testables,
} from '../connectors.js';

const CLIS = { dingtalk: 'dws-test', wecom: 'wecom-test', feishu: 'lark-test' };

function makeService(handler, overrides = {}) {
  const calls = [];
  const service = createConnectorService({
    discover: () => CLIS,
    env: {},
    run: async (command, args, options) => {
      calls.push({ command, args: [...args], options });
      return handler(command, args, options);
    },
    ...overrides,
  });
  return { service, calls };
}

function ok(stdout) {
  return { code: 0, stdout: typeof stdout === 'string' ? stdout : JSON.stringify(stdout), stderr: '' };
}

function failed(stdout, code = 1) {
  return { code, stdout: typeof stdout === 'string' ? stdout : JSON.stringify(stdout), stderr: '' };
}

test('parseJsonLoose reads pretty JSON, NDJSON-ish text, ANSI output, and ignores non-JSON logs', () => {
  assert.deepEqual(parseJsonLoose('{"ok":true,"data":{"chats":[]}}'), { ok: true, data: { chats: [] } });
  assert.deepEqual(parseJsonLoose('notice before\n{"ok":true,"name":"日报群"}\nnotice after'), { ok: true, name: '日报群' });
  assert.deepEqual(parseJsonLoose('\u001b[32m{\n  "ok": true\n}\u001b[0m'), { ok: true });
  assert.equal(parseJsonLoose('authorized'), null);
  assert.equal(parseJsonLoose(''), null);
});

test('discoverConnectorClis finds DSH-installed connectors, picks the newest DingTalk CLI, and honours overrides', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'report-hub-discovery-'));
  try {
    const profile = path.join(root, '.dsh', 'profiles', 'desktop');
    const lark = path.join(profile, 'node_modules', '@larksuite', 'cli', 'bin', 'lark-cli.exe');
    const wecom = path.join(profile, 'node_modules', '@wecom', 'cli-win32-x64', 'bin', 'wecom-cli.exe');
    const dingOld = path.join(root, '.dsh', 'cache', 'dingtalk', 'desktop', 'dws-1.0.70-win32-x64', 'dws.exe');
    const dingNew = path.join(root, '.dsh', 'cache', 'dingtalk', 'desktop', 'dws-1.0.74-win32-x64', 'dws.exe');
    for (const file of [lark, wecom, dingOld, dingNew]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'stub');
    }
    const found = discoverConnectorClis({ env: {}, platform: 'win32', homeDir: root });
    assert.equal(found.feishu, lark);
    assert.equal(found.wecom, wecom);
    assert.equal(found.dingtalk, dingNew);

    const overridden = discoverConnectorClis({
      env: { DSH_REPORT_HUB_DWS_CLI: 'C:/tools/dws.exe', DSH_REPORT_HUB_LARK_CLI: 'C:/tools/lark.exe' },
      platform: 'win32',
      homeDir: root,
    });
    assert.equal(overridden.dingtalk, 'C:/tools/dws.exe');
    assert.equal(overridden.feishu, 'C:/tools/lark.exe');
    assert.equal(overridden.wecom, wecom);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('connector statuses only expose readable identity and use a short cache', async () => {
  let clock = 1000;
  let calls = 0;
  const { service } = makeService((_command, args) => {
    calls += 1;
    if (args[0] === 'auth' && args.includes('--readonly')) {
      return ok({
        success: true,
        authenticated: true,
        user_name: '测试用户',
        corp_id: 'ding_corp_secret_1234567890',
        user_id: '123456789012345678',
      });
    }
    if (args[0] === 'auth' && args.includes('--status')) return ok('unauthorized\n');
    if (args[0] === 'auth' && args[1] === 'status') {
      return ok({ ok: true, appId: 'cli_secret_appid', identities: { bot: { status: 'ready', available: true }, user: { status: 'missing', available: false } } });
    }
    return ok({});
  }, { now: () => clock, statusTtlMs: 15000 });

  const first = await service.statuses();
  assert.equal(first.dingtalk.connected, true);
  assert.equal(first.dingtalk.identity, '测试用户');
  assert.equal(first.wecom.connected, false);
  assert.match(first.wecom.message, /尚未.*连接企业微信/);
  assert.equal(first.feishu.connected, true);
  assert.equal(first.feishu.botReady, true);
  assert.equal(first.feishu.userReady, false);
  const serialized = JSON.stringify(first);
  for (const hidden of ['ding_corp_secret_1234567890', '123456789012345678', 'cli_secret_appid']) {
    assert.equal(serialized.includes(hidden), false);
  }
  const afterFirst = calls;
  clock += 1000;
  await service.statuses();
  assert.equal(calls, afterFirst);
  clock += 20000;
  await service.statuses();
  assert.ok(calls > afterFirst);
  await service.statuses({ force: true });
});

test('missing connector binaries are reported as unavailable, not as unauthorized', async () => {
  const { service } = makeService(() => {
    const err = new Error('spawn ENOENT');
    err.code = 'ENOENT';
    throw err;
  });
  const status = await service.statuses();
  assert.equal(status.dingtalk.available, false);
  assert.equal(status.wecom.available, false);
  assert.equal(status.feishu.available, false);
  assert.match(status.dingtalk.message, /未检测到/);
  assert.match(status.wecom.message, /未检测到/);
  assert.match(status.feishu.message, /未检测到/);
});

test('DingTalk connector sends a private message or group message using --yes and never returns internal IDs', async () => {
  const { service, calls } = makeService(() => ok({ success: true, data: { openMessageId: 'om_internal_secret_123' } }));
  const text = '张三的日报已完成，请查看。';
  const dm = await service.send({ provider: 'dingtalk', target: '王总', kind: 'person', text });
  assert.equal(dm.messageId, null);
  assert.equal(JSON.stringify(dm).includes('om_internal_secret_123'), false);
  assert.deepEqual(calls[0].args, ['chat', '+dm', '--to', '王总', '--content', text, '--format', 'json', '--yes']);
  assert.equal(calls[0].args.at(-1), '--yes');

  await service.send({ provider: 'dingtalk', target: '日报群', kind: 'group', text });
  assert.deepEqual(calls[1].args, ['chat', '+send-to-group', '--group', '日报群', '--content', text, '--format', 'json', '--yes']);
});

test('DingTalk confirmation failures are explicit and use exactly one --yes flag', async () => {
  const { service, calls } = makeService(() => failed({
    success: false,
    error: { reason: 'confirmation_required', message: '当前环境无法交互确认，请显式确认' },
  }));
  await assert.rejects(
    () => service.send({ provider: 'dingtalk', target: '王总', kind: 'person', text: '测试' }),
    (err) => /等待员工确认/.test(err.message) && !/当前环境无法交互确认/.test(err.message),
  );
  assert.equal(calls[0].args.filter((arg) => arg === '--yes').length, 1);
});

test('WeCom self-send reads the authorized identity at send time, uses its ID only internally, and posts markdown', async () => {
  const { service, calls } = makeService((_command, args) => {
    if (args[0] === 'identity' && args[1] === 'whoami') {
      return ok({ extra_identity_context: '当前用户 userid: wo_self_secret_789，权限正常' });
    }
    if (args[0] === 'message' && args[1] === 'aibot' && args[2] === 'send') {
      return ok({ errcode: 0, errmsg: 'ok' });
    }
    throw new Error(`unexpected args: ${args.join(' ')}`);
  });
  const result = await service.send({ provider: 'wecom', target: '我', kind: 'person', text: '日报通知' });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].args, ['identity', 'whoami']);
  assert.equal(calls[1].args.slice(0, 4).join(' '), 'message aibot send --json');
  const payload = JSON.parse(calls[1].args[4]);
  assert.equal(payload.chat_id, 'wo_self_secret_789');
  assert.equal(payload.msg_type, 'markdown');
  assert.equal(payload.markdown.content, '日报通知');
  assert.equal(result.messageId, null);
  assert.equal(JSON.stringify(result).includes('wo_self_secret_789'), false);
});

test('WeCom only sends to an exact unique recent-session match of the requested kind', async () => {
  const sessions = [
    { chat_id: 'wc_group_internal', chat_name: '日报群', chat_type: 'group' },
    { chat_id: 'wc_single_internal', chat_name: '王总', chat_type: 'single' },
    { chat_id: 'wc_other_internal', chat_name: '日报群-备份', chat_type: 'group' },
  ];
  const { service, calls } = makeService((_command, args) => {
    if (args[0] === 'message' && args[2] === 'sessions' && args[3] === 'list') return ok({ sessions, sessions_count: sessions.length });
    if (args[0] === 'message' && args[2] === 'send') return ok({ errcode: 0, errmsg: 'ok' });
    throw new Error(`unexpected args: ${args.join(' ')}`);
  });
  await service.send({ provider: 'wecom', target: '日报群', kind: 'group', text: '群通知' });
  assert.equal(JSON.parse(calls[1].args[4]).chat_id, 'wc_group_internal');
  await service.send({ provider: 'wecom', target: '王总', kind: 'person', text: '单聊通知' });
  assert.equal(JSON.parse(calls[3].args[4]).chat_id, 'wc_single_internal');
  const sendCount = calls.filter((call) => call.args[2] === 'send').length;
  await assert.rejects(
    () => service.send({ provider: 'wecom', target: '日报', kind: 'group', text: '不应发出' }),
    (err) => /最近会话里没有名为/.test(err.message) && !/wc_group_internal/.test(err.message),
  );
  await assert.rejects(
    () => service.send({ provider: 'wecom', target: '日报群', kind: 'person', text: '不应发出' }),
    (err) => /最近会话里没有名为/.test(err.message),
  );
  assert.equal(calls.filter((call) => call.args[2] === 'send').length, sendCount);
});

test('WeCom duplicate exact names and missing identity fail explicitly without leaking IDs', async () => {
  const duplicates = [
    { chat_id: 'wc_dup_one', chat_name: '日报群', chat_type: 'group' },
    { chat_id: 'wc_dup_two', chat_name: '日报群', chat_type: 'group' },
  ];
  const { service } = makeService((_command, args) => {
    if (args[0] === 'message' && args[2] === 'sessions' && args[3] === 'list') return ok({ sessions: duplicates });
    if (args[0] === 'identity') return ok({ extra_identity_context: '没有可解析的身份字段' });
    if (args[0] === 'message' && args[2] === 'send') return failed({ errcode: 853004, errmsg: 'cli token expired', help_message: '不要再展示这段原始帮助' });
    return ok({});
  });
  await assert.rejects(
    () => service.send({ provider: 'wecom', target: '日报群', kind: 'group', text: '测试' }),
    (err) => /多个同名会话/.test(err.message) && !err.message.includes('wc_dup'),
  );
  await assert.rejects(
    () => service.send({ provider: 'wecom', target: '我', kind: 'person', text: '测试' }),
    (err) => /没有返回可用的本人会话信息/.test(err.message),
  );
});

test('Feishu searches group chats by exact name, sends markdown as the ready identity, and keeps chat IDs internal', async () => {
  const { service, calls } = makeService((_command, args) => {
    if (args[0] === 'auth' && args[1] === 'status') {
      return ok({ ok: true, identities: { bot: { status: 'ready', available: true }, user: { status: 'ready', available: true } } });
    }
    if (args[0] === 'im' && args[1] === '+chat-search') {
      return ok({ ok: true, data: { chats: [
        { chat_id: 'oc_other_secret', name: '日报群-备份' },
        { chat_id: 'oc_target_secret', name: '日报群' },
      ] } });
    }
    if (args[0] === 'im' && args[1] === '+messages-send') {
      return ok({ ok: true, data: { message_id: 'om_feishu_internal' } });
    }
    throw new Error(`unexpected args: ${args.join(' ')}`);
  });
  const result = await service.send({ provider: 'feishu', target: '日报群', kind: 'group', text: '**日报通知**' });
  assert.equal(calls.length, 3);
  const searchArgs = calls[1].args;
  assert.ok(searchArgs.includes('--disable-search-by-user'));
  assert.ok(searchArgs.includes('--page-all'));
  assert.deepEqual(searchArgs.slice(searchArgs.indexOf('--as'), searchArgs.indexOf('--as') + 2), ['--as', 'user']);
  const sendArgs = calls[2].args;
  assert.deepEqual(sendArgs.slice(0, 4), ['im', '+messages-send', '--chat-id', 'oc_target_secret']);
  assert.deepEqual(sendArgs.slice(sendArgs.indexOf('--markdown'), sendArgs.indexOf('--markdown') + 2), ['--markdown', '**日报通知**']);
  assert.deepEqual(sendArgs.slice(sendArgs.indexOf('--as'), sendArgs.indexOf('--as') + 2), ['--as', 'user']);
  assert.equal(result.messageId, null);
  assert.equal(JSON.stringify(result).includes('oc_target_secret'), false);
  assert.equal(JSON.stringify(result).includes('om_feishu_internal'), false);
});

test('Feishu bot policy 21001, no exact match, duplicate names, and person targets are clear failures', async () => {
  let searchReply = () => failed({
    ok: false,
    identity: 'bot',
    error: {
      type: 'policy',
      subtype: 'access_denied',
      code: 21001,
      message: 'The requested scope is blocked by data security policy.',
    },
  });
  let sendCalls = 0;
  const { service, calls } = makeService((_command, args) => {
    if (args[0] === 'auth' && args[1] === 'status') {
      return ok({ ok: true, identities: { bot: { status: 'ready', available: true }, user: { status: 'missing', available: false } } });
    }
    if (args[0] === 'im' && args[1] === '+chat-search') return searchReply();
    if (args[0] === 'im' && args[1] === '+messages-send') { sendCalls += 1; return ok({ ok: true }); }
    throw new Error(`unexpected args: ${args.join(' ')}`);
  });
  await assert.rejects(
    () => service.send({ provider: 'feishu', target: '日报群', kind: 'group', text: '测试' }),
    (err) => /数据安全策略.*21001/.test(err.message) && /Webhook/.test(err.message) && !/daily/.test(err.message),
  );
  assert.equal(calls[1].args[calls[1].args.indexOf('--as') + 1], 'bot');
  assert.equal(sendCalls, 0);

  searchReply = () => ok({ ok: true, data: { chats: [{ chat_id: 'oc_one', name: '日报群-备份' }] } });
  await assert.rejects(
    () => service.send({ provider: 'feishu', target: '日报群', kind: 'group', text: '测试' }),
    (err) => /没有找到名为/.test(err.message) && !err.message.includes('oc_one'),
  );
  searchReply = () => ok({ ok: true, data: { chats: [{ chat_id: 'oc_one', name: '日报群' }, { chat_id: 'oc_two', name: '日报群' }] } });
  await assert.rejects(
    () => service.send({ provider: 'feishu', target: '日报群', kind: 'group', text: '测试' }),
    (err) => /多个同名群聊/.test(err.message) && !err.message.includes('oc_one'),
  );
  await assert.rejects(
    () => service.send({ provider: 'feishu', target: '王总', kind: 'person', text: '测试' }),
    (err) => /只支持发送到群聊/.test(err.message),
  );
  assert.equal(sendCalls, 0);
});

test('connector helper redacts likely internal identifiers from diagnostics', () => {
  assert.equal(__testables.sanitizeMessage('chat oc_abc123456 failed for 123456789012345678').includes('oc_abc123456'), false);
  assert.equal(__testables.sanitizeMessage('chat oc_abc123456 failed for 123456789012345678').includes('123456789012345678'), false);
  assert.equal(__testables.extractWecomIdentityId({ data: { user_id: 'wo_nested_123' } }), 'wo_nested_123');
  assert.equal(__testables.extractWecomIdentityId({ extra_identity_context: '用户 wo_text_456 已授权' }), 'wo_text_456');
});
