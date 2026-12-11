// All settings come from environment variables (set them in Railway > Variables).
// Names are matched loosely (a stray ":" or space in a pasted name still works)
// and values are trimmed, including surrounding quotes.
const env = {};
for (const [key, value] of Object.entries(process.env)) {
  const name = key.toUpperCase().replace(/[^A-Z0-9_]/g, '');
  const clean = String(value ?? '').trim().replace(/^["']|["']$/g, '').trim();
  if (name && clean && !(name in env && key !== name)) env[name] = clean;
}
// The Anthropic SDK reads process.env directly, so give it the cleaned key.
if (env.ANTHROPIC_API_KEY) process.env.ANTHROPIC_API_KEY = env.ANTHROPIC_API_KEY;
function list(name) {
  return (env[name] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function num(name, fallback) {
  const v = Number(env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

export const config = {
  discordToken: env.DISCORD_BOT_TOKEN,
  notesChannelId: env.NOTES_CHANNEL_ID,
  // Optional one-off test: copy the last call's notes from this older channel.
  copyNotesFrom: env.COPY_NOTES_FROM || '',
  // Optional one-off test: post a short message in the notes channel on startup.
  testPost: !!env.TEST_POST,

  // Speech to text: any OpenAI-compatible /audio/transcriptions endpoint.
  // OpenAI by default. For Groq set WHISPER_BASE_URL=https://api.groq.com/openai/v1
  // and WHISPER_MODEL=whisper-large-v3-turbo.
  whisperApiKey: env.WHISPER_API_KEY || env.OPENAI_API_KEY,
  whisperBaseUrl: (env.WHISPER_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
  whisperModel: env.WHISPER_MODEL || 'whisper-1',
  whisperLanguage: env.WHISPER_LANGUAGE || '', // e.g. "en"; empty = auto-detect

  // Claude writes the minutes. ANTHROPIC_API_KEY is read by the SDK itself.
  claudeModel: env.CLAUDE_MODEL || 'claude-opus-5-5',
  // Language the minutes are written in, whatever language the call was in.
  minutesLanguage: env.MINUTES_LANGUAGE || 'English',

  // Post a mixed, voice-quality recording of each call with the minutes.
  recordAudio: !/^(0|false|no|off)$/i.test(env.RECORD_AUDIO || ''),
  // Discord's upload limit for the server, in MB (10 unless the server is boosted).
  uploadLimitMb: num('UPLOAD_LIMIT_MB', 10),

  // Only record in these voice channels (comma-separated ids). Empty = any voice channel.
  voiceChannelIds: list('VOICE_CHANNEL_IDS'),
  // Never record in these voice channels.
  ignoreChannelIds: list('IGNORE_VOICE_CHANNEL_IDS'),

  // How long the channel has to be empty before the meeting is closed.
  emptyGraceSeconds: num('EMPTY_GRACE_SECONDS', 20),
  // Meetings shorter than this produce no minutes.
  minMeetingSeconds: num('MIN_MEETING_SECONDS', 30),
  // Speech clips shorter than this are skipped (coughs, clicks).
  minClipSeconds: num('MIN_CLIP_SECONDS', 0.6),
  // Longest stretch of one speaker's back-to-back clips sent as one request.
  maxTurnSeconds: num('MAX_TURN_SECONDS', 90),
  // Silence that ends one speech clip.
  silenceMs: num('SILENCE_MS', 1200),

  announceText:
    env.ANNOUNCE_TEXT ||
    '🔴 This call is being recorded and transcribed for meeting notes. The minutes will be posted when the call ends.',

  recordingsDir: env.RECORDINGS_DIR || '/tmp/voice-notes',
};

export function checkConfig() {
  const missing = [];
  if (!config.discordToken) missing.push('DISCORD_BOT_TOKEN');
  if (!config.notesChannelId) missing.push('NOTES_CHANNEL_ID');
  if (!config.whisperApiKey) missing.push('WHISPER_API_KEY (or OPENAI_API_KEY)');
  if (!env.ANTHROPIC_API_KEY) missing.push('ANTHROPIC_API_KEY');
  return missing;
}
