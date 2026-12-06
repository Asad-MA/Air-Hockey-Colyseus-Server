import user from "../models/user.js";
import game from "../models/game.js";
import gameRecord from "../models/gameRecord.js";
import gameSetting from "../models/gameSettings.js";

const SETTINGS_ID = "685469d874509929e57f323c";

/** Detailed in-game reasons -> the values the `Game.endReason` enum accepts. */
const END_REASON_DB = {
  time_up: "finished",
  opponent_timeout: "network",
  opponent_left: "network",
  abandoned: "aborted",
  cancelled: "aborted",
};

/**
 * Everything that touches MongoDB for a finished match lives here, so the room only
 * deals with game flow and tests can inject a fake.
 */
export class MatchSettlement {
  /** Admin-configurable game rules; null when the DB is unreachable (callers fall back to defaults). */
  async loadSettings() {
    try {
      return (await gameSetting.findById(SETTINGS_ID)) || (await gameSetting.findOne());
    } catch (err) {
      console.error("Could not load game settings, using defaults:", err.message);
      return null;
    }
  }

  /** @returns {Promise<?number>} coin balance, or null if the user does not exist */
  async getCoins(userId) {
    const u = await user.findById(userId).select("coins").lean();
    return u ? u.coins : null;
  }

  async createGame(type = "online") {
    const g = await game.create({ gameMode: "PVP", timeLimit: "10", type });
    return g._id;
  }

  /**
   * @param {object} m
   * @param {*}      m.gameId
   * @param {string} m.reason       detailed reason (time_up | opponent_timeout | opponent_left | abandoned | cancelled)
   * @param {object} m.seats        { host: {userId}, guest: {userId} }
   * @param {object} m.scores       { host, guest }
   * @param {?string} m.winnerSide  'host' | 'guest' | null (draw / no result)
   * @param {number} m.entryFee
   * @param {number} m.rewardMultiplier
   * @param {Date}   m.startedAt
   */
  async settle({ gameId, reason, seats, scores, winnerSide, entryFee, rewardMultiplier, startedAt }) {
    const loserSide = winnerSide ? (winnerSide === "host" ? "guest" : "host") : null;

    if (winnerSide) {
      await Promise.all([
        user.findByIdAndUpdate(seats[winnerSide].userId, { $inc: { coins: entryFee * rewardMultiplier } }),
        user.findByIdAndUpdate(seats[loserSide].userId, { $inc: { coins: -entryFee } }),
      ]);
    }

    if (gameId) {
      await game.findByIdAndUpdate(gameId, {
        status: "finished",
        endReason: END_REASON_DB[reason] || "unknown",
        updatedAt: new Date(),
      });
      await gameRecord.create({
        gameID: gameId,
        players: ["host", "guest"].map((side) => ({
          user: seats[side].userId,
          score: scores[side],
          coinsEarned: winnerSide === side ? entryFee : 0,
        })),
        winner: winnerSide ? seats[winnerSide].userId : null,
        startTime: startedAt,
        endTime: new Date(),
      });
    }
  }

  /** The match never started: nobody wins, nobody pays. */
  async cancel(gameId) {
    if (!gameId) return;
    await game.findByIdAndUpdate(gameId, { status: "finished", endReason: "aborted", updatedAt: new Date() });
  }
}

/** Swappable in tests: `services.settlement = fake`. */
export const services = { settlement: new MatchSettlement() };
