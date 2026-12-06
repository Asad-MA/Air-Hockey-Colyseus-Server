/**
 * Tunables for matchmaking / reconnection. Every value can be overridden via env
 * so ops can adjust behaviour without a code change.
 */
const int = (name, fallback) => {
  const v = Number.parseInt(process.env[name], 10);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

export const MATCH_CONFIG = Object.freeze({
  /** A disconnected player has this long to come back before the match is decided. (SRS: rejoin within a limited time) */
  RECONNECT_GRACE_MS: int("RECONNECT_GRACE_MS", 10_000),
  /** Time both matched players get to open the game page and join the room for the first time. */
  INITIAL_JOIN_TIMEOUT_MS: int("INITIAL_JOIN_TIMEOUT_MS", 20_000),
  /** Short freeze after both players are back, so nobody is surprised by a moving puck. */
  RESUME_COUNTDOWN_MS: int("RESUME_COUNTDOWN_MS", 3_000),
  /** Show "no opponents available" and drop the player from the queue after this long. */
  QUEUE_MAX_WAIT_MS: int("QUEUE_MAX_WAIT_MS", 60_000),
  QUEUE_STATUS_INTERVAL_MS: int("QUEUE_STATUS_INTERVAL_MS", 5_000),
  /** How long we remember "user X is in match Y" so a refreshed lobby can send them back. */
  ACTIVE_MATCH_TTL_S: int("ACTIVE_MATCH_TTL_S", 30 * 60),
  /** Matchmaker -> game room creation retries. */
  CREATE_ROOM_RETRIES: int("CREATE_ROOM_RETRIES", 3),
});
