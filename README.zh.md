# 日报周报工作台 · DSH 插件

一个 DeepSeek Harness（DSH）插件：在左侧栏加入 **「日报周报」** 入口。员工设置日报、周报的完成时间，DSH 根据员工自己的工作记录生成报告并保存为本地 Markdown，再按员工选择的授权方式通知老板。

**版本：** 1.2.0　**DSH：** `^0.3.0-rc.3`　**Node：** 20+　无原生依赖、无安装脚本。

![工作台总览](assets/screenshots/dashboard.png)

## 安装

上架后，在 DSH 社区插件市场搜索 **日报周报** / **dsh-report-hub**，点击安装即可。市场条目指向预构建的 [GitHub Release v1.2.0 tarball](https://github.com/hlupwancheng/dsh-report-hub/releases/download/v1.2.0/dsh-report-hub-1.2.0.tgz)。

也可以从仓库 Release 手动安装：

```sh
dsh plugin add https://github.com/hlupwancheng/dsh-report-hub/releases/download/v1.2.0/dsh-report-hub-1.2.0.tgz
```

安装后打开 DSH 左侧栏的 **「日报周报」**。不需要自己搭服务器、编译或写环境文件。若侧栏暂未显示，重启或刷新 DSH。

npm 发布（`dsh-report-hub@1.2.0`）可以在之后补充；市场安装不依赖 npm。

## 员工怎么用

1. 点 DSH 左侧栏「日报周报」打开工作台。
2. 在「今日工作记录」填写员工本人提供的事实并保存。AI 使用 DSH 当前默认模型，只依据工作记录生成日报（周报还会汇总本周已完成日报）；没有素材不会编造，只留下提醒。
3. 在右侧设置时间：日报每天几点完成（默认 **18:00**）；周报每周几、几点完成（默认周五 **17:00**）。日报和周报独立，互不等待。
4. 选择通知渠道并粘贴群机器人 Webhook，保存后点 **「发送测试消息」** 确认群里收到。
5. 选择发送方式：
   - **每次生成后由我点同意（默认）**：报告完成后弹窗，由员工本人点同意，才发送给老板。
   - **到点自动发送给老板（预先授权）**：员工保存这个设置，即预先授权插件在之后生成报告后自动发送。到点无需再点同意；该模式要求已配置钉钉/企业微信/飞书群机器人。开启前已生成的待同意报告仍需本人点一次同意。
6. DSH 保持运行。弹窗和右侧提示会清楚区分「真实群机器人」和「本地演示」。

完成通知先给员工：`xxx的日报已完成，请点击查看！`；老板群里收到的文案是：`xxx的日报已完成，请查看。`。周报同理。

## 支持的群机器人

以下都使用群自定义机器人 Webhook，只发到机器人所在的群，不是个人私聊：

| 渠道 | 配置 | 老板收到的内容 |
|---|---|---|
| **钉钉**（推荐） | `https://oapi.dingtalk.com/robot/send?access_token=…`；安全设置推荐自定义关键词 **`已完成`**；若启用加签，把 `SEC…` 密钥填入「钉钉加签密钥」。 | `xxx的日报已完成，请查看。` / `xxx的周报已完成，请查看。` |
| **企业微信** | 企业微信群机器人 Webhook：`https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…`。 | 同上 |
| **飞书** | 飞书群自定义机器人 Webhook：`https://open.feishu.cn/open-apis/bot/v2/hook/…`。 | 同上 |

未配置渠道时是**本地演示**：弹窗和状态会明确提示没有真实外发。Webhook 和加签密钥只保存在本地状态文件，页面不回显。

开启自动发送后，如果发送失败，会按 **1 / 2 / 4 分钟** 自动重试共 3 次；工作台通知会显示失败/重试状态，也可以手动「立即重试」。成功后提醒自动消失。

## 左侧栏与手机说明

工作台是原生 **DSH Client 插件**：注册在 `sidebar.panellist` 和 `main` 槽位，日常使用就在 DSH 里面，不需要另记网址。页面是响应式布局（已检查 390px 宽度）。

本地版由本机 DSH 提供页面；团队要在手机上点同意/查看全文，需要把 DSH 部署到有登录鉴权的 HTTPS 地址。群机器人通知本身只有完成文案，不包含个人私聊或手机页面。

## 原生工具与随包技能

安装后自动注册三个 Agent 工具：

- `report_hub_status`：读取当期日报/周报、待同意、提醒、工作记录、时间和渠道状态；
- `report_hub_save_worklog`：保存员工明确提供的工作记录；
- `report_hub_generate`：生成当前日报或周报。发送仍按员工设置的同意模式进行，工具本身不能授予同意。

插件还随包携带并自动注册两个技能（不用手动复制 `.dsh` 目录）：`write-daily-weekly-report`、`send-report-to-boss`。技能要求 AI 不绕过员工同意、不擅自修改 Webhook 或打开自动发送。

## 文件与隐私

- 普通安装默认工作区：用户主目录下 `DeepSeekReportHub`。
- 可用插件配置 `workspaceRoot` 或环境变量 `DSH_REPORT_HUB_WORKSPACE` 指定。
- 报告：`reports/daily/YYYY-MM-DD.md`、`reports/weekly/YYYY-Www.md`。
- 工作记录：`reports/worklog/YYYY-MM-DD.md`。
- 状态与回执：`reports/.state/state.json`，可能含 Webhook/加签密钥，**不要提交或分享**。

插件无统计、遥测、云存储或额外第三方服务；模型调用走 DSH 已配置的默认模型；只向你配置的群机器人 Webhook 发送。

## 边界

- 定时器运行在 DSH 宿主内，**DSH 需保持运行**；关机/睡眠/退出期间不执行。重启后，当前周期已到点且尚未生成的报告会尝试补做一次。
- 群机器人只发群消息，不是个人单聊；当前版本不含飞书/钉钉/企业微信的机器人卡片回调或应用私聊。
- 员工同意弹窗和全文查看在工作台里；手机访问需要可访问、有鉴权的 DSH 部署。
- 没有工作记录不会编造或发送，会留下待处理提醒。

## 截图

| 员工同意弹窗 | 钉钉 + 预先授权自动发送 |
|---|---|
| ![同意弹窗](assets/screenshots/consent.png) | ![自动发送设置](assets/screenshots/dingtalk-auto-send.png) |

截图只使用虚构的演示数据（林晓 / 王总）。

## 开发与验证

```sh
node tests/core.test.mjs
```

15 项自动测试覆盖时区和定时、日报/周报独立、手动同意、钉钉加签、企业微信/飞书回执、预授权自动发送、重试退避、提醒和测试消息。界面已在 DSH Desktop 0.3.0-rc.5 上实测。

许可证：MIT。
