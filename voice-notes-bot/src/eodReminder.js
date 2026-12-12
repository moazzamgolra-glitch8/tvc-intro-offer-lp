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

// The weekday (0 = Sunday) of `ts` on the team's local clock.
export function localWeekday(ts) {
  return new Date(ts + config.eod.utcOffsetMinutes * 60000).getUTCDay();
}

// Shifts run from the afternoon past midnight, so a shift belongs to the day it
// started on: the time-in, or a few hours before a late-night time-out.
export function isWorkShift(shiftStartTs) {
  return config.eod.workDays.includes(localWeekday(shiftStartTs));
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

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

  // Their EOD report since `since`, in their own channel or a shared EOD channel.
  async findReport(guild, userId, since) {
    const channelIds = [config.eod.channels[userId], ...config.eod.extraReportChannelIds];
    for (const id of new Set(channelIds)) {
      const ch = guild.channels.cache.get(id) ?? (await guild.channels.fetch(id).catch(() => null));
      if (!ch?.isTextBased?.()) continue;
      const msgs = await messagesSince(ch, since);
      const report = msgs.find((m) => m.author.id === userId && isEodReport(m));
      if (report) return report;
    }
    return null;
  }

  // True when the bot already posted a reminder (text starting like `template`)
  // tagging this person in their channel since `since`. Survives restarts.
  async alreadySent(guild, userId, template, since) {
    const ch = guild.channels.cache.get(config.eod.channels[userId]);
    if (!ch?.isTextBased?.()) return false;
    const marker = template.split('{user}').pop().slice(0, 40).trim();
    const msgs = await messagesSince(ch, since);
    return msgs.some(
      (m) => m.author.id === this.client.user?.id && m.content.includes(`<@${userId}>`) && m.content.includes(marker),
    );
  }

  async post(guild, userId, template, mode, label) {
    const channelId = config.eod.channels[userId];
    const target = guild.channels.cache.get(channelId);
    const member = await guild.members.fetch(userId).catch(() => null);
    const name = member?.displayName ?? userId;
    const text = template
      .replaceAll('{user}', `<@${userId}>`)
      .replaceAll('{name}', name)
      .replaceAll('{attendance}', `<#${config.eod.attendanceChannelId}>`);
    if (mode !== 'on') return this.log(`${label} (dry run): would post in #${target?.name ?? channelId}: ${text}`);
    if (!target) return this.log(`${label}: channel for ${name} not visible to the bot; no reminder`);
    await target.send({ content: text, allowedMentions: { users: [userId] } });
    this.log(`${label}: reminded ${name} in #${target.name}`);
  }

  // ---- The daily cutoff check (default 5 AM PKT) ----
  // Anyone who timed in this shift but posted neither a time-out nor an EOD
  // report gets one message about both.

  cutoffEnabled() {
    return config.eod.cutoffMode !== 'off' && !!config.eod.attendanceChannelId;
  }

  msUntilCutoff(now = Date.now()) {
    const [h, m] = config.eod.cutoffTime.split(':').map(Number);
    const utcMinutes = (((h * 60 + (m || 0) - config.eod.utcOffsetMinutes) % 1440) + 1440) % 1440;
    const next = new Date(now);
    next.setUTCHours(Math.floor(utcMinutes / 60), utcMinutes % 60, 0, 0);
    if (next.getTime() <= now) next.setUTCDate(next.getUTCDate() + 1);
    return next.getTime() - now;
  }

  // The most recent cutoff time at or before `now`.
  lastCutoff(now = Date.now()) {
    return now + this.msUntilCutoff(now) - 24 * HOUR;
  }

  // On start-up, run a cutoff check that was missed (the bot was off or not
  // yet deployed at the cutoff). People already messaged are not messaged again.
  async catchUpCutoff(guild, now = Date.now()) {
    if (!this.cutoffEnabled()) return;
    const last = this.lastCutoff(now);
    if (now - last > config.eod.cutoffCatchUpHours * HOUR) return;
    this.log(`EOD cutoff check: catching up the ${config.eod.cutoffTime} check from ${Math.round((now - last) / 60000)} min ago`);
    await this.runCutoff(guild, last);
  }

  scheduleCutoff(guild) {
    if (!this.cutoffEnabled()) return this.log('EOD cutoff check: off');
    clearTimeout(this.cutoffTimer);
    const wait = this.msUntilCutoff();
    this.log(`EOD cutoff check: ${config.eod.cutoffMode}; next run at ${config.eod.cutoffTime} local, in ${Math.round(wait / 60000)} min`);
    this.cutoffTimer = setTimeout(async () => {
      await this.runCutoff(guild).catch((err) => this.log(`EOD cutoff check failed: ${err.message}`));
      this.scheduleCutoff(guild);
    }, wait);
  }

  // `cutoff` is the cutoff moment being checked (now, or an earlier missed one).
  async runCutoff(guild, cutoff = Date.now()) {
    const att = guild.channels.cache.get(config.eod.attendanceChannelId);
    if (!att) return this.log('EOD cutoff: attendance channel not visible to the bot');
    const since = cutoff - config.eod.maxShiftHours * HOUR;
    const recent = await messagesSince(att, since); // newest first, up to now
    for (const userId of Object.keys(config.eod.channels)) {
      if (config.eod.exemptUserIds.includes(userId)) continue;
      const mine = recent.filter((m) => m.author.id === userId);
      const timeIn = mine.find((m) => m.createdTimestamp <= cutoff && matches(config.eod.timeInPattern, m.content));
      if (!timeIn) continue; // didn't work this shift
      if (!isWorkShift(timeIn.createdTimestamp)) {
        this.log(`Cutoff: ${userId} worked a ${DAY_NAMES[localWeekday(timeIn.createdTimestamp)]} shift; weekends are skipped`);
        continue;
      }
      const timedOut = mine.some(
        (m) => m.createdTimestamp > timeIn.createdTimestamp && matches(config.eod.timeOutPattern, m.content),
      );
      if (timedOut) continue; // the time-out reminder already covers them
      const report = await this.findReport(guild, userId, timeIn.createdTimestamp);
      if (report) continue; // only people missing both get the 5 AM message
      if (await this.alreadySent(guild, userId, config.eod.cutoffBothText, timeIn.createdTimestamp)) continue;
      await this.post(guild, userId, config.eod.cutoffBothText, config.eod.cutoffMode, 'Cutoff (no time-out, no EOD)');
    }
  }

  async check(timeOut) {
    const userId = timeOut.author.id;
    const name = timeOut.member?.displayName ?? timeOut.author.username;
    const guild = timeOut.guild;
    const since = await this.shiftStart(timeOut);
    if (!isWorkShift(since)) {
      return this.log(`EOD: ${name} timed out of a ${DAY_NAMES[localWeekday(since)]} shift; weekends are skipped`);
    }

    const report = await this.findReport(guild, userId, since);
    if (report) return this.log(`EOD: ${name} posted a report in #${report.channel.name}; no reminder`);

    // One reminder per shift, even if they post their time-out twice.
    if (
      Date.now() - (this.remindedAt.get(userId) ?? 0) < 8 * HOUR ||
      (await this.alreadySent(guild, userId, config.eod.reminderText, since))
    ) {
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
