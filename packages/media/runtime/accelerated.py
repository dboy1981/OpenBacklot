"""Optional, isolated Python environments. No model names or remote repositories."""
import json
import os
import math
import sys

engine, model, wav, lang, output = sys.argv[1:]
os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", PYANNOTE_METRICS_ENABLED="0",
                  HF_HUB_DISABLE_TELEMETRY="1")

# Third-party tools (including sentence tokenizers) may try to download missing data.
def offline(event, args):
    if event in ("socket.connect", "socket.getaddrinfo"):
        raise OSError("Offline recognition requires local files")

sys.addaudithook(offline)
if not os.path.isdir(model):
    raise FileNotFoundError("Local model missing")
language = None if lang == "auto" else lang

if engine == "mlx_whisper":
    import mlx_whisper
    result = mlx_whisper.transcribe(wav, path_or_hf_repo=model, language=language,
                                    word_timestamps=True, verbose=None)
    segments = result["segments"]
    device = "MLX"
elif engine in ("faster-whisper", "whisperx"):
    import ctranslate2
    from faster_whisper import WhisperModel

    def recognize(device):
        runner = WhisperModel(model, device=device, compute_type="auto" if device == "cuda" else "int8",
                              local_files_only=True)
        lines, info = runner.transcribe(wav, language=language, word_timestamps=True)
        return [dict(start=s.start, end=s.end, text=s.text,
                     words=[dict(start=w.start, end=w.end, word=w.word) for w in s.words or []])
                for s in lines], info.language

    device = "cpu"
    try:
        if ctranslate2.get_cuda_device_count() > 0:
            device = "cuda"
    except (RuntimeError, OSError):
        pass
    try:
        segments, detected = recognize(device)
    except (RuntimeError, OSError, ValueError):
        if device == "cpu":
            raise
        device = "cpu"
        segments, detected = recognize(device)
    if engine == "whisperx":
        import whisperx
        import nltk
        # Never download missing punkt tables during a job.
        nltk.download = lambda *args, **kwargs: False
        root = os.path.dirname(os.path.dirname(model))
        language = language or detected
        align_dir = os.path.join(root, "align", language)
        if not os.path.isfile(os.path.join(align_dir, "config.json")):
            raise FileNotFoundError("Missing local alignment model")
        aligner, metadata = whisperx.load_align_model(language_code=language, device=device,
                                                      model_name=align_dir, model_cache_only=True)
        # Run setup on silence too, so a missing tokenizer is caught before switching.
        aligned = whisperx.align(segments, aligner, metadata, wav, device, interpolate_method="ignore")
        diarization = os.path.join(root, "diarization", "config.yaml")
        if os.path.isfile(diarization):
            from whisperx.diarize import DiarizationPipeline
            pipeline = DiarizationPipeline(model_name=diarization, device=device)
            if aligned["segments"]:
                aligned = whisperx.assign_word_speakers(pipeline(wav), aligned)
        segments = aligned["segments"]
        # Unaligned punctuation must not become non-finite JSON timestamps.
        for segment in segments:
            for word in segment.get("words", []):
                for name in ("start", "end", "score"):
                    if name in word and (word[name] is None or not math.isfinite(word[name])):
                        word.pop(name)
else:
    raise ValueError("Invalid engine")
with open(output, "w", encoding="utf-8") as stream:
    json.dump(dict(segments=segments, device=device), stream, default=float, allow_nan=False)
