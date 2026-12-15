import { Mp3Encoder } from '@breezystack/lamejs';
import JSZip from 'jszip';
import type { AudioBufferSnapshot, ExportFormat, Marker } from '../../types/audio';
import { sliceBuffer } from './BufferOps';

function clampSample(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  return Math.max(-1, Math.min(1, sample));
}

function floatToInt16(sample: number): number {
  const s = clampSample(sample);
  const scaled = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
  return Math.max(-32768, Math.min(32767, scaled));
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

/**
 * Encodes an `AudioBufferSnapshot` to a RIFF/WAVE PCM byte array (16-bit or 24-bit signed little-endian).
 */
export function exportWav(buf: AudioBufferSnapshot, bitDepth: 16 | 24 = 16): Uint8Array {
  const numChannels = Math.max(1, buf.channels.length);
  const numFrames = Math.max(0, buf.length);
  const sampleRate = Math.max(1, Math.round(buf.sampleRate || 44100));
  const bytesPerSample = bitDepth === 24 ? 3 : 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataBytes = numFrames * blockAlign;

  const arrayBuffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(arrayBuffer);
  const bytes = new Uint8Array(arrayBuffer);

  // RIFF chunk descriptor
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');

  // fmt sub-chunk
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM subchunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (Linear PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);

  // data sub-chunk
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  if (bitDepth === 16) {
    for (let i = 0; i < numFrames; i++) {
      for (let c = 0; c < numChannels; c++) {
        const ch = buf.channels[c];
        const sample = ch && i < ch.length ? ch[i] : 0;
        view.setInt16(offset, floatToInt16(sample), true);
        offset += 2;
      }
    }
  } else {
    for (let i = 0; i < numFrames; i++) {
      for (let c = 0; c < numChannels; c++) {
        const ch = buf.channels[c];
        const s = clampSample(ch && i < ch.length ? ch[i] : 0);
        const raw = s < 0 ? Math.round(s * 8388608) : Math.round(s * 8388607);
        const val = Math.max(-8388608, Math.min(8388607, raw));
        bytes[offset] = val & 0xff;
        bytes[offset + 1] = (val >> 8) & 0xff;
        bytes[offset + 2] = (val >> 16) & 0xff;
        offset += 3;
      }
    }
  }

  return bytes;
}

/**
 * Encodes an `AudioBufferSnapshot` to MP3 bytes using `@breezystack/lamejs`.
 */
export function exportMp3(buf: AudioBufferSnapshot, kbps: number = 192): Uint8Array {
  if (buf.length === 0 || buf.channels.length === 0) {
    return new Uint8Array(0);
  }

  const numChannels = buf.channels.length >= 2 ? 2 : 1;
  const sampleRate = Math.max(8000, Math.round(buf.sampleRate || 44100));
  const bitrate = Math.max(64, Math.min(320, Math.round(kbps)));
  const encoder = new Mp3Encoder(numChannels, sampleRate, bitrate);

  const leftSrc = buf.channels[0];
  const rightSrc = numChannels === 2 ? buf.channels[1] : null;
  const leftInt16 = new Int16Array(buf.length);
  const rightInt16 = rightSrc ? new Int16Array(buf.length) : null;

  for (let i = 0; i < buf.length; i++) {
    leftInt16[i] = floatToInt16(leftSrc[i] ?? 0);
    if (rightInt16 && rightSrc) {
      rightInt16[i] = floatToInt16(rightSrc[i] ?? 0);
    }
  }

  const FRAME_SIZE = 1152;
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  for (let i = 0; i < buf.length; i += FRAME_SIZE) {
    const end = Math.min(i + FRAME_SIZE, buf.length);
    const lSlice = leftInt16.subarray(i, end);
    const encoded =
      numChannels === 2 && rightInt16
        ? encoder.encodeBuffer(lSlice, rightInt16.subarray(i, end))
        : encoder.encodeBuffer(lSlice);

    if (encoded && encoded.length > 0) {
      const u8 = new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength);
      chunks.push(u8);
      totalBytes += u8.length;
    }
  }

  const flushed = encoder.flush();
  if (flushed && flushed.length > 0) {
    const u8 = new Uint8Array(flushed.buffer, flushed.byteOffset, flushed.byteLength);
    chunks.push(u8);
    totalBytes += u8.length;
  }

  const output = new Uint8Array(totalBytes);
  let writeOffset = 0;
  for (const chunk of chunks) {
    output.set(chunk, writeOffset);
    writeOffset += chunk.length;
  }

  return output;
}

/**
 * Slices `buf` across consecutive marker boundaries (`0..m0`, `m0..m1`, ..., `mLast..duration`),
 * skipping slices shorter than 5 ms, and packs numbered WAV/MP3 files into a ZIP Blob.
 */
export async function exportSlicesZip(
  buf: AudioBufferSnapshot,
  markers: Marker[],
  format: ExportFormat,
  baseName: string
): Promise<Blob> {
  const zip = new JSZip();
  const cleanBase =
    baseName
      .replace(/\.(wav|mp3|flac|ogg|aac|m4a|aif|aiff)$/i, '')
      .replace(/[/\\:*?"<>|]/g, '_')
      .trim() || 'SAMPLE';

  const sortedTimes = [...markers]
    .map((m) => Math.max(0, Math.min(buf.duration, m.timeSec)))
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b);

  const boundaries = [0, ...sortedTimes, buf.duration];
  const ext = format === 'mp3' ? 'mp3' : 'wav';

  let sliceIndex = 0;
  for (let i = 0; i < boundaries.length - 1; i++) {
    const startSec = boundaries[i];
    const endSec = boundaries[i + 1];
    if (endSec - startSec < 0.005) {
      continue;
    }

    const slice = sliceBuffer(buf, startSec, endSec);
    if (slice.length === 0) {
      continue;
    }

    sliceIndex += 1;
    const numStr = String(sliceIndex).padStart(2, '0');
    const fileName = `${numStr}_${cleanBase}_SLICE_${numStr}.${ext}`;

    const encoded =
      format === 'mp3'
        ? exportMp3(slice)
        : format === 'wav24'
          ? exportWav(slice, 24)
          : exportWav(slice, 16);

    zip.file(fileName, encoded);
  }

  return zip.generateAsync({ type: 'blob' });
}

/**
 * Browser helper: triggers an immediate file download via an anchor element.
 */
export function triggerDownload(
  data: Blob | Uint8Array,
  filename: string,
  mimeType: string = 'application/octet-stream'
): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    return;
  }

  const blob =
    data instanceof Blob
      ? data
      : new Blob([new Uint8Array(data)], { type: mimeType });

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1500);
}
