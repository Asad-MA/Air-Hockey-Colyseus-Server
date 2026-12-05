import { LobbyState, Player } from "./schema/lobbySchema.js";
import { BaseRoom } from "./baseRoom.js";

import user from "../models/user.js";
import gameSetting from "../models/gameSettings.js";
import game from "../models/game.js";
import gameRecord from "../models/gameRecord.js";

import { AirHockeyPhysics, TABLE, paddleBounds } from "../game/airHockeyPhysics.js";

const SIM_HZ = 60;
const STEP = 1 / SIM_HZ;
const SNAPSHOT_EVERY = 2;          // 60Hz sim -> 30Hz snapshots
const COUNTDOWN_MS = 3000;
const GOAL_PAUSE_MS = 2000;
const LOAD_TIMEOUT_MS = 15000;
const WAIT_FOR_OPPONENT_MS = 60000;
const HIT_EVENT_MIN_GAP_MS = 60;
const SETTINGS_ID = "685469d874509929e57f323c";

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * Server-authoritative air hockey match.
 *
 * The server owns puck, paddles, score, clock and goal detection.
 * Clients only send paddle *targets* ("input") and render snapshots.
 * Every client always sees itself at the bottom of the table; the server
 * mirrors coordinates for the guest so the client needs no flipping logic.
 *
 * phase: waiting -> loading -> countdown -> playing <-> goal -> over
 */
export class AuthorativeRoom extends BaseRoom {
  maxClients = 2;

  gameId = null;
  ENTRY_FEE = 200;
  rewardMultiplier = 2;
  matchDuration = 3 * 60 * 1000;

  async onCreate(options) {
    await this.loadSettings();

    this.state = new LobbyState();
    this.challenger = options?.challenger;
    this.opponent = options?.opponent;
    this.setPrivate(true);

    this.phase = "waiting";
    this.epoch = 0;          // increments on every reset so clients never interpolate across a teleport
    this.tick = 0;
    this.acc = 0;
    this.scores = { host: 0, guest: 0 };
    this.sideOf = new Map();  // sessionId -> 'host' | 'guest'
    this.seats = {};          // side -> { client, name, userId }
    this.ready = new Set();
    this.loaded = new Set();
    this.lastInputSeq = new Map();
    this.lastHitAt = { p: 0, w: 0 };
    this.settled = false;

    this.sim = new AirHockeyPhysics({
      puckMaxSpeed: this.puckMaxSpeed,
      puckDrag: this.puckDrag,
    });

    this.onMessage("ready", (client) => this.onClientReady(client));
    this.onMessage("client_loaded", (client) => this.onClientLoaded(client));
    this.onMessage("input", (client, data) => this.onInput(client, data));
    this.onMessage("ping", (client, t) => client.send("pong", t));

    this.setSimulationInterval((deltaMs) => this.update(deltaMs), 1000 / SIM_HZ);

    // do not leak rooms nobody ever joined
    this.clock.setTimeout(() => {
      if (this.phase === "waiting" && this.clients.length < 2) this.disconnect();
    }, WAIT_FOR_OPPONENT_MS);
  }

  async loadSettings() {
    let s = null;
    try {
      s = (await gameSetting.findById(SETTINGS_ID)) || (await gameSetting.findOne());
    } catch (err) {
      console.error("Could not load game settings, using defaults:", err.message);
    }
    this.gameSettings = s;
    if (s) {
      this.ENTRY_FEE = s.entryFee;
      this.matchDuration = s.timeLimit * 60 * 1000;
      this.rewardMultiplier = s.rewardMultiplier;
      this.puckMaxSpeed = s.puck?.maxSpeed;
      this.puckDrag = s.puck?.friction;
    }
  }

  /* ───────────────────────── join / leave ───────────────────────── */

