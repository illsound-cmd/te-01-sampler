#!/usr/bin/env python3
"""
End-to-end Playwright verification + screenshot capture for TE-01 Sampler Workstation.
Verifies:
- Removal of stem separator module
- Dark & Light themes + 1440x900 desktop fit without overflow
- Docked bottom-right horizontal Time-Stretch / Pitch Shift rack + horizontal fader dragging
- Drag-and-drop audio sample loading directly into the waveform field
- Expanded Pitch Shift modal with horizontal faders (100 -> 75 BPM) & Render
- Saturator Render, C4 Multiband Render, Play/Pause transport, Tap Tempo, Edit ops & Undo/Redo
- WAV 24-bit & MP3 192K downloads with zero console/page errors
"""

import base64
import os
import sys
import time
from playwright.sync_api import sync_playwright, Page

PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
SAMPLE_BOOMBAP = os.path.join(PROJECT_ROOT, "samples", "BOOMBAP_LOOP_90BPM.wav")
SAMPLE_ACID = os.path.join(PROJECT_ROOT, "samples", "ACID_SYNTH_125BPM.wav")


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

        # 1. Confirm stem separator is completely gone & Time-Stretch rack is docked bottom-right
        assert page.get_by_test_id("stem-separator-panel").count() == 0, "Stem separator panel should be removed"
        assert page.get_by_test_id("btn-stems").count() == 0, "Stem toolbar button should be removed"
        assert page.get_by_test_id("pitch-rack-panel").is_visible(), "Time-Stretch rack missing"

        # Confirm all 7 faders in Time-Stretch rack are horizontal and not clipped
        rack_faders = page.locator("[data-testid='pitch-rack-panel'] [role='slider']")
        assert rack_faders.count() == 7, f"Expected 7 horizontal faders in rack, got {rack_faders.count()}"
        for idx in range(7):
            assert rack_faders.nth(idx).get_attribute("aria-orientation") == "horizontal"

        # 2. Verify Dark Mode layout & capture 01-dark-main.png
        assert page.get_attribute("html", "data-theme") == "dark"
        assert "LOMKA_BREAK_100BPM.WAV" in page.get_by_test_id("file-spec-line").inner_text()
        assert page.get_by_test_id("waveform-workspace").is_visible()
        assert page.get_by_test_id("c4-rack-panel").is_visible()
        assert_canvas_non_blank(page, "[data-testid='waveform-canvas']", "WaveformCanvas")
        assert_canvas_non_blank(page, "[data-testid='c4-rack-panel']", "C4FrequencyGraph")

        scroll_w = page.evaluate("() => document.documentElement.scrollWidth")
        client_w = page.evaluate("() => document.documentElement.clientWidth")
        assert scroll_w <= client_w + 2, f"Horizontal overflow detected: {scroll_w} > {client_w}"

        page.screenshot(path=os.path.join(shot_dir, "01-dark-main.png"))
        print("[e2e] Captured 01-dark-main.png")

        # 3. Verify Light Mode & capture 02-light-main.png
        page.get_by_test_id("theme-toggle").click()
        page.wait_for_timeout(250)
        assert page.get_attribute("html", "data-theme") == "light"
        assert_canvas_non_blank(page, "[data-testid='waveform-canvas']", "WaveformCanvas Light")
        assert_canvas_non_blank(page, "[data-testid='c4-rack-panel']", "C4FrequencyGraph Light")
        page.screenshot(path=os.path.join(shot_dir, "02-light-main.png"))
        print("[e2e] Captured 02-light-main.png")

        # Return to Dark Mode
        page.get_by_test_id("theme-toggle").click()
        page.wait_for_timeout(150)

        # 4. Test horizontal fader dragging on docked Time-Stretch rack
        coarse_slider = page.get_by_test_id("pitch-rack-fader-coarse")
        box = coarse_slider.bounding_box()
        assert box and box["width"] > 80, f"Horizontal fader too narrow: {box}"
        y_mid = box["y"] + box["height"] / 2
        x_mid = box["x"] + box["width"] / 2
        page.mouse.move(x_mid, y_mid)
        page.mouse.down()
        page.mouse.move(x_mid + 48, y_mid, steps=6)
        page.mouse.up()
        page.wait_for_timeout(120)
        coarse_val = float(coarse_slider.get_attribute("aria-valuenow") or "0")
        assert coarse_val > 0, f"Horizontal drag on coarse fader did not increase value: {coarse_val}"
        coarse_slider.dblclick()
        page.wait_for_timeout(100)
        assert float(coarse_slider.get_attribute("aria-valuenow") or "99") == 0.0
        print(f"[e2e] Docked horizontal fader drag (+{coarse_val} st) & dblclick reset passed")

        # 5. Test BPM sync & Render directly from docked PitchShiftRack (100 -> 75 BPM)
        rack_target = page.get_by_test_id("pitch-rack-target-bpm")
        rack_target.fill("75")
        rack_target.press("Enter")
        page.wait_for_timeout(150)
        assert "1.333" in page.get_by_test_id("pitch-rack-ratio-readout").inner_text()

        dur_before = parse_timecode_sec(page.get_by_test_id("duration-time").inner_text())
        page.get_by_test_id("pitch-rack-render-btn").click()
        page.wait_for_timeout(350)
        dur_after = parse_timecode_sec(page.get_by_test_id("duration-time").inner_text())
        assert dur_after > dur_before + 2.0, f"Rack Time-Stretch Render did not stretch: {dur_before} -> {dur_after}"
        print(f"[e2e] Docked Time-Stretch Render stretched duration: {dur_before:.3f}s -> {dur_after:.3f}s")

        # Undo back to 12.450s
        page.get_by_test_id("btn-undo").click()
        page.wait_for_timeout(200)
        assert abs(parse_timecode_sec(page.get_by_test_id("duration-time").inner_text()) - 12.45) < 0.05

        # 6. Open Expanded Pitch Shift Modal & confirm horizontal faders + capture 03-pitch-shift-modal.png
        page.get_by_test_id("pitch-rack-expand-btn").click()
        page.get_by_test_id("pitch-shift-modal").wait_for(state="visible", timeout=5000)
        modal_faders = page.locator("[data-testid='pitch-shift-modal'] [data-testid^='pitch-fader-']")
        assert modal_faders.count() == 7, f"Expected 7 horizontal faders, got {modal_faders.count()}"
        for idx in range(7):
            assert modal_faders.nth(idx).get_attribute("aria-orientation") == "horizontal"
        page.screenshot(path=os.path.join(shot_dir, "03-pitch-shift-modal.png"))
        print("[e2e] Captured 03-pitch-shift-modal.png (horizontal fader modal)")
        page.get_by_test_id("pitch-close-btn").click()
        page.get_by_test_id("pitch-shift-modal").wait_for(state="hidden", timeout=5000)

        # 7. Test Saturator Modal & capture 04-saturator-modal.png
        page.get_by_test_id("btn-saturator").click()
        page.get_by_test_id("saturator-modal").wait_for(state="visible", timeout=5000)
        page.get_by_role("button", name="Hard Valve").click()
        page.wait_for_timeout(200)
        page.screenshot(path=os.path.join(shot_dir, "04-saturator-modal.png"))
        print("[e2e] Captured 04-saturator-modal.png")
        page.get_by_test_id("saturator-render-btn").click()
        page.get_by_test_id("saturator-modal").wait_for(state="hidden", timeout=10000)
        page.wait_for_timeout(200)

        # 8. Test REAL Drag-and-Drop of BOOMBAP_LOOP_90BPM.wav directly onto the waveform stage
        assert os.path.exists(SAMPLE_BOOMBAP), f"Missing {SAMPLE_BOOMBAP}"
        with open(SAMPLE_BOOMBAP, "rb") as f:
            b64_wav = base64.b64encode(f.read()).decode("ascii")

        page.evaluate(
            """([b64, name]) => {
                const bin = atob(b64);
                const bytes = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                const file = new File([bytes], name, { type: 'audio/wav' });
                const dt = new DataTransfer();
                dt.items.add(file);
                const stage = document.querySelector('[data-testid="waveform-stage"]');
                stage.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
                stage.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
                window.__TE01_TEST_DT__ = dt;
            }""",
            [b64_wav, "BOOMBAP_LOOP_90BPM.wav"],
        )
        page.get_by_test_id("waveform-drop-overlay").wait_for(state="visible", timeout=3000)
        page.evaluate(
            """() => {
                const stage = document.querySelector('[data-testid="waveform-stage"]');
                const dt = window.__TE01_TEST_DT__;
                stage.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
                delete window.__TE01_TEST_DT__;
            }"""
        )
        page.wait_for_function(
            "() => (document.querySelector('[data-testid=\"file-spec-line\"]')?.textContent || '').includes('BOOMBAP_LOOP_90BPM.WAV')",
            timeout=10000,
        )
        print("[e2e] Drag-and-drop BOOMBAP_LOOP_90BPM.wav directly onto waveform field passed")

        # Also test dropping ACID_SYNTH_125BPM.wav via hidden input fallback check
        assert os.path.exists(SAMPLE_ACID), f"Missing {SAMPLE_ACID}"
        page.get_by_test_id("audio-file-input").set_input_files(SAMPLE_ACID)
        page.wait_for_function(
            "() => (document.querySelector('[data-testid=\"file-spec-line\"]')?.textContent || '').includes('ACID_SYNTH_125BPM.WAV')",
            timeout=10000,
        )
        print("[e2e] File input ACID_SYNTH_125BPM.wav import passed")

        # 9. Test Play / Pause transport advances playhead
        page.get_by_test_id("btn-play-pause").click()
        page.wait_for_timeout(600)
        page.get_by_test_id("btn-play-pause").click()
        playhead_after = parse_timecode_sec(page.get_by_test_id("playhead-time").inner_text())
        assert playhead_after > 0.1, f"Playhead did not advance during playback: {playhead_after}"
        print(f"[e2e] Play/Pause transport advanced playhead to {playhead_after:.3f}s")

        # 10. Test Tap Tempo
        tap_btn = page.get_by_test_id("btn-tap-tempo")
        for _ in range(4):
            tap_btn.click()
            time.sleep(0.5)
        page.wait_for_timeout(120)
        bpm_val = float(page.get_by_test_id("bpm-input").input_value())
        assert 105.0 <= bpm_val <= 135.0, f"Tap Tempo BPM out of range: {bpm_val}"
        print(f"[e2e] Tap Tempo updated BPM to {bpm_val:.2f}")

        # 11. Test Edit Ops (Split, Silence, Undo, Redo) & C4 Render
        dur_start = parse_timecode_sec(page.get_by_test_id("duration-time").inner_text())
        page.get_by_test_id("tool-slice").click()
        page.wait_for_timeout(100)
        page.get_by_test_id("btn-silence").click()
        page.wait_for_timeout(150)
        dur_sil = parse_timecode_sec(page.get_by_test_id("duration-time").inner_text())
        assert dur_sil > dur_start + 0.2
        page.get_by_test_id("btn-undo").click()
        page.wait_for_timeout(120)
        assert abs(parse_timecode_sec(page.get_by_test_id("duration-time").inner_text()) - dur_start) < 0.05
        page.get_by_test_id("btn-redo").click()
        page.wait_for_timeout(120)
        assert abs(parse_timecode_sec(page.get_by_test_id("duration-time").inner_text()) - dur_sil) < 0.05

        page.get_by_test_id("c4-rack-render-btn").click()
        page.wait_for_timeout(180)
        page.get_by_test_id("c4-rack-expand-btn").click()
        page.get_by_test_id("c4-expanded-modal").wait_for(state="visible", timeout=5000)
        page.get_by_test_id("c4-modal-render-btn").click()
        page.get_by_test_id("c4-expanded-modal").wait_for(state="hidden", timeout=5000)
        print("[e2e] Edit ops, Undo/Redo, and C4 Rack + Modal Render passed")

        # 12. Test Export Modal WAV 24-bit + MP3 192K
        page.get_by_test_id("btn-export").click()
        page.get_by_test_id("export-modal").wait_for(state="visible", timeout=5000)
        page.get_by_role("button", name="WHOLE FILE").click()
        page.get_by_role("button", name="WAV 24-BIT").click()
        with page.expect_download(timeout=15000) as dl_info:
            page.get_by_test_id("confirm-export-btn").click()
        dl = dl_info.value
        wav_path = os.path.join(dl_dir, dl.suggested_filename)
        dl.save_as(wav_path)
        assert os.path.getsize(wav_path) > 100000
        print(f"[e2e] Exported WAV: {dl.suggested_filename} ({os.path.getsize(wav_path)} bytes)")

        page.get_by_test_id("btn-export").click()
        page.get_by_test_id("export-modal").wait_for(state="visible", timeout=5000)
        page.get_by_role("button", name="MP3 192K").click()
        with page.expect_download(timeout=20000) as dl_mp3_info:
            page.get_by_test_id("confirm-export-btn").click()
        dl_mp3 = dl_mp3_info.value
        mp3_path = os.path.join(dl_dir, dl_mp3.suggested_filename)
        dl_mp3.save_as(mp3_path)
        assert os.path.getsize(mp3_path) > 10000
        print(f"[e2e] Exported MP3: {dl_mp3.suggested_filename} ({os.path.getsize(mp3_path)} bytes)")

        assert not console_errors, f"Console errors detected: {console_errors}"
        assert not page_errors, f"Uncaught page errors detected: {page_errors}"
        print("[e2e] ALL PLAYWRIGHT E2E CHECKS PASSED WITH ZERO CONSOLE/PAGE ERRORS")
        browser.close()
        return 0


if __name__ == "__main__":
    sys.exit(main())
