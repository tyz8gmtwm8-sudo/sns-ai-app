"""顔の検出と追跡モザイク。

OpenCV の YuNet（cv2.FaceDetectorYN）を使う。モデルは Dockerfile で
/models/face_detection_yunet.onnx に置く（FACE_MODEL 環境変数で変更可）。

顔以外（料理・ボトル・貼り紙など）にモザイクがかからないよう、3段階で絞り込む。
  1. 顔らしさの点数が FACE_SCORE（標準 0.75）以上のものだけ使う
  2. 目・鼻・口の位置が「顔の形」になっているものだけ使う（looks_like_face）
  3. 2回以上続けて見つかった場所だけをモザイクにする（1コマだけの誤判定を無視）
動画は2回読む。1回目で顔の場所を全部調べ、2回目でモザイクをかける。
こうすると、確かに顔だと分かった場所には、映り始めのコマまでさかのぼってモザイクをかけられる。
"""
import os
import subprocess

import cv2
import numpy as np

MODEL = os.environ.get("FACE_MODEL", "/models/face_detection_yunet.onnx")
SCORE = float(os.environ.get("FACE_SCORE", "0.75"))   # 下げると見逃しが減り、誤判定が増える
MIN_HITS = int(os.environ.get("FACE_MIN_HITS", "2"))   # 何回見つかったら顔とみなすか
HOLD_FRAMES = 10   # 検出が途切れても、前後このコマ数はモザイクを残す（見切れ防止）


def looks_like_face(f: np.ndarray) -> bool:
    """YuNet の結果1件（x, y, w, h, 右目xy, 左目xy, 鼻xy, 右口角xy, 左口角xy, 点数）が顔の形か。

    顔の傾きに関係なく判定できるよう、「両目を結ぶ線」を横軸にした座標で調べる。
    """
    w, h = f[2], f[3]
    if w <= 0 or h <= 0 or not 0.5 <= w / h <= 1.6:      # 極端に細長い枠は顔ではない
        return False
    eye_r, eye_l, nose = f[4:6], f[6:8], f[8:10]
    mouth = (f[10:12] + f[12:14]) / 2
    axis = eye_l - eye_r                                  # 画像の左（本人の右目）→ 右（本人の左目）
    d = float(np.hypot(*axis))
    if not 0.2 * w <= d <= 0.8 * w:                       # 目の間隔が顔の幅に対して不自然
        return False
    u = axis / d
    if u[0] < 0.5:                                        # 60度以上の傾き・逆さまは除く
        return False
    v = np.array([-u[1], u[0]])                           # 両目の線に垂直な「下向き」
    mid = (eye_l + eye_r) / 2
    nose_u, nose_v = float(np.dot(nose - mid, u)), float(np.dot(nose - mid, v))
    mouth_v = float(np.dot(mouth - mid, v))
    return (abs(nose_u) <= 0.75 * d          # 鼻が両目のだいたい間にある（横顔も少し許す）
            and 0.1 * d <= nose_v <= 1.6 * d  # 鼻が目より下
            and nose_v < mouth_v <= 2.6 * d)  # 口が鼻より下


class FaceDetector:
    def __init__(self, width: int, height: int, det_width: int = 540,
                 score: float = SCORE, shape_check: bool = True):
        if not os.path.exists(MODEL):
            raise FileNotFoundError(f"顔検出モデルがありません: {MODEL}")
        self.scale = det_width / width
        self.size = (det_width, int(height * self.scale))
        self.shape_check = shape_check
        self.net = cv2.FaceDetectorYN.create(MODEL, "", self.size, score, 0.3, 50)

    def __call__(self, frame: np.ndarray) -> list[tuple[int, int, int, int]]:
        small = cv2.resize(frame, self.size)
        _, faces = self.net.detect(small)
        if faces is None:
            return []
        s = 1 / self.scale
        return [(int(f[0] * s), int(f[1] * s), int(f[2] * s), int(f[3] * s))
                for f in faces if not self.shape_check or looks_like_face(f)]


