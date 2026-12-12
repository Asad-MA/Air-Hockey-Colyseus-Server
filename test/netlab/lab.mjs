/**
 * Network lab: plays whole matches headlessly at any ping so prediction / reconciliation changes can be MEASURED.
 *
 *   server   mirrors rooms/authrativeRoom.js: one queued input per player per tick, queue collapse, ack, epoch bump on
 *            goals, mirrored snapshots for the guest (same physics module, same Arcade engine as production)
 *   clients  run the real functions from predictionCore.js on the real AirHockeyPhysics, with the same fixed-tick
 *            accumulator, pending-input replay and visual-correction offsets as scenes/game.js
 *   network  a delay line per direction: one-way = rtt/2, jitter, in-order delivery (TCP), optional stalls + bursts
 *   players  two bots with human-like speed limits that chase / strike / defend using what THEY see on their screen
 *
 * What is measured (per client, then averaged), all in table units (the table is 506 x 900, paddle diameter 72):
 *   predErr   how far the shown puck / opponent is from what the server will say when my input arrives there
 *             (server state at t + one-way delay). Lower = the screen tells the truth about the near future.
 *   pops      visual teleports: movement per frame beyond what is physically possible (puck: 1.15 x puckMaxSpeed,
 *             opponent paddle: 3500 u/s). Reported as total units per minute and number of big pops (> 15 u) per minute.
 *   replay    physics ticks re-simulated per second by reconciliation (CPU cost; mobile phones matter here)
 */
import { AirHockeyPhysics, TABLE, paddleBounds } from "../../src/game/airHockeyPhysics.js";
import { createArcadeEngine } from "../../src/game/arcadeEngine.js";
import { GAME_SETTINGS } from "../../src/config/gameSettings.js";
import * as PC from "../../src/game/predictionCore.js";

const TICK = 60;
const STEP = 1 / TICK;
const STEP_MS = 1000 / TICK;
const GOAL_PAUSE_MS = 1500;
const MAX_INPUT_MS = 70;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const mirrorPt = (o) => ({ x: TABLE.W - o.x, y: TABLE.H - o.y, vx: -o.vx, vy: -o.vy });

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

/** One direction of the connection. In-order, optional jitter and stalls. */
class DelayLine {
  constructor({ oneWay, jitter = 0, spikeMs = 0, spikeEveryS = 10 }, rnd) {
    Object.assign(this, { oneWay, jitter, spikeMs, spikeEveryS, rnd });
    this.q = []; this.last = 0;
  }
  push(now, msg) {
    let at = now + Math.max(0, this.oneWay + (this.rnd() - 0.5) * this.jitter);
    if (this.spikeMs > 0) {
      const period = this.spikeEveryS * 1000; const phase = now % period;
      if (phase < this.spikeMs) at = Math.max(at, now - phase + this.spikeMs);
    }
    at = Math.max(at, this.last); this.last = at;
    this.q.push({ at, msg });
  }
  due(now, fn) { while (this.q.length && this.q[0].at <= now) fn(this.q.shift().msg); }
}

