FROM python:3.12-slim

# ffmpeg（手ブレ補正 vidstab 入り）と明朝体フォント（全ウェイト）
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg fonts-noto-cjk-extra curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# 顔検出モデル（OpenCV YuNet）
RUN mkdir -p /models && curl -L -o /models/face_detection_yunet.onnx \
    https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .

ENV FONT_DIR=/usr/share/fonts/opentype/noto \
    FACE_MODEL=/models/face_detection_yunet.onnx \
    PYTHONUNBUFFERED=1
CMD exec uvicorn main:app --host 0.0.0.0 --port ${PORT:-8080}
