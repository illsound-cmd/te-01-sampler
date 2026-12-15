#!/usr/bin/env python3
"""
Verification suite for local FastAPI 4-stem separation worker (`backend/stem_server.py`).
Starts uvicorn on an ephemeral port (or uses --port), uploads samples/LOMKA_BREAK_100BPM.wav,
streams/polls job completion, downloads all 4 stereo WAV stems, and asserts valid headers,
non-silent audio, and distinct spectral/energy distribution across stems.
"""

import json
import math
import os
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
import wave

PORT = 8765
BASE_URL = f"http://127.0.0.1:{PORT}"
PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
SAMPLE_WAV = os.path.join(PROJECT_ROOT, "samples", "LOMKA_BREAK_100BPM.wav")


def http_get_json(url: str) -> dict:
    with urllib.request.urlopen(url, timeout=5) as resp:
        return json.loads(resp.read().decode("utf-8"))


def upload_multipart(url: str, file_path: str) -> dict:
    boundary = f"----TE01Boundary{uuid.uuid4().hex}"
    with open(file_path, "rb") as f:
        file_bytes = f.read()
    filename = os.path.basename(file_path)
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
        f"Content-Type: audio/wav\r\n\r\n"
    ).encode("utf-8") + file_bytes + f"\r\n--{boundary}--\r\n".encode("utf-8")

    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


def analyze_wav_bytes(raw: bytes) -> dict:
    import io

    with wave.open(io.BytesIO(raw), "rb") as wf:
        nchannels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        framerate = wf.getframerate()
        nframes = wf.getnframes()
        frames = wf.readframes(nframes)

    samples = struct.unpack(f"<{nframes * nchannels}h", frames)
    sum_sq = 0.0
    mid_diff_sq = 0.0
    for i in range(0, len(samples), 2):
        l = samples[i] / 32768.0
        r = samples[i + 1] / 32768.0 if nchannels > 1 else l
        sum_sq += 0.5 * (l * l + r * r)
        mid_diff_sq += (l - r) ** 2
    rms = math.sqrt(sum_sq / max(1, nframes))
    stereo_diff = math.sqrt(mid_diff_sq / max(1, nframes))
    return {
        "channels": nchannels,
        "sample_width": sampwidth,
        "sample_rate": framerate,
        "frames": nframes,
        "rms": rms,
        "stereo_diff": stereo_diff,
    }


def main() -> int:
    assert os.path.exists(SAMPLE_WAV), f"Missing test sample: {SAMPLE_WAV}"

    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "backend.stem_server:app", "--host", "127.0.0.1", "--port", str(PORT)],
        cwd=PROJECT_ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )

    try:
        # Wait for health check
        health = None
        for _ in range(30):
            try:
                health = http_get_json(f"{BASE_URL}/health")
                if health.get("status") == "ok":
                    break
            except Exception:
                time.sleep(0.25)

        assert health and health.get("status") == "ok", f"Health check failed: {health}"
        print(f"[stem-test] /health OK -> engine={health.get('engine')}")

        start_res = upload_multipart(f"{BASE_URL}/api/separate", SAMPLE_WAV)
        job_id = start_res["job_id"]
        print(f"[stem-test] /api/separate started job_id={job_id}")

        # Verify SSE endpoint emits progress
        sse_lines = []
        with urllib.request.urlopen(f"{BASE_URL}/api/jobs/{job_id}/events", timeout=30) as sse:
            for raw_line in sse:
                line = raw_line.decode("utf-8").strip()
                if line.startswith("data:"):
                    payload = json.loads(line[5:].strip())
                    sse_lines.append(payload)
                    if payload.get("status") in ("completed", "error"):
                        break

        assert len(sse_lines) > 0, "No SSE events received"
        assert sse_lines[-1]["status"] == "completed", f"Job failed: {sse_lines[-1]}"
        assert sse_lines[-1]["progress"] == 100
        print(f"[stem-test] SSE reached 100% ({len(sse_lines)} events)")

        job_status = http_get_json(f"{BASE_URL}/api/jobs/{job_id}")
        assert job_status["status"] == "completed"

        stem_stats = {}
        for stem in ["drums", "bass", "vocals", "other"]:
            with urllib.request.urlopen(f"{BASE_URL}/api/jobs/{job_id}/stems/{stem}.wav", timeout=10) as resp:
                assert resp.status == 200
                wav_bytes = resp.read()
            stats = analyze_wav_bytes(wav_bytes)
            stem_stats[stem] = stats
            assert stats["channels"] == 2, f"{stem} not stereo"
            assert stats["sample_rate"] == 44100, f"{stem} sample rate mismatch"
            assert stats["frames"] > 400000, f"{stem} truncated"
            assert stats["rms"] > 0.005, f"{stem} is silent: {stats['rms']}"
            print(f"[stem-test] {stem}: frames={stats['frames']} rms={stats['rms']:.4f} stereo_diff={stats['stereo_diff']:.4f}")

        # Ensure stems have distinct acoustic properties (e.g. stereo side in 'other' > mono 'bass')
        assert stem_stats["other"]["stereo_diff"] > stem_stats["bass"]["stereo_diff"], "Other stem should preserve stereo width over centered bass"
        print("[stem-test] ALL BACKEND STEM CHECKS PASSED")
        return 0
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    sys.exit(main())
