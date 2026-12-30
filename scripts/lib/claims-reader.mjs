// The claims reader's calls (src/lib/dm/claims.ts) answered apart from a
// suite's scripted replies, so a fake model that counts a turn's calls never
// counts these, and a scripted reply is never spent on one.
export const READER_PROMPT_START = "You read one passage of a tabletop RPG game master's narration";

// The move reader's calls (src/lib/dm/move-consent.ts). A suite that says
// nothing of them answers them with an empty list of claims, which is no
// verdict, so its scripted moves run.
export const MOVE_READER_PROMPT_START = "You check one thing at a tabletop RPG table: whether the players chose to go";

export function isMoveReaderRequest(body) {
  return String(body.messages?.[0]?.content ?? "").startsWith(MOVE_READER_PROMPT_START);
}

export function answerMoveReader(res, places) {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(
    JSON.stringify({
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify({ places }) } }],
    }),
  );
}

export function isReaderRequest(body) {
  return String(body.messages?.[0]?.content ?? "").startsWith(READER_PROMPT_START) || isMoveReaderRequest(body);
}

// One non-streamed reply carrying `claims` (none by default).
export function answerReader(res, claims = []) {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(
    JSON.stringify({
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify({ claims }) } }],
    }),
  );
}
