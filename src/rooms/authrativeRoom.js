import { ServerError } from "@colyseus/core";
import { LobbyState, Player } from "./schema/lobbySchema.js";
import { BaseRoom } from "./baseRoom.js";

import { AirHockeyPhysics, PHYSICS_VERSION, TABLE } from "../game/airHockeyPhysics.js";
import { createArcadeEngine } from "../game/arcadeEngine.js";
import { evaluateSeats, missingSides, OTHER_SIDE } from "../game/disconnectPolicy.js";
import { MATCH_CONFIG } from "../config/matchConfig.js";
import { resolveSettings } from "../config/gameSettings.js";
import { services } from "../services/matchSettlement.js";
import { activeMatches } from "../services/activeMatches.js";

const MAX_INPUT_MS = 70;           // inputs are consumed 1 per tick; if a client gets this far ahead (in time), skip to newest
const COUNTDOWN_MS = 3000;
const GOAL_PAUSE_MS = 2000;
const LOAD_TIMEOUT_MS = 15000;
const HIT_EVENT_MIN_GAP_MS = 60;
const RESULT_LINGER_MS = 15000;
const CANCEL_LINGER_MS = 3000;

/** Stable, machine-readable join errors. The client decides retry / give up from these. */
export const JOIN_ERROR = Object.freeze({
  NOT_A_PARTICIPANT: "NOT_A_PARTICIPANT",   // not one of the two players this room was created for -> never retry
  GRACE_EXPIRED: "GRACE_EXPIRED",           // player was away too long and forfeited -> never retry
  ROOM_CLOSED: "ROOM_CLOSED",               // match already finished / cancelled -> never retry
});

const round1 = (n) => Math.round(n * 100) / 100;

/**
 * Server-authoritative air hockey match.
 *
 * The server owns puck, paddles, score, clock and goal detection.
 * Clients PREDICT with the very same physics module (instant response) and send
 * one paddle input per tick. The server consumes exactly one input per player
 * per tick and acknowledges the last one it applied (`ack`) in every snapshot,
 * so the client can rewind to the server state and replay its still-pending
 * inputs (classic server reconciliation).
 * Every client always sees itself at the bottom of the table; the server
 * mirrors coordinates for the guest so the client needs no flipping logic.
 *
 * phase: waiting -> loading -> countdown -> playing <-> goal -> over
 *
 * Connection handling (SRS: pause on disconnect, rejoin within a limited time):
 *  - The room is created for exactly two known players (`options.expected = [host, guest]`).
 *    Seats belong to the PLAYER (email), not to a socket, so a player can come back on a new
 *    socket / after a page refresh and gets the same seat.
 *  - While a live match is missing a player it is PAUSED for both: simulation, clock and inputs
 *    are frozen and both players are told why (`game_paused`).
 *  - Every missing player has RECONNECT_GRACE_MS (10s) to come back. When everyone is back the
 *    match resumes after a short countdown (`game_resumed`).
 *  - If the grace expires the connected player wins by forfeit. If nobody is left the match is
 *    abandoned without a winner. Before the first whistle a no-show just cancels the match.
 *  The decision logic itself is the pure `evaluateSeats()` in game/disconnectPolicy.js.
 */
export class AuthorativeRoom extends BaseRoom {
  // Two players, but Colyseus must not lock the room while a half-dead old socket still occupies a seat:
  // the allow-list in onJoin() (not the client cap) decides who may enter, and a new connection of a
  // seat's owner replaces the old one.
  maxClients = 4;
  autoDispose = false;       // the room decides when it is over (finish / cancel), never "everyone dropped for a second"

  gameId = null;
  ENTRY_FEE = 200;
  rewardMultiplier = 2;
  matchDuration = 3 * 60 * 1000;

