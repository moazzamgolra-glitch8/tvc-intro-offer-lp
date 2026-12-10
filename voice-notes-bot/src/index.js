import { ChannelType, Client, Events, GatewayIntentBits } from 'discord.js';
import { generateDependencyReport } from '@discordjs/voice';
import { checkConfig, config } from './config.js';
import { MeetingSession } from './recorder.js';

const missing = checkConfig();
if (missing.length) {
  console.error(`Missing environment variables: ${missing.join(', ')}`);
  console.error('Add them in Railway > your service > Variables, then redeploy.');
  process.exit(1);
}

console.log(generateDependencyReport());

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

const sessions = new Map(); // guildId -> MeetingSession
const emptyTimers = new Map(); // guildId -> timeout
let shuttingDown = false;

function log(guildId, msg) {
  console.log(`[${new Date().toISOString()}] [${guildId}] ${msg}`);
}

function humansIn(channel) {
  return channel.members.filter((m) => !m.user.bot).size;
}

function allowed(channel) {
  if (!channel) return false;
  if (config.ignoreChannelIds.includes(channel.id)) return false;
  if (config.voiceChannelIds.length && !config.voiceChannelIds.includes(channel.id)) return false;
  if (channel.guild.afkChannelId === channel.id) return false;
  return true;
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
    (c) => c.type === ChannelType.GuildVoice && allowed(c) && humansIn(c) > 0,
  );
  const busiest = candidates.sort((a, b) => humansIn(b) - humansIn(a)).first();
  if (busiest) await startSession(busiest);
}

client.once(Events.ClientReady, async (c) => {
  console.log(`Logged in as ${c.user.tag}; in ${c.guilds.cache.size} server(s)`);
  for (const guild of c.guilds.cache.values()) {
    await joinBusiestChannel(guild).catch((err) => log(guild.id, err.message));
  }
});

client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
  const member = newState.member || oldState.member;
  if (!member || member.user.bot) return;
  const guildId = newState.guild.id;
  const session = sessions.get(guildId);

  // Someone joined (or moved into) a voice channel.
  if (newState.channelId && newState.channelId !== oldState.channelId) {
    if (session) {
      if (newState.channelId === session.channel.id) scheduleEndIfEmpty(guildId);
    } else if (newState.channel?.type === ChannelType.GuildVoice && allowed(newState.channel)) {
      log(guildId, `${member.displayName} joined #${newState.channel.name}; starting recording`);
      await startSession(newState.channel);
    }
  }

  // Someone left (or moved out of) the channel being recorded.
  if (session && oldState.channelId === session.channel.id && newState.channelId !== session.channel.id) {
    scheduleEndIfEmpty(guildId);
  }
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
