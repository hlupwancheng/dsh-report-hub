import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { ReportHub, APP_META, MAX_DELIVERY_MESSAGE_BYTES, buildBossReportMessage, getZonedParts, weekDatesFor, nextOccurrences, deliverToFeishu, deliverToDingTalk, deliverToWeCom } from '../core.js';

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'report-hub-test-'));
}

function makeHub(overrides = {}) {
  const root = tempRoot();
  const calls = { generate: [], send: [] };
  const clock = { now: new Date('2026-12-18T10:00:00+08:00') };
  const hub = new ReportHub({
    workspaceRoot: root,
    now: () => new Date(clock.now),
    generateText: async (req) => {
      calls.generate.push(req);
      return '## 今日完成\n- 完成测试与交付\n\n## 明天计划\n- 待补充';
    },
    sendFeishu: async (webhook, text) => { calls.send.push({ webhook, text }); return { messageId: 'msg-1' }; },
    logger: { warn() {} },
    ...overrides,
  });
  hub.init();
  hub.updateSettings({ employeeName: '张三', bossName: '王总' });
  calls.clock = clock;
  calls.root = root;
  calls.hub = hub;
  return calls;
}

function reportDeliveryText(hub, report, name = '张三') {
  const label = report.kind === 'weekly' ? '周报' : '日报';
  const content = fs.readFileSync(path.join(hub.workspaceRoot, report.file), 'utf8').trim();
  return `${name}的${label}已完成，请查看。\n\n${content}`;
}