class LabServer {
  constructor(sim) {
    this.sim = sim; this.tick = 0; this.epoch = 0; this.phase = "playing"; this.goalResumeAt = 0;
    this.queues = { host: [], guest: [] }; this.lastQueued = { host: -1, guest: -1 }; this.lastAck = { host: -1, guest: -1 };
    this.scores = { host: 0, guest: 0 }; this.history = []; this.hits = 0;
  }
  onInput(side, d) {
    if (d.e !== this.epoch || d.seq <= this.lastQueued[side]) return;
    this.lastQueued[side] = d.seq;
    let { x, y } = d; if (side === "guest") { x = TABLE.W - x; y = TABLE.H - y; }
    const q = this.queues[side]; q.push({ seq: d.seq, x, y }); if (q.length > 30) q.shift();
  }
  consume() {
    for (const side of ["host", "guest"]) {
      const q = this.queues[side]; if (!q.length) continue;
      if (q.length > Math.max(4, Math.ceil(TICK * MAX_INPUT_MS / 1000))) q.splice(0, q.length - 1);
      const inp = q.shift(); this.sim.setPaddleTarget(side, inp.x, inp.y); this.lastAck[side] = inp.seq;
    }
  }
  /** one server tick at wall time `now` (ms); `send(side, msg)` puts a message on that player's down link */
  update(now, send) {
    if (this.phase === "goal" && now >= this.goalResumeAt) {
      this.sim.reset(); this.queues.host.length = this.queues.guest.length = 0; this.epoch++; this.phase = "playing";
      for (const s of ["host", "guest"]) send(s, { type: "reset", e: this.epoch });
    }
    this.tick++; this.consume();
    if (this.phase === "playing") {
      const scorer = this.sim.step(STEP);
      if (scorer) {
        this.scores[scorer]++; this.phase = "goal"; this.goalResumeAt = now + GOAL_PAUSE_MS;
        this.snapshots(now, send);
        for (const s of ["host", "guest"]) send(s, { type: "Goal" });
        this.record(now); return;
      }
    } else this.sim.stepPaddles(STEP);
    this.hits += this.sim.drainEvents().filter((e) => e.k === "p").length;
    this.snapshots(now, send); this.record(now);
  }
  record(now) { const s = this.sim.getState(); this.history.push({ t: now, puck: { ...s.puck }, host: { ...s.host }, guest: { ...s.guest } }); }
  snapshots(now, send) {
    const { puck, host, guest } = this.sim.getState();
    const P = { host, guest };
    for (const side of ["host", "guest"]) {
      const f = side === "guest" ? mirrorPt : (o) => ({ x: o.x, y: o.y, vx: o.vx, vy: o.vy });
      send(side, { type: "game_state", snap: { n: this.tick, e: this.epoch, ack: this.lastAck[side], puck: f(puck), you: f(P[side]), opp: f(P[side === "host" ? "guest" : "host"]) } });
    }
  }
}

/** A human-ish player: waits at home, goes behind the puck, swings through it, retreats. Reads only its own screen. */
class Bot {
  constructor(rnd, home) { this.rnd = rnd; this.pos = { ...home }; this.home = home; this.state = "home"; this.timer = 0; this.lastPuck = null; this.aimErr = 0; }
  update(dt, view) {
    const { puck, me } = view;
    const sp = this.lastPuck ? Math.hypot(puck.x - this.lastPuck.x, puck.y - this.lastPuck.y) / dt : 0;
    const vy = this.lastPuck ? (puck.y - this.lastPuck.y) / dt : 0;
    this.lastPuck = { x: puck.x, y: puck.y };
    this.timer -= dt;
    const aim = { x: TABLE.W / 2 + this.aimErr, y: 20 };
    const dx = aim.x - puck.x; const dy = aim.y - puck.y; const l = Math.hypot(dx, dy) || 1; const ux = dx / l; const uy = dy / l;
    const behind = { x: clamp(puck.x - ux * 84, 60, TABLE.W - 60), y: Math.min(puck.y - uy * 84, TABLE.H - 56) };
    let want = this.home; let speed = 2200;
    if (this.state === "home") {
      want = { x: clamp(puck.x, 100, TABLE.W - 100), y: 800 };
      if (puck.y > TABLE.H * 0.42 && (vy > -120 || sp < 150)) { this.state = "approach"; this.timer = 1.6; this.aimErr = (this.rnd() - 0.5) * 220; }
    }
    if (this.state === "approach") {
      want = behind; speed = 3000;
      const d = Math.hypot(me.x - behind.x, me.y - behind.y);
      if (d < 30) { this.state = "strike"; this.timer = 0.2; }
      else if (this.timer <= 0 || puck.y < TABLE.H * 0.35) this.state = "home";
    }
    if (this.state === "strike") {
      want = { x: puck.x + ux * 110, y: puck.y + uy * 110 }; speed = 4800;
      if (this.timer <= 0) { this.state = "retreat"; this.timer = 0.4; }
    }
    if (this.state === "retreat") { want = { x: this.home.x + (this.rnd() - 0.5) * 20, y: 810 }; speed = 3200; if (this.timer <= 0) this.state = "home"; }
    const mx = want.x - this.pos.x; const my = want.y - this.pos.y; const d = Math.hypot(mx, my); const m = Math.min(d, speed * dt);
    if (d > 1e-6) { this.pos.x += (mx / d) * m; this.pos.y += (my / d) * m; }
    return this.pos;
  }
}