def build_tracks(detections: dict[int, list], n_frames: int, max_gap: int,
                 min_hits: int = MIN_HITS) -> dict[int, list]:
    """コマごとの検出結果をつないで「同じ顔の動き」にし、MIN_HITS 回以上見つかった顔だけ残す。

    detections: {コマ番号: [(x, y, w, h), ...]}（調べたコマだけ）
    戻り値: {コマ番号: [モザイクをかける枠, ...]}（検出の間のコマは位置をなめらかにつなぐ）
    """
    tracks: list[list[tuple[int, tuple]]] = []   # 1本ごとに [(コマ番号, 枠), ...]
    for i in sorted(detections):
        for b in detections[i]:
            cx, cy = b[0] + b[2] / 2, b[1] + b[3] / 2
            best = None
            for t in tracks:
                j, tb = t[-1]
                if j >= i or i - j > max_gap:
                    continue
                if np.hypot(cx - tb[0] - tb[2] / 2, cy - tb[1] - tb[3] / 2) < max(b[2], b[3]) * 1.5:
                    best = t
                    break
            if best is not None:
                best.append((i, b))
            else:
                tracks.append([(i, b)])

    boxes: dict[int, list] = {}
    for t in tracks:
        if len(t) < min_hits:
            continue   # 1回しか見つからなかった場所は誤判定とみなす
        # 最初に見つかったコマの少し前から、最後に見つかったコマの少し後までモザイクをかける
        for k in range(max(0, t[0][0] - HOLD_FRAMES), min(n_frames, t[-1][0] + HOLD_FRAMES + 1)):
            prev = max((p for p in t if p[0] <= k), default=t[0], key=lambda p: p[0])
            nxt = min((p for p in t if p[0] >= k), default=t[-1], key=lambda p: p[0])
            if prev[0] == nxt[0]:
                box = prev[1]
            else:   # 2回の検出の間は、位置を直線でつなぐ
                r = (k - prev[0]) / (nxt[0] - prev[0])
                box = tuple(a + (b - a) * r for a, b in zip(prev[1], nxt[1]))
            boxes.setdefault(k, []).append(box)
    return boxes


def pixelate(frame: np.ndarray, box, expand: float = 1.6, block: int = 22) -> None:
    h, w = frame.shape[:2]
    x, y, bw, bh = box
    cx, cy = x + bw / 2, y + bh / 2
    bw, bh = bw * expand, bh * expand
    x0, y0 = int(max(cx - bw / 2, 0)), int(max(cy - bh / 2, 0))
    x1, y1 = int(min(cx + bw / 2, w)), int(min(cy + bh / 2, h))
    if x1 - x0 < 4 or y1 - y0 < 4:
        return
    roi = frame[y0:y1, x0:x1]
    small = cv2.resize(roi, (max(1, (x1 - x0) // block), max(1, (y1 - y0) // block)),
                       interpolation=cv2.INTER_AREA)
    frame[y0:y1, x0:x1] = cv2.resize(small, (x1 - x0, y1 - y0), interpolation=cv2.INTER_NEAREST)


def mosaic_video(src: str, dst: str, detector=None, detect_every: int = 2) -> int:
    """src の顔にモザイクをかけて dst に書き出す。顔とみなした枠の延べ数（コマ単位）を返す。

    detector は「コマ → 枠の一覧」を返す関数（テスト用に {コマ番号: 枠の一覧} の辞書も渡せる）。
    """
    # 1回目：顔の場所を調べる（detect_every コマおき）
    cap = cv2.VideoCapture(src)
    w, h = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    detector = detector if detector is not None else FaceDetector(w, h)
    detections, n = {}, 0
    while True:
        ok, f = cap.read()
        if not ok:
            break
        if n % detect_every == 0:
            detections[n] = detector(f) if callable(detector) else detector.get(n, [])
        n += 1
    cap.release()
    boxes = build_tracks(detections, n, max_gap=HOLD_FRAMES + detect_every)

    # 2回目：モザイクをかけて書き出す
    cap = cv2.VideoCapture(src)
    enc = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24",
         "-s", f"{w}x{h}", "-r", str(fps), "-i", "-", "-c:v", "libx264",
         "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", dst],
        stdin=subprocess.PIPE)
    i = 0
    while True:
        ok, f = cap.read()
        if not ok:
            break
        for b in boxes.get(i, []):
            pixelate(f, b)
        enc.stdin.write(f.tobytes())
        i += 1
    cap.release()
    enc.stdin.close()
    enc.wait()
    return sum(len(v) for v in boxes.values())
