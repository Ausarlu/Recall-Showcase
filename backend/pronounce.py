"""Local US English pronunciation service (dictionary word audio + offline Kokoro-82M sentences).

Stores all models, isolated TTS packages, and audio cache under the local macOS
Application Support directory. Never touches learning.sqlite3 or Google Drive sync.
"""
from __future__ import annotations

import hashlib
import io
import os
import re
import sys
import threading
import urllib.parse
import wave
from pathlib import Path
from typing import Tuple

import httpx

APP_SUPPORT = Path(
    os.environ.get(
        'VOCAB_AUDIO_SUPPORT_DIR',
        str(Path.home() / '.cache' / 'recall-showcase'),
    )
)
TTS_PY_DIR = APP_SUPPORT / 'tts-py'
TTS_MODELS_DIR = APP_SUPPORT / 'tts-models'
CACHE_DIR = APP_SUPPORT / 'audio-cache'

MODEL_FILE = TTS_MODELS_DIR / 'kokoro-v1.0.onnx'
VOICES_FILE = TTS_MODELS_DIR / 'voices-v1.0.bin'
DEFAULT_VOICE = os.environ.get('VOCAB_TTS_VOICE', 'af_heart')
VOICE_LANGS = {
    'af_heart': 'en-us',
    'am_michael': 'en-us',
    'bf_emma': 'en-gb',
    'bm_george': 'en-gb',
}

_SPACE_RE = re.compile(r'\s+')
_kokoro_lock = threading.Lock()
_kokoro_instance = None
_kokoro_error: str | None = None


def normalize_text(text: str, kind: str) -> str:
    cleaned = _SPACE_RE.sub(' ', (text or '').strip())
    if not cleaned:
        raise ValueError('缺少要朗读的英文内容')
    limit = 120 if kind == 'word' else 500
    if len(cleaned) > limit:
        cleaned = cleaned[:limit].rstrip()
    return cleaned


def _cache_key(text: str, kind: str, voice: str = DEFAULT_VOICE, speed: float | None = None) -> str:
    norm = text.casefold() if kind == 'word' else text
    # Keep exact legacy key format for default voice + default speed so existing 10k+ cache stays 100% hit.
    if voice == DEFAULT_VOICE and speed is None:
        raw = f'{kind}:{DEFAULT_VOICE}:{norm}'
    else:
        sp = f'{speed:.2f}' if speed is not None else 'def'
        raw = f'{kind}:{voice}:{sp}:{norm}'
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()[:32]


def _is_valid_mp3(data: bytes) -> bool:
    if len(data) < 1000:
        return False
    return data[:3] == b'ID3' or data[:2] in {b'\xff\xfb', b'\xff\xf3', b'\xff\xf2', b'\xff\xfa'}


def _write_atomic(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f'.{os.getpid()}.{threading.get_ident()}.tmp')
    try:
        tmp.write_bytes(data)
        tmp.replace(path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def _fetch_youdao_us(word: str) -> bytes | None:
    if os.environ.get('VOCAB_DISABLE_ONLINE_AUDIO') == '1':
        return None
    url = 'https://dict.youdao.com/dictvoice?audio=' + urllib.parse.quote(word) + '&type=2'
    try:
        with httpx.Client(timeout=3.5, follow_redirects=True) as client:
            resp = client.get(url, headers={'User-Agent': 'Mozilla/5.0'})
        if resp.status_code == 200 and _is_valid_mp3(resp.content):
            return resp.content
    except Exception:
        return None
    return None


def _get_kokoro():
    global _kokoro_instance, _kokoro_error
    if _kokoro_instance is not None:
        return _kokoro_instance
    with _kokoro_lock:
        if _kokoro_instance is not None:
            return _kokoro_instance
        if not (MODEL_FILE.is_file() and VOICES_FILE.is_file()):
            _kokoro_error = '本地离线语音模型尚未安装'
            return None
        tts_py = str(TTS_PY_DIR)
        if TTS_PY_DIR.is_dir() and tts_py not in sys.path:
            sys.path.insert(0, tts_py)
        try:
            from kokoro_onnx import Kokoro
            _kokoro_instance = Kokoro(str(MODEL_FILE), str(VOICES_FILE))
            _kokoro_error = None
            return _kokoro_instance
        except Exception as exc:
            _kokoro_error = f'离线语音初始化失败：{exc}'
            return None


def _synthesize_kokoro_wav(text: str, voice: str = DEFAULT_VOICE, speed: float = 1.0) -> bytes | None:
    kokoro = _get_kokoro()
    if kokoro is None:
        return None
    lang = VOICE_LANGS.get(voice, 'en-us')
    with _kokoro_lock:
        samples, sample_rate = kokoro.create(text, voice=voice, speed=speed, lang=lang)
    import numpy as np
    clipped = np.clip(samples, -1.0, 1.0)
    pcm16 = (clipped * 32767.0).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(int(sample_rate))
        wf.writeframes(pcm16.tobytes())
    return buf.getvalue()


def pronounce(text: str, kind: str = 'word', voice: str = '', speed: float | None = None) -> Tuple[bytes, str, str]:
    """Return (audio_bytes, media_type, source_label)."""
    if kind not in {'word', 'sentence'}:
        raise ValueError('不支持的朗读类型')
    use_voice = (voice or DEFAULT_VOICE).strip()
    if use_voice not in VOICE_LANGS:
        raise ValueError('不支持的语音音色')
    norm_speed: float | None = None
    if speed is not None:
        if not (0.7 <= float(speed) <= 1.4):
            raise ValueError('语速范围须在 0.7 至 1.4 之间')
        rounded = round(float(speed), 2)
        if abs(rounded - 1.0) >= 0.01:
            norm_speed = rounded

    cleaned = normalize_text(text, kind)
    key = _cache_key(cleaned, kind, use_voice, norm_speed)
    bucket = CACHE_DIR / ('words' if kind == 'word' else 'sentences')

    mp3_path = bucket / f'{key}.mp3'
    if mp3_path.is_file():
        return mp3_path.read_bytes(), 'audio/mpeg', 'cache-mp3'
    wav_path = bucket / f'{key}.wav'
    if wav_path.is_file():
        return wav_path.read_bytes(), 'audio/wav', 'cache-wav'

    if kind == 'word' and use_voice == DEFAULT_VOICE and norm_speed is None:
        mp3 = _fetch_youdao_us(cleaned)
        if mp3:
            _write_atomic(mp3_path, mp3)
            return mp3, 'audio/mpeg', 'youdao-us'

    actual_speed = norm_speed if norm_speed is not None else (0.96 if kind == 'word' else 1.0)
    wav = _synthesize_kokoro_wav(cleaned, voice=use_voice, speed=actual_speed)
    if wav:
        _write_atomic(wav_path, wav)
        return wav, 'audio/wav', f'kokoro-{use_voice}'

    raise RuntimeError(_kokoro_error or '本机语音引擎暂不可用')


def status() -> dict:
    return {
        'offline_model_ready': MODEL_FILE.is_file() and VOICES_FILE.is_file(),
        'voice': DEFAULT_VOICE,
        'cache_dir': str(CACHE_DIR),
    }
