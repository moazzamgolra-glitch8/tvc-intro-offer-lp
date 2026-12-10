import { spawn } from 'node:child_process';
import { readFile, unlink } from 'node:fs/promises';
import { config } from './config.js';

// Convert a raw 48 kHz stereo s16le PCM clip into a small 16 kHz mono MP3.
export function pcmToMp3(pcmPath, mp3Path) {
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 's16le', '-ar', '48000', '-ac', '2', '-i', pcmPath,
      '-ac', '1', '-ar', '16000', '-b:a', '32k', mp3Path,
    ]);
    let err = '';
    ff.stderr.on('data', (d) => (err += d));
    ff.on('error', reject);
    ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${err}`))));
  });
}

// Send one clip to an OpenAI-compatible transcription endpoint. Returns plain text.
export async function transcribeFile(mp3Path, attempt = 1) {
  const audio = await readFile(mp3Path);
  const form = new FormData();
  form.append('file', new Blob([audio], { type: 'audio/mpeg' }), 'clip.mp3');
  form.append('model', config.whisperModel);
  form.append('response_format', 'json');
  if (config.whisperLanguage) form.append('language', config.whisperLanguage);

  const res = await fetch(`${config.whisperBaseUrl}/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.whisperApiKey}` },
    body: form,
  });

  if (res.status === 429 || res.status >= 500) {
    // Free tiers rate-limit by the minute, so wait it out rather than drop speech.
    if (attempt < 10) {
      const wait = Math.min(Number(res.headers.get('retry-after')) * 1000 || 3000 * attempt, 65_000);
      await new Promise((r) => setTimeout(r, wait));
      return transcribeFile(mp3Path, attempt + 1);
    }
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Transcription failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  return (data.text || '').trim();
}

// Convert + transcribe one clip, removing the temp files afterwards.
export async function transcribeClip(pcmPath) {
  const mp3Path = pcmPath.replace(/\.pcm$/, '.mp3');
  try {
    await pcmToMp3(pcmPath, mp3Path);
    return await transcribeFile(mp3Path);
  } finally {
    await unlink(mp3Path).catch(() => {});
  }
}

// Run async jobs with a small concurrency limit, keeping result order.
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
