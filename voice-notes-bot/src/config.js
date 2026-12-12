import { EOD_TEAM } from './eodTeam.js';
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

function pattern(name, fallback) {
  try {
    return env[name] ? new RegExp(env[name], 'i') : fallback;
  } catch {
    console.error(`${name} is not a valid pattern; using the default`);
    return fallback;
  }
}

// "userId:channelId, userId:channelId" -> { userId: channelId }
function pairs(name) {
  const out = {};
  for (const item of list(name)) {
    const [user, channel] = item.split(':').map((s) => s.trim());
    if (user && channel) out[user] = channel;
  }
  return out;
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

  // End-of-day report reminders (see README). Off unless EOD_REMINDERS is set.
  eod: {
    // off = do nothing; dry-run = only log what it would post; on = post.
    mode: /^(on|dry-run)$/i.test(env.EOD_REMINDERS || '') ? env.EOD_REMINDERS.toLowerCase() : 'off',
    attendanceChannelId: env.ATTENDANCE_CHANNEL_ID || EOD_TEAM.attendanceChannelId,
    channels: env.EOD_CHANNELS ? pairs('EOD_CHANNELS') : EOD_TEAM.channels,
    exemptUserIds: env.EOD_EXEMPT_USER_IDS ? list('EOD_EXEMPT_USER_IDS') : EOD_TEAM.exemptUserIds,
    extraReportChannelIds: list('EOD_REPORT_CHANNEL_IDS'),
    // Wait this long after a time-out before checking, in case the report comes right after it.
    graceMinutes: env.EOD_GRACE_MINUTES !== undefined && Number.isFinite(Number(env.EOD_GRACE_MINUTES)) ? Math.max(0, Number(env.EOD_GRACE_MINUTES)) : 2,
    maxShiftHours: num('EOD_MAX_SHIFT_HOURS', 16),
    minReportChars: Number(env.EOD_MIN_REPORT_CHARS) || 0,
    countVoiceNotes: /^(1|true|yes|on)$/i.test(env.EOD_COUNT_VOICE_NOTES || ''),
    timeOutPattern: pattern(
      'EOD_TIME_OUT_PATTERN',
      /\b(time\s*-?\s*out|timing\s*out|timed\s*out|clock(ed|ing)?\s*out|log(ged|ging)?\s*(out|off)|signing\s*off)\b/i,
    ),
    timeInPattern: pattern('EOD_TIME_IN_PATTERN', /\b(time\s*-?\s*in|clock(ed|ing)?\s*in|log(ged|ging)?\s*in)\b/i),
    reportPattern: pattern('EOD_REPORT_PATTERN', /\b(eod|e\.o\.d|end\s*of\s*(the\s*)?day|daily\s*report)\b/i),
    // Daily cutoff check for people who never posted a time-out (on | dry-run | off).
    cutoffMode: /^(on|dry-run)$/i.test(env.EOD_CUTOFF_REMINDERS || '') ? env.EOD_CUTOFF_REMINDERS.toLowerCase() : 'off',
    cutoffTime: /^\d{1,2}(:\d{2})?$/.test(env.EOD_CUTOFF_TIME || '') ? env.EOD_CUTOFF_TIME : '05:00',
    // The team's time zone as minutes from UTC. Pakistan is UTC+5 all year.
    // Working days by the day the shift started (0 = Sunday ... 6 = Saturday).
    // Default Monday to Friday: a Friday shift that ends after midnight still counts.
    workDays: (env.EOD_WORK_DAYS || '1,2,3,4,5').split(',').map((d) => Number(d.trim())).filter((d) => d >= 0 && d <= 6),
    // After a restart, run a cutoff check that was missed within this many hours.
    cutoffCatchUpHours: num('EOD_CUTOFF_CATCHUP_HOURS', 12),
    utcOffsetMinutes: Number.isFinite(Number(env.EOD_UTC_OFFSET_MINUTES)) && env.EOD_UTC_OFFSET_MINUTES ? Number(env.EOD_UTC_OFFSET_MINUTES) : 300,
    cutoffBothText:
      env.EOD_CUTOFF_BOTH_TEXT ||
      "Hey {user}, you didn't post your time-out today, and your end-of-day report isn't in either. Please post your time-out in {attendance} and today's EOD report here in your channel. Thanks!",
    reminderText:
      env.EOD_REMINDER_TEXT ||
      "Hey {user}, you've timed out but your end-of-day report isn't in yet. Please post today's EOD report here in your channel. Thanks!",
  },
};

export function checkConfig() {
  const missing = [];
  if (!config.discordToken) missing.push('DISCORD_BOT_TOKEN');
  if (!config.notesChannelId) missing.push('NOTES_CHANNEL_ID');
  if (!config.whisperApiKey) missing.push('WHISPER_API_KEY (or OPENAI_API_KEY)');
  if (!env.ANTHROPIC_API_KEY) missing.push('ANTHROPIC_API_KEY');
  return missing;
}
