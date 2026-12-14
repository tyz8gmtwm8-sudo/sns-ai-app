"""素材の解析：長さ・手ブレ量・ブレの少ない区間・AIによるシーン分類。"""
import base64
import json
import os
import subprocess

import cv2
import numpy as np

from .spec import Clip


def probe_length(path: str) -> float:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
        capture_output=True, text=True, check=True).stdout
    return float(out.strip())


def shake_profile(path: str) -> tuple[np.ndarray, float]:
    """フレーム間のカメラ移動量（小さいほど安定）と fps を返す。"""
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    step = 2 if fps > 45 else 1
    prev, moves, i = None, [], 0
    while True:
        ok, f = cap.read()
        if not ok:
            break
        i += 1
        if i % step:
            continue
        g = cv2.cvtColor(cv2.resize(f, (240, 240)), cv2.COLOR_BGR2GRAY).astype(np.float32)
        if prev is not None:
            (dx, dy), _ = cv2.phaseCorrelate(prev, g)
            moves.append(float(np.hypot(dx, dy)))
        prev = g
    cap.release()
    return np.array(moves or [0.0]), fps / step


def best_window(moves: np.ndarray, fps: float, length: float, dur: float,
                margin: float = 0.3) -> tuple[float, float]:
    """長さ dur の区間のうち最も手ブレの少ない開始位置と、その区間の平均ブレ量。"""
    w = max(1, int(dur * fps))
    lo = int(margin * fps)
    hi = len(moves) - w - int(0.1 * fps)
    if hi <= lo:
        return max(0.0, (length - dur) / 2), float(moves.mean())
    csum = np.concatenate([[0], np.cumsum(moves)])
    means = (csum[lo + w:hi + w + 1] - csum[lo:hi + 1]) / w
    k = int(np.argmin(means))
    return (lo + k) / fps, float(means[k])


def contact_sheet_b64(path: str, length: float, n: int = 4) -> str:
    """クリップから n コマ抜いて横に並べた JPEG（base64）。AI 分類用。"""
    vf = f"fps={n}/{max(length, 0.5)},scale=-1:320,tile={n}x1"
    jpg = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", path, "-vf", vf, "-frames:v", "1",
         "-f", "image2pipe", "-vcodec", "mjpeg", "-"],
        capture_output=True, check=True).stdout
    return base64.b64encode(jpg).decode()


CLASSIFY_PROMPT = """これは飲食店紹介のInstagramリール用の素材クリップです（1クリップから4コマ抜粋）。
次のJSONだけを返してください。
{"section": "exterior|interior|food|other",
 "is_cheers": true/false,      // 乾杯シーンか
 "has_face": true/false,       // はっきり顔が映る人がいるか
 "appeal": 1-5}                // リールで使いたい映えの度合い
exterior=店の外観・看板、interior=店内の雰囲気・内装、food=料理や飲み物のアップ。乾杯は section=exterior にしてください。"""


def classify_with_claude(clips: list[Clip]) -> None:
    """ANTHROPIC_API_KEY があれば、section 未指定のクリップを AI で分類する。"""
    todo = [c for c in clips if not c.section]
    if not todo:
        return
    if not os.environ.get("ANTHROPIC_API_KEY"):
        for c in todo:
            c.section = "other"
        return
    import anthropic
    client = anthropic.Anthropic()
    model = os.environ.get("CLAUDE_MODEL", "claude-sonnet-5-5")
    for c in todo:
        msg = client.messages.create(
            model=model, max_tokens=200,
            messages=[{"role": "user", "content": [
                {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg",
                                             "data": contact_sheet_b64(c.path, c.length)}},
                {"type": "text", "text": CLASSIFY_PROMPT}]}])
        text = msg.content[0].text
        try:
            r = json.loads(text[text.index("{"):text.rindex("}") + 1])
        except ValueError:
            r = {}
        c.section = r.get("section", "other")
        c.is_cheers = bool(r.get("is_cheers"))
        c.has_face = bool(r.get("has_face"))
        c.score = float(r.get("appeal", 3))


def analyze(clips: list[Clip], clip_seconds: float) -> None:
    for c in clips:
        c.length = probe_length(c.path)
        dur = min(c.duration or clip_seconds, c.length)
        c.duration = dur
        if c.start is None:
            moves, fps = shake_profile(c.path)
            c.start, c.shake = best_window(moves, fps, c.length, dur)
        else:
            c.shake = 0.0
    classify_with_claude(clips)
