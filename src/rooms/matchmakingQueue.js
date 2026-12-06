import { Room, matchMaker, ServerError } from "@colyseus/core";
import { JWT } from "@colyseus/auth";
import { LobbyState } from "./schema/lobbySchema.js";
import { MATCH_CONFIG } from "../config/matchConfig.js";
import { services } from "../services/matchSettlement.js";
import { activeMatches } from "../services/activeMatches.js";

/** Stable, machine-readable errors for the client (never retry these automatically). */
export const QUEUE_ERROR = Object.freeze({
  USER_NOT_FOUND: "USER_NOT_FOUND",
  INSUFFICIENT_COINS: "INSUFFICIENT_COINS",
  ALREADY_QUEUED: "ALREADY_QUEUED",
});

const DEFAULT_ENTRY_FEE = 200;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * First-come-first-served matchmaking queue (SRS: "pair players ... first-come, first-served",
 * "display a message when no opponents are available").
 *
 * Guarantees:
 *  - a player is in the queue at most once (second tab replaces the first),
 *  - a player who already has a live match is sent back to it instead of queueing again,
 *  - pairing is serialised (no double-pairing under concurrent joins),
 *  - players are only paired if they are still connected, and are removed from the queue the moment they are paired,
 *  - if the game room cannot be created the players stay queued and it is retried; they are never silently dropped.
 */
export class MatchMakingRoom extends Room {
  maxClients = 100;

  static async onAuth(token, options, context) {
    return JWT.verify(context.token);
  }

  onCreate() {
    this.state = new LobbyState();
    this.queue = [];            // [{ client, email, userId, name, since }]
    this.pairing = false;       // mutex for tryPair()
    this.repair = false;        // a pairing request arrived while pairing: run once more

    this.onMessage("ping", (client, data) => client.send("pong", data));
    // `hello` = "my listeners are registered". Nothing is pushed to a client before that, because messages
    // that arrive before the client attached its handlers are silently dropped (a lost `match_found` = stuck player).
    this.onMessage("hello", (client) => this.onHello(client));

    this.clock.setInterval(() => this.tick(), MATCH_CONFIG.QUEUE_STATUS_INTERVAL_MS);
  }

  async onJoin(client, options, auth) {
    const email = String(auth.email).toLowerCase();

    // 2) Eligibility. Throwing rejects the join, so the client gets a real error (not a silent "joined" room).
    const coins = await services.settlement.getCoins(auth.userId);
    if (coins === null) throw new ServerError(4002, QUEUE_ERROR.USER_NOT_FOUND);
    const settings = await services.settlement.loadSettings();
    const entryFee = settings?.entryFee ?? DEFAULT_ENTRY_FEE;
    if (coins < entryFee) throw new ServerError(4002, QUEUE_ERROR.INSUFFICIENT_COINS);

    // 3) One queue entry per player: a second tab / retry replaces the stale one.
    const stale = this.queue.find((q) => q.email === email);
    if (stale) {
      this.removeFromQueue(stale.client);
      stale.client.send("queue_replaced", {});
      stale.client.leave();
    }

    this.queue.push({ client, email, userId: auth.userId, name: auth.name, auth, since: Date.now(), ready: false });
  }

  async onHello(client) {
    const entry = this.queue.find((q) => q.client === client);
    if (!entry) return;

    // Already in a live match (e.g. refreshed the lobby)? Take them back to it instead of starting another one.
    const liveRoom = await activeMatches.get(entry.email);
    if (liveRoom) {
      this.removeFromQueue(client);
      client.send("match_found", liveRoom);
      this.clock.setTimeout(() => client.leave(), 5000);
      return;
    }

    entry.ready = true;
    client.send("Player_Data", entry.auth);
    client.send("queue_status", this.statusFor(client));
    await this.tryPair();
  }

  onLeave(client) {
    this.removeFromQueue(client);
  }

  /* ───────────────────────── pairing ───────────────────────── */

  async tryPair() {
    if (this.pairing) { this.repair = true; return; }
    this.pairing = true;
    try {
      do {
        this.repair = false;
        while (true) {
          // never pair with someone who is already gone, or who is not listening yet
          this.queue = this.queue.filter((q) => this.clients.includes(q.client));
          const candidates = this.queue.filter((q) => q.ready);
          if (candidates.length < 2) break;

          const [a, b] = candidates;
          const roomId = await this.createGameRoom(a, b);
          if (!roomId) return;                      // creation failed: both stay queued, next tick retries

          this.queue = this.queue.filter((q) => q !== a && q !== b);
          for (const p of [a, b]) {
            p.client.send("match_found", roomId);
            // The client leaves by itself; this is only the safety net so nobody lingers in the queue.
            this.clock.setTimeout(() => p.client.leave(), 5000);
          }
        }
      } while (this.repair);
    } finally {
      this.pairing = false;
    }
  }

  /** Creates the game room for exactly these two players, with retries. Returns the roomId or null. */
  async createGameRoom(a, b) {
    for (let attempt = 1; attempt <= MATCH_CONFIG.CREATE_ROOM_RETRIES; attempt++) {
      try {
        const room = await matchMaker.createRoom("AUTHENTICATED_GAME", {
          gameType: "online",
          expected: [
            { email: a.email, userId: a.userId, name: a.name },
            { email: b.email, userId: b.userId, name: b.name },
          ],
        });
        return room.roomId;
      } catch (err) {
        console.error(`[matchmaking] createRoom attempt ${attempt} failed:`, err.message);
        if (attempt < MATCH_CONFIG.CREATE_ROOM_RETRIES) await sleep(200 * 2 ** (attempt - 1));
      }
    }
    return null;
  }

  /* ───────────────────────── queue upkeep ───────────────────────── */

  tick() {
    const now = Date.now();
    for (const entry of [...this.queue]) {
      if (now - entry.since >= MATCH_CONFIG.QUEUE_MAX_WAIT_MS) {
        // SRS: display a message when no opponents are available
        entry.client.send("no_opponents", { waitedMs: now - entry.since });
        this.removeFromQueue(entry.client);
        entry.client.leave();
      } else {
        if (entry.ready) entry.client.send("queue_status", this.statusFor(entry.client));
      }
    }
    if (this.queue.filter((q) => q.ready).length >= 2) this.tryPair();   // retry after a failed room creation
  }

  statusFor(client) {
    const i = this.queue.findIndex((q) => q.client === client);
    return {
      position: i + 1,
      waiting: this.queue.length,
      waitedMs: i >= 0 ? Date.now() - this.queue[i].since : 0,
      maxWaitMs: MATCH_CONFIG.QUEUE_MAX_WAIT_MS,
    };
  }

  removeFromQueue(client) {
    this.queue = this.queue.filter((q) => q.client !== client);
  }
}
