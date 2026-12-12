# TVC Operating System: data guide for outside writers

For the hourly Discord sync, which writes `company-snapshot.json` straight into the
OS artifact's database (artifact slug `e9d38ced-c5c2-4fc1-8bb9-84ba9835b317`).

## Who can write

- Only the owner's identity can write the collections below (`tasks`, `meetings`,
  `attendance`, `activity`, `comments`, `members`, `spaces`, `seats`, `claims`).
- Never write under `w/`, `seats/`, `claims/` or `games/`. `w/<uid>/...` are each
  teammate's private copies; the owner's open OS page builds them from the
  canonical docs. A teammate sees new data only after the owner opens the OS.
- `members` and `spaces` are read-only for the sync.
- Every change to an existing doc is an `update` with `ifVersion`. Pause about 2s
  between large batches.

## Ids

- Members: `m_moazzam` (owner), `m_hayfa`, `m_james`, `m_hamza`, `m_coshaar`,
  `m_kashaf`, `m_zara`, `m_arslan`. Discord user id to member:
  274835445257338881 m_james, 1012722423185014834 m_arslan,
  1136226677911986198 m_moazzam, 1153631132563288104 m_zara,
  1197442048496767016 m_coshaar, 1408860548858380450 m_hayfa,
  1441516326513414205 m_kashaf, 1519657575740866633 m_hamza.
- Existing hand-made ids stay as they are: `s01`-`s28`, `t01`-`t06`, `t21`,
  `l01`, `d01`-`d11`, `md01`-`md07`. Match a snapshot item to one of these first
  by its `srcKey` (`channel|date_asked`), then by exact title.
- New docs: `dc_` + first 10 hex chars of sha1 of the parts joined with `|`:
  - open task: `channel|date_asked|title`
  - done item: `done|item|when`
  - meeting: `meet|date|channel`
- Attendance: `<memberId>_<shift_date>` (shift_date is the PKT date the shift
  started; a shift past midnight keeps its start date).

## tasks/{id}

```
{ title, desc, status: "todo"|"progress"|"review"|"blocked"|"done",
  priority: "urgent"|"high"|"normal"|"low", assignees: [memberId], waitingOn: memberId|"",
  space: spaceId, due: "YYYY-MM-DD"|"", tags: [text], subtasks: [{id, t, d, a?}], cc: 0,
  source, srcKey, discordStatus, syncAt, createdBy, createdAt, updatedAt, doneAt }
```

## meetings/{id}

```
{ title, date: "YYYY-MM-DD", time: "HH:MM", kind: "Call"|"Meeting", attendees: [memberId],
  summary, decisions: [text], minutes, actions: [{t, who: memberId, task?: taskId}],
  by, createdAt, source, syncAt }
```

Teammates only see meetings they are listed in, as the summary plus their own
actions, so list only people who joined.

## attendance/{memberId_date}  (owner-only page)

```
{ member, date, in: "HH:MM", out: "HH:MM"|"", brk: minutes, breaks: [{s, e}],
  note, noOut: bool, asWritten: [raw lines], source, syncAt,
  eod?: { posted, heading, items: [text], channel }, eodMissing?: true }
```

- Times are PKT, 24-hour. A live shift: `out` "" and `noOut` false. An open break
  has `e` "". Set `noOut` true only once the shift has clearly ended with no
  time-out posted.
- `eod` holds the end-of-day report posted for that shift; `eodMissing` marks a
  finished shift with none.

## Keep edits made in the OS

On a doc whose `updatedAt` is later than its `syncAt`, someone changed it in the
OS. Then update only `source`, `discordStatus`, `syncAt`, `srcKey` (and `desc`
if unchanged by hand). Never overwrite `status`, `assignees`, `subtasks`, `due`,
`priority` or comments there. Don't delete docs the snapshot no longer lists.

## Meeting minutes become tasks (his ask, Dec 12)

The voice-notes bot posts minutes in #meeting-notes. On each sync run:

1. Save or update the meeting under `meetings/` (summary, decisions, minutes,
   attendees who joined, `actions: [{t, who}]`).
2. For each action item, look for an existing open task that is about the same
   thing (same owner and same subject; titles need not match).
   - If one exists: add the new context to the end of its `desc` as
     `From the <meeting title> call, <date>: <what was said>`, set `syncAt`, and
     link it with `task: <taskId>` on that action. Don't change its status,
     assignees, due or priority.
   - If none exists: create a task (`dc_` id from `minutes|<date>|<action text>`),
     assigned to the action's owner, `source` naming the meeting, and link it the
     same way.
3. Never create a second task for an action that already has a `task` link.
4. Leave out anything on the leave-out list below.

## Who sees what (set in the page, not by the sync)

- Moazzam (owner): everything.
- Hayfa (co-founder): every task except Moazzam's own, all meetings in full, all
  shifts; Games.
- James: every teammate's task except Moazzam's and Hayfa's, his own meetings;
  Games.
- Everyone else: their own tasks, calls they joined (summary and their own items),
  no shifts, no Games.

## Leave out

- The founder equity agreement item, and anything about pay or payroll.
- Aqsa, Sehrish and mike_io_ugc (no card, no tasks, no shifts).
- Role or job-title text on members or tasks.
- Logins, passwords, codes or keys.
