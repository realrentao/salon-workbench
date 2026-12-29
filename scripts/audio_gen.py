# -*- coding: utf-8 -*-
"""Generate all course audio with edge-tts (role-cast male/female voices)."""
import asyncio, json, os, sys, time, shutil
from pathlib import Path
import edge_tts

ROOT = Path(__file__).resolve().parent.parent
DATA = json.loads((ROOT / "data" / "curriculum.json").read_text(encoding="utf-8"))
VOICE = {
    "staff": "it-IT-ElsaNeural",
    "other": "it-IT-DiegoNeural",
    "zh_f": "zh-CN-XiaoxiaoNeural",
    "zh_m": "zh-CN-YunxiNeural",
}


def build_jobs():
    jobs = []
    for m in DATA["modules"]:
        mid = m["id"]
        for s in m["sections"]:
            for it in s["items"]:
                jobs.append({"path": it["audio"], "text": it["tts"], "voice": VOICE["staff"], "id": f"v:{it['id']}"})
                if it["kind"] == "qa":
                    jobs.append({"path": it["answerAudio"], "text": it["answerTts"], "voice": VOICE["staff"], "id": f"a:{it['id']}"})
        for dl in m["dialogues"]:
            for line in dl["lines"]:
                jobs.append({"path": line["audio"], "text": line["tts"], "voice": VOICE["staff" if line["role"] == "staff" else "other"], "id": f"d:{line['id']}"})
        for p in m["phrases"]:
            jobs.append({"path": p["audio"], "text": p["tts"], "voice": VOICE["staff"], "id": f"p:{p['id']}"})
        jobs.append({"path": m["summaryF"], "text": m["summary"], "voice": VOICE["zh_f"], "id": f"sf:{mid}"})
        jobs.append({"path": m["summaryM"], "text": m["summary"], "voice": VOICE["zh_m"], "id": f"sm:{mid}"})
    return jobs


def valid(p: Path):
    try:
        return p.exists() and p.stat().st_size > 1200
    except OSError:
        return False


async def synth(job, sem, attempt_log):
    out = ROOT / job["path"]
    out.parent.mkdir(parents=True, exist_ok=True)
    if valid(out):
        return True
    async with sem:
        for attempt in range(6):
            tmp = out.with_suffix(f".part{attempt}.mp3")
            try:
                await edge_tts.Communicate(job["text"], job["voice"], proxy=None).save(str(tmp))
                if valid(tmp):
                    os.replace(tmp, out)
                    return True
            except Exception as e:  # noqa
                attempt_log.append({"id": job["id"], "attempt": attempt + 1, "error": type(e).__name__})
            finally:
                try:
                    if tmp.exists() and tmp.stat().st_size < 1200:
                        tmp.unlink()
                except OSError:
                    pass
            await asyncio.sleep(0.8 + attempt * 1.2)
        return False


async def main():
    limit = int(sys.argv[1]) if len(sys.argv) > 1 else 0
    jobs = build_jobs()
    if limit:
        jobs = jobs[:limit]
    # unique paths only
    seen, uniq = set(), []
    for j in jobs:
        if j["path"] not in seen:
            seen.add(j["path"]); uniq.append(j)
    jobs = uniq
    todo = [j for j in jobs if not valid(ROOT / j["path"])]
    print(f"[audio] total={len(jobs)} todo={len(todo)} concurrency=20", flush=True)
    sem = asyncio.Semaphore(20)
    errors = []
    done = 0
    ok = 0
    t0 = time.time()
    tasks = []
    for j in todo:
        tasks.append(asyncio.create_task(synth(j, sem, errors)))
    for fut in asyncio.as_completed(tasks):
        r = await fut
        done += 1
        if r:
            ok += 1
        if done % 40 == 0 or done == len(todo):
            el = time.time() - t0
            prog = {"total": len(jobs), "todo": len(todo), "done": done, "ok": ok, "failed": done - ok,
                    "elapsed": round(el, 1), "rate": round(ok / max(el, 0.1), 2),
                    "updated": time.strftime("%Y-%m-%d %H:%M:%S")}
            (ROOT / "audio_progress.json").write_text(json.dumps(prog, ensure_ascii=False), encoding="utf-8")
            print(f"[audio] {done}/{len(todo)} ok={ok} failed={done-ok} rate={prog['rate']}/s elapsed={int(el)}s", flush=True)
    missing = []
    for j in jobs:
        if not valid(ROOT / j["path"]):
            missing.append({"id": j["id"], "path": j["path"], "text": j["text"][:80]})
    (ROOT / "audio_failures.json").write_text(json.dumps({"missing": missing, "errors": errors[-80:]}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"[audio] DONE ok={ok} missing={len(missing)} total_elapsed={int(time.time()-t0)}s", flush=True)

if __name__ == "__main__":
    asyncio.run(main())