  onJoin(client, options, auth) {
    if (!auth || this.isAlreadyInRoom(auth) || this.phase !== "waiting") {
      client.leave();
      return;
    }

    const player = new Player();
    player.name = auth.name;
    player.id = client.sessionId;
    player.userId = auth.userId;
    player.email = auth.email;
    player.client = client;
    player.status = "waiting";
    player.isHost = this.state.p.size === 0;
    this.state.p.set(client.sessionId, player);

    const side = player.isHost ? "host" : "guest";
    this.sideOf.set(client.sessionId, side);
    this.seats[side] = { client, name: player.name, userId: player.userId };

    client.send("pre_player_join", { name: player.name, isHost: player.isHost });

    if (this.state.p.size === 2) {
      const [p1, p2] = [...this.state.p.values()];
      p1.client.send("player_join", { name: p2.name, isHost: p2.isHost });
      p2.client.send("player_join", { name: p1.name, isHost: p1.isHost });
    }
  }

  async onLeave(client) {
    const side = this.sideOf.get(client.sessionId);
    this.state.p.delete(client.sessionId);
    this.sideOf.delete(client.sessionId);
    this.ready.delete(client.sessionId);
    this.loaded.delete(client.sessionId);
    if (!side) return;

    const live = ["countdown", "playing", "goal"].includes(this.phase);
    if (live) {
      await this.finishMatch("player_left", side);
    }
  }

  onDispose() {
    console.log("AuthorativeRoom disposed:", this.roomId);
  }

  /* ───────────────────────── handshake ───────────────────────── */

  onClientReady(client) {
    if (this.phase !== "waiting" || !this.sideOf.has(client.sessionId)) return;
    this.ready.add(client.sessionId);
    if (this.ready.size < 2 || this.state.p.size < 2) return;

    this.phase = "loading";
    const [a, b] = [...this.state.p.values()];
    a.client.send("ready", { message: `${b.name} is Ready!` });
    b.client.send("ready", { message: `${a.name} is Ready!` });

    game.create({ gameMode: "PVP", timeLimit: "10", type: "online" })
      .then((g) => { this.gameId = g._id; })
      .catch((e) => console.error("Error creating game:", e));

    // never hang forever if a client fails to load
    this.clock.setTimeout(() => {
      if (this.phase === "loading") this.beginCountdown();
    }, LOAD_TIMEOUT_MS);
  }

  onClientLoaded(client) {
    if (this.phase !== "loading" || !this.sideOf.has(client.sessionId)) return;
    this.loaded.add(client.sessionId);
    if (this.loaded.size >= 2) this.beginCountdown();
  }

  beginCountdown() {
    this.phase = "countdown";
    this.sim.reset();
    this.epoch++;
    this.countdownEnd = Date.now() + COUNTDOWN_MS;
    this.startedAt = new Date();
    this.broadcast("game_start", {
      countdown: COUNTDOWN_MS,
      config: {
        table: TABLE,
        paddleBounds: paddleBounds("host"), // mirrored for the guest by the client
        snapshotHz: SIM_HZ / SNAPSHOT_EVERY,
      },
    });
  }

  /* ───────────────────────── input ───────────────────────── */

  onInput(client, data) {
    const side = this.sideOf.get(client.sessionId);
    if (!side || !data) return;
    if (this.phase === "over" || this.phase === "waiting" || this.phase === "loading") return;

    const seq = Number(data.seq);
    if (Number.isFinite(seq)) {
      if (seq <= (this.lastInputSeq.get(client.sessionId) ?? -1)) return; // stale / reordered
      this.lastInputSeq.set(client.sessionId, seq);
    }

    let { x, y } = data;
    if (typeof x !== "number" || typeof y !== "number") return;
    if (side === "guest") { x = TABLE.W - x; y = TABLE.H - y; } // client view -> host view
    this.sim.setPaddleTarget(side, x, y);
  }

  /* ───────────────────────── main loop ───────────────────────── */

  update(deltaMs) {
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
      this.epoch++;
      this.phase = "playing";
      this.sendEach((side) => ({ epoch: this.epoch, scores: this.scoresFor(side) }), "reset");
    }