  async onCreate(options) {
    const expected = options?.expected;
    if (!Array.isArray(expected) || expected.length !== 2 || expected.some((p) => !p?.email)) {
      throw new ServerError(4002, "AUTHENTICATED_GAME requires options.expected = [host, guest] with emails");
    }

    await this.loadSettings();

    this.state = new LobbyState();
    this.gameType = options.gameType || "online";
    this.setPrivate(true);

    this.phase = "waiting";
    this.epoch = 0;          // increments on every reset so clients never interpolate across a teleport
    this.tick = 0;
    this.acc = 0;
    this.scores = { host: 0, guest: 0 };
    this.sideOf = new Map();  // sessionId -> 'host' | 'guest'
    this.seats = {
      host: this.newSeat("host", expected[0]),
      guest: this.newSeat("guest", expected[1]),
    };
    this.ready = new Set();
    this.loaded = new Set();
    this.inputQueues = { host: [], guest: [] };
    this.lastQueuedSeq = { host: -1, guest: -1 };
    this.lastAck = { host: -1, guest: -1 };
    this.lastHitAt = { p: 0, w: 0 };
    this.settled = false;
    this.result = null;
    this.paused = false;
    this.pausedAt = 0;
    this.resumeTimer = null;
    this.startedAt = null;

    // Arcade Physics world (yandeu/arcade-physics) owned by this match; the client runs the same table on Phaser Arcade.
    // Tick rate, physics and sound come from src/config/gameSettings.js (+ the admin panel's puck values).
    this.settings = resolveSettings({ puckMaxSpeed: this.puckMaxSpeed, puckDrag: this.puckDrag });
    this.tickRate = this.settings.tickRate;
    this.STEP = 1 / this.tickRate;
    console.log(`[${this.roomId}] tickRate=${this.tickRate}Hz physics=${JSON.stringify(this.settings.physics)}` +
      (this.settings.adminApplied.length ? ` (admin panel: ${this.settings.adminApplied.join(", ")})` : ""));
    this.sim = new AirHockeyPhysics(this.settings.physics, await createArcadeEngine({ width: TABLE.W, height: TABLE.H }));

    // `hello` = "my listeners are registered, tell me where we are". Sending state from onJoin would race the
    // client attaching its handlers (messages that arrive earlier are silently dropped), so we answer on request.
    this.onMessage("hello", (client) => this.sendWelcome(client));
    this.onMessage("ready", (client) => this.onClientReady(client));
    this.onMessage("client_loaded", (client) => this.onClientLoaded(client));
    this.onMessage("input", (client, data) => this.onInput(client, data));
    this.onMessage("ping", (client, t) => client.send("pong", t));

    this.setSimulationInterval((deltaMs) => this.update(deltaMs), 1000 / this.tickRate);

    await activeMatches.set(expected.map((p) => p.email), this.roomId);

    // Nobody may hold the room hostage: players who never show up forfeit their seat.
    for (const seat of Object.values(this.seats)) this.armGraceTimer(seat, MATCH_CONFIG.INITIAL_JOIN_TIMEOUT_MS);

    // Last line of defence against a stuck room (e.g. a bug leaves it un-finished): settle it eventually.
    this.clock.setTimeout(() => {
      if (this.settled) return;
      console.error(`[${this.roomId}] watchdog fired, closing stuck match`);
      if (this.isLive()) this.finishMatch("time_up");
      else this.cancelMatch("timeout");
    }, this.matchDuration * 2 + 5 * 60 * 1000);
  }

  newSeat(side, who) {
    return {
      side,
      email: String(who.email).toLowerCase(),
      userId: who.userId || null,
      name: who.name || null,
      client: null,
      connected: false,
      expired: false,       // away for longer than the grace period -> forfeited
      everJoined: false,
      rejoined: false,
      needsSync: false,     // re-joined but its Game scene has not confirmed (`client_loaded`) yet
      graceTimer: null,
      graceDeadline: 0,
    };
  }

  async loadSettings() {
    const s = await services.settlement.loadSettings();
    this.gameSettings = s;
    if (s) {
      this.ENTRY_FEE = s.entryFee;
      this.matchDuration = s.timeLimit * 60 * 1000;
      this.rewardMultiplier = s.rewardMultiplier;
      this.puckMaxSpeed = s.puck?.maxSpeed;
      this.puckDrag = s.puck?.friction;
    }
  }

