"""ローカル実行用:  python -m pipeline.cli spec.json 素材フォルダ out.mp4"""
import json
import logging
import os
import sys
import tempfile

from .render import render
from .spec import Spec

if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    spec_path, clip_dir, out = sys.argv[1:4]
    with open(spec_path, encoding="utf-8") as f:
        d = json.load(f)
    for c in d["clips"]:
        c["path"] = os.path.join(clip_dir, c["path"])
    with tempfile.TemporaryDirectory() as wd:
        print(json.dumps(render(Spec.from_dict(d), wd, out), ensure_ascii=False, indent=2))
