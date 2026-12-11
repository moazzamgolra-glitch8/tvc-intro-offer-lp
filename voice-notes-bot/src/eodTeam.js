// Default team setup for the end-of-day reminder (eComTikZon Virtual Office).
// Ids read from Discord on Dec 11, 2026. Railway variables override these.
export const EOD_TEAM = {
  attendanceChannelId: '1255191617552388107', // #etz-attendance-channel
  // Discord user id -> that person's own channel, where they post their EOD.
  channels: {
    '1519657575740866633': '1519652166216712333', // Hamza Ali -> #hamza-x-etz
    '1441516326513414205': '1441518271965827184', // Kashaf -> #kashaf-x-etz
    '1153631132563288104': '1422302375019806730', // Zara -> #zara-x-etz
    '1197442048496767016': '1314202658696859689', // Coshaar Tariq -> #coshaar-etz
    '1012722423185014834': '1190620436250234930', // Muhammad Arslan -> #arslan-x-etz
  },
  // No EOD needed (Moazzam, James and Hayfa). Aqsa isn't on the team and has no entry.
  exemptUserIds: ['1408860548858380450'], // Hayfa
};