  /* ───────────────────────── helpers ───────────────────────── */

  /** What the client needs to simulate exactly like the server: physics, tick rate and the sound options. */
  physicsPayload() {
    return { version: PHYSICS_VERSION, cfg: this.sim.cfg, tickRate: this.tickRate, audio: this.settings.audio };
  }

  isLive() {
    return this.phase === "countdown" || this.phase === "playing" || this.phase === "goal";
  }

  seatOfEmail(email) {
    const e = String(email || "").toLowerCase();
    return Object.values(this.seats).find((s) => s.email === e) || null;
  }

  connectedSeats() {
    return Object.values(this.seats).filter((s) => s.connected && s.client);
  }

  allConnected() {
    return Object.values(this.seats).every((s) => s.connected && !s.expired);
  }

  /* ───────────────────────── join / leave ───────────────────────── */

  onJoin(client, options, auth) {
    const seat = this.seatOfEmail(auth?.email);
    if (!seat) throw new ServerError(4002, JOIN_ERROR.NOT_A_PARTICIPANT);
    if (seat.expired) throw new ServerError(4002, JOIN_ERROR.GRACE_EXPIRED);
    if (this.settled && !this.result) throw new ServerError(4002, JOIN_ERROR.ROOM_CLOSED); // cancelled

    // Same player opened a second tab / their old socket is half-dead: the NEW connection wins.
    if (seat.connected && seat.client) {
      const old = seat.client;
      this.onSeatLost(seat, old);
      old.leave(4001, "REPLACED_BY_NEW_CONNECTION");
    }

    const rejoin = seat.everJoined;
    seat.client = client;
    seat.connected = true;
    seat.everJoined = true;
    seat.userId = auth.userId;
    seat.name = auth.name;
    seat.rejoined = rejoin;
    seat.needsSync = rejoin && (this.isLive() || this.phase === "over");
    this.clearGraceTimer(seat);
    this.sideOf.set(client.sessionId, seat.side);

    const player = new Player();
    player.name = auth.name;
    player.id = client.sessionId;
    player.userId = auth.userId;
    player.email = auth.email;
    player.client = client;
    player.status = "waiting";
    player.isHost = seat.side === "host";
    this.state.p.set(client.sessionId, player);

    // The other player may be waiting for exactly this: e.g. they are the winner by forfeit.
    this.applyOutcome(evaluateSeats(this.seats, { started: this.isLive() }));
  }

  /** What is at stake, exactly as settlement will apply it: the winner receives `reward`, the loser pays `entryFee`. */
  stake() {
    return { entryFee: this.ENTRY_FEE, reward: this.ENTRY_FEE * this.rewardMultiplier };
  }

  /** Everything a (re)joined client needs to know, sent when it says `hello`. Safe to repeat. */
  sendWelcome(client) {
    const side = this.sideOf.get(client.sessionId);
    if (!side) return;
    const seat = this.seats[side];
    const other = this.seats[OTHER_SIDE[side]];

    client.send("pre_player_join", { name: seat.name, isHost: seat.side === "host", stake: this.stake() });

    // Both players known -> everyone learns who the opponent is (the client answers with `ready`).
    if (other.everJoined) {
      client.send("player_join", { name: other.name, isHost: other.side === "host", stake: this.stake() });
      if (other.connected && other.client) {
        other.client.send("player_join", { name: seat.name, isHost: seat.side === "host", stake: this.stake() });
      }
    }

    if (seat.needsSync || (seat.rejoined && this.isLive())) this.sendRejoin(seat);
    if (this.phase === "loading") client.send("ready", { message: `${other.name} is Ready!` });
  }

  /** Tell a re-joined client everything its Game scene needs to rebuild itself. */
  sendRejoin(seat) {
    const now = Date.now();
    seat.client.send("rejoin", {
      phase: this.phase,
      epoch: this.epoch,
      paused: this.paused,
      physics: this.physicsPayload(),
      scores: this.scoresFor(seat.side),
      remaining: this.phase === "playing" || this.phase === "goal" ? Math.max(0, this.matchEnd - (this.paused ? this.pausedAt : now)) : null,
    });
  }

