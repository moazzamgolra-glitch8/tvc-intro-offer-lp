import { spawn } from 'node:child_process';
import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

// Mixes every speaker's clips onto one timeline and encodes it as small,
// voice-quality Ogg Opus files (about 7 MB an hour at 16 kbps), split into
// parts so each part fits under the Discord upload limit.

const IN_RATE = 48000; // clips are 48 kHz stereo s16le
const IN_FRAME_BYTES = 4; // 2 channels x 2 bytes
const OUT_RATE = 16000; // mixed file is 16 kHz mono
const RATIO = IN_RATE / OUT_RATE; // 3
const WINDOW_SECONDS = 30;
const BITRATE_KBPS = 16;

function runFfmpeg(args) {
  const ff = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] });
  let err = '';
  ff.stderr.on('data', (d) => (err += d));
  const done = new Promise((resolve, reject) => {
    ff.on('error', reject);
    ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${err.slice(-500)}`))));
  });
  return { ff, done };
}

function write(stream, buf) {
  return new Promise((resolve, reject) => {
    stream.write(buf, (err) => (err ? reject(err) : resolve()));
  });
}

/**
 * clips: [{ startMs, file }] with raw 48 kHz stereo s16le PCM.
 * Returns the paths of the encoded parts, in order (empty if nothing was recorded).
 */
export async function mixRecording(clips, outDir, baseName, uploadLimitMb = 10) {
  const items = [];
  for (const c of clips) {
    const bytes = await stat(c.file).then((s) => s.size).catch(() => 0);
    const frames = Math.floor(bytes / IN_FRAME_BYTES);
    if (frames < RATIO) continue;
    const start = Math.round((c.startMs / 1000) * OUT_RATE);
    items.push({ file: c.file, start, length: Math.floor(frames / RATIO) });
  }
  if (!items.length) return [];
  items.sort((a, b) => a.start - b.start);
  const total = Math.max(...items.map((i) => i.start + i.length));

  // Leave headroom under the limit for Ogg overhead and VBR peaks.
  const segmentSeconds = Math.max(
    300,
    Math.floor(((uploadLimitMb * 0.85 * 1_000_000 * 8) / (BITRATE_KBPS * 1000))),
  );
  const pattern = path.join(outDir, `${baseName}-part%02d.ogg`);
  const { ff, done } = runFfmpeg([
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 's16le', '-ar', String(OUT_RATE), '-ac', '1', '-i', 'pipe:0',
    '-c:a', 'libopus', '-b:a', `${BITRATE_KBPS}k`, '-vbr', 'constrained', '-application', 'voip',
    '-f', 'segment', '-segment_time', String(segmentSeconds), '-segment_format', 'ogg',
    '-reset_timestamps', '1', '-segment_start_number', '1', pattern,
  ]);
  done.catch(() => {}); // awaited below; this only stops an early failure from going unhandled

  const handles = new Map();
  try {
    const windowSamples = WINDOW_SECONDS * OUT_RATE;
    let first = 0; // items before this index have ended
    for (let w0 = 0; w0 < total; w0 += windowSamples) {
      const w1 = Math.min(total, w0 + windowSamples);
      const acc = new Int32Array(w1 - w0);
      while (first < items.length && items[first].start + items[first].length <= w0) {
        const h = handles.get(items[first].file);
        if (h) {
          await h.close();
          handles.delete(items[first].file);
        }
        first++;
      }
      for (let k = first; k < items.length && items[k].start < w1; k++) {
        const it = items[k];
        const from = Math.max(w0, it.start);
        const to = Math.min(w1, it.start + it.length);
        if (to <= from) continue;
        let h = handles.get(it.file);
        if (!h) {
          h = await open(it.file, 'r');
          handles.set(it.file, h);
        }
        const outCount = to - from;
        const inFrames = outCount * RATIO;
        const buf = Buffer.alloc(inFrames * IN_FRAME_BYTES);
        const { bytesRead } = await h.read(buf, 0, buf.length, (from - it.start) * RATIO * IN_FRAME_BYTES);
        const usable = Math.floor(bytesRead / (IN_FRAME_BYTES * RATIO));
        const pcm = new Int16Array(buf.buffer, buf.byteOffset, usable * RATIO * 2);
        const offset = from - w0;
        for (let i = 0; i < usable; i++) {
          // Average 3 stereo frames into one mono sample (a simple low-pass for the 3:1 step).
          const b = i * RATIO * 2;
          acc[offset + i] += Math.round(
            (pcm[b] + pcm[b + 1] + pcm[b + 2] + pcm[b + 3] + pcm[b + 4] + pcm[b + 5]) / 6,
          );
        }
      }
      const mixed = new Int16Array(acc.length);
      for (let i = 0; i < acc.length; i++) mixed[i] = Math.max(-32768, Math.min(32767, acc[i]));
      const out = Buffer.from(mixed.buffer);
      await write(ff.stdin, out);
    }
  } finally {
    for (const h of handles.values()) await h.close().catch(() => {});
    ff.stdin.end();
  }
  await done;

  const prefix = `${baseName}-part`;
  return (await readdir(outDir))
    .filter((f) => f.startsWith(prefix) && f.endsWith('.ogg'))
    .sort()
    .map((f) => path.join(outDir, f));
}
