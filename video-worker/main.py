"""Cloud Run 上で動く動画編集ワーカー。

POST /render  {"job_id": "..."}   (Authorization: Bearer <WORKER_SECRET>)
  1. Supabase の video_jobs から spec を読む
  2. Storage の raw-clips/<job_id>/ から素材をダウンロード
  3. 編集して outputs/<job_id>.mp4 にアップロード
  4. video_jobs.status を done / error に更新

すぐ 202 を返し、処理はバックグラウンドで続ける
（Cloud Run は --no-cpu-throttling でデプロイすること）。

SUPABASE_SERVICE_ROLE_KEY には、アプリ側の SUPABASE_SECRET_KEY と同じ値（管理者用キー）を入れる。
"""
import logging
import os
import tempfile
import threading
import traceback

from fastapi import BackgroundTasks, FastAPI, Header, HTTPException
from pydantic import BaseModel
from supabase import create_client

from pipeline.render import render
from pipeline.spec import Spec

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("worker")
app = FastAPI()
sb = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"])
RAW_BUCKET = os.environ.get("RAW_BUCKET", "raw-clips")
OUT_BUCKET = os.environ.get("OUT_BUCKET", "outputs")
SECRET = os.environ["WORKER_SECRET"]
LOCK = threading.Semaphore(int(os.environ.get("MAX_PARALLEL", "1")))  # 2コアなので1本ずつ


class RenderReq(BaseModel):
    job_id: str


def set_status(job_id: str, **fields) -> None:
    sb.table("video_jobs").update(fields).eq("id", job_id).execute()


def process(job_id: str) -> None:
    with LOCK:
        try:
            set_status(job_id, status="processing", error=None)
            job = sb.table("video_jobs").select("*").eq("id", job_id).single().execute().data
            spec = dict(job["spec"])
            with tempfile.TemporaryDirectory() as wd:
                clip_dir = os.path.join(wd, "clips")
                os.makedirs(clip_dir)
                for c in spec["clips"]:
                    data = sb.storage.from_(RAW_BUCKET).download(f"{job_id}/{c['path']}")
                    local = os.path.join(clip_dir, os.path.basename(c["path"]))
                    with open(local, "wb") as f:
                        f.write(data)
                    c["path"] = local
                out = os.path.join(wd, "out.mp4")
                result = render(Spec.from_dict(spec), os.path.join(wd, "work"), out)
                key = f"{job_id}.mp4"
                with open(out, "rb") as f:
                    sb.storage.from_(OUT_BUCKET).upload(key, f.read(), {
                        "content-type": "video/mp4", "upsert": "true"})
            set_status(job_id, status="done", output_path=key, result=result)
            log.info("done %s %s", job_id, result)
            # 完成したら素材は不要なので消す（Supabase 無料プランの容量 1GB を圧迫しないため）
            try:
                sb.storage.from_(RAW_BUCKET).remove([f"{job_id}/{c['path']}" for c in job["spec"]["clips"]])
            except Exception:  # noqa: BLE001  消せなくても完成動画には影響しない
                log.warning("素材の削除に失敗しました %s", job_id)
        except Exception as e:  # noqa: BLE001
            log.error(traceback.format_exc())
            set_status(job_id, status="error", error=str(e)[:500])


@app.post("/render", status_code=202)
def render_endpoint(req: RenderReq, bg: BackgroundTasks, authorization: str = Header("")):
    if authorization != f"Bearer {SECRET}":
        raise HTTPException(401)
    bg.add_task(process, req.job_id)
    return {"accepted": req.job_id}


@app.get("/health")
def health():
    return {"ok": True}
