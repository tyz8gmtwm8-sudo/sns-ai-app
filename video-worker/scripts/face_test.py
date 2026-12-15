"""顔モザイクの精度確認：同じ映像に「前の設定」と「今の設定」で顔検出をかけ、結果を比べる。

ワーカーの Docker イメージの中で実行する:
    python scripts/face_test.py 出力フォルダ 動画や画像 ...

出力フォルダに、1秒ごとのコマに枠を描いた画像を保存する（赤＝前の設定、緑＝今の設定でモザイクになる場所）。
"""
import os
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from pipeline import faces  # noqa: E402

DETECT_EVERY = 2


def frames_of(path: str) -> tuple[list[np.ndarray], float]:
    img = cv2.imread(path)
    if img is not None:   # 画像なら、同じコマが1秒続く動画として扱う
        return [img] * 30, 30.0
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    out = []
    while True:
        ok, f = cap.read()
        if not ok:
            break
        out.append(f)
    cap.release()
    return out, fps


def run(frames, score, shape_check, min_hits):
    h, w = frames[0].shape[:2]
    det = faces.FaceDetector(w, h, score=score, shape_check=shape_check)
    detections = {i: det(f) for i, f in enumerate(frames) if i % DETECT_EVERY == 0}
    return faces.build_tracks(detections, len(frames), faces.HOLD_FRAMES + DETECT_EVERY, min_hits=min_hits)


if __name__ == "__main__":
    out_dir, paths = sys.argv[1], sys.argv[2:]
    os.makedirs(out_dir, exist_ok=True)
    for path in paths:
        frames, fps = frames_of(path)
        old = run(frames, 0.6, False, 1)          # 前の設定
        new = run(frames, faces.SCORE, True, faces.MIN_HITS)   # 今の設定
        name = os.path.splitext(os.path.basename(path))[0]
        print(f"== {name}: コマ数 {len(frames)} / 前の設定でモザイクのあるコマ {len(old)} / 今の設定 {len(new)}")
        tiles = []
        step = max(1, int(fps / 2))   # 0.5秒ごと
        for i in range(0, len(frames), step):
            f = frames[i].copy()
            for (b, color) in [(b, (0, 0, 255)) for b in old.get(i, [])] + [(b, (0, 255, 0)) for b in new.get(i, [])]:
                x, y, bw, bh = map(int, b)
                cv2.rectangle(f, (x, y), (x + bw, y + bh), color, max(4, f.shape[1] // 150))
            cv2.putText(f, f"{i / fps:.1f}s", (20, 80), cv2.FONT_HERSHEY_SIMPLEX, 2.5, (255, 255, 255), 6)
            tiles.append(cv2.resize(f, (270, int(270 * f.shape[0] / f.shape[1]))))
        rows = [np.hstack(tiles[k:k + 8] + [np.zeros_like(tiles[0])] * (8 - len(tiles[k:k + 8])))
                for k in range(0, len(tiles), 8)]
        cv2.imwrite(os.path.join(out_dir, f"{name}.jpg"), np.vstack(rows), [cv2.IMWRITE_JPEG_QUALITY, 80])