    while (this.acc >= STEP) {
      this.acc -= STEP;
      this.tick++;
      if (this.phase === "playing") {
        const scorer = this.sim.step(STEP);
        if (scorer) { this.onGoal(scorer, now); break; }
      } else if (this.phase === "countdown" || this.phase === "goal") {
        // keep paddles following input so players can position themselves
        this.sim.paddles.host.vx = this.sim.paddles.host.vy = 0;
        this.sim.paddles.guest.vx = this.sim.paddles.guest.vy = 0;
      }
      if (this.tick % SNAPSHOT_EVERY === 0 && this.phase !== "waiting" && this.phase !== "loading" && this.phase !== "over") {
        this.sendSnapshots(now);
      }
    }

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
      if (seat && this.sideOf.has(seat.client.sessionId)) seat.client.send(type, build(side));
    }
  }

  sendSnapshots(now) {
    const { puck, paddles } = this.sim;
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
      const me = paddles[side];
      const opp = paddles[side === "host" ? "guest" : "host"];
      return {
        n: this.tick,
        t: now,
        e: this.epoch,
        puck: { x: mx(puck.x), y: my(puck.y), vx: round1(puck.vx * sgn), vy: round1(puck.vy * sgn) },
        you: { x: mx(me.x), y: my(me.y) },
        opp: { x: mx(opp.x), y: my(opp.y), vx: round1(opp.vx * sgn), vy: round1(opp.vy * sgn) },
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

  async finishMatch(reason, leaverSide = null) {
    if (this.settled) return;
    this.settled = true;
    this.phase = "over";

    const host = this.seats.host;
    const guest = this.seats.guest;
    const goals = { host: this.scores.host, guest: this.scores.guest };

    let winnerSide = null;
    if (reason === "player_left") winnerSide = leaverSide === "host" ? "guest" : "host";
    else if (goals.host > goals.guest) winnerSide = "host";
    else if (goals.guest > goals.host) winnerSide = "guest";

    const loserSide = winnerSide ? (winnerSide === "host" ? "guest" : "host") : null;
    const winnerSeat = winnerSide ? this.seats[winnerSide] : null;

    try {
      if (winnerSide) {
        await Promise.all([
          this.doTransaction(this.seats[winnerSide].userId, "ADD"),
          this.doTransaction(this.seats[loserSide].userId, "DEDUCT"),
        ]);
      }
      await game.findByIdAndUpdate(this.gameId, {
        status: "finished",
        endReason: reason,
        updatedAt: new Date(),
      });
      await gameRecord.create({
        gameID: this.gameId,
        players: [
          { user: host.userId, score: goals.host, coinsEarned: winnerSide === "host" ? this.ENTRY_FEE : 0 },
          { user: guest.userId, score: goals.guest, coinsEarned: winnerSide === "guest" ? this.ENTRY_FEE : 0 },
        ],
        winner: winnerSeat ? winnerSeat.userId : null,
        startTime: this.startedAt,
        endTime: new Date(),
      });
    } catch (error) {
      console.error("Error settling match:", error);
    }

    this.broadcast("game_over", {
      reason,
      scores: { [host.name]: goals.host, [guest.name]: goals.guest },
      winner: winnerSeat ? winnerSeat.name : "Draw",
    });

    // give clients a moment to show the result, then close the room
    this.clock.setTimeout(() => this.disconnect(), 15000);
  }

  doTransaction(playerId, transaction) {
    const delta = transaction === "ADD" ? this.ENTRY_FEE * this.rewardMultiplier : -this.ENTRY_FEE;
    return user.findByIdAndUpdate(playerId, { $inc: { coins: delta } })
      .then(() => console.log(`Coins ${transaction} for player ${playerId}`))
      .catch((error) => console.error(`Error on ${transaction} for ${playerId}:`, error));
  }
}