class LabClient {
  constructor({ side, sim, tuningFor, coalesce, rnd, up }) {
    this.side = side; this.sim = sim; this.tuningFor = tuningFor; this.coalesce = coalesce; this.up = up;
    const home = { x: TABLE.W / 2, y: 790 };
    this.bot = new Bot(rnd, home);
    this.localTarget = { ...home };
    this.pending = []; this.seq = 0; this.epochFirstSeq = 1; this.epoch = 0; this.phase = "playing"; this.acc = 0;
    this.ticksSinceSnap = 0; this.rttEst = null; this.latest = null;
    const s = sim.getState();
    this.oppSnap = { x: s.guest.x, y: s.guest.y, vx: 0, vy: 0 };
    this.off = { puck: { x: 0, y: 0 }, opp: { x: 0, y: 0 } };
    this.prev = this.capture(); this.shown = this.capture(); this.prevShown = null;
    this.metrics = { frames: 0, replayed: 0, samples: [], popUnits: { puck: 0, opp: 0 }, bigPops: { puck: 0, opp: 0 }, maxPop: { puck: 0, opp: 0 } };
    this.nextFrame = rnd() * STEP_MS;   // frames are not phase-locked to the server
  }
  capture() { const s = this.sim.getState(); return { puck: { x: s.puck.x, y: s.puck.y }, opp: { x: s.guest.x, y: s.guest.y }, me: { x: s.host.x, y: s.host.y } }; }
  get playing() { return this.phase === "playing"; }
  tuning() { return this.tuningFor(this.rttEst == null ? 0 : this.rttEst); }
  oppMaxTicks() { return Math.max(1, Math.round(this.tuning().oppExtrapMaxS * TICK)); }

  onMessage(m) {
    if (m.type === "game_state") { if (this.coalesce) this.latest = m.snap; else this.reconcile(m.snap); return; }
    if (m.type === "Goal") { this.phase = "goal"; return; }
    if (m.type === "reset") {
      this.epoch = m.e; this.epochFirstSeq = this.seq + 1; this.sim.reset(); this.pending.length = 0; this.ticksSinceSnap = 0; this.latest = null;
      this.off.puck.x = this.off.puck.y = this.off.opp.x = this.off.opp.y = 0; this.phase = "playing";
      this.prev = this.capture(); this.shown = this.capture();
    }
  }

  fixedTick(now) {
    this.prev = this.capture();
    const input = { seq: ++this.seq, x: this.localTarget.x, y: this.localTarget.y };
    this.up.push(now, { type: "input", d: { seq: input.seq, e: this.epoch, x: input.x, y: input.y } });
    this.pending.push(input); if (this.pending.length > Math.ceil(3 * TICK)) this.pending.shift();
    PC.simTick(this.sim, input, PC.oppTarget(this.oppSnap, ++this.ticksSinceSnap, STEP, this.oppMaxTicks()), STEP, this.playing);
    this.sim.drainEvents();
  }

