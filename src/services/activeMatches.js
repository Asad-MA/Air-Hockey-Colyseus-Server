import { matchMaker } from "@colyseus/core";
import { MATCH_CONFIG } from "../config/matchConfig.js";

/**
 * Registry "which live match is this player in?" kept in Colyseus presence
 * (in-memory locally, Redis when the server is scaled out), so it works across processes.
 * It lets the lobby / matchmaking send a player whose page was refreshed straight back to their match
 * instead of putting them in the queue for a second game.
 */
const key = (email) => `active_match:${String(email).toLowerCase()}`;

export const activeMatches = {
  async set(emails, roomId) {
    await Promise.all(emails.map((e) => matchMaker.presence.setex(key(e), roomId, MATCH_CONFIG.ACTIVE_MATCH_TTL_S)));
  },

  async get(email) {
    return (await matchMaker.presence.get(key(email))) || null;
  },

  /** Only clears entries that still point at `roomId`, so a finished match can never erase a newer one. */
  async clear(emails, roomId) {
    await Promise.all(
      emails.map(async (e) => {
        if ((await matchMaker.presence.get(key(e))) === roomId) await matchMaker.presence.del(key(e));
      })
    );
  },
};
