# -*- coding: utf-8 -*-
"""Merge parsed manual with curriculum metadata, attach audio paths, build js/data.js."""
import json, re, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
from curriculum import STAGES, THEMES, MODULES

manual = json.loads((ROOT / "data" / "manual.json").read_text(encoding="utf-8"))
mods = manual["modules"]
assert len(mods) == 28, len(mods)

# voice cast
STAFF_V = "it-IT-ElsaNeural"      # 店员 / 主讲 / 词汇 / 核心句
OTHER_V = "it-IT-DiegoNeural"      # 客人 / 同事 / 老板
ZH_F = "zh-CN-XiaoxiaoNeural"
ZH_M = "zh-CN-YunxiNeural"


def norm_tts(s: str) -> str:
    s = s.replace("**", "").replace("⚠️", "").strip()
    s = s.replace(" / ", ", ").replace("／", ", ")
    s = s.replace(" — ", ", ").replace("—", ", ").replace("–", " ")
    s = re.sub(r"\s+", " ", s).strip()
    return s


for m in mods:
    mid = m["id"]
    meta = MODULES[mid]
    m.update({k: meta[k] for k in ["stage", "theme", "difficulty", "pron", "objectives", "grammar", "task"]})
    # attach phrases to sections
    for p in m["phrases"]:
        p["audio"] = f"audio/p/{p['id']}.mp3"
        p["tts"] = norm_tts(p["it"])
    for dl in m["dialogues"]:
        for line in dl["lines"]:
            line["audio"] = f"audio/d/{line['id']}.mp3"
            line["tts"] = norm_tts(line["it"])
            line["voice"] = "staff" if line["role"] == "staff" else "other"
    for s in m["sections"]:
        for it in s["items"]:
            it["audio"] = f"audio/v/{it['id']}.mp3"
            it["tts"] = norm_tts(it["it"])
            if it["kind"] == "qa":
                it["answerAudio"] = f"audio/va/{it['id']}.mp3"
                it["answerTts"] = norm_tts(it["answerIt"])
    m["summaryF"] = f"audio/s/{mid}-f.mp3"
    m["summaryM"] = f"audio/s/{mid}-m.mp3"
    # compute minutes
    n_items = sum(len(s["items"]) for s in m["sections"])
    n_dl = sum(len(d["lines"]) for d in m["dialogues"])
    raw = 10 + n_items * 0.5 + n_dl * 0.8 + len(m["phrases"]) * 0.3 + len(m["grammar"]) * 2.5 + 8
    m["minutes"] = int(round(raw / 5.0) * 5)
    # task phrase ids
    refs = m["task"].get("phraseRefs", [])
    m["task"]["phraseIds"] = [m["phrases"][i]["id"] for i in refs if i < len(m["phrases"])]
    # unique audio queue for this module
    m["audioStats"] = {"vocab": n_items, "dialogues": len(m["dialogues"]), "lines": n_dl, "phrases": len(m["phrases"])}
    # cleanup
    m.pop("intro", None) if not m.get("intro") else None

out = {
    "meta": {
        "title": "意大利美发沙龙从业意大利语手册",
        "subtitle": "28 板块 · 上岗即用版",
        "voices": {
            "itF": {"id": STAFF_V, "label": "意大利女声 · Elsa", "role": "店员 / 主讲 / 词汇 / 核心句"},
            "itM": {"id": OTHER_V, "label": "意大利男声 · Diego", "role": "客人 / 同事 / 老板"},
            "zhF": {"id": ZH_F, "label": "中文女声 · 晓晓", "role": "中文导学（默认）"},
            "zhM": {"id": ZH_M, "label": "中文男声 · 云希", "role": "中文导学（可切换）"},
        },
    },
    "stages": STAGES,
    "themes": THEMES,
    "modules": mods,
}

(ROOT / "data" / "curriculum.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
js_dir = ROOT / "js"
js_dir.mkdir(exist_ok=True)
payload = json.dumps(out, ensure_ascii=False, separators=(",", ":"))
(js_dir / "data.js").write_text("window.CURRICULUM = " + payload + ";\n", encoding="utf-8")

# summary
n_v = sum(len(s["items"]) for m in mods for s in m["sections"])
n_qa = sum(1 for m in mods for s in m["sections"] for it in s["items"] if it["kind"] == "qa")
n_dl = sum(len(d["lines"]) for m in mods for d in m["dialogues"])
n_p = sum(len(m["phrases"]) for m in mods)
print("modules:", len(mods), "vocab+qa:", n_v, "qa:", n_qa, "lines:", n_dl, "phrases:", n_p)
print("js/data.js bytes:", (js_dir / "data.js").stat().st_size)
for m in mods:
    print(f"{m['id']:>2} {m['difficulty']} {m['stage']} {m['theme']} {m['minutes']}min | obj {len(m['objectives'])} gram {len(m['grammar'])} tasksteps {len(m['task']['steps'])} refs {m['task']['phraseIds']}")