  reconcile(snap) {
    if (snap.e !== this.epoch) return;
    const before = this.shown;
    while (this.pending.length && this.pending[0].seq <= snap.ack) this.pending.shift();
    if (PC.ackedThisEpoch(snap.ack, this.epochFirstSeq)) this.rttEst = PC.updateRttEstimate(this.rttEst, this.pending.length, STEP);
    const r = PC.replayFromSnapshot(this.sim, snap, this.pending, { step: STEP, oppMaxTicks: this.oppMaxTicks(), playing: this.playing });
    this.oppSnap = r.oppSnap; this.ticksSinceSnap = this.pending.length; this.metrics.replayed += r.replayed;
    this.prev = this.capture();
    const now = this.capture(); const tu = this.tuning();
    this.off.puck = PC.correctionOffset(before.puck, now.puck, tu.snapDistance.puck);
    this.off.opp = PC.correctionOffset(before.opp, now.opp, tu.snapDistance.opp);
  }

  frame(now, view) {
    if (this.coalesce && this.latest) { const s = this.latest; this.latest = null; this.reconcile(s); }
    const target = this.bot.update(STEP, { puck: this.shown.puck, me: this.shown.me });
    const b = paddleBounds("host");
    this.localTarget = { x: clamp(target.x, b.minX, b.maxX), y: clamp(target.y, b.minY, b.maxY) };
    this.acc += STEP;
    while (this.acc >= STEP - 1e-9) { this.acc -= STEP; this.fixedTick(now); }

    const cur = this.capture(); const a = clamp(this.acc / STEP, 0, 1); const tu = this.tuning();
    const place = (key, p, c) => {
      PC.decayOffset(this.off[key], STEP, tu.smoothTau[key], tu.correctionSpeed[key]);
      return { x: lerp(p.x, c.x, a) + this.off[key].x, y: lerp(p.y, c.y, a) + this.off[key].y };
    };
    const puck = place("puck", this.prev.puck, cur.puck); const opp = place("opp", this.prev.opp, cur.opp);
    const me = { x: cur.me.x, y: cur.me.y };
    const old = this.shown; this.shown = { puck, opp, me };
    this.metrics.frames++;
    if (this.phase === "playing") {
      const lim = { puck: GAME_SETTINGS.physics.puckMaxSpeed * 1.15 * STEP, opp: 3500 * STEP };
      for (const k of ["puck", "opp"]) {
        const excess = Math.max(0, Math.hypot(this.shown[k].x - old[k].x, this.shown[k].y - old[k].y) - lim[k]);
        this.metrics.popUnits[k] += excess; if (excess > 15) this.metrics.bigPops[k]++; this.metrics.maxPop[k] = Math.max(this.metrics.maxPop[k], excess);
      }
      this.metrics.samples.push({ t: now, puck, opp });
    }
  }
}

