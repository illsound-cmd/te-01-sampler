"""
TE-01 Stem Separation Backend Server
----------------------------------
Provides a local FastAPI service for 4-stem audio separation (`drums`, `bass`,
`vocals`, `other`) with SSE progress streaming:
- Uses `demucs` (`htdemucs` v4) with local model cache at `~/.cache/te01/demucs`
  when `demucs` + `torch` are installed.
- Falls back to a pure-Python stdlib 4-stem Mid/Side + 2nd-order Butterworth
  filterbank + transient separator (`spectral-server`) when Demucs/PyTorch
  are unavailable in lightweight dev environments.
"""

from __future__ import annotations

import array
import asyncio
import json
import math
import os
import re
import shutil
import struct
import subprocess
import tempfile
import threading
import time
import uuid
import wave
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse

STEM_NAMES: Tuple[str, ...] = ("drums", "bass", "vocals", "other")
MODEL_CACHE_DIR = os.path.expanduser("~/.cache/te01/demucs")
JOB_ROOT_DIR = Path(tempfile.gettempdir()) / "te01_stems"


def detect_engine() -> str:
    """Detect dynamically whether Demucs + PyTorch are importable."""
    try:
        import demucs  # type: ignore # noqa: F401
        import torch  # type: ignore # noqa: F401

        return "htdemucs"
    except ImportError:
        return "spectral-server"


@dataclass
class SeparationJob:
    job_id: str
    work_dir: Path
    input_path: Path
    engine: str
    status: str = "pending"  # pending | running | completed | error
    progress: int = 0
    stems: List[str] = field(default_factory=lambda: list(STEM_NAMES))
    stem_paths: Dict[str, Path] = field(default_factory=dict)
    error: Optional[str] = None
    created_at: float = field(default_factory=time.time)


JOBS: Dict[str, SeparationJob] = {}
JOBS_LOCK = threading.Lock()


def _update_job(
    job_id: str,
    *,
    status: Optional[str] = None,
    progress: Optional[int] = None,
    stem_paths: Optional[Dict[str, Path]] = None,
    error: Optional[str] = None,
) -> None:
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            return
        if status is not None:
            job.status = status
        if progress is not None:
            job.progress = max(0, min(100, int(progress)))
        if stem_paths is not None:
            job.stem_paths = stem_paths
        if error is not None:
            job.error = error


