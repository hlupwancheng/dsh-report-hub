# Daily & Weekly Report Hub for DSH

A DeepSeek Harness (DSH) plugin that adds a **Reports** entry to the left sidebar. Employees set when their daily and weekly reports should be finished; DSH writes them from the employee's own work log, stores Markdown files locally, and sends the full report to the boss only under the employee's chosen consent mode.

**Version:** 1.4.1 · **DSH:** `^0.3.0-rc.3 || >=0.4.0-rc.1 <0.5.0-0` · **Node:** 20+ · **No native dependencies or install scripts.**

![Dashboard](assets/screenshots/dashboard.png)

## Install

After it is listed, open the DSH community plugin market, search for **Report Hub** / **dsh-report-hub**, and click Install. The listing points to the prebuilt [GitHub Release v1.4.1 tarball](https://github.com/hlupwancheng/dsh-report-hub/releases/download/v1.4.1/dsh-report-hub-1.4.1.tgz).

Manual installation from this repository's release:

```sh
dsh plugin add https://github.com/hlupwancheng/dsh-report-hub/releases/download/v1.4.1/dsh-report-hub-1.4.1.tgz
```

After installation, open the **Reports** entry in the left sidebar (Chinese locale: **日报周报**). No web server, build step or environment file is required. Restart or refresh DSH if the sidebar entry is not visible yet.

An npm publication (`dsh-report-hub@1.4.1`) may be made later; the market install does not depend on npm.

## Quick start for an employee

1. Open **Reports** in the DSH sidebar.
2. Fill in **Today's work log** and save it. DSH uses the current default model; reports are generated only from saved work logs (and completed daily reports for the weekly summary). If there is no material, no report is invented — the workbench shows a reminder instead.
3. On the right, choose when reports are finished:
   - Daily report: every day at your chosen time, default `18:00`.
   - Weekly report: a weekday and time of your choice, default Friday `17:00`.
   - Daily and weekly reports are independent. One never waits for the other.
4. Choose a notification channel. The recommended path is a **DSH connector** you already signed in to:
   - Open **Plugins** in DSH and connect the **DingTalk plugin**, **WeCom plugin**, or **Feishu plugin**.
   - In the workbench, select the matching connector, check the live status line, enter the recipient or group name, and save.
   - Click **Send test message** and confirm the target conversation receives it. If the status line says not connected, connect the plugin first. If sending is blocked by permissions or policy, the workbench shows the actual error; switch to a group-bot Webhook as the fallback.
5. Choose how sending is authorized:
   - **Ask me each time (default):** after each report is finished, a confirmation dialog asks the employee to click Agree. Nothing is sent before that click.
   - **Auto-send to the boss (pre-authorized):** saving this setting pre-authorizes automatic delivery for reports generated afterwards. At the scheduled time the report is written, saved and sent without another click. This requires a saved connector target or group-bot Webhook. Previously completed reports still need one manual confirmation.
6. Keep DSH running. A status line in the dialog tells the employee whether delivery is real, which recipient will be used, or that it is only a local demo.

The confirmation dialog states that the message will contain the completion line **and the full report body**. Generated reports are stored as Markdown in the report workspace (see [Files and privacy](#files-and-privacy)). An employee inbox shows completion notices and reminders; a failed scheduled report tells the employee what to fill or retry.

## Notification channels: DSH connectors first, Webhooks as fallback

### DSH connectors (recommended)

The plugin calls the CLI installed by DSH's own connector plugins. It does not read, copy, or store account tokens or internal IDs. The target name and target type you enter are saved locally; the account and conversation IDs are resolved at send time and are never shown in the UI.

| Connector | Target options | How it sends |
|---|---|---|
| **DingTalk connector** | A person's name/handle for a private message, or a DingTalk group name. | Uses the account signed in through the **DingTalk plugin**. The CLI resolves the unique person/group by name. If there are several matches, the send fails instead of guessing. |
| **WeCom connector** | `我` (send to yourself) or the exact name of a recent single/group chat. | Uses the authorized account of the **WeCom plugin**. WeCom only permits sending to the authorized user or to chats that the WeCom bot has recent messages with. A missing or duplicate recent-chat name is reported as an error. |
| **Feishu connector** | A visible group name. **Group chats only in this release.** | Uses the **Feishu plugin** identity. A signed-in user identity is preferred; otherwise the bot identity is used, which requires the bot to be in the group. Searches visible groups by exact name. Feishu data-security policy may block the call (for example code `21001`); the error is surfaced and Webhook fallback is recommended. Personal DM is not supported in connector mode. |

- The status area shows whether the connector CLI is available and the account is connected, using only a readable name such as the DingTalk display name. It does not expose app IDs, corp IDs, user IDs, or chat IDs.
- Connector failures (not connected, expired token, blocked by policy, missing/duplicate target, no permission) are explicit; the plugin never reports a failed send as successful.
- Connector CLIs are discovered from the DSH profile and cache directories. For custom installations, override the executable with `DSH_REPORT_HUB_DWS_CLI`, `DSH_REPORT_HUB_WECOM_CLI`, or `DSH_REPORT_HUB_LARK_CLI`.
- Connector delivery depends on the DSH connector plugin being installed, signed in, and permitted by the tenant. If a connector is unavailable, use a group-bot Webhook below.
- Connectors send a Markdown message: the completion line `xxx的日报已完成，请查看。` / `xxx的周报已完成，请查看。` followed by the full report body. The employee's consent dialog discloses that both the notice and the full body will be sent. Reports longer than the 20,000-byte message limit are truncated with a note to open the workbench for the full version.

### Group-bot Webhooks (fallback)

All three use ordinary group custom-bot webhooks. The bot posts a plain text message containing the completion line and the full report body to the group where it was added; it is not a personal message.

| Channel | Webhook / security | Message |
|---|---|---|
| **DingTalk** | `https://oapi.dingtalk.com/robot/send?access_token=…`. Recommended: custom keyword **`已完成`**. Optional signing: paste the `SEC…` secret in the `钉钉加签密钥` field. | `xxx的日报已完成，请查看。` + full report body / `xxx的周报已完成，请查看。` + full report body |
| **WeCom (企业微信)** | `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…` from a WeCom group robot. | same |
| **Feishu** | `https://open.feishu.cn/open-apis/bot/v2/hook/…` from a Feishu custom group bot. | same |

Webhooks remain available when a connector is not logged in, has no permission, or cannot resolve the recipient. Switching the channel does not erase the other configuration. Until an effective channel is configured, the plugin runs in **local demo** mode and clearly says nothing was sent. Webhooks/signing secrets stay in the local state file and are never echoed by the UI.

When automatic sending is enabled and delivery fails, the plugin retries after **1, 2 and 4 minutes** (three automatic retries). The inbox shows a delivery reminder until delivery succeeds. A manual **Retry now** action is also available.

## Optional AI-HUB mobile extension

When the desktop DSH has the AI-HUB mobile plugin and the phone is paired to it, this plugin also ships an optional AI-HUB extension. On the phone open **AI-HUB → Settings → Extensions**, install **日报周报**, and open **日报周报** from the right sidebar.

The mobile page can view the current daily/weekly report and next run times, append or replace today's work log, generate either report, open the full report, approve/decline/reopen, retry failed delivery, read notifications, and toggle pre-authorized auto-send when a real channel is already configured. Connector/Webhook credentials, recipient setup and schedule times stay on the desktop workbench.

Requirements: the phone must be paired and connected to the desktop DSH, desktop plugin v1.4.1 installed, and DSH online. Reports and work logs remain on the computer. The extension uses AI-HUB's host bridge. AI-HUB is optional; the plugin works without it.

## Quick commands in any DSH conversation

No AI-HUB installation is required to control the report hub from a DSH conversation (desktop DSH, AI-HUB, or any other chat surface that can reach the DSH agent). The bundled skill maps short commands such as:

| Command | Result |
|---|---|
| `日报状态` / `今天日报什么状态` | Read current status, pending consent, reminders and delivery mode. |
| `记录：完成报价单；跟进交期` | Append the employee's facts to today's work log without overwriting earlier notes. |
| `写日报` / `写周报` | Generate the current daily or weekly report from saved work logs. |
| `把日报发给老板` | Check delivery state; if manual consent is needed, the employee must open the workbench and click Agree. |

DSH connector plugins are outbound tools: signing in to DingTalk/Feishu/WeCom does not automatically turn messages sent inside those apps into DSH conversations. Commands work whenever the text reaches a DSH conversation. Delivery channels, Webhook fallback and the employee consent rule are unchanged; the agent can never approve on the employee's behalf. See `skills/write-daily-weekly-report/SKILL.md`.
## Sidebar and mobile use

The workbench is a native **DSH Client plugin** contribution: it registers an icon in `sidebar.panellist` and a page in `main`, so it looks like part of DSH rather than a separate service. The page is responsive (tested at 390 px wide).

The workbench is served by the local DSH host. Employees on the same computer can use it from DSH directly. For a team server where employees approve from phones, deploy DSH behind an authenticated HTTPS endpoint with access control. Once the employee approves (or pre-authorizes auto-send), the delivered message already contains the full report body, so the recipient does not need to open the workbench. This version does not generate a clickable card with a public link.

## Agent tools and bundled skills

Installed as a DSH bundle, the plugin also contributes four native agent tools:

- `report_hub_status` — read current daily/weekly reports, pending consents, reminders, work-log availability, schedule and channel mode.
- `report_hub_save_worklog` — save facts explicitly supplied by the employee to the work-log folder.
- `report_hub_append_worklog` — append new facts from conversational commands to the work log without overwriting earlier notes. It never approves or sends.
- `report_hub_generate` — generate the current daily or weekly report. Sending follows the saved consent mode; the tool cannot grant consent itself.

Two skills are bundled and registered at runtime (no manual `.dsh` copy needed): `write-daily-weekly-report` and `send-report-to-boss`. They explain the workflow and the rule that the AI must not bypass the employee's consent, change connector targets, or change auto-send settings.

## Files and privacy

- Default workspace for a normal installation: `~/DeepSeekReportHub`.
- Override with plugin configuration `workspaceRoot`, or the `DSH_REPORT_HUB_WORKSPACE` environment variable.
- Reports: `reports/daily/YYYY-MM-DD.md`, `reports/weekly/YYYY-Www.md`.
- Source notes: `reports/worklog/YYYY-MM-DD.md`.
- The workbench footer shows the package version and copyright `© 2026 hlup.cn`; desktop and AI-HUB pages read the same shared metadata.
- Plugin state and delivery receipts: `reports/.state/state.json`. This file may contain webhook URLs, a DingTalk signing secret, and the connector recipient/group name and target type you saved. Connector tokens and internal conversation/user IDs are not stored by the plugin; never commit or share the state directory.

No analytics, telemetry, cloud storage or third-party service is used by the plugin. Model calls go through DSH's configured default model. Notifications are sent only through the connector or webhook you explicitly configure, and connector calls reuse the CLI sign-in managed by DSH.

## Limitations

- DSH must be running for scheduled work. If the app is closed or the computer sleeps, the timer cannot fire. On restart, a current-period job whose time has passed is attempted once if it has not been generated.
- Connector delivery needs the matching DSH connector plugin to be installed and connected. Feishu connector mode supports group chats only; WeCom connector mode is limited to yourself and the bot's recent conversations; DingTalk requires unambiguous name matching.
- Group bots post to groups, not individual chats. Connector private messages are supported only where listed above; messages are Markdown or plain text and interactive card callbacks are not implemented.
- The employee confirmation UI and full-report viewing are in the workbench. AI-HUB can use the optional mobile extension while paired to the desktop DSH; other phone access requires an accessible authenticated DSH deployment.
- Automatic self-reporting is intentionally source-bound: without a work log it cannot invent a report. Reminders and failure notices make this visible.
- A successful connector/webhook response means the interface accepted the message; it does not mean the recipient has read it.

## Screenshots

| Employee consent | DingTalk connector + pre-authorized auto-send |
|---|---|
| ![Consent dialog](assets/screenshots/consent.png) | ![Settings](assets/screenshots/dingtalk-auto-send.png) |
| **AI-HUB mobile extension (optional)** | |
| ![Mobile extension](assets/screenshots/mobile.png) | |

All screenshots use fictional demo data (`林晓` / `王总`).

## Development

```sh
npm test
# or
node tests/core.test.mjs
node tests/connectors.test.mjs
node tests/mobile.test.mjs
```

37 tests cover time-zone and schedule logic, independent daily/weekly delivery, manual consent, full-report delivery and safe truncation, connector settings and delivery, connector CLI discovery, DingTalk signing, WeCom/Feishu adapters and error mapping, pre-authorized auto-send, retry/backoff, reminders, channel test messages, append-worklog chat commands, shared footer metadata, and AI-HUB mobile extension packaging. UI smoke tests are run against DSH Desktop 0.3.0-rc.5 and 0.4.0-rc.1.

License: MIT.