  onLeave(client /*, consented */) {
    const side = this.sideOf.get(client.sessionId);
    this.state.p.delete(client.sessionId);
    this.sideOf.delete(client.sessionId);
    this.ready.delete(client.sessionId);
    this.loaded.delete(client.sessionId);
    if (!side) return;                        // was never seated (rejected join)

    const seat = this.seats[side];
    if (seat.client !== client) return;       // already replaced by a newer connection
    this.onSeatLost(seat, client);
  }

  /**
   * A player's connection is gone (dropped, closed the tab, or clicked leave).
   * All of those are treated alike: the player gets the grace period to come back.
   */
  onSeatLost(seat, client) {
    if (seat.client !== client) return;
    seat.client = null;
    seat.connected = false;
    seat.needsSync = false;
    this.ready.delete(client.sessionId);
    this.loaded.delete(client.sessionId);
    this.sideOf.delete(client.sessionId);
    this.state.p.delete(client.sessionId);

    if (this.settled) return;                 // match already decided, nothing left to protect

    this.armGraceTimer(seat, MATCH_CONFIG.RECONNECT_GRACE_MS);
    if (this.isLive()) this.pauseMatch();
    else if (this.phase === "loading") this.notifyPaused();   // opponent is waiting in the Game scene: tell them why
  }

  /* ───────────────── grace period, pause & resume ───────────────── */

  armGraceTimer(seat, ms) {
    this.clearGraceTimer(seat);
    seat.graceDeadline = Date.now() + ms;
    seat.graceTimer = this.clock.setTimeout(() => {
      seat.graceTimer = null;
      if (seat.connected || this.settled) return;
      seat.expired = true;
      this.applyOutcome(evaluateSeats(this.seats, { started: this.isLive() }));
    }, ms);
  }

  clearGraceTimer(seat) {
    if (seat.graceTimer) { seat.graceTimer.clear(); seat.graceTimer = null; }
    seat.graceDeadline = 0;
  }

  applyOutcome(outcome) {
    switch (outcome.type) {
      case "cancel":  return this.cancelMatch(outcome.reason);
      case "forfeit": return this.finishMatch("opponent_timeout", outcome.winner);
      case "abandon": return this.finishMatch("abandoned", null);
      default: return undefined;
    }
  }

  pauseMatch() {
    if (this.settled) return;
    if (this.resumeTimer) { this.resumeTimer.clear(); this.resumeTimer = null; } // a pending resume is void
    if (!this.paused) {
      this.paused = true;
      this.pausedAt = Date.now();
      this.clearInputs();
    }
    this.notifyPaused();
  }

  /** Tell every connected player WHY the game is paused and how long we wait. */
  notifyPaused() {
    const away = missingSides(this.seats).map((s) => this.seats[s]);
    if (!away.length) return;
    const first = away.reduce((a, b) => (a.graceDeadline <= b.graceDeadline ? a : b));
    const graceMs = Math.max(0, first.graceDeadline - Date.now());
    for (const seat of this.connectedSeats()) {
      seat.client.send("game_paused", {
        reason: "opponent_disconnected",
        player: first.name,
        graceMs,
        message: `${first.name} lost connection. The game is paused - waiting up to ${Math.ceil(graceMs / 1000)}s for them to return.`,
      });
    }
  }

