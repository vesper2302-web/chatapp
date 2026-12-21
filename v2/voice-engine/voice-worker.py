#!/usr/bin/env python3
"""
Xingyu v2 Unified Voice Worker (ASR: faster-whisper, TTS: edge-tts).
Speaks newline-delimited JSON on stdin/stdout so the Whisper model stays warm
across voice messages.
"""
import asyncio
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import traceback

try:
    sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

_MODEL = None
_MODEL_NAME = None
_MODEL_DEVICE = None
_MODEL_COMPUTE = None


def _has_module(name: str) -> bool:
    try:
        __import__(name)
        return True
    except Exception:
        return False


def _ensure_wav_16k(input_path: str):
    """Convert non-WAV audio to 16kHz mono PCM WAV via ffmpeg if needed."""
    ext = os.path.splitext(input_path)[1].lower()
    if ext == ".wav":
        return input_path, None
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return input_path, None
    fd, tmp_wav = tempfile.mkstemp(prefix="xingyu-asr-", suffix=".wav")
    os.close(fd)
    proc = subprocess.run(
        [ffmpeg, "-y", "-i", input_path, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", tmp_wav],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        timeout=30,
    )
    if proc.returncode != 0:
        try:
            os.remove(tmp_wav)
        except OSError:
            pass
        return input_path, None
    return tmp_wav, tmp_wav


def _load_whisper():
    global _MODEL, _MODEL_NAME, _MODEL_DEVICE, _MODEL_COMPUTE
    if _MODEL is not None:
        return _MODEL
    from faster_whisper import WhisperModel

    model_name = os.environ.get("XINGYU_ASR_MODEL", "base").strip() or "base"
    preferred_device = os.environ.get("XINGYU_ASR_DEVICE", "cpu").strip().lower()

    candidates = []
    if preferred_device in ("cuda", "gpu"):
        candidates = [("cuda", "float16"), ("cpu", "int8")]
    elif preferred_device == "cpu":
        candidates = [("cpu", "int8")]
    else:
        # Try CUDA only if ctranslate2 actually sees CUDA devices; otherwise fast int8 CPU
        try:
            import ctranslate2
            if ctranslate2.get_cuda_device_count() > 0:
                candidates.append(("cuda", "float16"))
        except Exception:
            pass
        candidates.append(("cpu", "int8"))

    last_err = None
    for device, compute_type in candidates:
        try:
            model = WhisperModel(model_name, device=device, compute_type=compute_type)
            _MODEL = model
            _MODEL_NAME = model_name
            _MODEL_DEVICE = device
            _MODEL_COMPUTE = compute_type
            return _MODEL
        except Exception as err:
            last_err = err
    raise RuntimeError(f"Failed to load faster-whisper ({model_name}): {last_err}")


def _read_audio_float32(audio_path: str):
    """Read audio as 16kHz mono float32 numpy array (avoids PyAV version mismatches)."""
    import wave
    import numpy as np

    wav_path, cleanup_path = _ensure_wav_16k(audio_path)
    try:
        try:
            with wave.open(wav_path, "rb") as wf:
                ch = wf.getnchannels()
                sw = wf.getsampwidth()
                sr = wf.getframerate()
                raw = wf.readframes(wf.getnframes())
            if sw == 2 and sr == 16000 and ch == 1:
                return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
        except Exception:
            pass
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise RuntimeError("ffmpeg_required_for_non_16k_wav")
        fd, tmp_wav = tempfile.mkstemp(prefix="xingyu-asr16k-", suffix=".wav")
        os.close(fd)
        try:
            subprocess.run(
                [ffmpeg, "-y", "-i", wav_path, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", tmp_wav],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                check=True,
                timeout=30,
            )
            with wave.open(tmp_wav, "rb") as wf2:
                raw2 = wf2.readframes(wf2.getnframes())
            return np.frombuffer(raw2, dtype=np.int16).astype(np.float32) / 32768.0
        finally:
            try:
                os.remove(tmp_wav)
            except OSError:
                pass
    finally:
        if cleanup_path:
            try:
                os.remove(cleanup_path)
            except OSError:
                pass


def _transcribe_file(audio_path: str, language: str = "zh"):
    global _MODEL, _MODEL_DEVICE, _MODEL_COMPUTE
    t0 = time.perf_counter()
    audio_np = _read_audio_float32(audio_path)
    model = _load_whisper()
    lang_arg = language if language and language != "auto" else None
    initial_prompt = "以下是普通话简体中文对话，可能包含 GPT、Gemini、DeepSeek、DSH、Mac、Windows 等词汇。"
    try:
        segments, info = model.transcribe(
            audio_np,
            language=lang_arg,
            beam_size=3,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 350},
            initial_prompt=initial_prompt,
        )
        text = "".join(seg.text for seg in segments).strip()
    except Exception as err:
        # If CUDA runtime DLLs (e.g. cublas/cudnn) fail on first inference, fall back to CPU int8
        if _MODEL_DEVICE == "cuda":
            from faster_whisper import WhisperModel
            model_name = _MODEL_NAME or os.environ.get("XINGYU_ASR_MODEL", "base")
            _MODEL = WhisperModel(model_name, device="cpu", compute_type="int8")
            _MODEL_DEVICE = "cpu"
            _MODEL_COMPUTE = "int8"
            segments, info = _MODEL.transcribe(
                audio_np,
                language=lang_arg,
                beam_size=3,
                vad_filter=True,
                vad_parameters={"min_silence_duration_ms": 350},
                initial_prompt=initial_prompt,
            )
            text = "".join(seg.text for seg in segments).strip()
        else:
            raise err
    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    return {
        "ok": True,
        "text": text,
        "language": getattr(info, "language", language or "zh"),
        "durationMs": elapsed_ms,
        "engine": f"faster-whisper:{_MODEL_NAME}({_MODEL_DEVICE})",
    }


async def _run_edge_tts(text: str, voice: str, out_path: str, rate: str = "+0%"):
    import edge_tts
    comm = edge_tts.Communicate(text=text, voice=voice, rate=rate)
    await comm.save(out_path)


def _tts_to_file(text: str, voice: str, out_path: str, rate: str = "+0%"):
    t0 = time.perf_counter()
    asyncio.run(_run_edge_tts(text, voice, out_path, rate=rate))
    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    return {
        "ok": True,
        "path": out_path,
        "mimeType": "audio/mpeg",
        "durationMs": elapsed_ms,
        "engine": f"edge-tts:{voice}",
    }


def _handle(req: dict) -> dict:
    cmd = req.get("cmd")
    if cmd == "ping":
        return {
            "ok": True,
            "asr": _has_module("faster_whisper"),
            "tts": _has_module("edge_tts"),
            "model": _MODEL_NAME or os.environ.get("XINGYU_ASR_MODEL", "base"),
            "device": _MODEL_DEVICE or "lazy",
            "loaded": _MODEL is not None,
        }
    if cmd == "warmup":
        _load_whisper()
        return {
            "ok": True,
            "model": _MODEL_NAME,
            "device": _MODEL_DEVICE,
            "compute": _MODEL_COMPUTE,
        }
    if cmd == "transcribe":
        path = req.get("path")
        if not path or not os.path.exists(path):
            return {"ok": False, "error": "audio_file_not_found"}
        return _transcribe_file(path, language=req.get("language") or "zh")
    if cmd == "tts":
        text = (req.get("text") or "").strip()
        voice = (req.get("voice") or "zh-CN-XiaoxiaoNeural").strip()
        out_path = req.get("outPath")
        rate = (req.get("rate") or "+0%").strip()
        if not text or not out_path:
            return {"ok": False, "error": "invalid_tts_request"}
        return _tts_to_file(text, voice, out_path, rate=rate)
    return {"ok": False, "error": f"unknown_cmd:{cmd}"}


def main():
    if "--serve" in sys.argv:
        sys.stdout.write(json.dumps({
            "ready": True,
            "asr": _has_module("faster_whisper"),
            "tts": _has_module("edge_tts"),
        }, ensure_ascii=False) + "\n")
        sys.stdout.flush()
        for raw_line in sys.stdin:
            line = raw_line.strip()
            if not line:
                continue
            req_id = None
            try:
                req = json.loads(line)
                req_id = req.get("id")
                res = _handle(req)
            except Exception as err:
                res = {"ok": False, "error": str(err), "trace": traceback.format_exc(limit=3)}
            res["id"] = req_id
            sys.stdout.write(json.dumps(res, ensure_ascii=False) + "\n")
            sys.stdout.flush()
        return

    # Single-shot CLI invocation for quick tests
    if len(sys.argv) >= 2 and sys.argv[1] == "ping":
        print(json.dumps(_handle({"cmd": "ping"}), ensure_ascii=False))
        return
    print(json.dumps({"ok": False, "error": "usage: voice-worker.py --serve | ping"}))


if __name__ == "__main__":
    main()
