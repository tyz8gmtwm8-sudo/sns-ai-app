"""構成を決めて、カット → 手ブレ補正 → 顔モザイク → 結合 → テロップ合成 まで行う。"""
import logging
import os
import subprocess

from . import faces, overlays
from .analyze import analyze
from .spec import Clip, Spec

log = logging.getLogger("render")
BASE_VF = ("fps=30,scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,"
           "eq=contrast=1.05:saturation=1.12")
SHAKE_STABILIZE = 0.45   # これ以上ブレている区間には手ブレ補正をかける


def run(cmd: list[str]) -> None:
    subprocess.run(cmd, check=True)


def plan(spec: Spec) -> tuple[list[tuple[str, list[Clip]]], Clip | None]:
    """セクションごとに使うクリップを選ぶ。戻り値: [(section_key, clips)], 保存シート背景"""
    maxn = int(spec.options["max_clips_per_section"])
    used, out = set(), []
    for sec in spec.sections:
        key = sec["key"]
        pool = [c for c in spec.clips if c.section == key and id(c) not in used]
        pinned = sec.get("clips")  # セクション内で順番を手動指定した場合
        if pinned:
            pool = [c for p in pinned for c in pool if os.path.basename(c.path) == p]
        else:
            pool.sort(key=lambda c: (-c.score, c.shake))
            pool = pool[:maxn]
            if key == "exterior":           # 乾杯は外観のあと
                pool.sort(key=lambda c: c.is_cheers)
        used.update(id(c) for c in pool)
        out.append((key, pool))
    rest = [c for c in spec.clips if id(c) not in used and c.section in ("interior", "exterior", "other")]
    bg = min(rest, key=lambda c: c.shake) if rest else next((c for _, cs in out for c in cs), None)
    return out, bg


def cut(c: Clip, dst: str, opts: dict, blur_bg: bool = False, dur: float | None = None) -> str:
    dur = dur or c.duration
    start = c.start if c.start is not None else 0.0
    if dur > c.length - start:
        start = max(0.0, c.length - dur)
    vf = BASE_VF
    if blur_bg:
        vf = vf.replace("eq=contrast=1.05:saturation=1.12", "eq=brightness=-0.08:saturation=0.9,gblur=sigma=6")
    elif opts.get("stabilize") and c.shake > SHAKE_STABILIZE:
        trf = dst + ".trf"
        run(["ffmpeg", "-v", "error", "-y", "-ss", f"{start}", "-i", c.path, "-t", f"{dur}",
             "-vf", f"vidstabdetect=shakiness=6:result={trf}", "-f", "null", "-"])
        vf = f"vidstabtransform=input={trf}:smoothing=30:zoom=4," + vf
    run(["ffmpeg", "-v", "error", "-y", "-ss", f"{start}", "-i", c.path, "-t", f"{dur}", "-an",
         "-vf", vf + ",format=yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", dst])
    return dst


def render(spec: Spec, workdir: str, out_path: str) -> dict:
    os.makedirs(workdir, exist_ok=True)
    opts = spec.options
    analyze(spec.clips, float(opts["clip_seconds"]))
    sections, bg = plan(spec)

    segs, timeline, t = [], [], 0.0
    for (key, clips), sec in zip(sections, spec.sections):
        if not clips:
            log.warning("セクション %s に使える素材がありません", key)
            continue
        t0 = t
        for c in clips:
            p = cut(c, os.path.join(workdir, f"seg{len(segs):02d}.mp4"), opts)
            if opts.get("mosaic_faces"):
                m = p.replace(".mp4", "_m.mp4")
                faces.mosaic_video(p, m)
                p = m
            segs.append(p)
            t += c.duration
        if sec.get("telop"):
            timeline.append((overlays.telop_png(sec["telop"], os.path.join(workdir, f"t_{key}.png"),
                                                sec.get("style", "normal")), t0, t))

    ss = spec.save_sheet
    if ss and bg:
        d = float(ss.get("duration", 3.6))
        p = cut(bg, os.path.join(workdir, "seg_sheet.mp4"), opts, blur_bg=True, dur=min(d, bg.length))
        if opts.get("mosaic_faces"):
            m = p.replace(".mp4", "_m.mp4")
            faces.mosaic_video(p, m)
            p = m
        segs.append(p)
        timeline.append((overlays.save_sheet_png(ss, os.path.join(workdir, "sheet.png")), t, t + d))
        if ss.get("telop"):
            timeline.append((overlays.telop_png({"main": ss["telop"]}, os.path.join(workdir, "t_save.png"),
                                                center_y=1500), t + 0.6, t + d))
        t += d

    lst = os.path.join(workdir, "list.txt")
    with open(lst, "w") as f:
        f.writelines(f"file '{os.path.abspath(s)}'\n" for s in segs)
    base = os.path.join(workdir, "base.mp4")
    run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", base])

    # テロップをフェードイン／アウトで重ねる
    inputs, fc, last = ["-i", base], [], "0"
    for i, (png, a, b) in enumerate(timeline, start=1):
        dur = b - a
        inputs += ["-loop", "1", "-t", f"{dur:.3f}", "-i", png]
        fade_out = "" if b >= t - 0.01 else f",fade=out:st={max(dur - 0.3, 0):.3f}:d=0.3:alpha=1"
        fc.append(f"[{i}]format=rgba,fade=in:st=0:d=0.35:alpha=1{fade_out},setpts=PTS-STARTPTS+{a:.3f}/TB[o{i}]")
        fc.append(f"[{last}][o{i}]overlay=eof_action=pass[v{i}]")
        last = f"v{i}"
    n = len(timeline) + 1
    inputs += ["-f", "lavfi", "-t", f"{t:.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
    fc.append(f"[{last}]format=yuv420p[v]")
    run(["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", ";".join(fc),
         "-map", "[v]", "-map", f"{n}:a", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
         "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-shortest", out_path])

    return {"duration": round(t, 2),
            "sections": {k: [os.path.basename(c.path) for c in cs] for k, cs in sections},
            "save_sheet_background": os.path.basename(bg.path) if bg else None}
