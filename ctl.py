#!/usr/bin/env python3
"""Small command-line client for the local DSH report hub.

The DSH skills call this script so the browser workbench and an in-chat request
use exactly the same server, state, and rules. It never has an approve command:
only the employee can grant that from the workbench.
"""
import argparse
import json
import os
import sys
import urllib.error
import urllib.request


def base_url():
    return (os.environ.get("DSH_WEB_URL") or "http://127.0.0.1:29997").rstrip("/")


def request(method, path, body=None, timeout=300):
    url = base_url() + "/report-hub/api/" + path
    data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
    init = {"method": method, "headers": {"Accept": "application/json"}}
    if data is not None:
        init["data"] = data
        init["headers"]["Content-Type"] = "application/json; charset=utf-8"
    req = urllib.request.Request(url, **init)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            payload = json.loads(raw)
            message = payload.get("error", {}).get("message") or raw
            code = payload.get("error", {}).get("code") or f"HTTP_{err.code}"
            raise SystemExit(json.dumps({"ok": False, "code": code, "message": message}, ensure_ascii=False))
        except json.JSONDecodeError:
            raise SystemExit(f"工作台返回错误 HTTP {err.code}。请确认日报周报插件已启用。")
    except urllib.error.URLError as err:
        raise SystemExit(f"无法连接本地日报工作台：{err.reason}。请确认 DSH 正在运行并已启用「日报周报工作台」插件。")
    if not payload.get("ok"):
        error = payload.get("error") or {}
        raise SystemExit(json.dumps({"ok": False, "code": error.get("code"), "message": error.get("message")}, ensure_ascii=False))
    return payload["data"]


def print_status(state):
    settings = state["settings"]
    weekdays = {1: "周一", 2: "周二", 3: "周三", 4: "周四", 5: "周五", 6: "周六", 7: "周日"}
    print("日报周报工作台")
    print(f"员工：{settings['employeeName']}　老板称呼：{settings['bossName']}")
    print(f"日报：每天 {settings['dailyTime']} 自动完成")
    print(f"周报：每{weekdays[settings['weeklyDay']]} {settings['weeklyTime']} 自动完成")
    names = {"feishu": "飞书群机器人", "dingtalk": "钉钉群机器人", "wecom": "企业微信群机器人"}
    mode = settings.get("notifyChannel", "demo")
    if mode == "demo":
        print("发送通道：本地演示（未接群机器人，不会真实外发）")
    else:
        auto = settings.get("autoSend")
        print(f"发送通道：{names.get(mode, mode)}（" + ("已开启预先授权的自动发送" if auto else "每份生成后仍需员工本人点同意") + "）")
    print(f"今天：{state['todayLabel']}　{state['weekLabel']}")
    for kind in ("daily", "weekly"):
        label = "日报" if kind == "daily" else "周报"
        r = state.get("currentReports", {}).get(kind)
        if r:
            print(f"本期{label}：{r['statusLabel']}（{r['id']}）")
        elif state.get("failures", {}).get(kind):
            print(f"本期{label}：未完成 — {state['failures'][kind]['message']}")
        else:
            print(f"本期{label}：尚未生成")
    pending = [r for r in state.get("reports", []) if r["status"] == "completed" and r["consent"] == "pending"]
    for r in pending:
        print(f"等待员工同意：{r['title']} · {r['subtitle']}（{r['id']}）")
    if pending:
        print("下一步：只能由员工点击工作台的「同意」按钮；对话中的 AI 不能代为同意。")
    print("工作台：" + base_url() + "/report-hub/")


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass
    parser = argparse.ArgumentParser(description="日报周报本地工作台命令行客户端")
    sub = parser.add_subparsers(dest="command", required=True)
    p_status = sub.add_parser("status", help="查看设置、当期报告、待同意状态")
    p_status.add_argument("--json", action="store_true")
    p_generate = sub.add_parser("generate", help="立即让 AI 写某一类报告；不代替员工同意发送")
    p_generate.add_argument("kind", choices=["daily", "weekly"])
    p_generate.add_argument("--json", action="store_true")
    p_log_get = sub.add_parser("worklog-get", help="读取某天的工作记录")
    p_log_get.add_argument("--date", required=True)
    p_log_set = sub.add_parser("worklog-set", help="保存某天的工作记录（员工提供的事实材料）")
    p_log_set.add_argument("--date", required=True)
    p_log_set.add_argument("--text", default=None, help="工作记录正文；省略则从标准输入读取")
    args = parser.parse_args()

    if args.command == "status":
        state = request("GET", "state")
        if args.json:
            print(json.dumps(state, ensure_ascii=False, indent=2))
        else:
            print_status(state)
    elif args.command == "generate":
        result = request("POST", "reports/generate", {"kind": args.kind})
        state = result["state"]
        if args.json:
            print(json.dumps(result, ensure_ascii=False, indent=2))
        else:
            r = result["report"]
            print(f"{r['title']}已完成，文件：{r['file']}")
            print(f"通知员工：{r['employeeName']}的{r['kindLabel']}已完成，请点击查看！")
            print("当前状态：" + r["statusLabel"])
            if r["status"] == "sent":
                print("已按员工的预先授权自动发送给老板。")
            elif r["status"] == "send_failed":
                print("发送失败：" + (r.get("lastError") or "未知错误"))
            else:
                print("下一步：员工本人打开工作台查看；在员工点同意前不会通知老板。")
            print("工作台：" + base_url() + "/report-hub/")
            if r["status"] == "completed":
                print("系统已弹出待同意提示。" + ("已配置通知渠道，员工同意后将真实发送给老板。" if state["settings"]["notifyChannel"] != "demo" else "尚未配置通知渠道，目前是本地演示模式。"))
            elif r["status"] == "simulated":
                print("注意：只做了本地演示发送，电脑并未真正给老板发消息。")
    elif args.command == "worklog-get":
        state = request("GET", "state")
        if args.date == state["worklog"]["date"]:
            print(state["worklog"]["text"], end="")
        else:
            print(f"只能直接读取今天（{state['worklog']['date']}）的工作记录；其他日期请直接在 reports/worklog/ 查看。", file=sys.stderr)
            raise SystemExit(2)
    elif args.command == "worklog-set":
        text = args.text if args.text is not None else sys.stdin.read()
        result = request("POST", "worklog", {"date": args.date, "text": text})
        print("工作记录已保存。")


if __name__ == "__main__":
    main()