test('timezone, ISO week, and next occurrences use Asia/Shanghai', () => {
  const p = getZonedParts(new Date('2026-12-18T02:00:00Z'));
  assert.equal(p.date, '2026-12-18');
  assert.equal(p.time, '10:00');
  assert.equal(p.weekday, 5);
  assert.equal(p.weekKey, '2026-W51');
  assert.deepEqual(weekDatesFor(p.date), ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']);
  const next = nextOccurrences({ dailyTime: '18:00', weeklyDay: 5, weeklyTime: '17:00' }, p, {});
  assert.equal(next.dailyAt, '2026-12-18T18:00:00+08:00');
  assert.equal(next.weeklyAt, '2026-12-18T17:00:00+08:00');
  const after = getZonedParts(new Date('2026-12-18T17:30:00+08:00'));
  assert.equal(nextOccurrences({ dailyTime: '18:00', weeklyDay: 5, weeklyTime: '17:00' }, after, {}).weeklyAt, '2026-12-25T17:00:00+08:00');
});

test('daily completes independently, notifies employee, and only a demo send happens without Feishu', async () => {
  const { hub, clock, send } = makeHub();
  hub.setWorklog('2026-12-18', '- 完成客户报价单\n- 跟进供应商交期');
  const result = await hub.generateReport('daily', { now: clock.now });
  assert.equal(result.report.status, 'completed');
  assert.equal(result.report.kind, 'daily');
  const file = path.join(hub.workspaceRoot, result.report.file);
  assert.ok(fs.existsSync(file));
  assert.match(fs.readFileSync(file, 'utf8'), /^# 张三的日报/);
  let state = hub.getPublicState(clock.now);
  assert.equal(state.notifications[0].text, '张三的日报已完成，请点击查看！');
  assert.equal(state.currentReports.weekly, undefined);
  assert.equal(state.reports.length, 1);

  const approved = await hub.approveReport(result.report.id);
  assert.equal(approved.report.status, 'simulated');
  assert.equal(approved.report.delivery.channel, 'demo');
  assert.equal(approved.report.delivery.preview, reportDeliveryText(hub, approved.report));
  assert.equal(send.length, 0);
  const repeated = await hub.approveReport(result.report.id);
  assert.equal(repeated.alreadySent, true);
  assert.equal(send.length, 0);
});

test('weekly uses the configured Feishu webhook and is independent of daily', async () => {
  const { hub, clock, send } = makeHub();
  hub.updateSettings({ feishuWebhook: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-hook-123' });
  hub.setWorklog('2026-12-18', '- 完成本周交付');
  const weekly = await hub.generateReport('weekly', { now: clock.now });
  assert.equal(weekly.report.period, '2026-W51');
  const stateBefore = hub.getPublicState(clock.now);
  assert.equal(stateBefore.currentReports.daily, undefined);
  assert.equal(stateBefore.settings.feishuConfigured, true);
  assert.equal(JSON.stringify(stateBefore.settings).includes('test-hook-123'), false);
  const sent = await hub.approveReport(weekly.report.id);
  assert.equal(sent.report.status, 'sent');
  assert.equal(sent.report.delivery.channel, 'feishu-webhook');
  assert.deepEqual(send, [{ webhook: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-hook-123', text: reportDeliveryText(hub, weekly.report) }]);
  const again = await hub.approveReport(weekly.report.id);
  assert.equal(again.alreadySent, true);
  assert.equal(send.length, 1);
});

test('a failed Feishu send is recorded and can be retried without asking for consent again', async () => {
  let attempt = 0;
  const { hub, clock } = makeHub({
    sendFeishu: async () => {
      attempt += 1;
      if (attempt === 1) throw new Error('网络超时');
      return { messageId: 'msg-2' };
    },
  });
  hub.updateSettings({ feishuWebhook: 'https://open.feishu.cn/open-apis/bot/v2/hook/retry-hook-123' });
  hub.setWorklog('2026-12-18', '- 测试失败重试');
  const r = await hub.generateReport('daily', { now: clock.now });
  const first = await hub.approveReport(r.report.id);
  assert.equal(first.report.status, 'send_failed');
  assert.match(first.report.lastError, /网络超时/);
  const retry = await hub.approveReport(r.report.id);
  assert.equal(retry.report.status, 'sent');
  assert.equal(attempt, 2);
});

test('declining does not send, survives a same-period generate, and can be reopened', async () => {
  const { hub, clock, send } = makeHub();
  hub.setWorklog('2026-12-18', '- 测试拒绝流程');
  const r = await hub.generateReport('daily', { now: clock.now });
  const declined = hub.declineReport(r.report.id);
  assert.equal(declined.report.status, 'declined');
  assert.equal(send.length, 0);
  const again = await hub.generateReport('daily', { now: clock.now });
  assert.equal(again.alreadyCompleted, true);
  assert.equal(again.report.status, 'declined');
  const reopened = hub.reopenConsent(r.report.id);
  assert.equal(reopened.report.status, 'completed');
  assert.equal(reopened.report.consent, 'pending');
});

test('missing worklog never produces a report or completion notice, but leaves a worklog reminder', async () => {
  const { hub, clock } = makeHub();
  await assert.rejects(() => hub.generateReport('daily', { now: clock.now }), (err) => err.code === 'NO_WORKLOG');
  let state = hub.getPublicState(clock.now);
  assert.equal(state.reports.length, 0);
  assert.equal(state.notifications.length, 1);
  assert.equal(state.notifications[0].type, 'reminder');
  assert.equal(state.notifications[0].action, 'worklog');
  assert.equal(state.notifications[0].read, false);
  assert.match(state.notifications[0].text, /还没写成.*缺少工作记录/);
  assert.equal(state.failures.daily.code, 'NO_WORKLOG');
  // Calling again without fixing the source updates the same unread reminder.
  await assert.rejects(() => hub.generateReport('daily', { now: clock.now }), (err) => err.code === 'NO_WORKLOG');
  state = hub.getPublicState(clock.now);
  assert.equal(state.notifications.length, 1);
  hub.setWorklog('2026-12-18', '- 补充后重试');
  const retried = await hub.generateReport('daily', { now: clock.now });
  assert.equal(retried.report.status, 'completed');
  state = hub.getPublicState(clock.now);
  assert.equal(state.failures.daily, undefined);
  assert.equal(state.notifications.some((n) => n.type === 'reminder'), false);
  assert.equal(state.notifications.filter((n) => n.type === 'completion').length, 1);
});

test('scheduler writes daily on its due day and weekly only once its configured day arrives', async () => {
  const { hub, clock } = makeHub();
  hub.updateSettings({ dailyTime: '09:00', weeklyDay: 5, weeklyTime: '17:00' });
  hub.setWorklog('2026-12-14', '- 周一完成需求评审');
  hub.setWorklog('2026-12-18', '- 周五完成交付');
  clock.now = new Date('2026-12-14T09:00:00+08:00');
  await hub.tick(clock.now);
  let state = hub.getPublicState(clock.now);
  assert.ok(state.currentReports.daily);
  assert.equal(state.currentReports.weekly, undefined);
  clock.now = new Date('2026-12-18T16:59:00+08:00');
  await hub.tick(clock.now);
  state = hub.getPublicState(clock.now);
  assert.equal(state.currentReports.weekly, undefined);
  clock.now = new Date('2026-12-18T17:00:00+08:00');
  await hub.tick(clock.now);
  state = hub.getPublicState(clock.now);
  assert.ok(state.currentReports.weekly);
  assert.equal(state.currentReports.weekly.status, 'completed');
  const count = Object.keys(hub.state.reports).length;
  await hub.tick(new Date('2026-12-18T17:01:00+08:00'));
  assert.equal(Object.keys(hub.state.reports).length, count);
});

async function fakeResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

test('Feishu adapter validates response code and never includes the webhook in errors', async () => {
  let requestUrl = '';
  const ok = await deliverToFeishu('https://open.feishu.cn/open-apis/bot/v2/hook/abc', 'hello', {
    fetchImpl: async (url, init) => {
      requestUrl = url;
      const body = JSON.parse(init.body);
      assert.equal(body.msg_type, 'text');
      assert.equal(body.content.text, 'hello');
      return fakeResponse(200, { code: 0, msg: 'success', data: { message_id: 'm1' } });
    },
  });
  assert.equal(ok.messageId, 'm1');
  assert.match(requestUrl, /open\.feishu\.cn/);
  await assert.rejects(() => deliverToFeishu('https://open.feishu.cn/open-apis/bot/v2/hook/secret-abc', 'hello', {
    fetchImpl: async () => fakeResponse(200, { code: 19024, msg: 'Key Words Not Found' }),
  }), (err) => /Key Words Not Found/.test(err.message) && !/secret-abc/.test(err.message));
});

test('DingTalk channel is selected explicitly, keeps credentials private, and sends only after consent', async () => {
  const ding = [];
  let feishuCalls = 0;
  const { hub, clock } = makeHub({
    sendDingtalk: async (webhook, text, options) => {
      ding.push({ webhook, text, secret: options.secret });
      return { messageId: 'ding-1' };
    },
    sendFeishu: async () => { feishuCalls += 1; return { messageId: 'bad' }; },
  });
  hub.updateSettings({
    dingtalkWebhook: 'https://oapi.dingtalk.com/robot/send?access_token=secret-token',
    dingtalkSecret: 'SECtestsecret123',
    notifyChannel: 'dingtalk',
  });
  hub.setWorklog('2026-12-18', '- 验证钉钉通知');
  const generated = await hub.generateReport('daily', { now: clock.now });
  assert.equal(ding.length, 0);
  let state = hub.getPublicState(clock.now);
  assert.equal(state.deliveryMode, 'dingtalk-webhook');
  assert.equal(state.settings.notifyChannel, 'dingtalk');
  assert.equal(state.settings.dingtalkConfigured, true);
  assert.equal(state.settings.dingtalkSecretConfigured, true);
  assert.equal(JSON.stringify(state).includes('secret-token'), false);
  assert.equal(JSON.stringify(state).includes('SECtestsecret123'), false);
  const sent = await hub.approveReport(generated.report.id);
  assert.equal(sent.report.status, 'sent');
  assert.equal(sent.report.delivery.channel, 'dingtalk-webhook');
  assert.equal(sent.report.delivery.messageId, 'ding-1');
  assert.deepEqual(ding, [{
    webhook: 'https://oapi.dingtalk.com/robot/send?access_token=secret-token',
    text: reportDeliveryText(hub, generated.report),
    secret: 'SECtestsecret123',
  }]);
  assert.equal(feishuCalls, 0);
  const again = await hub.approveReport(generated.report.id);
  assert.equal(again.alreadySent, true);
  assert.equal(ding.length, 1);
  hub.updateSettings({ clearDingtalk: true });
  state = hub.getPublicState(clock.now);
  assert.equal(state.deliveryMode, 'demo');
  assert.equal(state.settings.dingtalkConfigured, false);
  await assert.rejects(() => Promise.resolve().then(() => hub.updateSettings({ notifyChannel: 'dingtalk' })), (err) => err.code === 'WEBHOOK_REQUIRED');
});

test('DingTalk adapter signs timestamped requests and validates errcode without leaking the token', async () => {
  let signedUrl = '';
  const ok = await deliverToDingTalk('https://oapi.dingtalk.com/robot/send?access_token=topsecret', 'hello', {
    secret: 'SECtestsecret',
    now: () => 1700000000000,
    fetchImpl: async (url, init) => {
      signedUrl = url;
      const body = JSON.parse(init.body);
      assert.equal(body.msgtype, 'text');
      assert.equal(body.text.content, 'hello');
      return fakeResponse(200, { errcode: 0, errmsg: 'ok', request_id: 'req-1' });
    },
  });
  assert.equal(ok.messageId, 'req-1');
  const u = new URL(signedUrl);
  assert.equal(u.hostname, 'oapi.dingtalk.com');
  assert.equal(u.searchParams.get('access_token'), 'topsecret');
  assert.equal(u.searchParams.get('timestamp'), '1700000000000');
  const expected = createHmac('sha256', 'SECtestsecret').update('1700000000000\nSECtestsecret').digest('base64');
  assert.equal(u.searchParams.get('sign'), expected);
  await assert.rejects(() => deliverToDingTalk('https://oapi.dingtalk.com/robot/send?access_token=topsecret', 'hello', {
    fetchImpl: async () => fakeResponse(200, { errcode: 310000, errmsg: 'keywords not in content' }),
  }), (err) => /keywords not in content/.test(err.message) && !/topsecret/.test(err.message));
  await assert.rejects(() => Promise.resolve().then(() => {
    const { hub, clock } = makeHub();
    return hub.updateSettings({ dingtalkWebhook: 'https://example.com/robot/send?access_token=x' });
  }), (err) => err.code === 'BAD_WEBHOOK');
});

test('channel test message requires a configured channel, sends without granting report consent', async () => {
  const ding = [];
  const { hub, clock } = makeHub({
    sendDingtalk: async (webhook, text, options) => {
      ding.push({ webhook, text, secret: options.secret });
      return { messageId: 'test-1' };
    },
  });
  await assert.rejects(() => hub.sendChannelTest(), (err) => err.code === 'CHANNEL_NOT_CONFIGURED');
  hub.updateSettings({
    dingtalkWebhook: 'https://oapi.dingtalk.com/robot/send?access_token=test-token',
    notifyChannel: 'dingtalk',
  });
  hub.setWorklog('2026-12-18', '- 测试通知');
  const report = await hub.generateReport('daily', { now: clock.now });
  const tested = await hub.sendChannelTest();
  assert.equal(tested.channel, 'dingtalk');
  assert.equal(tested.messageId, 'test-1');
  assert.match(ding[0].text, /^【测试】/);
  assert.equal(ding[0].secret, '');
  assert.equal(ding.length, 1);
  const state = hub.getPublicState(clock.now);
  assert.equal(state.currentReports.daily.status, 'completed');
  assert.equal(state.currentReports.daily.consent, 'pending');
  assert.equal(state.currentReports.daily.sentAt, null);
  assert.equal(report.report.status, 'completed');
});

test('a scheduled failure creates one reminder and is cleared after a successful retry', async () => {
  const { hub, clock } = makeHub();
  hub.updateSettings({ weeklyDay: 5, weeklyTime: '17:00' });
  clock.now = new Date('2026-12-18T17:00:00+08:00');
  await hub.tick(clock.now);
  let state = hub.getPublicState(clock.now);
  assert.equal(state.reports.length, 0);
  assert.equal(state.failures.weekly.code, 'NO_WORKLOG');
  assert.equal(state.notifications.length, 1);
  assert.match(state.notifications[0].text, /周报还没写成/);
  hub.setWorklog('2026-12-18', '- 周五完成报告并验证');
  const retried = await hub.generateReport('weekly', { now: clock.now });
  assert.equal(retried.report.status, 'completed');
  state = hub.getPublicState(clock.now);
  assert.equal(state.notifications.some((n) => n.type === 'reminder'), false);
  assert.equal(state.notifications.some((n) => n.type === 'completion'), true);
});

test('autoSend is pre-authorized, requires a configured channel, and sends immediately after generation', async () => {
  const ding = [];
  const { hub, clock } = makeHub({
    sendDingtalk: async (webhook, text, options) => {
      ding.push({ webhook, text, secret: options.secret });
      return { messageId: 'auto-1' };
    },
  });
  await assert.rejects(
    () => Promise.resolve().then(() => hub.updateSettings({ autoSend: true })),
    (err) => err.code === 'CHANNEL_REQUIRED',
  );
  assert.equal(hub.getPublicState(clock.now).settings.autoSend, false);
  hub.updateSettings({
    dingtalkWebhook: 'https://oapi.dingtalk.com/robot/send?access_token=auto-token',
    notifyChannel: 'dingtalk',
    autoSend: true,
  });
  hub.setWorklog('2026-12-18', '- 自动发送验证');
  const generated = await hub.generateReport('daily', { now: clock.now });
  assert.equal(generated.autoSendAttempted, true);
  assert.equal(generated.report.status, 'sent');
  assert.equal(generated.report.consent, 'approved');
  assert.equal(generated.report.approvalSource, 'auto');
  assert.equal(generated.report.autoSent, true);
  assert.equal(ding.length, 1);
  assert.equal(ding[0].text, reportDeliveryText(hub, generated.report));
  let state = hub.getPublicState(clock.now);
  assert.equal(state.settings.autoSend, true);
  assert.equal(state.currentReports.daily.approvalSource, 'auto');
  assert.equal(state.notifications.some((n) => n.type === 'reminder'), false);
  assert.equal(state.notifications.filter((n) => n.type === 'completion').length, 1);
  // Switching back to demo turns pre-authorized sending off instead of silently
  // pretending that a message was delivered.
  hub.updateSettings({ notifyChannel: 'demo' });
  state = hub.getPublicState(clock.now);
  assert.equal(state.settings.autoSend, false);
  assert.equal(state.settings.notifyChannel, 'demo');
});

test('automatic send failures retry with backoff and resolve reminders when delivered', async () => {
  let calls = 0;
  const { hub, clock } = makeHub({
    sendDingtalk: async () => {
      calls += 1;
      if (calls < 3) throw new Error(`temporary network error ${calls}`);
      return { messageId: 'retry-ok' };
    },
  });
  hub.updateSettings({
    dailyTime: '23:59',
    weeklyTime: '23:59',
    dingtalkWebhook: 'https://oapi.dingtalk.com/robot/send?access_token=retry-token',
    notifyChannel: 'dingtalk',
    autoSend: true,
  });
  hub.setWorklog('2026-12-18', '- 自动重试验证');
  const generated = await hub.generateReport('daily', { now: clock.now });
  assert.equal(calls, 1);
  assert.equal(generated.report.status, 'send_failed');
  assert.equal(generated.report.autoRetryCount, 1);
  assert.equal(generated.report.nextAutoRetryAt, '2026-12-18T02:01:00.000Z');
  let state = hub.getPublicState(clock.now);
  let reminder = state.notifications.find((n) => n.type === 'reminder');
  assert.ok(reminder);
  assert.equal(reminder.action, 'retry');
  assert.match(reminder.text, /系统会自动重试/);

  clock.now = new Date('2026-12-18T10:00:30+08:00');
  await hub.tick(clock.now);
  assert.equal(calls, 1);

  clock.now = new Date('2026-12-18T10:01:00+08:00');
  await hub.tick(clock.now);
  assert.equal(calls, 2);
  state = hub.getPublicState(clock.now);
  assert.equal(state.currentReports.daily.status, 'send_failed');
  assert.equal(state.currentReports.daily.autoRetryCount, 2);
  assert.equal(state.currentReports.daily.nextAutoRetryAt, '2026-12-18T02:03:00.000Z');

  clock.now = new Date('2026-12-18T10:03:00+08:00');
  await hub.tick(clock.now);
  assert.equal(calls, 3);
  state = hub.getPublicState(clock.now);
  assert.equal(state.currentReports.daily.status, 'sent');
  assert.equal(state.currentReports.daily.approvalSource, 'auto');
  assert.equal(state.currentReports.daily.autoSent, true);
  assert.equal(state.currentReports.daily.autoRetryCount, 0);
  assert.equal(state.currentReports.daily.nextAutoRetryAt, null);
  assert.equal(state.notifications.some((n) => n.type === 'reminder'), false);
  assert.equal(state.notifications.filter((n) => n.type === 'completion').length, 1);
});

test('WeCom group robot works for pre-authorized auto delivery and validates errcode', async () => {
  const calls = [];
  const { hub, clock } = makeHub({
    sendWecom: async (webhook, text) => { calls.push({ webhook, text }); return { messageId: 'wc-1' }; },
  });
  hub.updateSettings({
    wecomWebhook: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wecom-secret-key',
    notifyChannel: 'wecom',
    autoSend: true,
  });
  hub.setWorklog('2026-12-18', '- 验证企业微信自动通知');
  const generated = await hub.generateReport('daily', { now: clock.now });
  assert.equal(generated.report.status, 'sent');
  assert.equal(generated.report.approvalSource, 'auto');
  assert.equal(generated.report.delivery.channel, 'wecom-webhook');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].text, reportDeliveryText(hub, generated.report));
  const state = hub.getPublicState(clock.now);
  assert.equal(state.deliveryMode, 'wecom-webhook');
  assert.equal(state.settings.notifyChannel, 'wecom');
  assert.equal(state.settings.wecomConfigured, true);
  assert.equal(JSON.stringify(state).includes('wecom-secret-key'), false);

  let payload = null;
  const ok = await deliverToWeCom('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=hidden', 'hello', {
    fetchImpl: async (_url, init) => {
      payload = JSON.parse(init.body);
      return fakeResponse(200, { errcode: 0, errmsg: 'ok', msgid: 'msg-1' });
    },
  });
  assert.equal(payload.msgtype, 'text');
  assert.equal(payload.text.content, 'hello');
  assert.equal(ok.messageId, 'msg-1');
  await assert.rejects(() => deliverToWeCom('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=hidden', 'hello', {
    fetchImpl: async () => fakeResponse(200, { errcode: 93000, errmsg: 'invalid webhook url' }),
  }), (err) => /invalid webhook url/.test(err.message) && !/key=hidden/.test(err.message));
});

test('DSH connector channel sends only after consent, supports test messages, and keeps Webhook fallback available', async () => {
  const connectorCalls = [];
  const webhookCalls = [];
  const { hub, clock } = makeHub({
    sendConnector: async (payload) => { connectorCalls.push(payload); return { messageId: null }; },
    sendDingtalk: async (webhook, text) => {
      webhookCalls.push({ webhook, text });
      return { messageId: 'webhook-fallback' };
    },
  });
  await assert.rejects(
    () => Promise.resolve().then(() => hub.updateSettings({ notifyChannel: 'dingtalk-connector' })),
    (err) => err.code === 'CONNECTOR_TARGET_REQUIRED',
  );
  const saved = hub.updateSettings({
    notifyChannel: 'dingtalk-connector',
    connectorTarget: '王总',
    connectorTargetKind: 'person',
    dingtalkWebhook: 'https://oapi.dingtalk.com/robot/send?access_token=fallback-token',
  });
  assert.equal(saved.deliveryMode, 'dingtalk-connector');
  assert.equal(saved.dingtalkConfigured, true);
  let state = hub.getPublicState(clock.now);
  assert.equal(state.settings.notifyChannel, 'dingtalk-connector');
  assert.equal(state.settings.connectorTarget, '王总');
  assert.equal(state.settings.connectorTargetKind, 'person');
  assert.equal(state.settings.autoSend, false);

  hub.setWorklog('2026-12-18', '- 验证 DSH 连接器发送');
  const generated = await hub.generateReport('daily', { now: clock.now });
  assert.equal(generated.report.status, 'completed');
  assert.equal(connectorCalls.length, 0, 'generation without auto-send must not contact the connector');
  const sent = await hub.approveReport(generated.report.id);
  assert.equal(sent.report.status, 'sent');
  assert.equal(sent.report.delivery.channel, 'dingtalk-connector');
  assert.equal(sent.report.delivery.messageId, null);
  assert.equal(sent.report.delivery.format, 'full', 'new sends must record that the full report body was delivered');
  assert.deepEqual(connectorCalls, [{
    provider: 'dingtalk',
    target: '王总',
    kind: 'person',
    text: reportDeliveryText(hub, generated.report),
  }]);
  const tested = await hub.sendChannelTest();
  assert.equal(tested.channel, 'dingtalk-connector');
  assert.equal(tested.provider, '钉钉连接器');
  assert.equal(tested.messageId, null);
  assert.match(connectorCalls[1].text, /^【测试】/);
  assert.equal(hub.getPublicState(clock.now).currentReports.daily.status, 'sent');

  const cleared = hub.updateSettings({ clearConnector: true });
  assert.equal(cleared.deliveryMode, 'demo');
  assert.equal(cleared.connectorTarget, '');
  assert.equal(cleared.autoSend, false);
  assert.equal(cleared.dingtalkConfigured, true, 'clearing the connector must not erase the Webhook fallback');
  state = hub.getPublicState(clock.now);
  assert.equal(state.settings.notifyChannel, 'demo');

  hub.updateSettings({ notifyChannel: 'dingtalk' });
  const weekly = await hub.generateReport('weekly', { now: clock.now });
  const fallbackSent = await hub.approveReport(weekly.report.id);
  assert.equal(fallbackSent.report.status, 'sent');
  assert.equal(fallbackSent.report.delivery.channel, 'dingtalk-webhook');
  assert.equal(webhookCalls.length, 1);
  assert.equal(webhookCalls[0].webhook, 'https://oapi.dingtalk.com/robot/send?access_token=fallback-token');
  assert.equal(connectorCalls.length, 2);
});

test('Feishu connector auto-send retries with backoff and its reminder names the connector', async () => {
  let attempts = 0;
  const payloads = [];
  const { hub, clock } = makeHub({
    sendConnector: async (payload) => {
      attempts += 1;
      payloads.push(payload);
      if (attempts === 1) throw new Error('飞书平台数据安全策略阻止了该操作（21001）。');
      return { messageId: null };
    },
  });
  const saved = hub.updateSettings({
    notifyChannel: 'feishu-connector',
    connectorTarget: '管理群',
    autoSend: true,
  });
  assert.equal(saved.connectorTargetKind, 'group');
  assert.equal(saved.deliveryMode, 'feishu-connector');
  hub.setWorklog('2026-12-18', '- 验证飞书连接器自动发送与重试');
  const generated = await hub.generateReport('daily', { now: clock.now });
  assert.equal(generated.autoSendAttempted, true);
  assert.equal(generated.report.status, 'send_failed');
  assert.equal(generated.report.delivery.channel, 'feishu-connector');
  assert.equal(generated.report.autoRetryCount, 1);
  assert.match(generated.report.lastError, /飞书连接器通知发送失败：飞书平台数据安全策略/);
  let state = hub.getPublicState(clock.now);
  assert.equal(state.deliveryMode, 'feishu-connector');
  const reminder = state.notifications.find((n) => n.type === 'reminder');
  assert.ok(reminder);
  assert.equal(reminder.action, 'retry');
  assert.match(reminder.text, /自动发送到飞书连接器失败/);
  assert.deepEqual(payloads[0], {
    provider: 'feishu',
    target: '管理群',
    kind: 'group',
    text: reportDeliveryText(hub, generated.report),
  });

  clock.now = new Date('2026-12-18T10:01:00+08:00');
  await hub.tick(clock.now);
  assert.equal(attempts, 2);
  state = hub.getPublicState(clock.now);
  assert.equal(state.currentReports.daily.status, 'sent');
  assert.equal(state.currentReports.daily.approvalSource, 'auto');
  assert.equal(state.currentReports.daily.delivery.channel, 'feishu-connector');
  assert.equal(state.currentReports.daily.autoRetryCount, 0);
  assert.equal(state.notifications.some((n) => n.type === 'reminder'), false);
  assert.equal(state.notifications.filter((n) => n.type === 'completion').length, 1);
});

test('boss report messages keep the full body and truncate very long reports safely within the connector limit', () => {
  const report = { employeeName: '张三', kind: 'daily' };
  const header = '张三的日报已完成，请查看。';
  const short = buildBossReportMessage(report, '## 今日完成\n- 完成测试与交付');
  assert.equal(short, `${header}\n\n## 今日完成\n- 完成测试与交付`);
  const huge = '## 今日完成\n' + '😀'.repeat(15000);
  const long = buildBossReportMessage(report, huge);
  assert.ok(Buffer.byteLength(long, 'utf8') <= MAX_DELIVERY_MESSAGE_BYTES);
  assert.ok(long.startsWith(`${header}\n\n## 今日完成\n`));
  assert.match(long, /报告较长，已截断；完整版请到日报周报工作台查看/);
  assert.equal(Buffer.from(long, 'utf8').toString('utf8'), long, 'truncation must keep valid UTF-8');
  const content = '## 今日完成\n- 完成测试与交付';
  assert.equal(buildBossReportMessage({ employeeName: '张三', kind: 'weekly' }, content), `张三的周报已完成，请查看。\n\n${content}`);
});

test('connector settings validate target kind, provider limits, and auto-send requirements', () => {
  const { hub } = makeHub();
  assert.throws(
    () => hub.updateSettings({ notifyChannel: 'feishu-connector', connectorTarget: '日报群', connectorTargetKind: 'person' }),
    (err) => err.code === 'BAD_CONNECTOR_KIND',
  );
  const feishu = hub.updateSettings({ notifyChannel: 'feishu-connector', connectorTarget: '日报群' });
  assert.equal(feishu.connectorTargetKind, 'group');
  assert.throws(
    () => hub.updateSettings({ notifyChannel: 'wecom-connector', connectorTarget: '我', connectorTargetKind: 'group' }),
    (err) => err.code === 'BAD_CONNECTOR_TARGET',
  );
  assert.throws(
    () => hub.updateSettings({ notifyChannel: 'wecom-connector', connectorTarget: 'x'.repeat(81), connectorTargetKind: 'person' }),
    (err) => err.code === 'BAD_CONNECTOR_TARGET',
  );
  assert.throws(
    () => hub.updateSettings({ notifyChannel: 'feishu-connector', connectorTarget: 'x'.repeat(65) }),
    (err) => err.code === 'BAD_CONNECTOR_TARGET',
  );
  assert.throws(
    () => hub.updateSettings({ notifyChannel: 'dingtalk-connector', connectorTarget: '王总', connectorTargetKind: 'everyone' }),
    (err) => err.code === 'BAD_CONNECTOR_KIND',
  );
  assert.equal(hub.getPublicState().settings.notifyChannel, 'feishu-connector', 'a rejected update must not partially change settings');
  assert.throws(
    () => hub.updateSettings({ notifyChannel: 'demo', autoSend: true }),
    (err) => err.code === 'CHANNEL_REQUIRED',
  );
  const wecom = hub.updateSettings({
    notifyChannel: 'wecom-connector',
    connectorTarget: '我',
    connectorTargetKind: 'person',
    autoSend: true,
  });
  assert.equal(wecom.deliveryMode, 'wecom-connector');
  assert.equal(wecom.autoSend, true);
  assert.equal(wecom.connectorTarget, '我');
});

test('appendWorklog preserves earlier notes for chat commands, and shared footer metadata is exposed', () => {
  const { hub, clock } = makeHub();
  hub.setWorklog('2026-12-18', '- 上午完成客户报价单\n- 跟进供应商交期');
  const appended = hub.appendWorklog('2026-12-18', '完成项目评审\n- 整理明日计划');
  const text = fs.readFileSync(path.join(hub.workspaceRoot, appended.text ? 'reports/worklog/2026-12-18.md' : ''), 'utf8');
  assert.match(text, /上午完成客户报价单/);
  assert.match(text, /跟进供应商交期/);
  assert.match(text, /- 完成项目评审/);
  assert.match(text, /- 整理明日计划/);
  const state = hub.getPublicState(clock.now);
  assert.match(state.worklog.text, /完成项目评审/);
  assert.equal(state.meta.version, '1.4.1');
  assert.equal(state.meta.copyright, '© 2026 hlup.cn');
  assert.equal(APP_META.name, '日报周报工作台');
  assert.throws(() => hub.appendWorklog('2026-12-18', '   '), (err) => err.code === 'EMPTY_WORKLOG');
  assert.throws(() => hub.appendWorklog('2026-12-18', 'x'.repeat(20001)), (err) => err.code === 'WORKLOG_TOO_LONG');
});
