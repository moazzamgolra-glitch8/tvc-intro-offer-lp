# Voice notes bot

The Viral Circle Discord App joins a voice channel when someone joins it, records each speaker separately, and when the channel empties it posts meeting minutes (summary, key points, decisions, action items with owners) to a notes channel, with the full transcript attached as a .txt file.

## How it works

1. The bot logs in with `DISCORD_BOT_TOKEN` and watches voice channels.
2. When a person joins a voice channel, the bot joins too (muted) and posts a recording notice in that channel's chat.
3. Each person's speech is saved as separate clips, so the transcript knows who said what.
4. When the channel has been empty for `EMPTY_GRACE_SECONDS`, the bot leaves, sends each clip to the transcription API, then sends the transcript to Claude for the minutes.
5. The minutes and transcript go to `NOTES_CHANNEL_ID`. Audio is deleted after processing.

The bot records one voice channel per server at a time. If it starts the server busy, it joins the busiest channel.

## Environment variables

| Variable | Required | What it is |
|---|---|---|
| `DISCORD_BOT_TOKEN` | yes | The bot token from the Discord Developer Portal (Bot tab). |
| `NOTES_CHANNEL_ID` | yes | The text channel for minutes. Turn on Developer Mode in Discord, right-click the channel, Copy Channel ID. |
| `ANTHROPIC_API_KEY` | yes | Claude API key from console.anthropic.com. |
| `WHISPER_API_KEY` | yes | API key for speech to text. OpenAI by default (`OPENAI_API_KEY` also works). |
| `WHISPER_BASE_URL` | no | Default `https://api.openai.com/v1`. For Groq use `https://api.groq.com/openai/v1`. |
| `WHISPER_MODEL` | no | Default `whisper-1`. For Groq use `whisper-large-v3-turbo`. |
| `WHISPER_LANGUAGE` | no | Language code like `en` or `ur`. Empty means auto-detect. |
| `CLAUDE_MODEL` | no | Default `claude-opus-5-5`. |
| `MINUTES_LANGUAGE` | no | Language the minutes are written in. Default `English`; Urdu or mixed calls are translated. |
| `RECORD_AUDIO` | no | Default on: posts a voice-quality recording (Ogg Opus, about 7 MB an hour) with the minutes. Set `false` to turn it off. |
| `UPLOAD_LIMIT_MB` | no | The server's Discord upload limit, default `10`. Recordings are split into parts that fit under it. |
| `COPY_NOTES_FROM` | no | One-off test: an older notes channel id. On startup the bot copies its posts from that channel's last call into the notes channel, once. Remove it afterwards. |
| `TEST_POST` | no | One-off test: set to `1` and the bot posts a short test message in the notes channel on startup, once. Remove it afterwards. |
| `VOICE_CHANNEL_IDS` | no | Comma-separated voice channel ids to record. Empty means all. |
| `IGNORE_VOICE_CHANNEL_IDS` | no | Comma-separated voice channel ids never to record. |
| `MAX_TURN_SECONDS` | no | Default 90. One speaker's back-to-back clips are joined up to this length before transcription, to keep requests low on free tiers. |
| `EMPTY_GRACE_SECONDS` | no | Default 20. How long the channel stays empty before the meeting closes. |
| `MIN_MEETING_SECONDS` | no | Default 30. Shorter calls get no minutes. |
| `ANNOUNCE_TEXT` | no | The recording notice posted when the bot joins. |

## End-of-day report reminder

When a teammate posts their time-out in `#etz-attendance-channel` (for example `time out 3am`) and hasn't posted an EOD report in their own channel since their time-in, the bot waits `EOD_GRACE_MINUTES` (default 2) and, if the report still isn't there, tags them in their own channel:

> Hey @Kashaf, you've timed out but your end-of-day report isn't in yet. Please post today's EOD report here in your channel. Thanks!

- A report is any message from that person, since their time-in, whose text contains `EOD` or `end of day`.
- Who gets reminded and where is in `src/eodTeam.js` (Hamza, Kashaf, Zara, Coshaar, Arslan). Moazzam, James and Hayfa don't submit EODs; Aqsa isn't on the team.
- At most one reminder per person per shift.

