# -*- coding: utf-8 -*-
"""Parse the Italian hair-salon manual (Markdown) into structured JSON."""
import json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = Path(r"C:\Users\admin\Desktop\意大利美发沙龙从业意大利语手册（28 板块 · 上岗即用版）.md")
OUT = ROOT / "data" / "manual.json"


def clean_cell(s: str) -> str:
    s = s.strip()
    s = s.replace("**", "")
    return re.sub(r"\s+", " ", s).strip()


def split_row(line: str):
    parts = line.strip().strip("|").split("|")
    return [clean_cell(p) for p in parts]


def is_sep(line: str) -> bool:
    s = line.strip()
    return bool(re.match(r"^\|?[\s:\-|]+\|?$", s)) and "-" in s


def split_it_zh(text: str):
    """Split 'Italian —— 中文' at the first long dash."""
    for sep in [" —— ", "——", " – ", " — "]:
        if sep in text:
            a, b = text.split(sep, 1)
            return a.strip(), b.strip()
    return text.strip(), ""


def parse_table(lines, i):
    header = split_row(lines[i])
    i += 1
    if i < len(lines) and is_sep(lines[i]):
        i += 1
    rows = []
    while i < len(lines) and lines[i].strip().startswith("|"):
        if not is_sep(lines[i]):
            cells = split_row(lines[i])
            if len(cells) < len(header):
                cells += [""] * (len(header) - len(cells))
            rows.append(cells[: max(len(header), len(cells))])
        i += 1
    return header, rows, i


def table_kind(header):
    h = " ".join(header)
    if "常见问题" in h:
        return "qa"
    if "不要说" in h or "不要问" in h:
        return "ref"
    if header and "平台" in header[0] and len(header) >= 3:
        return "ref"
    if header and "中文说法" in header[0]:
        return "vocab_swap"
    if header and "星级" in header[0]:
        return "vocab_star"
    return "vocab"


