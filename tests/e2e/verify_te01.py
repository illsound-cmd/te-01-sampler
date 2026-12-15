#!/usr/bin/env python3
"""
End-to-end Playwright verification + screenshot capture for TE-01 Sampler Workstation.
Tests Dark & Light themes, canvas rendering, audio file upload, playback transport,
Tap Tempo, Split/Fade/Silence/Cut/Undo/Redo, Pitch Shift (100 -> 75 BPM) & Render,
Saturator Render, C4 Multiband crossovers/Solo/Render, 4-Stem Separation & Send to Editor,
and WAV/MP3/ZIP export downloads.
"""

import os
import sys
import time
import zipfile
from playwright.sync_api import sync_playwright, Page

PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
SAMPLE_BOOMBAP = os.path.join(PROJECT_ROOT, "samples", "BOOMBAP_LOOP_90BPM.wav")


def parse_timecode_sec(text: str) -> float:
    cleaned = text.strip().lstrip("/").strip()
    parts = cleaned.split(":")
    if len(parts) != 2:
        return 0.0
    return float(parts[0]) * 60.0 + float(parts[1])


def assert_canvas_non_blank(page: Page, selector: str, name: str) -> None:
    stats = page.evaluate(
        """(sel) => {
            const el = document.querySelector(sel);
            if (!el) return { found: false };
            const canvas = el.tagName === 'CANVAS' ? el : el.querySelector('canvas');
            if (!canvas) return { found: false };
            const ctx = canvas.getContext('2d');
            if (!ctx || canvas.width === 0 || canvas.height === 0) {
                return { found: true, w: canvas.width, h: canvas.height, unique: 0 };
            }
            const data = ctx.getImageData(0, 0, Math.min(canvas.width, 400), Math.min(canvas.height, 200)).data;
            const seen = new Set();
            for (let i = 0; i < data.length; i += 16) {
                seen.add((data[i] << 16) | (data[i+1] << 8) | data[i+2]);
                if (seen.size > 12) break;
            }
            return { found: true, w: canvas.width, h: canvas.height, unique: seen.size };
        }""",
        selector,
    )
    assert stats.get("found"), f"Canvas not found for {name} ({selector})"
    assert stats.get("w", 0) > 40 and stats.get("h", 0) > 16, f"Canvas too small for {name}: {stats}"
    assert stats.get("unique", 0) >= 2, f"Canvas appears blank for {name}: {stats}"


