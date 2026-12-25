/** Lines in the format Arena writes to Player.log. */

const SELF = { userId: "E2EMAINACCOUNT", playerName: "Testmage", systemSeatId: 1, teamId: 1 };

function room(matchId: string, opponent: string, extra: object): string {
  const reservedPlayers = [
    { ...SELF, eventId: "Ladder" },
    { userId: `user-${opponent}`, playerName: opponent, systemSeatId: 2, teamId: 2, eventId: "Ladder" },
  ];
  return JSON.stringify({
    timestamp: String(Date.now()),
    matchGameRoomStateChangedEvent: { gameRoomInfo: { gameRoomConfig: { reservedPlayers, matchId }, ...extra } },
  });
}

export function logHeader({ detailedLogs = true } = {}): string {
  return [
    `DETAILED LOGS: ${detailedLogs ? "ENABLED" : "DISABLED"}`,
    JSON.stringify({ clientId: SELF.userId, screenName: "Testmage#12345" }),
    "",
  ].join("\n");
}

export function matchStarted(matchId: string, opponent: string): string {
  return `${room(matchId, opponent, { stateType: "MatchGameRoomStateType_Playing" })}\n`;
}

export function matchWon(matchId: string, opponent: string): string {
  const resultList = [
    { scope: "MatchScope_Game", result: "ResultType_WinLoss", winningTeamId: 1, reason: "ResultReason_Game" },
    { scope: "MatchScope_Match", result: "ResultType_WinLoss", winningTeamId: 1, reason: "ResultReason_Game" },
  ];
  return `${room(matchId, opponent, {
    stateType: "MatchGameRoomStateType_MatchCompleted",
    finalMatchResult: { matchId, matchCompletedReason: "MatchCompletedReasonType_Success", resultList },
  })}\n`;
}