def parse():
    lines = SRC.read_text(encoding="utf-8").splitlines()
    modules = []
    cur = None
    sec = None
    i = 0
    pending_scenario = None
    current_dialogue = None
    counters = None

    def new_module(m):
        nonlocal cur, sec, pending_scenario, current_dialogue, counters
        num = int(m.group(1))
        cur = {
            "id": num,
            "title": m.group(2).strip(),
            "titleIt": m.group(3).strip(),
            "sections": [],
            "dialogues": [],
            "phrases": [],
            "tips": [],
            "summary": "",
            "intro": [],
        }
        modules.append(cur)
        sec = None
        pending_scenario = None
        current_dialogue = None
        counters = {"v": 0, "p": 0}

    def ensure_sec():
        nonlocal sec
        if sec is None:
            sec = {"id": f"{cur['id']}.0", "title": "核心表达", "intro": [], "items": [], "extraTables": []}
            cur["sections"].append(sec)
        return sec

    while i < len(lines):
        line = lines[i]
        m = re.match(r"^## 板块(\d+)\s*·\s*(.+?)（(.+)）\s*$", line.strip())
        if m:
            new_module(m)
            i += 1
            continue
        if line.startswith("## 结语") or line.startswith("# 意大利"):
            cur = None
            i += 1
            continue
        if cur is None:
            i += 1
            continue

        m = re.match(r"^###\s+(\d+\.\d+)\s+(.+?)\s*$", line.strip())
        if m:
            sec = {
                "id": m.group(1),
                "title": m.group(2).strip(),
                "intro": [],
                "items": [],
                "extraTables": [],
            }
            cur["sections"].append(sec)
            i += 1
            continue

        # table
        if line.strip().startswith("|") and i + 1 < len(lines) and is_sep(lines[i + 1]):
            header, rows, i = parse_table(lines, i)
            kind = table_kind(header)
            s = ensure_sec()
            if kind == "ref":
                s["extraTables"].append({"headers": header, "rows": rows})
                continue
            for row in rows:
                if kind == "qa":
                    counters["v"] += 1
                    vid = f"{cur['id']}-{counters['v']}"
                    topic, q_it, q_zh, ans = row[0], row[1], row[2], row[3] if len(row) > 3 else ""
                    ans_it, ans_zh = split_it_zh(ans)
                    s["items"].append({
                        "id": vid, "kind": "qa", "topic": topic,
                        "it": q_it, "zh": q_zh, "answerIt": ans_it, "answerZh": ans_zh,
                        "note": "",
                    })
                else:
                    if kind == "vocab_swap":
                        it, zh, note = row[1], row[0], row[2] if len(row) > 2 else ""
                    elif kind == "vocab_star":
                        it, zh, note = row[1], row[2], row[0]
                    else:
                        it, zh, note = row[0], row[1] if len(row) > 1 else "", row[2] if len(row) > 2 else ""
                    if not it and not zh:
                        continue
                    counters["v"] += 1
                    vid = f"{cur['id']}-{counters['v']}"
                    s["items"].append({"id": vid, "kind": "vocab", "it": it, "zh": zh, "note": note})
            continue

        # blockquote dialogue
        if line.strip().startswith(">"):
            if pending_scenario is None:
                pending_scenario = f"情景 {len(cur['dialogues']) + 1}"
            if len(cur["dialogues"]) == 0 or cur["dialogues"][-1].get("_title") != pending_scenario or cur["dialogues"][-1].get("_closed"):
                d = {"id": f"{cur['id']}-{len(cur['dialogues']) + 1}", "title": pending_scenario, "lines": [], "_title": pending_scenario}
                cur["dialogues"].append(d)
            d = cur["dialogues"][-1]
            raw = line.strip().lstrip(">").strip()
            mm = re.match(r"^(.{1,12}?)：\s*(.+)$", raw)
            if mm:
                speaker, rest = mm.group(1).strip(), mm.group(2).strip()
                it, zh = split_it_zh(rest)
                role = "staff" if speaker.startswith("你") else "other"
                d["lines"].append({
                    "id": f"{d['id']}-{len(d['lines']) + 1}",
                    "speaker": speaker, "role": role, "it": it, "zh": zh,
                })
            i += 1
            continue
        else:
            if cur["dialogues"] and cur["dialogues"][-1].get("_title") == pending_scenario:
                cur["dialogues"][-1]["_closed"] = True

        st = line.strip()
        if not st or st == "***":
            i += 1
            continue

        # scenario title
        if st.startswith("**情景：") and st.endswith("**"):
            if cur["dialogues"] and not cur["dialogues"][-1].get("_closed") and len(cur["dialogues"][-1]["lines"]) == 0:
                cur["dialogues"].pop()
            pending_scenario = st.strip("*").replace("情景：", "", 1).strip()
            i += 1
            continue

        # summary
        if st.startswith("📌"):
            ensure_sec()
            cur["summary"] = st.lstrip("📌").strip().lstrip("本节要点：").strip()
            i += 1
            continue

        # tips
        if st.startswith("💡"):
            ensure_sec()
            cur["tips"].append(st.lstrip("💡").strip())
            i += 1
            continue

        # bullets = key phrases
        bm = re.match(r"^\*\s+\*\*(.+?)\*\*(.*)$", st)
        if bm or (st.startswith("* ") and not st.startswith("**")):
            ensure_sec()
            body = st[2:].strip()
            # strip single italic wrapper if any
            b2 = re.match(r"^\*\*(.+?)\*\*\s*(.*)$", body)
            if b2:
                first, tail = b2.group(1).strip(), b2.group(2).strip()
                tail = tail.lstrip("——").strip()
                if tail:
                    it, zh = first, tail
                else:
                    it, zh = split_it_zh(first)
            else:
                it, zh = split_it_zh(body.strip("*").strip())
            # skip bullets that are pure Chinese guidance or contain no Latin letters
            if it and re.search(r"[A-Za-zÀ-ÿ]", it) and not it.startswith("http"):
                counters["p"] += 1
                pid = f"{cur['id']}-{counters['p']}"
                cur["phrases"].append({"id": pid, "it": it, "zh": zh, "section": sec["id"] if sec else ""})
            else:
                if sec:
                    sec["intro"].append(st.lstrip("* ").strip())
            i += 1
            continue

        # other paragraphs
        if sec is None:
            cur["intro"].append(st)
        else:
            sec["intro"].append(st)
        i += 1

    # cleanup internal keys & scenarios: dialogue titles like "情景：..." from pending
    for mod in modules:
        for d in mod["dialogues"]:
            d.pop("_title", None)
            d.pop("_closed", None)
            d["title"] = d["title"].replace("情景：", "").strip()
        # remove empty sections with no items/phrases
    return modules


if __name__ == "__main__":
    mods = parse()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({"modules": mods}, ensure_ascii=False, indent=1), encoding="utf-8")
    tv = sum(len([x for x in s["items"]]) for m in mods for s in m["sections"])
    tqa = sum(len([x for x in s["items"] if x["kind"] == "qa"]) for m in mods for s in m["sections"])
    td = sum(len(d["lines"]) for m in mods for d in m["dialogues"])
    tp = sum(len(m["phrases"]) for m in mods)
    for m in mods:
        v = sum(len(s["items"]) for s in m["sections"])
        d = sum(len(x["lines"]) for x in m["dialogues"])
        print(f"{m['id']:>2} {m['title']} ({m['titleIt'][:28]}) | sec={len(m['sections'])} items={v} dlg={len(m['dialogues'])}/{d} phrases={len(m['phrases'])} tips={len(m['tips'])} summary={len(m['summary'])}")
    print("TOTAL vocab+qa:", tv, "qa:", tqa, "dialogue lines:", td, "dialogues:", sum(len(m['dialogues']) for m in mods), "phrases:", tp)
