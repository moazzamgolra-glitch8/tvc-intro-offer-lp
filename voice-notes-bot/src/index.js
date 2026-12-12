import { ChannelType, Client, Events, GatewayIntentBits, PermissionFlagsBits } from 'discord.js';
import { copyLastNotes, postTestMessage } from './copyNotes.js';
import { generateDependencyReport } from '@discordjs/voice';
import { checkConfig, config } from './config.js';
import { MeetingSession } from './recorder.js';
import { EodReminder } from './eodReminder.js';

const missing = checkConfig();
if (missing.length) {
  console.error(`Missing environment variables: ${missing.join(', ')}`);
  console.error('Add them in Railway > your service > Variables, then redeploy.');
  process.exit(1);
}

console.log(generateDependencyReport());

// Reading attendance and EOD posts needs the message intents; Message Content
// must also be switched on in the Developer Portal (Bot tab).
const eodOn = config.eod.mode !== 'off' || config.eod.cutoffMode !== 'off';
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    ...(eodOn ? [GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] : []),
  ],
});
const eod = new EodReminder(client, (m) => console.log(`[${new Date().toISOString()}] ${m}`));

const sessions = new Map(); // guildId -> MeetingSession
const emptyTimers = new Map(); // guildId -> timeout
let shuttingDown = false;

function log(guildId, msg) {
  console.log(`[${new Date().toISOString()}] [${guildId}] ${msg}`);
}

function humansIn(channel) {
  return channel.members.filter((m) => !m.user.bot).size;
}

const VOICE_TYPES = [ChannelType.GuildVoice, ChannelType.GuildStageVoice];
const NEEDED = ['ViewChannel', 'Connect'];

function isVoice(channel) {
  return !!channel && VOICE_TYPES.includes(channel.type);
}

// Returns null when the bot may record here, otherwise the reason it won't.
function skipReason(channel) {
  if (!channel) return 'no channel';
  if (!isVoice(channel)) return `not a voice channel (type ${channel.type})`;
  if (config.ignoreChannelIds.includes(channel.id)) return 'listed in IGNORE_CHANNEL_IDS';
  if (config.voiceChannelIds.length && !config.voiceChannelIds.includes(channel.id)) return 'not in VOICE_CHANNEL_IDS';
  if (channel.guild.afkChannelId === channel.id) return 'it is the AFK channel';
  const me = channel.guild.members.me;
  const perms = me && channel.permissionsFor(me);
  const lacking = perms ? NEEDED.filter((p) => !perms.has(PermissionFlagsBits[p])) : NEEDED;
  if (lacking.length) return `the bot lacks ${lacking.join(' and ')} there`;
  return null;
}

function allowed(channel) {
  return skipReason(channel) === null;
}

async function startSession(channel) {
  const guildId = channel.guild.id;
  if (shuttingDown || sessions.has(guildId)) return;
  const session = new MeetingSession(channel, (m) => log(guildId, m));
  sessions.set(guildId, session);
  session.onDisconnected = () => endSession(guildId);
  try {
    await session.start();
  } catch (err) {
    log(guildId, `could not join #${channel.name}: ${err.message}`);
    sessions.delete(guildId);
    try {
      session.connection?.destroy();
    } catch {}
  }
}

async function endSession(guildId) {
  clearTimeout(emptyTimers.get(guildId));
  emptyTimers.delete(guildId);
  const session = sessions.get(guildId);
  if (!session) return;
  sessions.delete(guildId);
  await session.finish(client);
  // Someone may be waiting in another channel; pick them up.
  const guild = client.guilds.cache.get(guildId);
  if (guild && !shuttingDown) await joinBusiestChannel(guild);
}

function scheduleEndIfEmpty(guildId) {
  const session = sessions.get(guildId);
  if (!session) return;
  const channel = session.guild.channels.cache.get(session.channel.id);
  if (channel && humansIn(channel) > 0) {
    clearTimeout(emptyTimers.get(guildId));
    emptyTimers.delete(guildId);
    return;
  }
  if (emptyTimers.has(guildId)) return;
  log(guildId, `#${session.channel.name} is empty; closing in ${config.emptyGraceSeconds}s unless someone rejoins`);
  emptyTimers.set(
    guildId,
    setTimeout(() => endSession(guildId), config.emptyGraceSeconds * 1000),
  );
}

async function joinBusiestChannel(guild) {
  if (sessions.has(guild.id)) return;
  const candidates = guild.channels.cache.filter(
    (c) => isVoice(c) && allowed(c) && humansIn(c) > 0,
  );
  const busiest = candidates.sort((a, b) => humansIn(b) - humansIn(a)).first();
  if (busiest) await startSession(busiest);
}

client.once(Events.ClientReady, async (c) => {
  console.log(`Logged in as ${c.user.tag}; in ${c.guilds.cache.size} server(s)`);
  for (const guild of c.guilds.cache.values()) {
    const voice = guild.channels.cache.filter((ch) => isVoice(ch));
    log(guild.id, `${guild.name}: ${voice.size} voice channel(s) visible to the bot`);
    for (const ch of voice.values()) {
      const why = skipReason(ch);
      log(guild.id, `  #${ch.name}: ${why ? `skipped, ${why}` : 'will record'}`);
    }
    const notes = guild.channels.cache.get(config.notesChannelId);
    if (notes) log(guild.id, `notes channel: #${notes.name}`);
    eod.describe(guild);
    eod.scheduleCutoff(guild);
    eod.catchUpCutoff(guild).catch((err) => console.error('EOD cutoff catch-up failed:', err));
    if (config.copyNotesFrom && notes) {
      await copyLastNotes(c, config.copyNotesFrom, config.notesChannelId, (m) => log(guild.id, m)).catch((err) =>
        log(guild.id, `copy failed: ${err.message}`),
      );
    }
    if (config.testPost && notes) {
      await postTestMessage(c, config.notesChannelId, (m) => log(guild.id, m)).catch((err) =>
        log(guild.id, `test post failed: ${err.message}`),
      );
    }
    await joinBusiestChannel(guild).catch((err) => log(guild.id, err.message));
  }
});

client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
  const member = newState.member || oldState.member;
  const guildId = newState.guild.id;
  log(guildId, `voice update: ${member?.displayName ?? newState.id} ${oldState.channelId ?? '-'} -> ${newState.channelId ?? '-'}`);
  if (!member || member.user.bot) return;
  const session = sessions.get(guildId);

  // Someone joined (or moved into) a voice channel.
  if (newState.channelId && newState.channelId !== oldState.channelId) {
    if (session) {
      if (newState.channelId === session.channel.id) scheduleEndIfEmpty(guildId);
    } else {
      const why = skipReason(newState.channel);
      if (why) {
        log(guildId, `${member.displayName} joined #${newState.channel?.name ?? newState.channelId}; not recording: ${why}`);
      } else {
        log(guildId, `${member.displayName} joined #${newState.channel.name}; starting recording`);
        await startSession(newState.channel);
      }
    }
  }

  // Someone left (or moved out of) the channel being recorded.
  if (session && oldState.channelId === session.channel.id && newState.channelId !== session.channel.id) {
    scheduleEndIfEmpty(guildId);
  }
});

client.on(Events.MessageCreate, (message) => {
  eod.onMessage(message).catch((err) => console.error('EOD reminder error:', err));
});

client.on(Events.Error, (err) => console.error('discord client error:', err));
process.on('unhandledRejection', (err) => console.error('unhandled rejection:', err));

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received; finishing open meetings before exit`);
  await Promise.allSettled([...sessions.keys()].map((id) => endSession(id)));
  client.destroy();
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

client.login(config.discordToken);
