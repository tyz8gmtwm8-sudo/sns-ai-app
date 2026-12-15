"""動画編集の指示（spec）の形式。

Next.js 側が video_jobs.spec に保存する JSON と同じ形。

{
  "sections": [
    {"key": "exterior", "label": "外観・乾杯",
     "telop": {"sub": "まるでタイ！？", "main": "異国感あふれる本格グルメ"}, "style": "title"},
    {"key": "interior", "label": "店内",
     "telop": {"main": "現地に迷い込んだような\nオシャレ空間"}},
    {"key": "food", "label": "ご飯",
     "telop": {"main": "本格タイ料理がたまらない..."}}
  ],
  "save_sheet": {
    "telop": "保存して行ってみてね！",
    "title": "HATENA",
    "subtitle": "タイ料理 ・ 東心斎橋",
    "rows": [["住所", "大阪市中央区東心斎橋1-17-2"], ["営業時間", "17:30〜26:00"]],
    "note": "※ 最新情報はお店のSNS・公式情報をご確認ください",
    "duration": 3.6
  },
  "clips": [
    {"path": "IMG_6416.mov", "section": "exterior"},     # section 省略時は AI が自動分類
    {"path": "IMG_6409.mov", "section": "exterior", "start": 2.9, "duration": 1.8},
    {"path": "IMG_6413.mov", "section": "food", "mosaic": false}   # この素材だけ顔モザイクをかけない
  ],
  "options": {"clip_seconds": 1.7, "max_clips_per_section": 3,
              "stabilize": true, "mosaic_faces": true}
}
"""
from dataclasses import dataclass, field
from typing import Optional

SECTION_KEYS = ["exterior", "interior", "food", "other"]


@dataclass
class Clip:
    path: str
    section: Optional[str] = None
    start: Optional[float] = None
    duration: Optional[float] = None
    mosaic: Optional[bool] = None   # False ならこの素材には顔モザイクをかけない（料理だけの素材など）
    # 解析結果
    length: float = 0.0
    shake: float = 0.0
    has_face: bool = False
    is_cheers: bool = False
    score: float = 0.0


@dataclass
class Spec:
    sections: list
    save_sheet: dict
    clips: list
    options: dict = field(default_factory=dict)

    @classmethod
    def from_dict(cls, d: dict) -> "Spec":
        clips = [Clip(**c) if isinstance(c, dict) else Clip(path=c) for c in d.get("clips", [])]
        opts = {"clip_seconds": 1.7, "max_clips_per_section": 3,
                "stabilize": True, "mosaic_faces": True}
        opts.update(d.get("options", {}))
        return cls(d["sections"], d.get("save_sheet", {}), clips, opts)
