import { AttachmentBuilder } from 'discord.js';

// One-off test helper: copies the bot's posts from the most recent call in an
// older notes channel (COPY_NOTES_FROM) into the current notes channel, so you
// can check the bot can post there without holding a new call. It skips the
// copy if the newest posts in the notes channel already include it, so a
// restart doesn't post it twice. Remove COPY_NOTES_FROM afterwards.
const HEADER = '🧪 Test copy of the last call notes from the old notes channel';

export async function copyLastNotes(client, fromId, toId, log) {
  const from = await client.channels.fetch(fromId);
  const to = await client.channels.fetch(toId);
  if (!from?.isTextBased() || !to?.isTextBased()) throw new Error('channel is not a text channel');

  const recent = await from.messages.fetch({ limit: 50 });
  const mine = [...recent.values()]
    .filter((m) => m.author.id === client.user.id)
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  if (!mine.length) return log(`copy: no bot posts found in #${from.name}`);

  // The last call's posts: the minutes and recordings sent within a few
  // minutes of the bot's newest post.
  const newest = mine[mine.length - 1].createdTimestamp;
  const batch = mine.filter((m) => newest - m.createdTimestamp <= 5 * 60 * 1000 && !m.content.startsWith(HEADER));

  const existing = await to.messages.fetch({ limit: 20 });
  const stamp = `${HEADER} (#${from.name}, ${new Date(batch[0].createdTimestamp).toISOString().slice(0, 16).replace('T', ' ')} UTC)`;
  if ([...existing.values()].some((m) => m.author.id === client.user.id && m.content === stamp)) {
    return log(`copy: already copied to #${to.name}; remove COPY_NOTES_FROM`);
  }

  await to.send({ content: stamp, allowedMentions: { parse: [] } });
  for (const m of batch) {
    const files = [];
    for (const a of m.attachments.values()) {
      const res = await fetch(a.url);
      if (!res.ok) throw new Error(`could not download ${a.name}: ${res.status}`);
      files.push(new AttachmentBuilder(Buffer.from(await res.arrayBuffer()), { name: a.name }));
    }
    await to.send({ content: m.content || undefined, files, allowedMentions: { parse: [] } });
  }
  log(`copy: posted ${batch.length} message(s) from #${from.name} to #${to.name}`);
}

// One-off test: posts a short message in the notes channel to show the bot can
// post there. Skips it if the same message is among the channel's newest
// posts, so a restart doesn't post it twice. Remove TEST_POST afterwards.
const TEST_TEXT = '✅ Test message from the voice notes bot: it can post in this channel. Meeting minutes and call recordings will appear here.';

export async function postTestMessage(client, toId, log) {
  const to = await client.channels.fetch(toId);
  const existing = await to.messages.fetch({ limit: 20 });
  if ([...existing.values()].some((m) => m.author.id === client.user.id && m.content === TEST_TEXT)) {
    return log(`test post: already in #${to.name}; remove TEST_POST`);
  }
  await to.send({ content: TEST_TEXT, allowedMentions: { parse: [] } });
  log(`test post: posted in #${to.name}`);
}
