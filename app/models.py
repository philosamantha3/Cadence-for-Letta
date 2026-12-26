"""Setup fetches only these revisions. Speech workers always use the local cache."""

from pathlib import Path
from huggingface_hub import snapshot_download

SPEECH = ("mlx-community/Qwen3-ASR-1.7B-8bit", "a8379a2e2f9e313c9292cdf1af4055ab56d50d55")
TURBO = ("mlx-community/whisper-large-v3-turbo-asr-fp16", "624c19c9af5603fa73b83bce14d4aeea96156d18")
FALLBACK = ("Systran/faster-whisper-base.en", "3d3d5dee26484f91867d81cb899cfcf72b96be6c")
VOICE = ("mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-4bit", "08c72cad5e2fd0f41730c8bd1f28149585e46361")


def model_path(model, install=False):
    repo, revision = model
    patterns = ["*.safetensors", "*.json", "*.txt"]
    if model == VOICE:
        patterns.extend(["*.model", "*.tiktoken"])
    if model == FALLBACK:
        patterns = ["config.json", "vocabulary.txt", "tokenizer.json", "model.bin"]
    path = snapshot_download(repo, revision=revision, local_files_only=not install, allow_patterns=patterns)
    if install:
        required = patterns if model == FALLBACK else ["config.json", "*.safetensors"]
        for pattern in required:
            if not any(p.is_file() and p.stat().st_size for p in Path(path).glob(pattern)):
                raise RuntimeError(f"Incomplete download of {repo}. Please retry setup.")
    return path


if __name__ == "__main__":
    for name, model in [("Qwen speech recognition", SPEECH), ("Whisper Turbo", TURBO),
                        ("Whisper base English", FALLBACK), ("Qwen voices", VOICE)]:
        print("STEP Downloading " + name, flush=True)
        model_path(model, install=True)
