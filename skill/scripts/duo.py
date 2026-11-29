#!/usr/bin/env python3
"""duo.py - deterministic run-ledger + acceptance gate for the duo-review skill.

Two agents, one job: the executor produces, the judge verifies. This script makes the
judge verdict a machine fact instead of a paragraph of self-praise.

Stages: INTAKE -> BRIEF -> DISPATCHED -> REVIEW -> REVISE -> SIGNED -> ACCEPTED
(REVISE loops back to DISPATCHED; REVIEW may jump to SIGNED or REVISE.)

Stdlib only. Python 3.10+.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import sys
from datetime import datetime, timezone

STAGES = ["INTAKE", "BRIEF", "DISPATCHED", "REVIEW", "REVISE", "SIGNED", "ACCEPTED"]
NEXT = {
    "INTAKE": ["BRIEF"],
    "BRIEF": ["DISPATCHED", "INTAKE"],
    "DISPATCHED": ["REVIEW", "BRIEF"],
    "REVIEW": ["REVISE", "SIGNED", "DISPATCHED"],
    "REVISE": ["DISPATCHED", "REVIEW"],
    "SIGNED": ["ACCEPTED", "REVISE", "REVIEW"],
    "ACCEPTED": ["REVISE"],
}
NEXT_ACTION = {
    "INTAKE": "审单：四条体检（目标/边界/验收/时效），缺口一次问完 -> 写 brief.md -> stage BRIEF",
    "BRIEF": "拆单：把 brief.md 补成任务包（AC 逐条 add），确认可写路径 -> stage DISPATCHED",
    "DISPATCHED": "派单已发出：等回执，落 02-receipt.json -> stage REVIEW",
    "REVIEW": "核验：逐条 AC pass/fail（证据必须是可复核产物），全 pass -> stage SIGNED，否则 -> REVISE",
    "REVISE": "出修正单 04-fixlist.md（逐条对应 AC，最小可执行）-> 重新派单 -> stage DISPATCHED",
    "SIGNED": "审定：写 05-verdict.md，present 给用户，等人工验收 -> stage ACCEPTED",
    "ACCEPTED": "已交付。用户打回就走 ACCEPTED -> REVISE 再开一轮。",
}

LAZY = re.compile(r"^\s*(ok|okay|done|pass|passed|yes|完成|已完成|通过|已通过|没问题|看起来可以|应该可以|符合要求)\s*[。.!！]?\s*$", re.I)


def now() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def die(msg: str, code: int = 2) -> None:
    print("duo: " + msg, file=sys.stderr)
    raise SystemExit(code)


WRITE_ALLOW = re.compile(r"^\s*WRITE-ALLOW\s*[:：]\s*(.+?)\s*$", re.M | re.I)


def _norm(p: str) -> str:
    return os.path.normpath(p).replace("\\", "/").lower()


def _in_roots(p: str, roots: list) -> bool:
    for r in roots:
        base = r[:-3] if r.endswith("/**") else r
        base = base.rstrip("/")
        if p == base or p.startswith(base + "/"):
            return True
    return False


def check_package(pkg: str, roots: list) -> dict:
    """硬项 H1/H2：任务包必须给出绝对路径锚点 + WRITE-ALLOW 写域，且写域不得越出已登记可写集。"""
    if not os.path.isfile(pkg):
        die("PACKAGE_MISSING: 找不到任务包 " + pkg, 7)
    with open(pkg, encoding="utf-8") as fh:
        text = fh.read()
    m = WRITE_ALLOW.search(text)
    if not m:
        die("ANCHOR_MISSING: 任务包缺一行 'WRITE-ALLOW: <绝对路径>,<绝对路径>'（硬项 H1/H2）", 5)
    items = [x.strip().strip("`") for x in m.group(1).split(",") if x.strip()]
    if not items:
        die("ANCHOR_MISSING: WRITE-ALLOW 为空", 5)
    bad = [x for x in items if not re.match(r"^[A-Za-z]:[\\/]", x)]
    if bad:
        die("ANCHOR_MISSING: WRITE-ALLOW 里有非绝对路径 -> " + ", ".join(bad), 5)
    allow = [_norm(x) for x in items]
    outside = [x for x in allow if not _in_roots(x, roots)]
    if outside:
        die("WRITE_OUTSIDE: 写域越出已登记的 paths set --write -> " + ", ".join(outside), 6)
    import hashlib
    return {"package": os.path.abspath(pkg), "allow": allow,
            "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]}


def slugify(s: str) -> str:
    s = re.sub(r"[^\w\u4e00-\u9fa5-]+", "-", s.strip())
    s = re.sub(r"-+", "-", s).strip("-")
    return (s[:40] or "run").lower()


def root_dir(arg: str | None) -> str:
    return os.path.abspath(arg or os.environ.get("DUO_ROOT") or os.path.join(os.getcwd(), ".duo"))


def run_path(root: str, run: str | None) -> str:
    runs = os.path.join(root, "runs")
    if run:
        p = run if (os.path.isabs(run) or os.sep in run) else os.path.join(runs, run)
        if not os.path.isdir(p):
            die("run not found: " + p)
        return p
    if not os.path.isdir(runs):
        die("no runs yet - start one with: duo.py new \"<title>\"")
    cands = sorted([d for d in os.listdir(runs) if os.path.isdir(os.path.join(runs, d))])
    if not cands:
        die("no runs yet - start one with: duo.py new \"<title>\"")
    return os.path.join(runs, cands[-1])


def load(run: str) -> dict:
    with open(os.path.join(run, "state.json"), encoding="utf-8") as f:
        return json.load(f)


def save(run: str, st: dict) -> None:
    st["updated"] = now()
    tmp = os.path.join(run, "state.json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(st, f, ensure_ascii=False, indent=2)
    os.replace(tmp, os.path.join(run, "state.json"))
    with open(os.path.join(run, "ledger.jsonl"), "a", encoding="utf-8") as f:
        f.write(json.dumps({"ts": st["updated"], "stage": st["stage"], "round": st["round"],
                            "event": st.get("_event", "update")}, ensure_ascii=False) + "\n")


def cmd_new(a) -> None:
    root = root_dir(a.root)
    rid = datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + slugify(a.title) + "-" + secrets.token_hex(2)
    run = os.path.join(root, "runs", rid)
    os.makedirs(run, exist_ok=True)
    st = {"id": rid, "title": a.title, "created": now(), "updated": now(),
          "stage": "INTAKE", "round": 1, "ac": [], "dispatches": [], "history": [],
          "_event": "new"}
    st["history"].append({"ts": now(), "stage": "INTAKE", "note": "run created"})
    save(run, st)
    brief = os.path.join(run, "brief.md")
    with open(brief, "w", encoding="utf-8") as f:
        f.write("# 任务包 " + rid + "\n\n## 用户原话\n> " + a.title + "\n\n"
                "## 1 目标（一句话，可判定）\n\n## 2 边界（可写路径 / 不可触碰）\n\n"
                "## 3 验收标准（逐条可失败，用 duo.py ac add 登记）\n\n"
                "## 4 回执要求（结构化 JSON + 产物路径 + 跑过的命令与输出）\n\n"
                "## 5 禁止事项\n- 不得自判通过；不得越出可写路径；卡住即 needs_human\n")
    print(run)


def cmd_status(a) -> None:
    run = run_path(root_dir(a.root), a.run)
    st = load(run)
    ac = st["ac"]
    passed = sum(1 for c in ac if c["status"] == "pass")
    print("run      : " + st["id"])
    print("title    : " + st["title"])
    print(f"stage    : {st['stage']}   round {st['round']}   dispatches {len(st['dispatches'])}")
    print(f"AC       : {passed}/{len(ac)} pass" + ("" if ac else "  (none registered yet)"))
    flags = {"pass": "PASS", "fail": "FAIL", "unknown": "????", "pending": "...."}
    for c in ac:
        ev = ("  <- " + c["evidence"][:80]) if c.get("evidence") else ""
        print(f"  [{flags[c['status']]}] {c['id']} {c['text']}{ev}")
    print("next     : " + NEXT_ACTION[st["stage"]])
    if st["stage"] in ("REVIEW", "SIGNED") and ac and passed < len(ac):
        print(f"gate     : BLOCKED - {len(ac) - passed} AC 未过，不能签字")
    if a.json:
        print(json.dumps(st, ensure_ascii=False, indent=2))


def cmd_ac(a) -> None:
    run = run_path(root_dir(a.root), a.run)
    st = load(run)
    if a.ac_cmd == "add":
        cid = "AC" + str(len(st["ac"]) + 1)
        st["ac"].append({"id": cid, "text": a.text, "status": "pending", "evidence": "",
                         "checked_at": None})
        st["_event"] = "ac_add"
        save(run, st)
        print(cid)
        return
    target = next((c for c in st["ac"] if c["id"].lower() == a.target.lower()), None)
    if target is None:
        die("no such criterion: " + a.target)
    if a.ac_cmd == "pass":
        ev = (a.evidence or "").strip()
        if len(ev) < 8:
            die("证据太短。写可复核的产物定位（文件:行 / 命令+输出 / diff 摘要），结论词不算证据")
        if LAZY.match(ev):
            die("这是结论词不是证据。给：改了什么文件、跑了什么命令、看到什么输出")
        target.update(status="pass", evidence=ev, checked_at=now())
    elif a.ac_cmd == "unknown":
        why = (a.why or "").strip()
        if len(why) < 6:
            die("unknown 必须写清为什么验不了（缺环境 / 缺权限 / 缺数据）；它会进待办，不进修正单")
        target.update(status="unknown", evidence="UNKNOWN: " + why, checked_at=now())
    else:
        why = (a.why or "").strip()
        if len(why) < 6:
            die("fail 必须写清哪里不达标（它会直接变成修正单条目）")
        target.update(status="fail", evidence="FAIL: " + why, checked_at=now())
    st["_event"] = "ac_" + a.ac_cmd
    save(run, st)
    print(f"{target['id']} -> {target['status']}")


def cmd_dispatch(a) -> None:
    run = run_path(root_dir(a.root), a.run)
    st = load(run)
    if st["stage"] != "DISPATCHED":
        die(f"stage is {st['stage']}, dispatches are recorded in DISPATCHED (advance first)")
    if not st.get("paths", {}).get("write"):
        die("先登记可写路径并过重叠检查：duo.py paths set --write <p1>,<p2>，再 duo.py paths check")
    if not a.package:
        die("MISSING_PACKAGE: 派单必须带 --package <绝对路径 brief.md>，写死路径与写域（硬项 H1/H2/H3）", 7)
    roots = [x for x in st["paths"]["write"]]
    info = check_package(a.package, roots)
    brief = os.path.join(run, "brief.md")
    try:
        import shutil
        shutil.copyfile(a.package, brief)
    except Exception:
        brief = ""
    st["dispatches"].append({"ts": now(), "round": st["round"], "channel": a.channel,
                             "session_id": a.session or "", "max_turns": a.turns,
                             "permission_mode": a.permission, "note": a.note or "",
                             "package": info["package"], "brief": brief,
                             "brief_sha256": info["sha256"], "write_allow": info["allow"]})
    st["round"] += 1
    st["_event"] = "dispatch"
    save(run, st)
    print(f"dispatch recorded (round {st['round']})")


def cmd_stage(a) -> None:
    run = run_path(root_dir(a.root), a.run)
    st = load(run)
    tgt = a.stage.upper()
    if tgt not in STAGES:
        die("unknown stage " + tgt + "; one of " + ", ".join(STAGES))
    if tgt != st["stage"] and tgt not in NEXT[st["stage"]]:
        die(f"illegal transition {st['stage']} -> {tgt}; allowed: {', '.join(NEXT[st['stage']])}")
    if tgt == "SIGNED":
        bad = [c["id"] for c in st["ac"] if c["status"] != "pass"]
        if not st["ac"]:
            die("SIGNED 需要至少一条 AC —— 没有验收标准就没有签字这回事")
        if bad:
            die("SIGNED 被拦：这些 AC 没过 " + ", ".join(bad))
    st["stage"] = tgt
    st["history"].append({"ts": now(), "stage": tgt, "note": a.note or ""})
    st["_event"] = "stage"
    save(run, st)
    print("stage -> " + tgt)


def cmd_gate(a) -> None:
    run = run_path(root_dir(a.root), a.run)
    st = load(run)
    bad = [c["id"] for c in st["ac"] if c["status"] != "pass"]
    ok = bool(st["ac"]) and not bad and st["stage"] in ("SIGNED", "ACCEPTED")
    print(json.dumps({"ok": ok, "stage": st["stage"], "ac_total": len(st["ac"]),
                      "failed": bad}, ensure_ascii=False))
    raise SystemExit(0 if ok else 1)


def norm_path(raw: str) -> str:
    return os.path.normcase(os.path.abspath(raw)).replace("\\", "/").rstrip("/")


def overlaps(a: str, b: str) -> bool:
    return a == b or a.startswith(b + "/") or b.startswith(a + "/")


def cmd_paths(a) -> None:
    root = root_dir(a.root)
    run = run_path(root, a.run)
    st = load(run)
    paths = st.setdefault("paths", {"write": [], "readonly": []})
    if a.paths_cmd == "set":
        paths["write"] = [norm_path(x) for x in (a.write or "").split(",") if x.strip()]
        paths["readonly"] = [norm_path(x) for x in (a.readonly or "").split(",") if x.strip()]
        if not paths["write"]:
            die("至少要给一条可写路径；没有可写路径就没有派单")
        st["_event"] = "paths_set"
        save(run, st)
        print(json.dumps({"ok": True, "write": paths["write"], "readonly": paths["readonly"]}, ensure_ascii=False))
        return
    mine = paths["write"]
    if not mine:
        die("本 run 还没登记可写路径：duo.py paths set --write <p1>,<p2>")
    runs_dir = os.path.join(root, "runs")
    conflicts = []
    for d in sorted(os.listdir(runs_dir)):
        other_dir = os.path.join(runs_dir, d)
        if os.path.abspath(other_dir) == os.path.abspath(run) or not os.path.isdir(other_dir):
            continue
        if other_dir == root:
            continue
        try:
            other = load(other_dir)
        except Exception:
            # fail-closed：读不动的台账不当作"没有冲突"，先修台账再派单
            conflicts.append({"run": d, "path": "<unreadable state.json>"})
            continue
        if other.get("stage") == "ACCEPTED" or other.get("abandoned"):
            continue
        for m in mine:
            for o in other.get("paths", {}).get("write", []):
                if overlaps(m, o):
                    conflicts.append({"run": d, "with": o, "mine": m})
    ok = not conflicts
    print(json.dumps({"ok": ok, "stage": st["stage"], "write": mine, "conflicts": conflicts}, ensure_ascii=False))
    raise SystemExit(0 if ok else 4)


def cmd_report(a) -> None:
    run = run_path(root_dir(a.root), a.run)
    st = load(run)
    lines = ["# 审定报告 · " + st["title"], "",
             "- run: " + st["id"],
             f"- 阶段: {st['stage']} / 派单轮次: {st['round']}",
             "- 生成: " + now(), "", "## 验收标准与证据", "",
             "| AC | 标准 | 结果 | 证据 |", "|---|---|---|---|"]
    for c in st["ac"]:
        ev = c.get("evidence", "").replace("|", "\\|")
        lines.append(f"| {c['id']} | {c['text']} | {c['status']} | {ev} |")
    lines += ["", "## 派单记录", ""]
    for d in st["dispatches"]:
        lines.append(f"- round {d['round']} · {d['channel']} · session={d['session_id'] or '-'} · "
                     f"max_turns={d['max_turns']} · perm={d['permission_mode']} · {d['note']}")
    lines += ["", "## 阶段轨迹", ""]
    for h in st["history"]:
        lines.append(f"- {h['ts']} {h['stage']} {h['note']}")
    body = "\n".join(lines) + "\n"
    out = os.path.join(run, "05-verdict.md")
    with open(out, "w", encoding="utf-8") as f:
        f.write(body)
    print(out)


def main() -> None:
    p = argparse.ArgumentParser(prog="duo.py", description="duo-review run ledger + acceptance gate")
    p.add_argument("--root", help="ledger root (default ./.duo or $DUO_ROOT)")
    p.add_argument("--run", help="run id or path (default: newest)")
    sub = p.add_subparsers(dest="cmd", required=True)

    q = sub.add_parser("new", help="start a run")
    q.add_argument("title")
    q.set_defaults(func=cmd_new)

    q = sub.add_parser("status", help="show stage, AC table, next action")
    q.add_argument("--json", action="store_true")
    q.set_defaults(func=cmd_status)

    q = sub.add_parser("ac", help="add / pass / fail an acceptance criterion")
    asub = q.add_subparsers(dest="ac_cmd", required=True)
    r = asub.add_parser("add"); r.add_argument("text"); r.set_defaults(func=cmd_ac)
    r = asub.add_parser("pass"); r.add_argument("target"); r.add_argument("--evidence", required=True); r.set_defaults(func=cmd_ac)
    r = asub.add_parser("fail"); r.add_argument("target"); r.add_argument("--why", required=True); r.set_defaults(func=cmd_ac)
    r = asub.add_parser("unknown", help="cannot verify: missing env / permission / data")
    r.add_argument("target"); r.add_argument("--why", required=True); r.set_defaults(func=cmd_ac)

    q = sub.add_parser("dispatch", help="record one dispatch to the executor")
    q.add_argument("--channel", default="codebuddy_ask")
    q.add_argument("--session")
    q.add_argument("--turns", type=int, default=10)
    q.add_argument("--permission", default="dontAsk")
    q.add_argument("--note")
    q.add_argument("--package", help="任务包绝对路径；缺 WRITE-ALLOW 或越界即拒（exit 5/6）")
    q.set_defaults(func=cmd_dispatch)

    q = sub.add_parser("stage", help="advance the state machine")
    q.add_argument("stage")
    q.add_argument("--note")
    q.set_defaults(func=cmd_stage)

    q = sub.add_parser("paths", help="declare / check the writable path set (overlap => PATHS_LOCKED, exit 4)")
    psub = q.add_subparsers(dest="paths_cmd", required=True)
    r = psub.add_parser("set"); r.add_argument("--write", required=True); r.add_argument("--readonly"); r.set_defaults(func=cmd_paths)
    r = psub.add_parser("check"); r.set_defaults(func=cmd_paths)

    q = sub.add_parser("gate", help="exit 0 only if every AC passed and stage is SIGNED/ACCEPTED")
    q.set_defaults(func=cmd_gate)

    q = sub.add_parser("report", help="write 05-verdict.md")
    q.set_defaults(func=cmd_report)

    a = p.parse_args()
    a.func(a)


if __name__ == "__main__":
    main()
