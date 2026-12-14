"""顔の検出と追跡モザイク。

OpenCV の YuNet（cv2.FaceDetectorYN）を使う。モデルは Dockerfile で
/models/face_detection_yunet.onnx に置く（FACE_MODEL 環境変数で変更可）。
"""
import os

import cv2
import numpy as np

MODEL = os.environ.get("FACE_MODEL", "/models/face_detection_yunet.onnx")


class FaceDetector:
    def __init__(self, width: int, height: int, det_width: int = 540):
        if not os.path.exists(MODEL):
            raise FileNotFoundError(f"顔検出モデルがありません: {MODEL}")
        self.scale = det_width / width
        self.size = (det_width, int(height * self.scale))
        self.net = cv2.FaceDetectorYN.create(MODEL, "", self.size, 0.6, 0.3, 50)

    def __call__(self, frame: np.ndarray) -> list[tuple[int, int, int, int]]:
        small = cv2.resize(frame, self.size)
        _, faces = self.net.detect(small)
        if faces is None:
            return []
        s = 1 / self.scale
        return [(int(f[0] * s), int(f[1] * s), int(f[2] * s), int(f[3] * s)) for f in faces]


class FaceTracker:
    """検出が一瞬途切れても、しばらく前の位置にモザイクを残す（見切れ防止）。"""

    def __init__(self, hold_frames: int = 10, smooth: float = 0.5):
        self.tracks: list[dict] = []
        self.hold, self.smooth = hold_frames, smooth

    def update(self, boxes):
        for t in self.tracks:
            t["age"] += 1
        for b in boxes:
            cx, cy = b[0] + b[2] / 2, b[1] + b[3] / 2
            best = None
            for t in self.tracks:
                tx, ty = t["box"][0] + t["box"][2] / 2, t["box"][1] + t["box"][3] / 2
                if np.hypot(cx - tx, cy - ty) < max(b[2], b[3]) * 1.5:
                    best = t
                    break
            if best:
                a = self.smooth
                best["box"] = tuple(a * o + (1 - a) * n for o, n in zip(best["box"], b))
                best["age"] = 0
            else:
                self.tracks.append({"box": tuple(map(float, b)), "age": 0})
        self.tracks = [t for t in self.tracks if t["age"] <= self.hold]
        return [t["box"] for t in self.tracks]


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
    """src の全フレームで顔にモザイクをかけて dst に書き出す。検出した顔の延べ数を返す。"""
    import subprocess
    cap = cv2.VideoCapture(src)
    w, h = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    detector = detector or FaceDetector(w, h)
    tracker = FaceTracker()
    enc = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24",
         "-s", f"{w}x{h}", "-r", str(fps), "-i", "-", "-c:v", "libx264",
         "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", dst],
        stdin=subprocess.PIPE)
    i = found = 0
    boxes = []
    while True:
        ok, f = cap.read()
        if not ok:
            break
        if i % detect_every == 0:
            det = detector(f) if callable(detector) else detector.get(i, [])
            found += len(det)
            boxes = tracker.update(det)
        for b in boxes:
            pixelate(f, b)
        enc.stdin.write(f.tobytes())
        i += 1
    cap.release()
    enc.stdin.close()
    enc.wait()
    return found
