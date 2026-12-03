#!/usr/bin/env python3
"""duo.py - deterministic run-ledger + acceptance gate for the duo-review skill.

Two agents, one job: the executor produces, the judge verifies. This script makes the
judge verdict a machine fact instead of a paragraph of self-praise.

Stages: INTAKE -> BRIEF -> DISPATCHED -> REVIEW -> REVISE -> SIGNED -> ACCEPTED
(REVISE loops back to DISPATCHED for a full redo, or to REVIEW for a partial re-check:
only the ACs listed in state.revise.failed are required to pass again.)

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
    try:
        rb = recall_block(root, a.title, 6)
        if rb:
            with open(brief, "a", encoding="utf-8") as f:
                f.write("\n## 6 事前经验（同一台账自动注入：先看这几条，别再交同样的学费）\n\n" + rb)
    except Exception:
        pass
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
        try:
            kind = "tool" if re.search(r"(报错|错误码|ENOENT|404|403|500|超时|格式|字段|路径|版本|找不到)", why) else "logic"
            add_lesson(root_dir(a.root), {"kind": kind, "title": "AC 未达成 · " + str(target.get("text", ""))[:110],
                                        "cause": why,
                                        "fix": "按修正单只改达成该判据所需的那一处，随后重跑该判据的证据命令复验",
                                        "tags": [], "source": {"run": st["id"], "ac": target["id"],
                                                              "stage": st["stage"]}, "auto": True})
        except Exception:
            pass
    rev = st.get("revise")
    if rev and target["id"] in rev.get("failed", []):
        if target["status"] == "pass":
            rev["failed"] = [x for x in rev["failed"] if x != target["id"]]
            rev["cleared"] = rev.get("cleared", []) + [target["id"]]
        elif target["status"] == "unknown":
            pass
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
    if st["stage"] == "REVISE" and tgt == "REVIEW":
        rev = st.get("revise") or {}
        left = [x for x in rev.get("failed", []) if any(c["id"] == x and c["status"] != "pass" for c in st["ac"])]
        if left:
            die("部分打回未清：这些 AC 还没过 " + ", ".join(left) + "（修完再 stage REVIEW，或 stage DISPATCHED 重新派单）")
    if tgt == "SIGNED":
        bad = [c["id"] for c in st["ac"] if c["status"] != "pass"]
        if not st["ac"]:
            die("SIGNED 需要至少一条 AC —— 没有验收标准就没有签字这回事")
        if bad:
            die("SIGNED 被拦：这些 AC 没过 " + ", ".join(bad))
    if tgt == "REVISE" and st["stage"] != "REVISE":
        bad = [c for c in st["ac"] if c["status"] != "pass"]
        st["revise"] = {"round": st["round"], "ts": now(), "failed": [c["id"] for c in bad],
                        "unknown": [c["id"] for c in st["ac"] if c["status"] == "unknown"], "cleared": []}
        lines = ["# 修正单（自动生成）", "", f"- run: {os.path.basename(run)}", f"- 打回轮次: {st['round']}", ""]
        if not bad:
            lines.append("_没有 fail 的 AC（本轮是主动回退，不是判卷打回）_")
        for c in bad:
            lines.append(f"## {c['id']} — {c.get('text','')}")
            lines.append("")
            why = str(c.get("evidence") or "").replace("FAIL: ", "")
            lines.append(f"- 为什么不过: {why}")
            lines.append("- 最小修法: 只改达成该判据所需的那一处，别顺手重构")
            lines.append("- 复验方式: 重新跑该 AC 的证据命令，把输出贴回 duo_ac_verdict --evidence")
            lines.append("")
        try:
            whys = "; ".join(str(c.get("evidence") or "").replace("FAIL: ", "")[:80] for c in bad)
            add_lesson(root_dir(a.root), {"kind": "process",
                                        "title": "打回轮次 " + str(st["round"]) + "：" + ",".join([c["id"] for c in bad]),
                                        "cause": whys or "主动回退",
                                        "fix": "派单前把每条判据写成可执行命令；回执必须带文件级证据，不接受结论词",
                                        "tags": [x.get("text", "")[:20] for x in bad],
                                        "source": {"run": st["id"], "ac": "", "stage": "REVISE"}, "auto": True})
        except Exception:
            pass
        with open(os.path.join(run, "04-fixlist.md"), "w", encoding="utf-8") as fh:
            fh.write(chr(10).join(lines))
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
    mine = [x for x in load_lessons(root_dir(a.root)) if (x.get("source") or {}).get("run") == st["id"]]
    if mine:
        lines += ["", "## 经验沉淀（本 run 触发，已进 lessons.jsonl）", ""]
        for it in mine:
            tag = " [auto]" if it.get("auto") else ""
            lines.append("- " + str(it.get("id")) + " [" + KIND_ZH.get(str(it.get("kind", "")), str(it.get("kind", ""))) + "]" + tag + " " + str(it.get("title", "")))
            if it.get("rule_id"):
                lines.append("  - 已固化为 " + str(it.get("rule_id")))
    body = "\n".join(lines) + "\n"
    out = os.path.join(run, "05-verdict.md")
    with open(out, "w", encoding="utf-8") as f:
        f.write(body)
    print(out)


KINDS = ["cognitive", "logic", "process", "tool", "spec"]
KIND_ZH = {"cognitive": "认知", "logic": "逻辑", "process": "流程", "tool": "工具", "spec": "需求"}


def lessons_path(root):
    return os.path.join(root, "lessons.jsonl")


def rules_path(root):
    return os.path.join(root, "rules.json")


def load_lessons(root):
    p = lessons_path(root)
    if not os.path.isfile(p):
        return []
    out = []
    with open(p, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                out.append(json.loads(line))
            except Exception:
                continue
    return out


def save_lessons(root, items):
    tmp = lessons_path(root) + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        for it in items:
            fh.write(json.dumps(it, ensure_ascii=False) + chr(10))
    os.replace(tmp, lessons_path(root))


def load_rules(root):
    p = rules_path(root)
    if not os.path.isfile(p):
        return {"rules": []}
    try:
        with open(p, encoding="utf-8") as fh:
            d = json.load(fh)
        if isinstance(d, dict) and isinstance(d.get("rules"), list):
            return d
    except Exception:
        pass
    return {"rules": []}


def save_rules(root, d):
    tmp = rules_path(root) + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(d, fh, ensure_ascii=False, indent=2)
    os.replace(tmp, rules_path(root))


def norm_key(s):
    s = re.sub(r"[\s\W_]+", "", (s or "").lower())
    return s[:80]


def next_lesson_id(items):
    n = 0
    for it in items:
        m = re.match(r"L(\d+)$", str(it.get("id", "")))
        if m:
            n = max(n, int(m.group(1)))
    return "L" + str(n + 1)


def tokenize(s):
    s = (s or "").lower()
    toks = set(t for t in re.split(r"[^\w\u4e00-\u9fa5]+", s) if len(t) >= 2)
    cjk = "".join(ch for ch in s if "\u4e00" <= ch <= "\u9fa5")
    for i in range(len(cjk) - 1):
        toks.add(cjk[i:i + 2])
    return toks


def score_lesson(it, toks):
    tags = " ".join(it.get("tags") or [])
    hay = " ".join([str(it.get("title", "")), str(it.get("cause", "")), str(it.get("fix", "")), tags])
    hit = len(toks & tokenize(hay))
    if hit == 0:
        return 0.0
    return hit * (1.0 + 0.4 * min(int(it.get("hits", 0)), 6))


def recall_block(root, task, limit=6):
    toks = tokenize(task)
    rules = load_rules(root).get("rules", [])
    lines = []
    if rules:
        lines.append("## 固化规则（历史经验升级而成，必须遵守）")
        for r in rules:
            lines.append("- " + str(r.get("id")) + " " + str(r.get("text")))
        lines.append("")
    scored = []
    for it in load_lessons(root):
        sc = score_lesson(it, toks)
        if sc > 0:
            scored.append((sc, it))
    scored.sort(key=lambda x: -x[0])
    picked = [it for _s, it in scored[:limit]]
    if picked:
        lines.append("## 相关经验（同一台账里踩过的坑，先看这几条）")
        for it in picked:
            kind = KIND_ZH.get(str(it.get("kind", "")), str(it.get("kind", "")))
            lines.append("- " + str(it.get("id")) + " [" + kind + "] " + str(it.get("title", "")))
            if it.get("cause"):
                lines.append("  - 起因: " + str(it.get("cause")).replace(chr(10), " / ")[:300])
            if it.get("fix"):
                lines.append("  - 对策: " + str(it.get("fix")).replace(chr(10), " / ")[:300])
            if it.get("rule_id"):
                lines.append("  - 已固化为: " + str(it.get("rule_id")))
        lines.append("")
    return chr(10).join(lines)


def add_lesson(root, rec):
    items = load_lessons(root)
    key = norm_key(str(rec.get("kind", "")) + "|" + str(rec.get("title", "")))
    for it in items:
        if norm_key(str(it.get("kind", "")) + "|" + str(it.get("title", ""))) == key:
            it["hits"] = int(it.get("hits", 0)) + 1
            it["last_seen"] = now()
            for t in (rec.get("tags") or []):
                if t not in (it.get("tags") or []):
                    it.setdefault("tags", []).append(t)
            save_lessons(root, items)
            return it
    rec = dict(rec)
    rec["id"] = next_lesson_id(items)
    rec["ts"] = now()
    rec["last_seen"] = rec["ts"]
    rec["hits"] = 1
    items.append(rec)
    save_lessons(root, items)
    return rec


def cmd_learn(a):
    root = root_dir(a.root)
    os.makedirs(root, exist_ok=True)
    act = a.learn_cmd
    if act == "add":
        title = (a.title or "").strip()
        fix = (a.fix or "").strip()
        if len(title) < 4:
            die("标题太短：写清「什么事错了」，4 字以上")
        if len(fix) < 6:
            die("对策太短：写清「下次怎么做」，6 字以上（复盘唯一能改变行为的部分）")
        kind = a.kind or "process"
        if kind not in KINDS:
            die("kind 只能是 " + " / ".join(KINDS))
        rec = add_lesson(root, {"kind": kind, "title": title, "cause": (a.cause or "").strip(),
                                "fix": fix, "tags": [x.strip() for x in (a.tag or "").split(",") if x.strip()],
                                "source": {"run": a.run or "", "ac": "", "stage": ""}, "auto": False})
        print(rec["id"])
        return
    if act == "list":
        items = load_lessons(root)
        if a.kind:
            items = [x for x in items if x.get("kind") == a.kind]
        items.sort(key=lambda x: (-int(x.get("hits", 0)), str(x.get("last_seen", ""))))
        for it in items[: a.limit]:
            kind = KIND_ZH.get(str(it.get("kind", "")), str(it.get("kind", "")))
            extra = "  -> " + str(it.get("rule_id")) if it.get("rule_id") else ""
            print(str(it.get("id")).ljust(5) + " [" + kind + "] hits=" + str(it.get("hits", 1)) + " "
                  + str(it.get("title", "")) + extra)
        print("-- " + str(len(items)) + " lessons, " + str(len(load_rules(root).get("rules", []))) + " rules")
        return
    if act == "recall":
        print(recall_block(root, a.task or "", a.limit))
        return
    if act == "promote":
        items = load_lessons(root)
        d = load_rules(root)
        targets = []
        if a.id:
            it = next((x for x in items if str(x.get("id", "")).lower() == a.id.lower()), None)
            if it is None:
                die("no such lesson: " + a.id)
            targets = [it]
        else:
            th = a.min_hits if a.min_hits is not None else 3
            targets = [x for x in items if not x.get("rule_id") and int(x.get("hits", 1)) >= th]
            if not targets:
                die("没有 hits>=" + str(th) + " 的未固化经验；要么继续积累，要么 --id 手工固化一条")
        made = []
        for it in targets:
            rid = "R" + str(len(d["rules"]) + 1)
            text = (a.text or "").strip() or str(it.get("fix") or it.get("title") or "")
            d["rules"].append({"id": rid, "ts": now(), "text": text, "from": [it["id"]],
                               "hits": int(it.get("hits", 1))})
            it["rule_id"] = rid
            made.append(rid + " <- " + str(it["id"]) + " " + text[:60])
        save_rules(root, d)
        save_lessons(root, items)
        print(chr(10).join(made))
        return
    if act == "stats":
        print(json.dumps(stats(root), ensure_ascii=False, indent=2))
        return


def stats(root):
    runs_dir = os.path.join(root, "runs")
    runs = []
    if os.path.isdir(runs_dir):
        for d in sorted(os.listdir(runs_dir)):
            p = os.path.join(runs_dir, d, "state.json")
            if os.path.isfile(p):
                try:
                    with open(p, encoding="utf-8") as fh:
                        runs.append(json.load(fh))
                except Exception:
                    continue
    ac_total = sum(len(r.get("ac", [])) for r in runs)
    ac_pass = sum(1 for r in runs for c in r.get("ac", []) if c.get("status") == "pass")
    rounds = sum(max(0, int(r.get("round", 1)) - 1) for r in runs)
    accepted = sum(1 for r in runs if r.get("stage") == "ACCEPTED")
    lessons = load_lessons(root)
    by_kind = {}
    for it in lessons:
        k = str(it.get("kind", "?"))
        by_kind[k] = by_kind.get(k, 0) + 1
    return {"runs": len(runs), "accepted": accepted, "ac_total": ac_total, "ac_pass": ac_pass,
            "pass_rate": round(ac_pass / ac_total, 3) if ac_total else None,
            "dispatch_rounds": rounds, "rework_rate": round(rounds / len(runs), 2) if runs else None,
            "lessons": len(lessons), "lessons_by_kind": by_kind,
            "rules": len(load_rules(root).get("rules", []))}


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

    q = sub.add_parser("learn", help="lessons ledger: add / list / recall / promote / stats")
    lsub = q.add_subparsers(dest="learn_cmd", required=True)
    r = lsub.add_parser("add"); r.add_argument("--title", required=True); r.add_argument("--fix", required=True)
    r.add_argument("--kind"); r.add_argument("--cause"); r.add_argument("--tag"); r.set_defaults(func=cmd_learn)
    r = lsub.add_parser("list"); r.add_argument("--kind"); r.add_argument("--limit", type=int, default=20); r.set_defaults(func=cmd_learn)
    r = lsub.add_parser("recall"); r.add_argument("--task", required=True); r.add_argument("--limit", type=int, default=6); r.set_defaults(func=cmd_learn)
    r = lsub.add_parser("promote"); r.add_argument("--id"); r.add_argument("--text"); r.add_argument("--min-hits", dest="min_hits", type=int); r.set_defaults(func=cmd_learn)
    r = lsub.add_parser("stats"); r.set_defaults(func=cmd_learn)

    q = sub.add_parser("report", help="write 05-verdict.md")
    q.set_defaults(func=cmd_report)

    a = p.parse_args()
    a.func(a)


if __name__ == "__main__":
    main()