| Variable | Default | What it is |
|---|---|---|
| `EOD_REMINDERS` | off | `on` posts reminders. `dry-run` only writes to the Railway logs what it would post. |
| `EOD_GRACE_MINUTES` | 2 | Wait after a time-out before checking. |
| `EOD_REMINDER_TEXT` | above | The reminder. `{user}` tags the person, `{name}` is their name. |
| `ATTENDANCE_CHANNEL_ID`, `EOD_CHANNELS`, `EOD_EXEMPT_USER_IDS` | from `src/eodTeam.js` | Override the team setup. `EOD_CHANNELS` is `userId:channelId,userId:channelId`. |
| `EOD_REPORT_CHANNEL_IDS` | none | Extra channels where a report also counts. |
| `EOD_TIME_OUT_PATTERN`, `EOD_TIME_IN_PATTERN`, `EOD_REPORT_PATTERN` | built in | Regular expressions, if the wording people use changes. |

### 5 AM check for missing time-outs

Every day at `EOD_CUTOFF_TIME` (default `05:00` Pakistan time) the bot looks at everyone in `src/eodTeam.js` who posted a time-in that shift but neither a time-out nor an EOD report, and posts in their channel:

> "Hey @Coshaar, you didn't post your time-out today, and your end-of-day report isn't in either. Please post your time-out in #etz-attendance-channel and today's EOD report here in your channel. Thanks!"

People who did post a time-out are left to the reminder above. Anyone with no time-in that day (a day off) is skipped.

| Variable | Default | What it is |
|---|---|---|
| `EOD_CUTOFF_REMINDERS` | off | `on` posts the 5 AM messages. `dry-run` only logs them. |
| `EOD_CUTOFF_TIME` | 05:00 | When the check runs, in the team's time zone. |
| `EOD_UTC_OFFSET_MINUTES` | 300 | The team's time zone (Pakistan, UTC+5). |
| `EOD_CUTOFF_BOTH_TEXT` | above | The message. `{user}` tags the person, `{attendance}` links the attendance channel. |

The reminder needs the **Message Content** intent, which is already on for this bot.

## Discord setup

- Developer Portal: nothing extra. The bot only uses the `Guilds` and `GuildVoiceStates` intents, which need no switch.
- In the server, the bot's role needs **View Channels**, **Connect**, **Send Messages** and **Attach Files** (in the voice channels and the notes channel), and no channel override that removes them.
- Tell your team that calls are recorded. The bot also posts a notice in the voice channel's chat each time it joins.

## Deploy on Railway

1. New Project > Deploy from GitHub repo > `moazzamgolra-glitch8/tvc-intro-offer-lp`.
2. In the service's Settings, set **Root Directory** to `/voice-notes-bot` and the branch to the one holding this folder. Railway then builds from `Dockerfile` (see `railway.json`).
3. In Variables, add the required variables above.
4. Deploy. The logs should show `Logged in as ...`. No public domain or port is needed.

## Run locally

```bash
cd voice-notes-bot
npm install
DISCORD_BOT_TOKEN=... NOTES_CHANNEL_ID=... ANTHROPIC_API_KEY=... WHISPER_API_KEY=... npm start
```

Needs Node 22.12+ and ffmpeg on the PATH.

## Known limits

- Discord doesn't officially support bots receiving voice. The `@discordjs/voice` library makes it work, including Discord's newer end-to-end voice encryption (DAVE), but a Discord change can break it until the library updates.
- Only one bot can be in a server's voice at a time per bot account, so one call per server is recorded at once.

### Working days only

Both reminders go out only for shifts that start Monday to Friday (by the time-in, on the
team's clock). A Friday shift that ends after midnight still counts, so the Saturday 5 AM
check covers Friday. Change the days with `EOD_WORK_DAYS` (0 = Sunday ... 6 = Saturday,
default `1,2,3,4,5`).

When the bot starts up within `EOD_CUTOFF_CATCHUP_HOURS` (default 12) after a cutoff it
missed, it runs that check then. The bot looks in each person's channel for its own earlier
reminder, so a restart never sends the same reminder twice.