def _read_wav_stereo_float(path: Path) -> Tuple[int, array.array, array.array]:
    """
    Decode PCM (8/16/24/32-bit int) or IEEE float (32-bit) WAV files into
    normalized stereo float arrays in [-1.0, 1.0]. If input is non-WAV and
    ffmpeg is installed, transcodes to 16-bit stereo WAV first.
    """
    raw = path.read_bytes()
    if len(raw) < 12 or raw[0:4] != b"RIFF" or raw[8:12] != b"WAVE":
        ffmpeg_bin = shutil.which("ffmpeg")
        if not ffmpeg_bin:
            raise ValueError(
                "Input is not a standard RIFF/WAVE file and ffmpeg is not installed."
            )
        converted = path.with_suffix(".converted.wav")
        proc = subprocess.run(
            [
                ffmpeg_bin,
                "-y",
                "-i",
                str(path),
                "-ac",
                "2",
                "-ar",
                "44100",
                "-sample_fmt",
                "s16",
                str(converted),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0 or not converted.exists():
            raise ValueError(f"ffmpeg decode failed: {proc.stderr.strip()}")
        raw = converted.read_bytes()

    offset = 12
    audio_format = 1
    num_channels = 2
    sample_rate = 44100
    bits_per_sample = 16
    data_bytes = b""

    total_len = len(raw)
    while offset + 8 <= total_len:
        chunk_id = raw[offset : offset + 4]
        chunk_size = struct.unpack_from("<I", raw, offset + 4)[0]
        chunk_start = offset + 8
        chunk_end = min(total_len, chunk_start + chunk_size)

        if chunk_id == b"fmt " and chunk_size >= 16:
            audio_format, num_channels, sample_rate, _, _, bits_per_sample = (
                struct.unpack_from("<HHIIHH", raw, chunk_start)
            )
            if audio_format == 0xFFFE and chunk_size >= 40:
                # WAVE_FORMAT_EXTENSIBLE: subformat GUID first 2 bytes
                audio_format = struct.unpack_from("<H", raw, chunk_start + 24)[0]
        elif chunk_id == b"data":
            data_bytes = raw[chunk_start:chunk_end]
            break

        offset = chunk_start + chunk_size + (chunk_size & 1)

    if not data_bytes:
        raise ValueError("WAV file contains no audio data chunk.")
    if num_channels < 1:
        raise ValueError("Invalid channel count in WAV header.")

    bytes_per_sample = bits_per_sample // 8
    frame_stride = bytes_per_sample * num_channels
    if frame_stride <= 0:
        raise ValueError("Unsupported WAV sample width.")

    num_frames = len(data_bytes) // frame_stride
    left = array.array("d", [0.0]) * num_frames
    right = array.array("d", [0.0]) * num_frames

    if audio_format == 1 and bits_per_sample == 16:
        samples = array.array("h")
        samples.frombytes(data_bytes[: num_frames * frame_stride])
        if os.sys.byteorder != "little":  # pragma: no cover
            samples.byteswap()
        inv = 1.0 / 32768.0
        if num_channels == 1:
            for i in range(num_frames):
                v = samples[i] * inv
                left[i] = v
                right[i] = v
        else:
            step = num_channels
            for i in range(num_frames):
                base = i * step
                left[i] = samples[base] * inv
                right[i] = samples[base + 1] * inv
    elif audio_format == 1 and bits_per_sample == 24:
        inv = 1.0 / 8388608.0
        mv = memoryview(data_bytes)
        for i in range(num_frames):
            base = i * frame_stride
            b0, b1, b2 = mv[base], mv[base + 1], mv[base + 2]
            val = b0 | (b1 << 8) | (b2 << 16)
            if val & 0x800000:
                val -= 0x1000000
            l_val = val * inv
            if num_channels == 1:
                r_val = l_val
            else:
                rb0, rb1, rb2 = mv[base + 3], mv[base + 4], mv[base + 5]
                r_int = rb0 | (rb1 << 8) | (rb2 << 16)
                if r_int & 0x800000:
                    r_int -= 0x1000000
                r_val = r_int * inv
            left[i] = l_val
            right[i] = r_val
    elif audio_format == 1 and bits_per_sample == 8:
        mv = memoryview(data_bytes)
        inv = 1.0 / 128.0
        for i in range(num_frames):
            base = i * frame_stride
            l_val = (mv[base] - 128) * inv
            r_val = l_val if num_channels == 1 else (mv[base + 1] - 128) * inv
            left[i] = l_val
            right[i] = r_val
    elif audio_format == 1 and bits_per_sample == 32:
        samples = array.array("i")
        samples.frombytes(data_bytes[: num_frames * frame_stride])
        inv = 1.0 / 2147483648.0
        if num_channels == 1:
            for i in range(num_frames):
                v = samples[i] * inv
                left[i] = v
                right[i] = v
        else:
            step = num_channels
            for i in range(num_frames):
                base = i * step
                left[i] = samples[base] * inv
                right[i] = samples[base + 1] * inv
    elif audio_format == 3 and bits_per_sample == 32:
        samples = array.array("f")
        samples.frombytes(data_bytes[: num_frames * frame_stride])
        if num_channels == 1:
            for i in range(num_frames):
                v = float(samples[i])
                left[i] = v
                right[i] = v
        else:
            step = num_channels
            for i in range(num_frames):
                base = i * step
                left[i] = float(samples[base])
                right[i] = float(samples[base + 1])
    else:
        raise ValueError(
            f"Unsupported WAV format={audio_format}, bits={bits_per_sample}"
        )

    return sample_rate, left, right


def _write_wav_stereo_pcm16(
    path: Path, sample_rate: int, left: array.array, right: array.array
) -> None:
    """Write normalized stereo float arrays as a 16-bit PCM RIFF/WAVE file."""
    n = min(len(left), len(right))
    interleaved = array.array("h", [0]) * (n * 2)
    for i in range(n):
        l_val = left[i]
        if l_val > 1.0:
            l_val = 1.0
        elif l_val < -1.0:
            l_val = -1.0
        r_val = right[i]
        if r_val > 1.0:
            r_val = 1.0
        elif r_val < -1.0:
            r_val = -1.0
        interleaved[2 * i] = int(round(l_val * 32767.0))
        interleaved[2 * i + 1] = int(round(r_val * 32767.0))

    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(interleaved.tobytes())


def _butterworth_biquad(
    kind: str, cutoff_hz: float, sample_rate: int
) -> Tuple[float, float, float, float, float]:
    """Compute 2nd-order Butterworth LP or HP biquad coefficients (Q = 1/sqrt(2))."""
    nyquist_safe = max(20.0, min(cutoff_hz, sample_rate * 0.45))
    w0 = 2.0 * math.pi * nyquist_safe / float(sample_rate)
    cos_w0 = math.cos(w0)
    sin_w0 = math.sin(w0)
    alpha = sin_w0 / math.sqrt(2.0)  # 2 * Q = 2 * (1 / sqrt(2)) = sqrt(2)
    a0 = 1.0 + alpha
    if kind == "lp":
        b0 = ((1.0 - cos_w0) * 0.5) / a0
        b1 = (1.0 - cos_w0) / a0
        b2 = b0
    else:
        b0 = ((1.0 + cos_w0) * 0.5) / a0
        b1 = (-(1.0 + cos_w0)) / a0
        b2 = b0
    a1 = (-2.0 * cos_w0) / a0
    a2 = (1.0 - alpha) / a0
    return b0, b1, b2, a1, a2


def _run_spectral_server_separation(job: SeparationJob) -> Dict[str, Path]:
    """
    Pure-Python stdlib 4-stem Mid/Side + 2nd-order Butterworth filterbank +
    transient separator. Produces 4 distinct stereo WAV files:
      - drums.wav: transient-gated mid-band + high percussion (>4.2 kHz) + kick transients
      - bass.wav: low-passed < 220 Hz mono-centered sub/bass
      - vocals.wav: center-channel M=(L+R)/2 band-passed 260 Hz - 4.2 kHz (de-transiented + center-masked)
      - other.wav: stereo side S=(L-R)/2 + harmonic mid residual
    """
    _update_job(job.job_id, status="running", progress=6)
    sample_rate, left, right = _read_wav_stereo_float(job.input_path)
    n = len(left)
    if n == 0:
        raise ValueError("Input audio contains 0 frames.")

    _update_job(job.job_id, progress=14)

    # Precompute 2nd-order Butterworth filter coefficients
    lp220_b0, lp220_b1, lp220_b2, lp220_a1, lp220_a2 = _butterworth_biquad("lp", 220.0, sample_rate)
    hp220_b0, hp220_b1, hp220_b2, hp220_a1, hp220_a2 = _butterworth_biquad("hp", 220.0, sample_rate)
    hp260_b0, hp260_b1, hp260_b2, hp260_a1, hp260_a2 = _butterworth_biquad("hp", 260.0, sample_rate)
    lp4200_b0, lp4200_b1, lp4200_b2, lp4200_a1, lp4200_a2 = _butterworth_biquad("lp", 4200.0, sample_rate)
    hp4200_b0, hp4200_b1, hp4200_b2, hp4200_a1, hp4200_a2 = _butterworth_biquad("hp", 4200.0, sample_rate)
    hp160_b0, hp160_b1, hp160_b2, hp160_a1, hp160_a2 = _butterworth_biquad("hp", 160.0, sample_rate)
    lp3500_b0, lp3500_b1, lp3500_b2, lp3500_a1, lp3500_a2 = _butterworth_biquad("lp", 3500.0, sample_rate)
    hp140_b0, hp140_b1, hp140_b2, hp140_a1, hp140_a2 = _butterworth_biquad("hp", 140.0, sample_rate)

    # Filter state variables (Direct Form II Transposed)
    z1_ml, z2_ml = 0.0, 0.0
    z1_mh, z2_mh = 0.0, 0.0
    z1_vhp, z2_vhp = 0.0, 0.0
    z1_vlp, z2_vlp = 0.0, 0.0
    z1_svhp, z2_svhp = 0.0, 0.0
    z1_svlp, z2_svlp = 0.0, 0.0
    z1_lhi, z2_lhi = 0.0, 0.0
    z1_rhi, z2_rhi = 0.0, 0.0
    z1_php, z2_php = 0.0, 0.0
    z1_plp, z2_plp = 0.0, 0.0
    z1_shi, z2_shi = 0.0, 0.0

    # Envelope detector coefficients
    dt = 1.0 / float(sample_rate)
    att_low_f = 1.0 - math.exp(-dt / 0.0020)
    rel_low_f = 1.0 - math.exp(-dt / 0.0280)
    att_low_s = 1.0 - math.exp(-dt / 0.0450)
    rel_low_s = 1.0 - math.exp(-dt / 0.1800)

    att_mid_f = 1.0 - math.exp(-dt / 0.0010)
    rel_mid_f = 1.0 - math.exp(-dt / 0.0200)
    att_mid_s = 1.0 - math.exp(-dt / 0.0320)
    rel_mid_s = 1.0 - math.exp(-dt / 0.1500)

    att_hi_f = 1.0 - math.exp(-dt / 0.0005)
    rel_hi_f = 1.0 - math.exp(-dt / 0.0160)
    att_hi_s = 1.0 - math.exp(-dt / 0.0280)
    rel_hi_s = 1.0 - math.exp(-dt / 0.1300)

    cs_coeff = 1.0 - math.exp(-dt / 0.0150)

    low_f = 0.0
    low_s = 0.0
    mid_f = 0.0
    mid_s = 0.0
    hi_f = 0.0
    hi_s = 0.0
    m_vox_env = 0.0
    s_vox_env = 0.0

    drums_l = array.array("d", [0.0]) * n
    drums_r = array.array("d", [0.0]) * n
    bass_l = array.array("d", [0.0]) * n
    bass_r = array.array("d", [0.0]) * n
    vocals_l = array.array("d", [0.0]) * n
    vocals_r = array.array("d", [0.0]) * n
    other_l = array.array("d", [0.0]) * n
    other_r = array.array("d", [0.0]) * n

    chunk_size = 16384
    for start in range(0, n, chunk_size):
        end = min(n, start + chunk_size)
        for i in range(start, end):
            l_in = left[i]
            r_in = right[i]
            m = 0.5 * (l_in + r_in)
            s = 0.5 * (l_in - r_in)

            # 1. Low-pass <220 Hz on M -> sub/bass + kick fundamental
            m_low = lp220_b0 * m + z1_ml
            z1_ml = lp220_b1 * m - lp220_a1 * m_low + z2_ml
            z2_ml = lp220_b2 * m - lp220_a2 * m_low

            # 2. High-pass >220 Hz on M
            m_above220 = hp220_b0 * m + z1_mh
            z1_mh = hp220_b1 * m - hp220_a1 * m_above220 + z2_mh
            z2_mh = hp220_b2 * m - hp220_a2 * m_above220

            # 3. Vocal center band-pass 260 Hz - 4.2 kHz on M
            m_hp260 = hp260_b0 * m + z1_vhp
            z1_vhp = hp260_b1 * m - hp260_a1 * m_hp260 + z2_vhp
            z2_vhp = hp260_b2 * m - hp260_a2 * m_hp260

            m_vox_band = lp4200_b0 * m_hp260 + z1_vlp
            z1_vlp = lp4200_b1 * m_hp260 - lp4200_a1 * m_vox_band + z2_vlp
            z2_vlp = lp4200_b2 * m_hp260 - lp4200_a2 * m_vox_band

            # 4. Side vocal-band 260 Hz - 4.2 kHz for center-focus ratio
            s_hp260 = hp260_b0 * s + z1_svhp
            z1_svhp = hp260_b1 * s - hp260_a1 * s_hp260 + z2_svhp
            z2_svhp = hp260_b2 * s - hp260_a2 * s_hp260

            s_vox_band = lp4200_b0 * s_hp260 + z1_svlp
            z1_svlp = lp4200_b1 * s_hp260 - lp4200_a1 * s_vox_band + z2_svlp
            z2_svlp = lp4200_b2 * s_hp260 - lp4200_a2 * s_vox_band

            # 5. High percussion >4.2 kHz on L and R
            l_hi = hp4200_b0 * l_in + z1_lhi
            z1_lhi = hp4200_b1 * l_in - hp4200_a1 * l_hi + z2_lhi
            z2_lhi = hp4200_b2 * l_in - hp4200_a2 * l_hi

            r_hi = hp4200_b0 * r_in + z1_rhi
            z1_rhi = hp4200_b1 * r_in - hp4200_a1 * r_hi + z2_rhi
            z2_rhi = hp4200_b2 * r_in - hp4200_a2 * r_hi

            # 6. Mid-percussion 160 Hz - 3.5 kHz on M
            m_php = hp160_b0 * m + z1_php
            z1_php = hp160_b1 * m - hp160_a1 * m_php + z2_php
            z2_php = hp160_b2 * m - hp160_a2 * m_php

            m_perc_band = lp3500_b0 * m_php + z1_plp
            z1_plp = lp3500_b1 * m_php - lp3500_a1 * m_perc_band + z2_plp
            z2_plp = lp3500_b2 * m_php - lp3500_a2 * m_perc_band

            # 7. Side harmonic >140 Hz
            s_hi = hp140_b0 * s + z1_shi
            z1_shi = hp140_b1 * s - hp140_a1 * s_hi + z2_shi
            z2_shi = hp140_b2 * s - hp140_a2 * s_hi

            # Envelope followers for transient detection
            a_low = abs(m_low)
            low_f += (att_low_f if a_low > low_f else rel_low_f) * (a_low - low_f)
            low_s += (att_low_s if a_low > low_s else rel_low_s) * (a_low - low_s)
            kick_diff = low_f - 1.16 * low_s
            kick_gate = (kick_diff / (low_f + 1e-6)) * 2.6 if kick_diff > 0.0 else 0.0
            if kick_gate > 1.0:
                kick_gate = 1.0

            a_mid = abs(m_perc_band)
            mid_f += (att_mid_f if a_mid > mid_f else rel_mid_f) * (a_mid - mid_f)
            mid_s += (att_mid_s if a_mid > mid_s else rel_mid_s) * (a_mid - mid_s)
            snare_diff = mid_f - 1.15 * mid_s
            snare_gate = (snare_diff / (mid_f + 1e-6)) * 2.8 if snare_diff > 0.0 else 0.0
            if snare_gate > 1.0:
                snare_gate = 1.0

            a_hi = 0.5 * (abs(l_hi) + abs(r_hi))
            hi_f += (att_hi_f if a_hi > hi_f else rel_hi_f) * (a_hi - hi_f)
            hi_s += (att_hi_s if a_hi > hi_s else rel_hi_s) * (a_hi - hi_s)
            hat_diff = hi_f - 1.10 * hi_s
            hat_gate = (hat_diff / (hi_f + 1e-6)) * 2.4 if hat_diff > 0.0 else 0.0
            if hat_gate > 1.0:
                hat_gate = 1.0
            hi_weight = 0.35 + 0.65 * hat_gate

            m_vox_env += cs_coeff * (abs(m_vox_band) - m_vox_env)
            s_vox_env += cs_coeff * (abs(s_vox_band) - s_vox_env)
            center_mask = m_vox_env / (m_vox_env + 1.25 * s_vox_env + 1e-6)

            # Synthesize 4 distinct stems
            drum_mono = m_low * (0.14 + 0.86 * kick_gate) + m_perc_band * snare_gate * 0.95
            drums_l[i] = drum_mono + l_hi * hi_weight
            drums_r[i] = drum_mono + r_hi * hi_weight

            bass_mono = m_low * (1.0 - 0.68 * kick_gate)
            bass_l[i] = bass_mono
            bass_r[i] = bass_mono

            vox_mono = m_vox_band * center_mask * (1.0 - 0.62 * snare_gate)
            vocals_l[i] = vox_mono
            vocals_r[i] = vox_mono

            other_mid_res = (
                m_vox_band * (1.0 - center_mask) * (1.0 - 0.45 * snare_gate)
                + (m_above220 - m_hp260) * 0.65
                + m_perc_band * (1.0 - snare_gate) * (1.0 - center_mask) * 0.28
            )
            other_l[i] = other_mid_res + s_hi + l_hi * (1.0 - hi_weight) * 0.45
            other_r[i] = other_mid_res - s_hi + r_hi * (1.0 - hi_weight) * 0.45

        pct = 15 + int(70 * (end / float(n)))
        _update_job(job.job_id, progress=pct)

    stem_arrays = {
        "drums": (drums_l, drums_r),
        "bass": (bass_l, bass_r),
        "vocals": (vocals_l, vocals_r),
        "other": (other_l, other_r),
    }

    stem_paths: Dict[str, Path] = {}
    stems_dir = job.work_dir / "stems"
    stems_dir.mkdir(parents=True, exist_ok=True)
    for idx, stem_name in enumerate(STEM_NAMES):
        sl, sr = stem_arrays[stem_name]
        out_path = stems_dir / f"{stem_name}.wav"
        _write_wav_stereo_pcm16(out_path, sample_rate, sl, sr)
        stem_paths[stem_name] = out_path
        _update_job(job.job_id, progress=88 + idx * 3)

    return stem_paths


def _run_demucs_separation(job: SeparationJob) -> Dict[str, Path]:
    """Run Demucs v4 (`htdemucs`) CLI with local cache under ~/.cache/te01/demucs."""
    os.makedirs(MODEL_CACHE_DIR, exist_ok=True)
    _update_job(job.job_id, status="running", progress=5)

    out_root = job.work_dir / "demucs_out"
    out_root.mkdir(parents=True, exist_ok=True)

    env = os.environ.copy()
    env["TORCH_HOME"] = MODEL_CACHE_DIR
    env["XDG_CACHE_HOME"] = os.path.expanduser("~/.cache/te01")

    cmd = [
        os.sys.executable,
        "-m",
        "demucs.separate",
        "-n",
        "htdemucs",
        "-o",
        str(out_root),
        str(job.input_path),
    ]

    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        env=env,
        text=True,
        bufsize=1,
    )

    pct_re = re.compile(r"(\d{1,3})%\|")
    last_lines: List[str] = []
    if proc.stdout is not None:
        for line in proc.stdout:
            last_lines.append(line.strip())
            if len(last_lines) > 20:
                last_lines.pop(0)
            match = pct_re.search(line)
            if match:
                pct_val = int(match.group(1))
                mapped = 8 + int(pct_val * 0.87)
                _update_job(job.job_id, progress=mapped)

    ret = proc.wait()
    if ret != 0:
        raise RuntimeError(
            f"Demucs exited with code {ret}: {' | '.join(last_lines[-5:])}"
        )

    track_stem = job.input_path.stem
    candidate_dir = out_root / "htdemucs" / track_stem
    if not candidate_dir.exists():
        # Locate first subdirectory under out_root/htdemucs
        ht_dir = out_root / "htdemucs"
        subdirs = [d for d in ht_dir.iterdir() if d.is_dir()] if ht_dir.exists() else []
        if not subdirs:
            raise RuntimeError("Demucs completed without producing stem directory.")
        candidate_dir = subdirs[0]

    stems_dir = job.work_dir / "stems"
    stems_dir.mkdir(parents=True, exist_ok=True)
    stem_paths: Dict[str, Path] = {}
    for stem_name in STEM_NAMES:
        src = candidate_dir / f"{stem_name}.wav"
        if not src.exists():
            raise RuntimeError(f"Expected Demucs stem file missing: {src}")
        dst = stems_dir / f"{stem_name}.wav"
        shutil.copy2(src, dst)
        stem_paths[stem_name] = dst

    return stem_paths


def _worker_thread(job_id: str) -> None:
    with JOBS_LOCK:
        job = JOBS.get(job_id)
    if not job:
        return

    try:
        if job.engine == "htdemucs":
            stem_paths = _run_demucs_separation(job)
        else:
            stem_paths = _run_spectral_server_separation(job)
        _update_job(
            job_id,
            status="completed",
            progress=100,
            stem_paths=stem_paths,
            error=None,
        )
    except Exception as exc:  # noqa: BLE001
        _update_job(
            job_id,
            status="error",
            error=str(exc),
        )


app = FastAPI(title="TE-01 Stem Separation Server", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health() -> Dict[str, str]:
    try:
        os.makedirs(MODEL_CACHE_DIR, exist_ok=True)
    except OSError:
        pass
    return {
        "status": "ok",
        "engine": detect_engine(),
        "model_cache": MODEL_CACHE_DIR,
    }


@app.post("/api/separate")
async def separate_audio(file: UploadFile = File(...)) -> Dict[str, object]:
    job_id = uuid.uuid4().hex[:12]
    JOB_ROOT_DIR.mkdir(parents=True, exist_ok=True)
    work_dir = JOB_ROOT_DIR / job_id
    work_dir.mkdir(parents=True, exist_ok=True)

    raw_name = Path(file.filename or "input.wav").name
    safe_name = re.sub(r"[^A-Za-z0-9._-]", "_", raw_name) or "input.wav"
    input_path = work_dir / safe_name

    payload = await file.read()
    if not payload:
        raise HTTPException(status_code=400, detail="Uploaded audio file is empty.")
    input_path.write_bytes(payload)

    engine = detect_engine()
    job = SeparationJob(
        job_id=job_id,
        work_dir=work_dir,
        input_path=input_path,
        engine=engine,
        status="pending",
        progress=0,
    )
    with JOBS_LOCK:
        JOBS[job_id] = job

    thread = threading.Thread(target=_worker_thread, args=(job_id,), daemon=True)
    thread.start()

    return {
        "job_id": job_id,
        "status": job.status,
        "progress": job.progress,
        "engine": job.engine,
        "stems": job.stems,
    }


@app.get("/api/jobs/{job_id}")
def get_job_status(job_id: str) -> Dict[str, object]:
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")
        return {
            "job_id": job.job_id,
            "status": job.status,
            "progress": job.progress,
            "engine": job.engine,
            "stems": job.stems,
            "error": job.error,
        }


@app.get("/api/jobs/{job_id}/events")
async def stream_job_events(job_id: str) -> StreamingResponse:
    with JOBS_LOCK:
        if job_id not in JOBS:
            raise HTTPException(status_code=404, detail="Job not found")

    async def event_generator():
        last_sent: Optional[Tuple[str, int, Optional[str]]] = None
        while True:
            with JOBS_LOCK:
                job = JOBS.get(job_id)
                if not job:
                    payload = json.dumps(
                        {"status": "error", "progress": 0, "error": "Job removed"}
                    )
                    yield f"data: {payload}\n\n"
                    return
                snapshot = (job.status, job.progress, job.error)
                engine = job.engine

            if snapshot != last_sent:
                last_sent = snapshot
                payload = json.dumps(
                    {
                        "job_id": job_id,
                        "status": snapshot[0],
                        "progress": snapshot[1],
                        "engine": engine,
                        "error": snapshot[2],
                    }
                )
                yield f"data: {payload}\n\n"

            if snapshot[0] in ("completed", "error"):
                return

            await asyncio.sleep(0.08)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/api/jobs/{job_id}/stems/{stem_name}")
def download_stem(job_id: str, stem_name: str) -> FileResponse:
    normalized = stem_name.lower()
    if normalized.endswith(".wav"):
        normalized = normalized[:-4]
    if normalized not in STEM_NAMES:
        raise HTTPException(status_code=404, detail="Invalid stem name")

    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")
        if job.status == "error":
            raise HTTPException(status_code=500, detail=job.error or "Separation error")
        if job.status != "completed":
            raise HTTPException(status_code=409, detail="Job not yet completed")
        stem_path = job.stem_paths.get(normalized)

    if not stem_path or not stem_path.exists():
        raise HTTPException(status_code=404, detail="Stem file missing")

    return FileResponse(
        path=str(stem_path),
        media_type="audio/wav",
        filename=f"{normalized}.wav",
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8000)