  /** Both players are back and in sync -> short countdown, then play on. */
  maybeResume() {
    if (!this.paused || this.settled || this.resumeTimer) return;
    if (!this.allConnected() || Object.values(this.seats).some((s) => s.needsSync)) return;

    // Before the puck is in play there is nothing to resume: simply restart the countdown.
    if (this.phase === "countdown") {
      this.paused = false;
      this.beginCountdown();
      return;
    }

    const now = Date.now();
    this.epoch++;
    this.clearInputs();
    const resumeInMs = MATCH_CONFIG.RESUME_COUNTDOWN_MS;
    this.sendEach((side) => ({
      epoch: this.epoch,
      resumeInMs,
      phase: this.phase,
      scores: this.scoresFor(side),
      remaining: Math.max(0, this.matchEnd - this.pausedAt),
    }), "game_resumed");
    this.sendSnapshots(now);   // exact frozen state under the new epoch

    this.resumeTimer = this.clock.setTimeout(() => {
      this.resumeTimer = null;
      if (this.settled || !this.paused || !this.allConnected()) return;
      const frozenFor = Date.now() - this.pausedAt;
      this.matchEnd += frozenFor;                    // the pause never eats match time
      if (this.goalResumeAt) this.goalResumeAt += frozenFor;
      this.nextTimerBroadcast = Date.now();
      this.paused = false;
      this.acc = 0;
    }, resumeInMs);
  }

  onDispose() {
    this.sim?.destroy();
    for (const seat of Object.values(this.seats || {})) this.clearGraceTimer(seat);
    if (this.seats) {
      activeMatches.clear(Object.values(this.seats).map((s) => s.email), this.roomId).catch(() => {});
    }
    console.log("AuthorativeRoom disposed:", this.roomId);
  }

  /* ───────────────────────── handshake ───────────────────────── */

  onClientReady(client) {
    if (this.phase !== "waiting" || !this.sideOf.has(client.sessionId)) return;
    this.ready.add(client.sessionId);
    if (this.ready.size < 2 || !this.allConnected()) return;

    this.phase = "loading";
    const { host, guest } = this.seats;
    host.client.send("ready", { message: `${guest.name} is Ready!` });
    guest.client.send("ready", { message: `${host.name} is Ready!` });

    services.settlement.createGame(this.gameType)
      .then((id) => { this.gameId = id; })
      .catch((e) => console.error("Error creating game:", e));

    // never hang forever if a client fails to load
    this.clock.setTimeout(() => {
      if (this.phase === "loading" && this.allConnected()) this.beginCountdown();
    }, LOAD_TIMEOUT_MS);
  }

  onClientLoaded(client) {
    const side = this.sideOf.get(client.sessionId);
    if (!side) return;
    const seat = this.seats[side];

    // A re-joined player's Game scene is up: bring it up to date.
    if (seat.needsSync) {
      seat.needsSync = false;
      if (this.phase === "over") {             // decided while this player was away: deliver the result now
        if (this.result) seat.client.send("game_over", this.result);
        return;
      }
      if (this.paused) {
        if (this.allConnected()) this.maybeResume();
        else this.notifyPaused();
        return;
      }
    }

    if (this.phase !== "loading") return;
    this.loaded.add(client.sessionId);
    if (this.loaded.size >= 2 && this.allConnected()) this.beginCountdown();
  }

  beginCountdown() {
    this.phase = "countdown";
    this.sim.reset();
    this.epoch++;
    this.countdownEnd = Date.now() + COUNTDOWN_MS;
    this.startedAt = this.startedAt || new Date();
    this.clearInputs();
    this.broadcast("game_start", {
      countdown: COUNTDOWN_MS,
      epoch: this.epoch,
      // the client builds its prediction sim from exactly these parameters
      physics: this.physicsPayload(),
    });
  }

  clearInputs() {
    this.inputQueues.host.length = 0;
    this.inputQueues.guest.length = 0;
  }

  /* ───────────────────────── input ───────────────────────── */

