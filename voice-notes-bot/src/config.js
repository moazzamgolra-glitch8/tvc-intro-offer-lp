// All settings come from environment variables (set them in Railway > Variables).
function list(name) {
  return (process.env[name] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function num(name, fallback) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

export const config = {
  discordToken: process.env.DISCORD_BOT_TOKEN,
  notesChannelId: process.env.NOTES_CHANNEL_ID,

  // Speech to text: any OpenAI-compatible /audio/transcriptions endpoint.
  // OpenAI by default. For Groq set WHISPER_BASE_URL=https://api.groq.com/openai/v1
  // and WHISPER_MODEL=whisper-large-v3-turbo.
  whisperApiKey: process.env.WHISPER_API_KEY || process.env.OPENAI_API_KEY,
  whisperBaseUrl: (process.env.WHISPER_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
  whisperModel: process.env.WHISPER_MODEL || 'whisper-1',
  whisperLanguage: process.env.WHISPER_LANGUAGE || '', // e.g. "en"; empty = auto-detect

  // Claude writes the minutes. ANTHROPIC_API_KEY is read by the SDK itself.
  claudeModel: process.env.CLAUDE_MODEL || 'claude-opus-5-5',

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
    process.env.ANNOUNCE_TEXT ||
    '🔴 This call is being recorded and transcribed for meeting notes. The minutes will be posted when the call ends.',

  recordingsDir: process.env.RECORDINGS_DIR || '/tmp/voice-notes',
};

export function checkConfig() {
  const missing = [];
  if (!config.discordToken) missing.push('DISCORD_BOT_TOKEN');
  if (!config.notesChannelId) missing.push('NOTES_CHANNEL_ID');
  if (!config.whisperApiKey) missing.push('WHISPER_API_KEY (or OPENAI_API_KEY)');
  if (!process.env.ANTHROPIC_API_KEY) missing.push('ANTHROPIC_API_KEY');
  return missing;
}
