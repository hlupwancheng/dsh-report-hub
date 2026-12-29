---
name: write-daily-weekly-report
description: 在固定工作区按员工设置写日报或周报。员工说“写日报”“写周报”“生成今天的日报/本周周报”时使用；完成后通知员工本人查看。只有在员工已明确开启自动发送时，服务端才会按预先授权发送给老板。
whenToUse: 员工要求写日报、写周报、立即生成报告，或询问今天/本周报告是否完成时。
---

# 技能一：写日报 / 写周报

这个技能负责**让工作台生成并保存员工本人的报告**。员工是唯一可以授权自动发送的人；不要自行开启自动发送、不要调用同意接口、不要自行给老板发消息。

## 工作台与工作区

- 日常入口：**DSH 左侧栏的「日报周报」**（工作台嵌入主面板，不需要记网址）。独立地址是 `$env:DSH_WEB_URL` 加 `/report-hub/`，端口每次启动 DSH 可能不同，不要写死端口。
- 报告目录：`reports/daily/YYYY-MM-DD.md`、`reports/weekly/YYYY-Www.md`。
- 原始素材目录：`reports/worklog/YYYY-MM-DD.md`。
- 日报每天按员工设置的时刻自动完成；周报每周按员工设置的星期与时刻自动完成。两者完全独立，**绝不要求两份都完成才发送**。

## 优先使用原生 DSH 工具

1. 先调用 `report_hub_status` 查看当前周期、失败信息、工作记录是否有内容、渠道/发送模式和待同意报告。
2. 如果员工明确提供了工作事实，需要先记录，可调用 `report_hub_save_worklog`（只写员工明确说的事实，绝不编造）。如果员工没有提供素材，提示其在工作台填写「今日工作记录」并保存。
3. 根据员工的话调用 `report_hub_generate`：
   - `kind: "daily"` 写今天的日报。
   - `kind: "weekly"` 写本周周报。
4. 按返回的 `report.status` 如实告诉员工：
   - `completed` / consent `pending`：报告已完成，请打开 DSH 左侧栏「日报周报」查看并**本人点击同意**。
   - `sent`：已完成并按预先授权成功发送给老板（`approvalSource: "auto"`）。
   - `send_failed`：报告已完成但发送失败，请在工作台重试或等待自动重试。
   - `simulated`：只是演示，老板没有真正收到。
   - 通知原话：`{员工姓名}的日报已完成，请点击查看！`（周报同理）。

## 备用命令行（原生工具不可用时）

在工作区根目录运行；`ctl.py` 会读取 `$env:DSH_WEB_URL`：

```powershell
python report-hub/tools/ctl.py status
python report-hub/tools/ctl.py generate daily
python report-hub/tools/ctl.py generate weekly
```

如果命令报告 `NO_WORKLOG`：说明今天/本周没有可依据的工作记录。请员工补充事实后重试，**不要为了凑报告编造工作内容或数字**。

## 禁止事项

- 不调用 `/report-hub/api/reports/approve`，不修改 `reports/.state/state.json`，不代替员工点同意，不擅自把自动发送打开。
- 员工要求改时间或开启自动发送：引导其在本人的工作台右侧「时间与发送设置」修改——自动发送开启前必须先保存有效的通知渠道（DSH 钉钉/企业微信/飞书连接器的收件人，或对应群机器人 Webhook）；生成时间修改只影响之后尚未触发的周期。
- 不读取、不保存、不向员工索要 DSH 连接器的令牌或内部 ID；连接器未登录、权限失败或名单不唯一时，如实说明并建议员工在 DSH 插件页检查连接，或用群机器人 Webhook 兜底。不要假装发送成功。
- 不把 `simulated` 说成已发送，不把“通知接口成功”说成“老板已读”；不编造报告内容。