  onInput(client, data) {
    const side = this.sideOf.get(client.sessionId);
    if (!side || !data) return;
    if (!this.isLive() || this.paused) return;
    if (data.e !== this.epoch) return;                 // sent before the latest reset
    const { seq } = data;
    let { x, y } = data;
    if (!Number.isInteger(seq) || seq <= this.lastQueuedSeq[side]) return; // stale / reordered
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x + y)) return;
    this.lastQueuedSeq[side] = seq;
    if (side === "guest") { x = TABLE.W - x; y = TABLE.H - y; } // client view -> host view
    const q = this.inputQueues[side];
    q.push({ seq, x, y });
    if (q.length > 30) q.shift();
  }

  /** Apply exactly one queued input per player for this tick (latest only if a client runs far ahead). */
  consumeInputs() {
    for (const side of ["host", "guest"]) {
      const q = this.inputQueues[side];
      if (!q.length) continue;
      if (q.length > Math.max(4, Math.ceil(this.tickRate * MAX_INPUT_MS / 1000))) q.splice(0, q.length - 1);
      const inp = q.shift();
      this.sim.setPaddleTarget(side, inp.x, inp.y);
      this.lastAck[side] = inp.seq;
    }
  }

  /* ───────────────────────── main loop ───────────────────────── */

  update(deltaMs) {
    if (this.paused) { this.acc = 0; return; }   // frozen: no physics, no clock, no inputs
    const now = Date.now();
    this.acc += Math.min(deltaMs, 100) / 1000;  // clamp to avoid spiral of death after a stall

    if (this.phase === "countdown" && now >= this.countdownEnd) {
      this.phase = "playing";
      this.matchEnd = now + this.matchDuration;
      this.nextTimerBroadcast = now;
    }

    if (this.phase === "goal" && now >= this.goalResumeAt) {
      this.matchEnd += GOAL_PAUSE_MS;      // goal celebration does not eat match time
      this.sim.reset();
      this.clearInputs();
      this.epoch++;
      this.phase = "playing";
      this.sendEach((side) => ({ epoch: this.epoch, scores: this.scoresFor(side) }), "reset");
    }

    const active = this.phase === "countdown" || this.phase === "playing" || this.phase === "goal";
    while (active && this.acc >= this.STEP) {
      this.acc -= this.STEP;
      this.tick++;
      this.consumeInputs();
      if (this.phase === "playing") {
        const scorer = this.sim.step(this.STEP);
        if (scorer) { this.onGoal(scorer, now); break; }
      } else {
        this.sim.stepPaddles(this.STEP); // countdown / goal pause: paddles keep moving, puck stays
      }
      this.sendSnapshots(now);
    }
    if (!active) this.acc = 0;

    if (this.phase === "playing") {
      const remaining = this.matchEnd - now;
      if (remaining <= 0) {
        this.finishMatch("time_up");
      } else if (now >= this.nextTimerBroadcast) {
        this.nextTimerBroadcast = now + 1000;
        this.broadcast("match_timer", { remaining });
      }
    }
  }

  scoresFor(side) {
    const other = side === "host" ? "guest" : "host";
    return { you: this.scores[side], opp: this.scores[other] };
  }

  /** Send a per-side payload built by `build(side)`. */
  sendEach(build, type) {
    for (const side of ["host", "guest"]) {
      const seat = this.seats[side];
      if (seat && seat.connected && seat.client) seat.client.send(type, build(side));
    }
  }

  sendSnapshots(now) {
    const { puck, host, guest } = this.sim.getState();
    const paddles = { host, guest };
    const events = this.sim.drainEvents().filter((e) => {
      if (now - this.lastHitAt[e.k] < HIT_EVENT_MIN_GAP_MS) return false;
      this.lastHitAt[e.k] = now;
      return true;
    });

    this.sendEach((side) => {
      const mirror = side === "guest";
      const mx = (x) => round1(mirror ? TABLE.W - x : x);
      const my = (y) => round1(mirror ? TABLE.H - y : y);
      const sgn = mirror ? -1 : 1;
      const st = (o) => ({ x: mx(o.x), y: my(o.y), vx: round1(o.vx * sgn), vy: round1(o.vy * sgn) });
      return {
        n: this.tick,
        e: this.epoch,
        ack: this.lastAck[side],
        puck: st(puck),
        you: st(paddles[side]),
        opp: st(paddles[side === "host" ? "guest" : "host"]),
        hits: events.length ? events.map((e) => ({ k: e.k, x: mx(e.x), y: my(e.y), s: Math.round(e.s) })) : undefined,
      };
    }, "game_state");
  }

  /* ───────────────────────── goals & end of match ───────────────────────── */

  onGoal(scorer, now) {
    this.scores[scorer]++;
    this.phase = "goal";
    this.goalResumeAt = now + GOAL_PAUSE_MS;
    this.sendSnapshots(now); // final puck position (inside the goal)
    this.sendEach((side) => ({
      scorer: side === scorer ? "you" : "opp",
      scores: this.scoresFor(side),
    }), "Goal");
  }

  /** The match is decided. `winnerSide` null = draw / no result. */
  async finishMatch(reason, winnerSide = reasonWinner(reason, this.scores)) {
    if (this.settled) return;
    this.settled = true;
    this.phase = "over";
    this.paused = false;
    if (this.resumeTimer) { this.resumeTimer.clear(); this.resumeTimer = null; }
    for (const seat of Object.values(this.seats)) this.clearGraceTimer(seat);

    const { host, guest } = this.seats;
    const goals = { host: this.scores.host, guest: this.scores.guest };
    const winnerSeat = winnerSide ? this.seats[winnerSide] : null;
    // a result without a winner (draw / abandoned) never moves coins
    const moneyMoves = !!winnerSide;

    this.result = {
      reason,
      scores: { [host.name]: goals.host, [guest.name]: goals.guest },
      winner: winnerSeat ? winnerSeat.name : "Draw",
      // side-keyed, because player names are not unique
      winnerSide: winnerSide || null,
      goals,
      message: RESULT_MESSAGES[reason] || null,
      // what the screens show: winner +reward, loser -entryFee (nothing moves without a winner)
      entryFee: this.ENTRY_FEE,
      reward: moneyMoves ? this.ENTRY_FEE * this.rewardMultiplier : 0,
    };
    // Players hear the result first; bookkeeping must never delay or block that.
    this.broadcast("game_over", this.result);

    try {
      await services.settlement.settle({
        gameId: this.gameId,
        reason,
        seats: this.seats,
        scores: goals,
        winnerSide: moneyMoves ? winnerSide : null,
        entryFee: this.ENTRY_FEE,
        rewardMultiplier: this.rewardMultiplier,
        startedAt: this.startedAt,
      });
    } catch (error) {
      console.error(`[${this.roomId}] Error settling match:`, error);
    }

    await this.releasePlayers();
    // give clients a moment to show the result, then close the room
    this.clock.setTimeout(() => this.disconnect(), RESULT_LINGER_MS);
  }

  /** The match never started (a player did not show up): nobody wins, nobody pays. */
  async cancelMatch(reason) {
    if (this.settled) return;
    this.settled = true;
    this.phase = "over";
    this.paused = false;
    for (const seat of Object.values(this.seats)) this.clearGraceTimer(seat);

    this.broadcast("match_cancelled", {
      reason,
      message: "Your opponent did not join in time. The match was cancelled and no coins were charged.",
    });
    try {
      await services.settlement.cancel(this.gameId);
    } catch (error) {
      console.error(`[${this.roomId}] Error cancelling match:`, error);
    }
    await this.releasePlayers();
    this.clock.setTimeout(() => this.disconnect(), CANCEL_LINGER_MS);
  }

  /** Players are free to queue again as soon as their match is over. */
  async releasePlayers() {
    try {
      await activeMatches.clear(Object.values(this.seats).map((s) => s.email), this.roomId);
    } catch (e) {
      console.error(`[${this.roomId}] could not release players:`, e.message);
    }
  }
}

/** Natural end of a match: more goals wins; equal goals is a draw. */
function reasonWinner(_reason, scores) {
  if (scores.host > scores.guest) return "host";
  if (scores.guest > scores.host) return "guest";
  return null;
}

const RESULT_MESSAGES = {
  opponent_timeout: "Your opponent lost connection and did not return in time. You win by forfeit.",
  abandoned: "Both players disconnected. The match was abandoned and no coins were charged.",
};