export async function runMatch({ rtt = 0, jitter = 0, spikeMs = 0, spikeEveryS = 10, seconds = 60, tuningFor = () => PC.LEGACY_TUNING, coalesce = false, seed = 1 }) {
  const rnd = rng(seed);
  const cfg = { ...GAME_SETTINGS.physics };
  const mk = async () => new AirHockeyPhysics(cfg, await createArcadeEngine({ width: TABLE.W, height: TABLE.H }));
  const server = new LabServer(await mk()); server.sim.reset();
  const link = () => ({ up: new DelayLine({ oneWay: rtt / 2, jitter, spikeMs, spikeEveryS }, rnd), down: new DelayLine({ oneWay: rtt / 2, jitter, spikeMs, spikeEveryS }, rnd) });
  const links = { host: link(), guest: link() };
  const clients = {};
  for (const side of ["host", "guest"]) {
    const sim = await mk(); sim.reset();
    clients[side] = new LabClient({ side, sim, tuningFor, coalesce, rnd, up: links[side].up });
  }
  const send = (side, msg) => links[side].down.push(nowMs, msg);
  let nowMs = 0; let serverNext = 0;
  const total = seconds * 1000;
  for (nowMs = 0; nowMs < total; nowMs++) {
    for (const side of ["host", "guest"]) {
      links[side].up.due(nowMs, (m) => server.onInput(side, m.d));
      links[side].down.due(nowMs, (m) => clients[side].onMessage(m));
    }
    if (nowMs >= serverNext) { server.update(nowMs, send); serverNext += STEP_MS; }
    for (const side of ["host", "guest"]) { const c = clients[side]; if (nowMs >= c.nextFrame) { c.frame(nowMs); c.nextFrame += STEP_MS; } }
  }

  // ground truth: server state at (t + one-way), seen from each client's own perspective
  const out = { rtt, goals: server.scores.host + server.scores.guest, hits: server.hits, perClient: [] };
  for (const side of ["host", "guest"]) {
    const c = clients[side]; const errs = { puck: [], opp: [] };
    for (const s of c.metrics.samples) {
      const idx = Math.min(server.history.length - 1, Math.floor((s.t + rtt / 2) / STEP_MS));
      const h = server.history[idx]; if (!h) continue;
      const f = side === "guest" ? mirrorPt : (o) => o;
      const tp = f(h.puck); const to = f(side === "host" ? h.guest : h.host);
      errs.puck.push(Math.hypot(s.puck.x - tp.x, s.puck.y - tp.y)); errs.opp.push(Math.hypot(s.opp.x - to.x, s.opp.y - to.y));
    }
    const stat = (a) => { const v = [...a].sort((x, y) => x - y); return { mean: v.reduce((p, q) => p + q, 0) / (v.length || 1), p95: v[Math.floor(v.length * 0.95)] || 0 }; };
    const min = seconds / 60;
    out.perClient.push({
      puckErr: stat(errs.puck), oppErr: stat(errs.opp),
      popPerMin: { puck: c.metrics.popUnits.puck / min, opp: c.metrics.popUnits.opp / min },
      bigPopsPerMin: { puck: c.metrics.bigPops.puck / min, opp: c.metrics.bigPops.opp / min },
      maxPop: c.metrics.maxPop, replayPerSec: c.metrics.replayed / seconds, rttEst: c.rttEst,
    });
  }
  const avg = (f) => out.perClient.reduce((s, c) => s + f(c), 0) / out.perClient.length;
  out.summary = {
    puckErr: avg((c) => c.puckErr.mean), puckErrP95: avg((c) => c.puckErr.p95), oppErr: avg((c) => c.oppErr.mean), oppErrP95: avg((c) => c.oppErr.p95),
    popPuck: avg((c) => c.popPerMin.puck), popOpp: avg((c) => c.popPerMin.opp), bigPuck: avg((c) => c.bigPopsPerMin.puck), bigOpp: avg((c) => c.bigPopsPerMin.opp),
    maxPopPuck: Math.max(...out.perClient.map((c) => c.maxPop.puck)), replay: avg((c) => c.replayPerSec), rttEst: avg((c) => c.rttEst || 0),
  };
  for (const c of Object.values(clients)) c.sim.destroy();
  server.sim.destroy();
  return out;
}

export const fmt = (r) => {
  const s = r.summary;
  return `puckErr ${s.puckErr.toFixed(0).padStart(3)} (p95 ${s.puckErrP95.toFixed(0).padStart(3)})  oppErr ${s.oppErr.toFixed(0).padStart(3)} (p95 ${s.oppErrP95.toFixed(0).padStart(3)})  ` +
    `puck pops ${s.popPuck.toFixed(0).padStart(5)} u/min ${s.bigPuck.toFixed(1).padStart(5)} big/min max ${s.maxPopPuck.toFixed(0).padStart(3)}  opp pops ${s.popOpp.toFixed(0).padStart(5)} u/min ${s.bigOpp.toFixed(1).padStart(5)} big/min  replay ${s.replay.toFixed(0).padStart(5)} t/s  goals ${r.goals} hits ${r.hits}`;
};