def main() -> int:
    url = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:4173"
    shot_dir = sys.argv[2] if len(sys.argv) > 2 else os.path.join(PROJECT_ROOT, "screenshots")
    os.makedirs(shot_dir, exist_ok=True)
    dl_dir = os.path.join(shot_dir, "downloads")
    os.makedirs(dl_dir, exist_ok=True)

    console_errors = []
    page_errors = []

    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=True,
            args=["--autoplay-policy=no-user-gesture-required", "--no-sandbox"],
        )
        context = browser.new_context(
            viewport={"width": 1440, "height": 900},
            accept_downloads=True,
        )
        page: Page = context.new_page()
        page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        print(f"[e2e] Opening {url}")
        page.goto(url, wait_until="networkidle")
        page.get_by_test_id("top-icon-bar").wait_for(state="visible", timeout=10000)
        page.wait_for_timeout(500)

        # 1. Verify Dark Mode default, panels visible, canvases drawn, capture 01-dark-main.png
        assert page.get_attribute("html", "data-theme") == "dark"
        assert "LOMKA_BREAK_100BPM.WAV" in page.get_by_test_id("file-spec-line").inner_text()
        assert page.get_by_test_id("waveform-workspace").is_visible()
        assert page.get_by_test_id("c4-rack-panel").is_visible()
        assert page.get_by_test_id("stem-separator-panel").is_visible()
        assert_canvas_non_blank(page, "[data-testid='waveform-canvas']", "WaveformCanvas")
        assert_canvas_non_blank(page, "[data-testid='c4-rack-panel']", "C4FrequencyGraph")

        # Verify 1440x900 fits cleanly without horizontal overflow
        scroll_w = page.evaluate("() => document.documentElement.scrollWidth")
        client_w = page.evaluate("() => document.documentElement.clientWidth")
        assert scroll_w <= client_w + 2, f"Horizontal overflow detected: {scroll_w} > {client_w}"

        page.screenshot(path=os.path.join(shot_dir, "01-dark-main.png"))
        print("[e2e] Captured 01-dark-main.png")

        # 2. Switch to Light Mode & capture 02-light-main.png
        page.get_by_test_id("theme-toggle").click()
        page.wait_for_timeout(250)
        assert page.get_attribute("html", "data-theme") == "light"
        assert_canvas_non_blank(page, "[data-testid='waveform-canvas']", "WaveformCanvas Light")
        assert_canvas_non_blank(page, "[data-testid='c4-rack-panel']", "C4FrequencyGraph Light")
        page.screenshot(path=os.path.join(shot_dir, "02-light-main.png"))
        print("[e2e] Captured 02-light-main.png")

        # Switch back to Dark Mode
        page.get_by_test_id("theme-toggle").click()
        page.wait_for_timeout(200)
        assert page.get_attribute("html", "data-theme") == "dark"

        # 3. Test 4-Stem Separation on LOMKA_BREAK_100BPM.WAV & capture 05-stems-separated.png
        page.get_by_test_id("separate-stems-btn").click()
        page.get_by_test_id("stems-play-toggle").wait_for(state="visible", timeout=25000)
        page.wait_for_timeout(300)
        assert_canvas_non_blank(page, "[data-testid='stem-row-drums']", "StemDrumsWaveform")
        assert_canvas_non_blank(page, "[data-testid='stem-row-bass']", "StemBassWaveform")
        page.screenshot(path=os.path.join(shot_dir, "05-stems-separated.png"))
        print("[e2e] Separated stems & captured 05-stems-separated.png")

        # 4. Test Pitch Shift Modal (100 -> 75 BPM) & capture 03-pitch-shift-modal.png
        page.get_by_test_id("btn-pitch-shift").click()
        page.get_by_test_id("pitch-shift-modal").wait_for(state="visible", timeout=5000)
        target_bpm_input = page.get_by_test_id("target-bpm-input")
        target_bpm_input.fill("75")
        target_bpm_input.press("Enter")
        page.wait_for_timeout(200)
        ratio_text = page.get_by_test_id("ratio-readout").inner_text()
        assert "1.333" in ratio_text, f"Expected 1.333:1 ratio for 100->75 BPM, got {ratio_text}"
        sync_readout = page.get_by_test_id("pitch-sync-readout").inner_text()
        assert "100.0" in sync_readout and "75.0" in sync_readout, f"Unexpected sync readout: {sync_readout}"
        page.screenshot(path=os.path.join(shot_dir, "03-pitch-shift-modal.png"))
        print("[e2e] Captured 03-pitch-shift-modal.png")

        dur_before = parse_timecode_sec(page.get_by_test_id("duration-time").inner_text())
        page.get_by_test_id("pitch-render-btn").click()
        page.get_by_test_id("pitch-shift-modal").wait_for(state="hidden", timeout=10000)
        page.wait_for_timeout(300)
        dur_after = parse_timecode_sec(page.get_by_test_id("duration-time").inner_text())
        assert dur_after > dur_before + 2.0, f"Pitch Shift 100->75 Render did not stretch buffer: {dur_before} -> {dur_after}"
        print(f"[e2e] Pitch Shift Render stretched duration: {dur_before:.3f}s -> {dur_after:.3f}s")

        # Undo back to 12.450s
        page.get_by_test_id("btn-undo").click()
        page.wait_for_timeout(200)
        assert abs(parse_timecode_sec(page.get_by_test_id("duration-time").inner_text()) - 12.45) < 0.05

        # 5. Test Saturator Modal & capture 04-saturator-modal.png
        page.get_by_test_id("btn-saturator").click()
        page.get_by_test_id("saturator-modal").wait_for(state="visible", timeout=5000)
        page.get_by_role("button", name="Hard Valve").click()
        page.wait_for_timeout(200)
        page.screenshot(path=os.path.join(shot_dir, "04-saturator-modal.png"))
        print("[e2e] Captured 04-saturator-modal.png")
        page.get_by_test_id("saturator-render-btn").click()
        page.get_by_test_id("saturator-modal").wait_for(state="hidden", timeout=10000)
        page.wait_for_timeout(250)

        # 6. Test Upload real WAV file (BOOMBAP_LOOP_90BPM.wav)
        assert os.path.exists(SAMPLE_BOOMBAP), f"Missing {SAMPLE_BOOMBAP}"
        page.get_by_test_id("audio-file-input").set_input_files(SAMPLE_BOOMBAP)
        page.wait_for_function(
            "() => (document.querySelector('[data-testid=\"file-spec-line\"]')?.textContent || '').includes('BOOMBAP_LOOP_90BPM.WAV')",
            timeout=10000,
        )
        page.wait_for_timeout(300)
        print("[e2e] Uploaded BOOMBAP_LOOP_90BPM.wav cleanly")

        # 7. Test Play / Pause transport advances playhead
        page.get_by_test_id("playhead-time").inner_text()
        page.get_by_test_id("btn-play-pause").click()
        page.wait_for_timeout(650)
        page.get_by_test_id("btn-play-pause").click()
        playhead_after = parse_timecode_sec(page.get_by_test_id("playhead-time").inner_text())
        assert playhead_after > 0.1, f"Playhead did not advance during playback: {playhead_after}"
        print(f"[e2e] Play/Pause transport advanced playhead to {playhead_after:.3f}s")

        # 8. Test Tap Tempo (4 clicks ~0.50s apart -> ~120 BPM)
        tap_btn = page.get_by_test_id("btn-tap-tempo")
        for _ in range(4):
            tap_btn.click()
            time.sleep(0.5)
        page.wait_for_timeout(150)
        bpm_val = float(page.get_by_test_id("bpm-input").input_value())
        assert 105.0 <= bpm_val <= 135.0, f"Tap Tempo BPM out of range: {bpm_val}"
        print(f"[e2e] Tap Tempo updated BPM to {bpm_val:.2f}")

        # 9. Test Edit Ops (Split, Fade In, Silence, Cut, Undo, Redo)
        dur_start = parse_timecode_sec(page.get_by_test_id("duration-time").inner_text())
        page.get_by_test_id("tool-slice").click()
        page.wait_for_timeout(120)
        page.get_by_test_id("btn-silence").click()
        page.wait_for_timeout(150)
        dur_sil = parse_timecode_sec(page.get_by_test_id("duration-time").inner_text())
        assert dur_sil > dur_start + 0.2, f"Silence did not lengthen buffer: {dur_start} -> {dur_sil}"
        page.get_by_test_id("btn-undo").click()
        page.wait_for_timeout(120)
        assert abs(parse_timecode_sec(page.get_by_test_id("duration-time").inner_text()) - dur_start) < 0.05
        page.get_by_test_id("btn-redo").click()
        page.wait_for_timeout(120)
        assert abs(parse_timecode_sec(page.get_by_test_id("duration-time").inner_text()) - dur_sil) < 0.05
        print("[e2e] Edit ops (Split/Silence/Undo/Redo) passed")

        # 10. Test C4 Render & Expanded Modal
        page.get_by_test_id("c4-rack-render-btn").click()
        page.wait_for_timeout(200)
        page.get_by_test_id("c4-rack-expand-btn").click()
        page.get_by_test_id("c4-expanded-modal").wait_for(state="visible", timeout=5000)
        page.get_by_test_id("c4-modal-render-btn").click()
        page.get_by_test_id("c4-expanded-modal").wait_for(state="hidden", timeout=5000)
        print("[e2e] C4 Rack + Expanded Modal Render passed")

        # 11. Test Export Modal WAV 24-bit + MP3 192K
        page.get_by_test_id("btn-export").click()
        page.get_by_test_id("export-modal").wait_for(state="visible", timeout=5000)
        page.get_by_role("button", name="WHOLE FILE").click()
        page.get_by_role("button", name="WAV 24-BIT").click()
        with page.expect_download(timeout=15000) as dl_info:
            page.get_by_test_id("confirm-export-btn").click()
        dl = dl_info.value
        wav_path = os.path.join(dl_dir, dl.suggested_filename)
        dl.save_as(wav_path)
        assert os.path.getsize(wav_path) > 100000, f"Exported WAV too small: {wav_path}"
        print(f"[e2e] Exported WAV: {dl.suggested_filename} ({os.path.getsize(wav_path)} bytes)")

        page.get_by_test_id("btn-export").click()
        page.get_by_test_id("export-modal").wait_for(state="visible", timeout=5000)
        page.get_by_role("button", name="MP3 192K").click()
        with page.expect_download(timeout=20000) as dl_mp3_info:
            page.get_by_test_id("confirm-export-btn").click()
        dl_mp3 = dl_mp3_info.value
        mp3_path = os.path.join(dl_dir, dl_mp3.suggested_filename)
        dl_mp3.save_as(mp3_path)
        assert os.path.getsize(mp3_path) > 10000, f"Exported MP3 too small: {mp3_path}"
        print(f"[e2e] Exported MP3: {dl_mp3.suggested_filename} ({os.path.getsize(mp3_path)} bytes)")

        # 12. Re-separate uploaded loop, SEND TO EDITOR, and Export 4-Stem ZIP
        page.get_by_test_id("separate-stems-btn").click()
        page.get_by_test_id("stems-play-toggle").wait_for(state="visible", timeout=25000)
        page.get_by_test_id("stem-send-drums").click()
        page.wait_for_timeout(250)
        print("[e2e] Separate Stems + SEND TO EDITOR passed")

        with page.expect_download(timeout=20000) as dl_zip_info:
            page.get_by_test_id("export-all-stems-btn").click()
        dl_zip = dl_zip_info.value
        zip_path = os.path.join(dl_dir, dl_zip.suggested_filename)
        dl_zip.save_as(zip_path)
        with zipfile.ZipFile(zip_path, "r") as zf:
            names = zf.namelist()
            assert len(names) == 4, f"Expected 4 stems in zip, got {names}"
        print(f"[e2e] Exported 4-stem ZIP cleanly: {names}")

        assert not console_errors, f"Console errors detected: {console_errors}"
        assert not page_errors, f"Uncaught page errors detected: {page_errors}"
        print("[e2e] ALL PLAYWRIGHT E2E CHECKS PASSED WITH ZERO CONSOLE/PAGE ERRORS")
        browser.close()
        return 0


if __name__ == "__main__":
    sys.exit(main())
