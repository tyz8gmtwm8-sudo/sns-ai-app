"""構成を決めて、カット → 手ブレ補正 → 顔モザイク → 結合 → テロップ合成 まで行う。"""
import logging
import os
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor

from . import faces, overlays
from .analyze import analyze
from .spec import Clip, Spec

log = logging.getLogger("render")
BASE_VF = ("fps=30,scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,"
           "eq=contrast=1.05:saturation=1.12")
SHAKE_STABILIZE = 0.45   # これ以上ブレている区間には手ブレ補正をかける
# カット・手ブレ補正・顔モザイクを同時に何本進めるか（Cloud Run の CPU 数に合わせる）
WORKERS = int(os.environ.get("RENDER_WORKERS", "4"))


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
    if os.path.exists(dst + ".trf"):
        os.remove(dst + ".trf")   # 手ブレ補正の作業ファイルはもう使わない
    return dst


def crop_to_content(png: str) -> tuple[int, int]:
    """透明な余白を切り落として上書き保存し、元の画面での左上の位置を返す。"""
    from PIL import Image
    with Image.open(png) as img:
        box = img.getbbox()
        if not box:
            return 0, 0
        img.crop(box).save(png)
    return box[0], box[1]


def make_segment(c: Clip, dst: str, opts: dict, blur_bg: bool = False, dur: float | None = None) -> str:
    """1カット分を作る（カット → 手ブレ補正 → 顔モザイク）。並行して呼ばれる。"""
    p = cut(c, dst, opts, blur_bg=blur_bg, dur=dur)
    if opts.get("mosaic_faces") and c.mosaic is not False:   # 素材ごとにオフにできる
        m = p.replace(".mp4", "_m.mp4")
        found = faces.mosaic_video(p, m)
        log.info("顔モザイク %s: %dコマ分", os.path.basename(c.path), found)
        os.remove(p)              # モザイク前のファイルは消す（Cloud Run では作業ファイルもメモリを使うため）
        p = m
    return p


def render(spec: Spec, workdir: str, out_path: str) -> dict:
    os.makedirs(workdir, exist_ok=True)
    opts = spec.options
    t_start = time.time()
    analyze(spec.clips, float(opts["clip_seconds"]))
    sections, bg = plan(spec)
    log.info("解析・構成決め %.1f秒", time.time() - t_start)

    # 1. 作るカットの一覧と、テロップを出す時間（タイムライン）を先に決める
    tasks, timeline, t = [], [], 0.0   # tasks: (clip, 出力先, blur_bg, 長さ)
    for (key, clips), sec in zip(sections, spec.sections):
        if not clips:
            log.warning("セクション %s に使える素材がありません", key)
            continue
        t0 = t
        for c in clips:
            tasks.append((c, os.path.join(workdir, f"seg{len(tasks):02d}.mp4"), False, None))
            t += c.duration
        if sec.get("telop"):
            timeline.append((overlays.telop_png(sec["telop"], os.path.join(workdir, f"t_{key}.png"),
                                                sec.get("style", "normal")), t0, t))

    ss = spec.save_sheet
    if ss and bg:
        d = float(ss.get("duration", 3.6))
        tasks.append((bg, os.path.join(workdir, "seg_sheet.mp4"), True, min(d, bg.length)))
        timeline.append((overlays.save_sheet_png(ss, os.path.join(workdir, "sheet.png")), t, t + d))
        if ss.get("telop"):
            timeline.append((overlays.telop_png({"main": ss["telop"]}, os.path.join(workdir, "t_save.png"),
                                                center_y=1500), t + 0.6, t + d))
        t += d

    # 2. カットを並行して作る（順番は tasks の順のまま返る）
    t_seg = time.time()
    with ThreadPoolExecutor(max_workers=WORKERS) as ex:
        segs = list(ex.map(lambda a: make_segment(a[0], a[1], opts, blur_bg=a[2], dur=a[3]), tasks))
    log.info("カット・手ブレ補正・顔モザイク %d本 %.1f秒（同時%d本）", len(segs), time.time() - t_seg, WORKERS)

    # 3. つなげる
    lst = os.path.join(workdir, "list.txt")
    with open(lst, "w") as f:
        f.writelines(f"file '{os.path.abspath(s)}'\n" for s in segs)
    base = os.path.join(workdir, "base.mp4")
    run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", base])
    for s_ in segs:
        os.remove(s_)

    # 4. テロップをフェードイン／アウトで重ねる
    #    - 画像は文字のある部分だけに切り抜いて、その位置に重ねる（全画面の透明画像を重ねると重いため）
    #    - 画像は1枚だけ読み込み、フィルタの中で必要な分だけ繰り返す（ffmpeg がコマを溜め込まないように）
    t_ov = time.time()
    inputs, fc, last = ["-i", base], [], "0"
    for i, (png, a, b) in enumerate(timeline, start=1):
        x, y = crop_to_content(png)
        inputs += ["-i", png]
        fade_out = "" if b >= t - 0.01 else f",fade=out:st={max(b - 0.3, a):.3f}:d=0.3:alpha=1"
        fc.append(f"[{i}]loop=loop=-1:size=1,setpts=N/30/TB,trim=duration={t:.3f},format=rgba,"
                  f"fade=in:st={a:.3f}:d=0.35:alpha=1{fade_out}[o{i}]")
        fc.append(f"[{last}][o{i}]overlay=x={x}:y={y}:enable='between(t,{a:.3f},{b:.3f})':eof_action=pass[v{i}]")
        last = f"v{i}"
    n = len(timeline) + 1
    inputs += ["-f", "lavfi", "-t", f"{t:.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
    fc.append(f"[{last}]format=yuv420p[v]")
    run(["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", ";".join(fc),
         "-map", "[v]", "-map", f"{n}:a", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
         "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-shortest", out_path])
    log.info("テロップ合成 %.1f秒 / 合計 %.1f秒", time.time() - t_ov, time.time() - t_start)

    return {"duration": round(t, 2),
            "sections": {k: [os.path.basename(c.path) for c in cs] for k, cs in sections},
            "save_sheet_background": os.path.basename(bg.path) if bg else None,
            "render_seconds": round(time.time() - t_start, 1)}
