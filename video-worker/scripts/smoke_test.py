"""動作確認用：ダミーの素材動画を作って、本番と同じ編集処理を1本通す。

ワーカーの Docker イメージの中で実行する（ffmpeg・フォント・顔検出モデルが入っているため）:
    python scripts/smoke_test.py

かかった時間と、ffmpeg などが使ったメモリの最大値を表示する。
"""
import logging
import os
import resource
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from pipeline.render import render  # noqa: E402
from pipeline.spec import Spec  # noqa: E402

logging.basicConfig(level=logging.INFO)

N_CLIPS = 9   # 今回の素材と同じ本数


def make_clip(path: str, i: int) -> None:
    """縦型 1080x1920・6秒・少し揺れるテスト映像（iPhone の素材の代わり）"""
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "lavfi",
         "-i", f"testsrc2=size=1280x2160:rate=30:duration=6,hue=h={i * 40}",
         "-vf", "crop=1080:1920:x='100+60*sin(t*7)':y='120+60*cos(t*5)'",
         "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path],
        check=True)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as wd:
        clips = []
        for i in range(N_CLIPS):
            p = os.path.join(wd, f"{i:02d}.mp4")
            make_clip(p, i)
            # 5つの場面のうち4つに割り当て、最後の1本は保存シートの背景
            clips.append({"path": p, "section": "other" if i == N_CLIPS - 1 else f"cut{i % 4 + 1}"})
        spec = Spec.from_dict({
            "sections": [
                {"key": "cut1", "telop": {"main": "まるでタイ！？"}, "style": "title"},
                {"key": "cut2", "telop": {"main": "現地に迷い込んだような\nオシャレ空間"}},
                {"key": "cut3", "telop": {"main": "本格タイ料理がたまらない..."}},
                {"key": "cut4"},
                {"key": "cut5", "telop": {"main": "素材のない場面"}},
            ],
            "save_sheet": {"telop": "保存して行ってみてね！", "title": "テスト店",
                           "rows": [["住所", "大阪市中央区1-2-3"], ["営業時間", "17:30〜26:00"]],
                           "note": "※ テスト", "duration": 3.6},
            "clips": clips,
            "options": {"mosaic_faces": True, "stabilize": True},
        })
        t = time.time()
        out = os.path.join(wd, "out.mp4")
        result = render(spec, os.path.join(wd, "work"), out)
        took = time.time() - t
        dur = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                              "-of", "csv=p=0", out], capture_output=True, text=True).stdout.strip()
        peak_children = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss / 1024
        peak_self = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024
        print("=== 結果 ===")
        print(result)
        print(f"編集にかかった時間: {took:.1f}秒 / 完成動画の長さ: {dur}秒 / サイズ: {os.path.getsize(out) / 1e6:.1f}MB")
        print(f"メモリの最大値: Python本体 {peak_self:.0f}MB / ffmpeg 1つあたり最大 {peak_children:.0f}MB")
        # SMOKE_OUT を指定したら、完成動画と確認用の静止画（テロップが出ている時刻）を保存する
        save = os.environ.get("SMOKE_OUT")
        if save:
            os.makedirs(save, exist_ok=True)
            subprocess.run(["cp", out, os.path.join(save, "out.mp4")], check=True)
            for sec in ["1.5", "5", "9", "15.5"]:
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", sec, "-i", out, "-frames:v", "1",
                                "-vf", "scale=360:-1", os.path.join(save, f"frame_{sec}.jpg")], check=True)
