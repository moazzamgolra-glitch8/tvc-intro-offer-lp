import Anthropic from '@anthropic-ai/sdk';
import { config } from './config.js';

const client = new Anthropic(); // reads ANTHROPIC_API_KEY

const SYSTEM = (language) => `You write meeting minutes from a Discord voice call transcript.
Each transcript line is "[mm:ss] Speaker: words". Speech-to-text makes mistakes, so read past obvious mishearings, and never invent anything that was not said.

The call may be in Urdu, English or a mix of both, and the transcript may show Urdu in Urdu script, Hindi script or Roman letters. Understand it all, and write the minutes in ${language}, translating as you go. Keep names, brands and product names as they were said.

Write the minutes in Discord markdown, using exactly these sections:

**Summary**
Two to four sentences on what the call was about and where it landed.

**Key points**
Bullets of what was discussed, each naming who raised it.

**Decisions**
Bullets of what was agreed, with who agreed. Write "None recorded." if there were none.

**Action items**
Bullets in the form "- [ ] Owner: task (due date if one was said)". Use the speaker's name as owner. Write "None recorded." if there were none.

**Open questions**
Bullets of anything left unresolved. Leave this section out if there were none.

Keep the whole thing under 1,800 words. Do not add a title or any text before Summary.`;

export async function writeMinutes({ transcript, channelName, startedAt, durationMin, speakers }) {
  const header =
    `Voice channel: #${channelName}\n` +
    `Started: ${startedAt.toISOString()}\n` +
    `Length: about ${durationMin} minutes\n` +
    `Speakers: ${speakers.join(', ')}\n\n` +
    `Transcript:\n${transcript}`;

  const stream = client.beta.messages.stream({
    model: config.claudeModel,
    max_tokens: 16000,
    output_config: { effort: 'medium' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: SYSTEM(config.minutesLanguage),
    messages: [{ role: 'user', content: header }],
  });
  const message = await stream.finalMessage();

  if (message.stop_reason === 'refusal') {
    throw new Error('Claude declined to write minutes for this transcript.');
  }
  const text = message.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim();
  if (!text) throw new Error('Claude returned no text.');
  return text;
}
