import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  EndBehaviorType,
  VoiceConnectionStatus,
  entersState,
  joinVoiceChannel,
} from '@discordjs/voice';
import prism from 'prism-media';
import { AttachmentBuilder } from 'discord.js';
import { config } from './config.js';
import { mapLimit, transcribeClip } from './transcribe.js';
import { writeMinutes } from './minutes.js';
import { mixRecording } from './mixdown.js';

const PCM_BYTES_PER_SECOND = 48000 * 2 * 2; // 48 kHz, stereo, 16-bit

function stamp(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${String(m).padStart(2, '0')}:${sec}`;
}

function chunk(text, size = 1900) {
  const parts = [];
  let rest = text;
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n', size);
    if (cut < size / 2) cut = size;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  if (rest.trim()) parts.push(rest);
  return parts;
}

export class MeetingSession {
  constructor(channel, log) {
    this.channel = channel;
    this.guild = channel.guild;
    this.log = log;
    this.startedAt = new Date();
    this.dir = path.join(config.recordingsDir, `${this.guild.id}-${this.startedAt.getTime()}`);
    this.active = new Map(); // userId -> true while a clip is being recorded
    this.pending = new Set(); // promises of clips still being written
    this.clips = []; // { userId, startMs, file }
    this.names = new Map(); // userId -> display name
    this.connection = null;
    this.stopped = false;
  }

  async start() {
    await mkdir(this.dir, { recursive: true });
    this.connection = joinVoiceChannel({
      channelId: this.channel.id,
      guildId: this.guild.id,
      adapterCreator: this.guild.voiceAdapterCreator,
      selfDeaf: false, // must be undeafened to receive audio
      selfMute: true,
    });

    this.connection.on('stateChange', (oldS, newS) => {
      if (oldS.status !== newS.status) this.log(`voice: ${oldS.status} -> ${newS.status}`);
    });
    this.connection.on('error', (err) => this.log(`voice connection error: ${err.message}`));
    this.connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        // Discord moves/reconnects sometimes; give it a moment before giving up.
        await Promise.race([
          entersState(this.connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(this.connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        this.log('voice: disconnected for good, closing the meeting');
        this.onDisconnected?.();
      }
    });

    await entersState(this.connection, VoiceConnectionStatus.Ready, 30_000);
    this.log(`joined #${this.channel.name} in ${this.guild.name}`);

    this.connection.receiver.speaking.on('start', (userId) => this.captureClip(userId));

    try {
      await this.channel.send(config.announceText);
    } catch (err) {
      this.log(`could not post the recording notice in #${this.channel.name}: ${err.message}`);
    }
  }

  async nameOf(userId) {
    if (this.names.has(userId)) return this.names.get(userId);
    let name = `User ${userId}`;
    try {
      const member = await this.guild.members.fetch(userId);
      name = member.displayName || member.user.username;
    } catch {}
    this.names.set(userId, name);
    return name;
  }

  captureClip(userId) {
    if (this.stopped || this.active.has(userId)) return;
    const user = this.guild.client.users.cache.get(userId);
    if (user?.bot) return;
    this.active.set(userId, true);
    this.nameOf(userId);

    const startMs = Date.now() - this.startedAt.getTime();
    const file = path.join(this.dir, `${String(startMs).padStart(10, '0')}-${userId}.pcm`);

    const opusStream = this.connection.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: config.silenceMs },
    });
    const decoder = new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 });
    // A bad packet should not kill the whole clip or crash the bot.
    decoder.on('error', (err) => this.log(`decode error for ${userId}: ${err.message}`));

    const job = pipeline(opusStream, decoder, createWriteStream(file))
      .catch((err) => this.log(`clip error for ${userId}: ${err.message}`))
      .then(() => {
        this.clips.push({ userId, startMs, file });
      })
      .finally(() => {
        this.active.delete(userId);
        this.pending.delete(job);
      });
    this.pending.add(job);
  }

  // Leave the call, then transcribe and post minutes.
  async finish(client) {
    if (this.stopped) return;
    this.stopped = true;
    const endedAt = new Date();

    // End any clip still open, then leave.
    try {
      for (const [, stream] of this.connection?.receiver.subscriptions ?? []) stream.push(null);
    } catch {}
    await Promise.allSettled([...this.pending]);
    try {
      this.connection?.destroy();
    } catch {}
    this.log(`left #${this.channel.name}; ${this.clips.length} clips recorded`);

    const durationSec = (endedAt - this.startedAt) / 1000;
    try {
      if (durationSec < config.minMeetingSeconds) {
        this.log(`call lasted ${Math.round(durationSec)}s, under MIN_MEETING_SECONDS; no minutes`);
        return;
      }
      await this.processAndPost(client, durationSec);
    } catch (err) {
      this.log(`failed to produce minutes: ${err.stack || err.message}`);
      await this.postNote(client, `⚠️ I recorded the call in #${this.channel.name} but could not write the minutes: ${err.message}`);
    } finally {
      await rm(this.dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async processAndPost(client, durationSec) {
    const fileStamp = this.startedAt.toISOString().slice(0, 16).replace(/[:T]/g, '-');
    // Mix the call into one small audio file while the transcription runs.
    const recording = config.recordAudio
      ? mixRecording(this.clips, this.dir, `call-${fileStamp}`, config.uploadLimitMb).catch((err) => {
          this.log(`could not make the call recording: ${err.message}`);
          return [];
        })
      : Promise.resolve([]);
    // Drop clips that are too short to hold words.
    const usable = [];
    for (const clip of this.clips.sort((a, b) => a.startMs - b.startMs)) {
      const size = await stat(clip.file).then((s) => s.size).catch(() => 0);
      if (size / PCM_BYTES_PER_SECOND >= config.minClipSeconds) usable.push({ ...clip, bytes: size });
    }
    // Join back-to-back clips from the same speaker into one turn, so a call
    // makes far fewer transcription requests (Groq bills each under 10s as 10s).
    const turns = [];
    for (const clip of usable) {
      const last = turns[turns.length - 1];
      const secs = clip.bytes / PCM_BYTES_PER_SECOND;
      if (last && last.userId === clip.userId && last.secs + secs <= config.maxTurnSeconds) {
        last.files.push(clip.file);
        last.secs += secs;
      } else {
        turns.push({ userId: clip.userId, startMs: clip.startMs, files: [clip.file], secs });
      }
    }
    for (const [i, turn] of turns.entries()) {
      if (turn.files.length === 1) {
        turn.file = turn.files[0];
        continue;
      }
      turn.file = path.join(this.dir, `turn-${String(i).padStart(5, '0')}.pcm`);
      const gap = Buffer.alloc(Math.round(PCM_BYTES_PER_SECOND * 0.3)); // short pause between clips
      const parts = [];
      for (const f of turn.files) parts.push(await readFile(f), gap);
      await writeFile(turn.file, Buffer.concat(parts));
    }
    this.log(`transcribing ${turns.length} speaker turns from ${usable.length} clips`);

    const texts = await mapLimit(turns, 2, async (turn) => {
      try {
        return await transcribeClip(turn.file);
      } catch (err) {
        this.log(`transcription error: ${err.message}`);
        return '';
      }
    });

    const lines = [];
    for (let i = 0; i < turns.length; i++) {
      const text = texts[i];
      if (!text) continue;
      const name = await this.nameOf(turns[i].userId);
      lines.push(`[${stamp(turns[i].startMs)}] ${name}: ${text}`);
    }

    const durationMin = Math.max(1, Math.round(durationSec / 60));
    if (!lines.length) {
      await recording; // finish (and discard) the mix before the folder is removed
      await this.postNote(
        client,
        `🎙️ Call in #${this.channel.name} (${durationMin} min) ended, but no speech was captured, so there are no minutes.`,
      );
      return;
    }

    const transcript = lines.join('\n');
    const speakers = [...new Set(turns.map((t) => this.names.get(t.userId)).filter(Boolean))];
    this.log(`writing minutes from ${lines.length} lines`);
    const minutes = await writeMinutes({
      transcript,
      channelName: this.channel.name,
      startedAt: this.startedAt,
      durationMin,
      speakers,
    });

    const notes = await client.channels.fetch(config.notesChannelId);
    const when = `<t:${Math.floor(this.startedAt.getTime() / 1000)}:f>`;
    const header = `## 📝 Meeting notes: #${this.channel.name}\n${when} · ${durationMin} min · ${speakers.join(', ')}\n\n`;
    const parts = chunk(header + minutes);
    const file = new AttachmentBuilder(Buffer.from(transcript, 'utf8'), {
      name: `transcript-${fileStamp}.txt`,
    });
    for (let i = 0; i < parts.length; i++) {
      const last = i === parts.length - 1;
      await notes.send({ content: parts[i], files: last ? [file] : [], allowedMentions: { parse: [] } });
    }
    this.log(`posted minutes to #${notes.name}`);

    const audio = await recording;
    for (const [i, f] of audio.entries()) {
      const label = audio.length > 1 ? `🎧 Call recording, part ${i + 1} of ${audio.length}` : '🎧 Call recording';
      try {
        await notes.send({
          content: label,
          files: [new AttachmentBuilder(f, { name: path.basename(f) })],
          allowedMentions: { parse: [] },
        });
      } catch (err) {
        this.log(`could not post recording part ${i + 1}: ${err.message}`);
      }
    }
    if (audio.length) this.log(`posted ${audio.length} recording file(s)`);
  }

  async postNote(client, text) {
    try {
      const notes = await client.channels.fetch(config.notesChannelId);
      await notes.send({ content: text, allowedMentions: { parse: [] } });
    } catch (err) {
      this.log(`could not post to the notes channel: ${err.message}`);
    }
  }
}
