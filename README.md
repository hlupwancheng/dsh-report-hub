# Daily & Weekly Report Hub for DSH

A DeepSeek Harness (DSH) plugin that adds a **Reports** entry to the left sidebar. Employees set when their daily and weekly reports should be finished; DSH writes them from the employee's own work log, stores Markdown files locally, and notifies the boss only under the employee's chosen consent mode.

**Version:** 1.2.0 · **DSH:** `^0.3.0-rc.3 || >=0.4.0-rc.1 <0.5.0-0` · **Node:** 20+ · **No native dependencies or install scripts.**

![Dashboard](assets/screenshots/dashboard.png)

## Install

After it is listed, open the DSH community plugin market, search for **Report Hub** / **dsh-report-hub**, and click Install. The listing points to the prebuilt [GitHub Release v1.2.0 tarball](https://github.com/hlupwancheng/dsh-report-hub/releases/download/v1.2.0/dsh-report-hub-1.2.0.tgz).

Manual installation from this repository's release:

```sh
dsh plugin add https://github.com/hlupwancheng/dsh-report-hub/releases/download/v1.2.0/dsh-report-hub-1.2.0.tgz
```

After installation, open the **Reports** entry in the left sidebar (Chinese locale: **日报周报**). No web server, build step or environment file is required. Restart or refresh DSH if the sidebar entry is not visible yet.

An npm publication (`dsh-report-hub@1.2.0`) may be made later; the market install does not depend on npm.

## Quick start for an employee

1. Open **Reports** in the DSH sidebar.
2. Fill in **Today's work log** and save it. DSH uses the current default model; reports are generated only from saved work logs (and completed daily reports for the weekly summary). If there is no material, no report is invented — the workbench shows a reminder instead.
3. On the right, choose when reports are finished:
   - Daily report: every day at your chosen time, default `18:00`.
   - Weekly report: a weekday and time of your choice, default Friday `17:00`.
   - Daily and weekly reports are independent. One never waits for the other.
4. Choose a notification channel and paste a group-bot webhook (below). Save and use **Send test message** to confirm the group receives it.
5. Choose how sending is authorized:
   - **Ask me each time (default):** after each report is finished, a confirmation dialog asks the employee to click Agree. Nothing is sent before that click.
   - **Auto-send to the boss (pre-authorized):** saving this setting pre-authorizes automatic delivery for reports generated afterwards. At the scheduled time the report is written, saved and sent without another click. This requires a configured group-bot channel. Previously completed reports still need one manual confirmation.
6. Keep DSH running. A status line in the dialog tells the employee whether delivery is real or only a local demo.

Generated reports are stored as Markdown in the report workspace (see [Files and privacy](#files-and-privacy)). An employee inbox shows completion notices and reminders; a failed scheduled report tells the employee what to fill or retry.

## Supported notification channels

All three use ordinary group custom-bot webhooks. The bot posts a plain text notification to the group where it was added; it is not a personal message.

| Channel | Webhook / security | Message |
|---|---|---|
| **DingTalk** | `https://oapi.dingtalk.com/robot/send?access_token=…`. Recommended: custom keyword **`已完成`**. Optional signing: paste the `SEC…` secret in the `钉钉加签密钥` field. | `xxx的日报已完成，请查看。` / `xxx的周报已完成，请查看。` |
| **WeCom (企业微信)** | `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…` from a WeCom group robot. | same |
| **Feishu** | `https://open.feishu.cn/open-apis/bot/v2/hook/…` from a Feishu custom group bot. | same |

Until a channel is configured, the plugin runs in **local demo** mode: the consent dialog and status record clearly say that nothing was sent. Webhooks/signing secrets remain in the local state file and are never echoed by the UI.

When automatic sending is enabled and delivery fails, the plugin retries after **1, 2 and 4 minutes** (three automatic retries). The inbox shows a delivery reminder until delivery succeeds. A manual **Retry now** action is also available.

## Sidebar and mobile use

The workbench is a native **DSH Client plugin** contribution: it registers an icon in `sidebar.panellist` and a page in `main`, so it looks like part of DSH rather than a separate service. The page is responsive (tested at 390 px wide).

The workbench is served by the local DSH host. Employees on the same computer can use it from DSH directly. For a team server where employees approve from phones, deploy DSH behind an authenticated HTTPS endpoint with access control; the group-bot message itself contains only the completion text.

## Agent tools and bundled skills

Installed as a DSH bundle, the plugin also contributes three native agent tools:

- `report_hub_status` — read current daily/weekly reports, pending consents, reminders, work-log availability, schedule and channel mode.
- `report_hub_save_worklog` — save facts explicitly supplied by the employee to the work-log folder.
- `report_hub_generate` — generate the current daily or weekly report. Sending follows the saved consent mode; the tool cannot grant consent itself.

Two skills are bundled and registered at runtime (no manual `.dsh` copy needed): `write-daily-weekly-report` and `send-report-to-boss`. They explain the workflow and the rule that the AI must not bypass the employee's consent or change auto-send settings.

## Files and privacy

- Default workspace for a normal installation: `~/DeepSeekReportHub`.
- Override with plugin configuration `workspaceRoot`, or the `DSH_REPORT_HUB_WORKSPACE` environment variable.
- Reports: `reports/daily/YYYY-MM-DD.md`, `reports/weekly/YYYY-Www.md`.
- Source notes: `reports/worklog/YYYY-MM-DD.md`.
- Plugin state and delivery receipts: `reports/.state/state.json`. This file may contain webhook URLs and a DingTalk signing secret; never commit or share it.

No analytics, telemetry, cloud storage or third-party service is used by the plugin. Model calls go through DSH's configured default model. Only the delivery you explicitly configure is sent, and only to the webhook you provide.

## Limitations

- DSH must be running for scheduled work. If the app is closed or the computer sleeps, the timer cannot fire. On restart, a current-period job whose time has passed is attempted once if it has not been generated.
- Group bots post to groups, not individual chats. This release does not implement direct-message bot apps or interactive card callbacks inside DingTalk/WeCom/Feishu.
- The employee confirmation UI and full-report viewing are in the workbench. Phone access requires an accessible authenticated DSH deployment.
- Automatic self-reporting is intentionally source-bound: without a work log it cannot invent a report. Reminders and failure notices make this visible.

## Screenshots

| Employee consent | DingTalk + pre-authorized auto-send |
|---|---|
| ![Consent dialog](assets/screenshots/consent.png) | ![Settings](assets/screenshots/dingtalk-auto-send.png) |

All screenshots use fictional demo data (`林晓` / `王总`).

## Development

```sh
node tests/core.test.mjs
```

15 tests cover time-zone and schedule logic, independent daily/weekly delivery, manual consent, DingTalk signing, WeCom/Feishu adapter validation, pre-authorized auto-send, retry/backoff, reminders, and channel test messages. UI smoke tests are run against DSH Desktop 0.3.0-rc.5 and 0.4.0-rc.1.

License: MIT.
