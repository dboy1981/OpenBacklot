#!/bin/bash
# Optional personal/research engine for Apple silicon. No automatic downloads on startup.
set -eu
umask 077
base="$HOME/.openbacklot/avatar-v1"
mkdir -p "$base"
cd "$base"
python3.13 -m venv env
env/bin/python -m pip install sherpa-onnx==2.0.4 onnxruntime==1.32.0 opencv-python-headless==5.1.0.95 scipy==1.18.1 soundfile==0.14.0 pillow==13.0.0 numpy==2.5.5
fetch_asset() {
  if [ ! -f "$2" ]; then
    curl -fLSs --retry 2 "$1" -o "$2.part"
    echo "$3  $2.part" | shasum -a 256 -c -
    mv "$2.part" "$2"
  fi
  echo "$3  $2" | shasum -a 256 -c -
}
src=https://github.com/k2-fsa/sherpa-onnx/releases/download
zip=sherpa-onnx-zipvoice-distill-int8-zh-en-emilia
fetch_asset "$src/tts-models/$zip.tar.bz2" "$zip.tar.bz2" 77219c8b40f4ee8d73a7f902305ff6c1128ef9b54461c41b4ca6ed890b6c2803
fetch_asset "$src/tts-models/lexicon-en-us.txt" lexicon-en-us.txt 8b67ae549a465eee78f92ecb74644ad90c3c58ce65f19c68baf85878a10ef73a
fetch_asset "$src/vocoder-models/vocos_24khz.onnx" vocos_24khz.onnx bcb3b970e384161c4d634f0bb9e999ff1c471b34c9bc0b1049a5014065ed3cc0
fetch_asset https://github.com/facefusion/facefusion-assets/releases/download/models-3.0.0/wav2lip_gan_96.onnx wav2lip_gan_96.onnx 8e804de2ae264fdfad607339846dabcc728d84191e2fc3433b156c40c83f906c
fetch_asset https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx yunet.onnx 8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4
tar -xjf "$zip.tar.bz2" "$zip/decoder.int8.onnx" "$zip/encoder.int8.onnx" "$zip/lexicon.txt" "$zip/tokens.txt"
