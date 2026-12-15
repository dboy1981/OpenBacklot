# 本机引擎来源

随包的 Apple Silicon 识别程序来自 [whisper.cpp v1.8.3](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.8.3)，使用同目录 MIT 许可。模型采用 OpenAI Whisper 的 MIT 许可。下面的构建步骤仅供维护者使用。

在 Apple Silicon Mac 解压 [源码](https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/v1.8.3)，压缩包 SHA-256 为 `870ba21409cdf66697dc4db15ebdb13bc67037d76c7cc63756c81471d8f1731a`。在解压目录运行以下命令。

```sh
cmake -S . -B arm -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_APPLE_SILICON_PROCESSOR=arm64 -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DGGML_METAL_EMBED_LIBRARY=ON -DWHISPER_BUILD_TESTS=OFF -DCMAKE_OSX_DEPLOYMENT_TARGET=14.0 \
  "-DCMAKE_C_FLAGS=-ffile-prefix-map=$PWD=whisper.cpp" \
  "-DCMAKE_CXX_FLAGS=-ffile-prefix-map=$PWD=whisper.cpp"
cmake --build arm --target whisper-cli -j 6
otool -L arm/bin/whisper-cli
```

确认只链接系统库，再把生成程序放到此目录的 `whisper-cli-darwin-arm64`。Windows x64 从同一版本的官方发布包获取。多语 small 模型按上游 models/README.md 的 SHA-1 核对并固定 SHA-256。

数字人使用 Astral python-build-standalone 的 CPython 3.13.7（20250918）。安装时只接受 avatar-mac.lock 列出的二进制轮子。更新时从 PyPI 逐项复核 Python 3.13、macOS arm64 和通用轮子的散列，使用全新目录执行安装并验证模型能加载。数字人模型仅限个人、研究或学术用途，禁止商用。

## 本机模型和可选环境

模型列表和 SHA-256 固定在 `asr.js`。复核时比对 [whisper.cpp 模型目录](https://github.com/ggml-org/whisper.cpp/blob/master/models/README.md)、[GGML 权重](https://huggingface.co/ggerganov/whisper.cpp/tree/main) 与 [ModelScope 镜像](https://modelscope.cn/models/cjc1887415157/whisper.cpp/files)。不同模型的下载上限独立生效。切换只写入本机 `~/.openbacklot/asr-choice.json`，文件只含清单编号。手工指定的 OPENBACKLOT_WHISPER_CLI 和 OPENBACKLOT_WHISPER_MODEL 优先，设置页会锁定模型选择。

可选后端需要独立虚拟环境，安装 Whisper 时不会自动下载这些依赖。用当前用户主目录下的 `.openbacklot/<引擎名>` 作为虚拟环境根目录。macOS 或 Linux 需要 `bin/python`，Windows 需要 `Scripts/python.exe`。模型放在虚拟环境内的 `models/<规格>/`，规格例如 small 或 large-v3-turbo。模型必须与引擎匹配，不能共用 ggml 文件。

* `mlx_whisper` 仅 Apple 芯片 Mac。安装 [MLX Whisper](https://github.com/ml-explore/mlx-examples/tree/main/whisper)，准备 config.json 和 weights.npz 或 weights.safetensors。
* `faster-whisper` 安装 [faster-whisper](https://github.com/SYSTRAN/faster-whisper)，使用完整 CTranslate2 模型目录，含 config.json、model.bin 和 tokenizer.json。CUDA 不可用时使用 CPU int8。
* `whisperx` 安装 [WhisperX](https://github.com/m-bain/whisperX) 及其 faster-whisper 依赖，使用上述 CTranslate2 模型。另需本地 NLTK punkt_tab 资源，以及 `align/zh/` 中完整的中文 Wav2Vec2 CTC 模型与处理器，验证环境使用中文。其他语言按语言代码添加 `align/<语言码>/`。可在 `diarization/config.yaml` 放置获授权的本地 pyannote 管线，依赖和权重也须离线可用。标签仅用于当前素材，不识别真实身份。

回到工作台刷新后点「验证并切换」。扩展适配器不会在识别时下载模型。缺少语言资源时请换回已有的 whisper.cpp 模型。
