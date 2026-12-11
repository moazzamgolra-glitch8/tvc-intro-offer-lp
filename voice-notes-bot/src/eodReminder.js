// End-of-day report reminder.
// When a teammate posts their time-out in the attendance channel and hasn't
// posted an EOD report since their time-in, the bot tags them in their own
// channel and asks for it.
import { config } from './config.js';

const HOUR = 60 * 60 * 1000;

function matches(re, text) {
  return re.test(String(text || ''));
}

// Messages in `channel` newer than `since`, newest first, paging back as needed.
async function messagesSince(channel, since, maxPages = 5) {
  const out = [];
  let before;
  for (let page = 0; page < maxPages; page++) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (!batch.size) break;
    for (const m of batch.values()) {
      if (m.createdTimestamp < since) return out;
      out.push(m);
    }
    before = batch.last().id;
  }
  return out;
}

// True when a message looks like an EOD report: its text names one, or it is a
// voice message / file posted with a short caption that names one.
export function isEodReport(message) {
  const text = [message.content, ...message.embeds.map((e) => `${e.title ?? ''} ${e.description ?? ''}`)].join(' ');
  if (matches(config.eod.reportPattern, text)) return true;
  // A long written report with no heading still counts when the setting allows it.
  if (config.eod.minReportChars && text.trim().length >= config.eod.minReportChars) return true;
  // Voice messages: Discord flags them (1 << 13); count them only if allowed.
  if (config.eod.countVoiceNotes && message.flags?.has?.(1 << 13)) return true;
  return false;
}

export class EodReminder {
  constructor(client, log) {
    this.client = client;
    this.log = log;
    this.pending = new Map(); // userId -> timeout
    this.remindedAt = new Map(); // userId -> time of last reminder
  }

  enabled() {
    return config.eod.mode !== 'off' && !!config.eod.attendanceChannelId;
  }

  describe(guild) {
    if (!this.enabled()) return this.log('EOD reminders: off');
    const att = guild.channels.cache.get(config.eod.attendanceChannelId);
    this.log(`EOD reminders: ${config.eod.mode}; attendance channel #${att?.name ?? config.eod.attendanceChannelId}`);
    for (const [userId, channelId] of Object.entries(config.eod.channels)) {
      const ch = guild.channels.cache.get(channelId);
      const exempt = config.eod.exemptUserIds.includes(userId) ? ' (exempt)' : '';
      this.log(`  ${userId} -> #${ch?.name ?? `${channelId} (not visible to the bot)`}${exempt}`);
    }
  }

  async onMessage(message) {
    if (!this.enabled() || message.author.bot) return;
    if (message.channelId !== config.eod.attendanceChannelId) return;
    if (!matches(config.eod.timeOutPattern, message.content)) return;
    const userId = message.author.id;
    const name = message.member?.displayName ?? message.author.username;
    if (config.eod.exemptUserIds.includes(userId)) return this.log(`EOD: ${name} timed out; exempt`);
    if (!config.eod.channels[userId]) return this.log(`EOD: ${name} (${userId}) timed out; no channel mapped, skipped`);

    clearTimeout(this.pending.get(userId));
    const wait = config.eod.graceMinutes * 60 * 1000;
    this.log(`EOD: ${name} timed out; checking for a report${wait ? ` in ${config.eod.graceMinutes} min` : ''}`);
    this.pending.set(
      userId,
      setTimeout(() => {
        this.pending.delete(userId);
        this.check(message).catch((err) => this.log(`EOD check failed for ${name}: ${err.message}`));
      }, wait),
    );
  }

  // The start of this shift: the person's latest time-in before the time-out,
  // or a fixed look-back when no time-in was posted.
  async shiftStart(timeOut) {
    const fallback = timeOut.createdTimestamp - config.eod.maxShiftHours * HOUR;
    const recent = await messagesSince(timeOut.channel, fallback);
    const timeIn = recent.find(
      (m) =>
        m.author.id === timeOut.author.id &&
        m.createdTimestamp < timeOut.createdTimestamp &&
        matches(config.eod.timeInPattern, m.content),
    );
    return timeIn ? timeIn.createdTimestamp : fallback;
  }

  async check(timeOut) {
    const userId = timeOut.author.id;
    const name = timeOut.member?.displayName ?? timeOut.author.username;
    const guild = timeOut.guild;
    const since = await this.shiftStart(timeOut);

    // Look for a report in their own channel, plus any shared EOD channels.
    const channelIds = [config.eod.channels[userId], ...config.eod.extraReportChannelIds];
    for (const id of new Set(channelIds)) {
      const ch = guild.channels.cache.get(id) ?? (await guild.channels.fetch(id).catch(() => null));
      if (!ch?.isTextBased?.()) continue;
      const msgs = await messagesSince(ch, since);
      const report = msgs.find((m) => m.author.id === userId && isEodReport(m));
      if (report) return this.log(`EOD: ${name} posted a report in #${ch.name}; no reminder`);
    }

    // One reminder per shift, even if they post their time-out twice.
    if (Date.now() - (this.remindedAt.get(userId) ?? 0) < 8 * HOUR) {
      return this.log(`EOD: ${name} was already reminded this shift`);
    }
    const target = guild.channels.cache.get(config.eod.channels[userId]);
    const text = config.eod.reminderText.replaceAll('{user}', `<@${userId}>`).replaceAll('{name}', name);
    if (config.eod.mode !== 'on') {
      return this.log(`EOD (dry run): would post in #${target?.name ?? config.eod.channels[userId]}: ${text}`);
    }
    if (!target) return this.log(`EOD: channel for ${name} not visible to the bot; no reminder`);
    await target.send({ content: text, allowedMentions: { users: [userId] } });
    this.remindedAt.set(userId, Date.now());
    this.log(`EOD: reminded ${name} in #${target.name}`);
  }
}
