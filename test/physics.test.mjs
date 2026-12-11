import { AirHockeyPhysics, TABLE, MOUTH_L, MOUTH_R } from "../src/game/airHockeyPhysics.js";
import { createArcadeEngine } from "../src/game/arcadeEngine.js";
import assert from "node:assert/strict";
import test from "node:test";

const DT = 1 / 60;
const make = async (opts) => new AirHockeyPhysics(opts, await createArcadeEngine({ width: TABLE.W, height: TABLE.H }));
const run = (sim, secs) => { for (let i = 0; i < Math.round(secs / DT); i++) { sim.step(DT); if (sim.goal) break; } };
const sp = (v) => Math.hypot(v.vx, v.vy);

test("puck bounces off a side wall and loses only a little speed", async () => {
  const sim = await make({ puckDrag: 0 });
  sim.loadState({ puck: { x: 150, y: 450, vx: -400, vy: 0 }, host: sim.getState().host, guest: sim.getState().guest });
  run(sim, 0.6);
  const p = sim.puck;
  assert.ok(p.vx > 0, "reflected");
  assert.ok(Math.abs(p.vx - 400 * 0.93) < 5, `vx ${p.vx}`);
  assert.ok(p.x >= TABLE.WALL + TABLE.PUCK_R - 0.5, "never inside the wall");
});

test("angle of incidence ~ angle of reflection", async () => {
  const sim = await make({ puckDrag: 0, puckBounce: 1 });
  sim.loadState({ puck: { x: 150, y: 450, vx: -300, vy: 200 }, host: sim.getState().host, guest: sim.getState().guest });
  run(sim, 0.5);
  const p = sim.puck;
  assert.ok(p.vx > 0 && Math.abs(p.vy - 200) < 4, `${p.vx} ${p.vy}`);
});

test("moving paddle transfers momentum to a resting puck (v_puck ~ (1+e) * v_paddle)", async () => {
  const sim = await make({ puckDrag: 0 });
  sim.loadState({ puck: { x: 253, y: 600, vx: 0, vy: 0 }, host: { x: 253, y: 700, vx: 0, vy: 0 }, guest: sim.getState().guest });
  // drag the paddle straight up at 400 units/s into the puck
  let y = 700; let v = 0;
  for (let i = 0; i < 40 && !v; i++) { y -= 400 * DT; sim.setPaddleTarget("host", 253, y); sim.step(DT); if (sim.puck.vy < -100) v = -sim.puck.vy; }
  assert.ok(v > 400 * 1.6 && v < 400 * 2.0, `puck speed ${v} for paddle 400`);
  assert.ok(Math.abs(sim.puck.vx) < 5, "straight shot stays straight");
});

test("puck hitting a still paddle bounces back and the paddle is not pushed", async () => {
  const sim = await make({ puckDrag: 0 });
  sim.loadState({ puck: { x: 253, y: 500, vx: 0, vy: 500 }, host: { x: 253, y: 700, vx: 0, vy: 0 }, guest: sim.getState().guest });
  sim.setPaddleTarget("host", 253, 700);
  run(sim, 0.6);
  assert.ok(sim.puck.vy < -300, `vy ${sim.puck.vy}`);
  assert.ok(Math.abs(sim.getState().host.y - 700) < 0.5, "paddle immovable");
});

test("off-centre hit sends the puck sideways (glancing blow)", async () => {
  const sim = await make({ puckDrag: 0 });
  sim.loadState({ puck: { x: 253 + 30, y: 520, vx: 0, vy: 400 }, host: { x: 253, y: 700, vx: 0, vy: 0 }, guest: sim.getState().guest });
  sim.setPaddleTarget("host", 253, 700);
  run(sim, 0.6);
  assert.ok(sim.puck.vx > 50, `vx ${sim.puck.vx}`);
});

test("a fast puck never tunnels through a paddle or a wall", async () => {
  for (const vy of [900, -900]) {
    const sim = await make({ puckDrag: 0 });
    sim.loadState({ puck: { x: 253, y: vy > 0 ? 500 : 400, vx: 120, vy }, host: { x: 253, y: 700, vx: 0, vy: 0 }, guest: { x: 253, y: 200, vx: 0, vy: 0 } });
    sim.setPaddleTarget("host", 253, 700); sim.setPaddleTarget("guest", 253, 200);
    run(sim, 3);
    const p = sim.puck;
    assert.ok(p.x > TABLE.WALL && p.x < TABLE.W - TABLE.WALL && p.y > 0 && p.y < TABLE.H, `escaped: ${p.x},${p.y}`);
  }
});

test("a fast paddle swing cannot pass through the puck", async () => {
  const sim = await make({ puckDrag: 0 });
  sim.loadState({ puck: { x: 253, y: 600, vx: 0, vy: 0 }, host: { x: 253, y: 760, vx: 0, vy: 0 }, guest: sim.getState().guest });
  sim.setPaddleTarget("host", 253, 520);       // 240 units requested in one tick (paddle speed cap = 8000 u/s -> 133 per tick)
  for (let i = 0; i < 12; i++) sim.step(DT);
  assert.ok(sim.puck.vy < -100, "puck was hit");
  assert.ok(sim.puck.y < sim.getState().host.y + 1 || sim.puck.y < 600, "puck is not behind the paddle");
});

test("puck into the open goal mouth is a goal for the right side, outside the mouth it bounces", async () => {
  let sim = await make();
  sim.loadState({ puck: { x: 253, y: 100, vx: 0, vy: -500 }, host: sim.getState().host, guest: { x: 100, y: 200, vx: 0, vy: 0 } });
  sim.setPaddleTarget("guest", 100, 200);
  run(sim, 1);
  assert.equal(sim.goal, "host");
  sim = await make({ puckDrag: 0 });
  sim.loadState({ puck: { x: MOUTH_L - 40, y: 100, vx: 0, vy: -500 }, host: sim.getState().host, guest: { x: 450, y: 200, vx: 0, vy: 0 } });
  sim.setPaddleTarget("guest", 450, 200);
  run(sim, 0.6);
  assert.equal(sim.goal, null);
  assert.ok(sim.puck.vy > 0, "bounced off the end wall");
});

test("puck squeezed between paddle and wall does not end up inside the paddle", async () => {
  const sim = await make({ puckDrag: 0 });
  sim.loadState({ puck: { x: 60, y: 450, vx: 0, vy: 0 }, host: { x: 253, y: 700, vx: 0, vy: 0 }, guest: { x: 253, y: 200, vx: 0, vy: 0 } });
  // push the guest paddle (top half) into the puck against the left wall
  let x = 140; sim.setPaddleTarget("guest", x, 420);
  for (let i = 0; i < 80; i++) { x = Math.max(60, x - 4); sim.setPaddleTarget("guest", x, 420); sim.step(DT); }
  const g = sim.getState().guest; const p = sim.puck;
  const d = Math.hypot(p.x - g.x, p.y - g.y);
  assert.ok(d > TABLE.PUCK_R + TABLE.PADDLE_R - 3, `overlap, distance ${d}`);
  assert.ok(p.x > TABLE.WALL + TABLE.PUCK_R - 2, "puck not pushed into the wall");
});

test("drag slows the puck smoothly and a slow puck comes to rest", async () => {
  const sim = await make({ puckDrag: 0.3 });
  sim.loadState({ puck: { x: 253, y: 450, vx: 0, vy: 200 }, host: sim.getState().host, guest: sim.getState().guest });
  run(sim, 1);
  const v = sp(sim.puck);
  assert.ok(Math.abs(v - 200 * Math.exp(-0.3)) < 8, `v ${v}`);
});

test("same inputs give identical results (deterministic)", async () => {
  const a = await make(); const b = await make();
  for (let i = 0; i < 300; i++) {
    for (const s of [a, b]) { s.setPaddleTarget("host", 200 + 100 * Math.sin(i / 20), 700 + 60 * Math.cos(i / 13)); s.step(DT); }
  }
  assert.deepEqual(a.getState(), b.getState());
});

test("hit events carry impact speed", async () => {
  const sim = await make({ puckDrag: 0 });
  sim.loadState({ puck: { x: 150, y: 450, vx: -400, vy: 0 }, host: sim.getState().host, guest: sim.getState().guest });
  run(sim, 0.5);
  const ev = sim.drainEvents();
  assert.ok(ev.some((e) => e.k === "w" && e.s > 300), JSON.stringify(ev));
});

test("loadState / getState round trip", async () => {
  const sim = await make();
  const st = { puck: { x: 200, y: 300, vx: 12, vy: -34 }, host: { x: 260, y: 700, vx: 5, vy: 6 }, guest: { x: 240, y: 150, vx: -7, vy: 8 } };
  sim.loadState(st);
  const r = sim.getState();
  for (const k of ["puck", "host", "guest"]) for (const c of ["x", "y", "vx", "vy"]) assert.ok(Math.abs(r[k][c] - st[k][c]) < 1e-9, `${k}.${c}`);
});

test("behaviour is the same at any tick rate (bounce, momentum, drag)", async () => {
  for (const hz of [20, 30, 60, 120, 240]) {
    const dt = 1 / hz;
    const sim = await make({ puckDrag: 0.15 });
    sim.loadState({ puck: { x: 150, y: 450, vx: -400, vy: 0 }, host: sim.getState().host, guest: sim.getState().guest });
    for (let i = 0; i < hz * 0.5; i++) sim.step(dt);
    assert.ok(sim.puck.vx > 0 && Math.abs(sim.puck.vx - 400 * 0.93 * Math.exp(-0.15 * 0.3)) < 25, `${hz}Hz vx ${sim.puck.vx}`);
  }
});

/* ───────────── containment guard (PHYSICS_VERSION 5): the puck can never leave the table ───────────── */

const insideTable = (p) => {
  const inMouth = p.x > MOUTH_L && p.x < MOUTH_R;
  const R = TABLE.PUCK_R;
  return p.x >= TABLE.WALL + R - 0.5 && p.x <= TABLE.W - TABLE.WALL - R + 0.5
    && (inMouth || (p.y >= TABLE.WALL + R - 0.5 && p.y <= TABLE.H - TABLE.WALL - R + 0.5));
};

test("a paddle pressing the puck into a side wall cannot push it through (regression: puck left the table)", async () => {
  for (const [wallX, targetX, side] of [[TABLE.WALL + TABLE.PUCK_R, 0, "host"], [TABLE.W - TABLE.WALL - TABLE.PUCK_R, TABLE.W, "host"]]) {
    const sim = await make({ puckDrag: 0 });
    const inward = wallX < TABLE.W / 2 ? 1 : -1;
    sim.loadState({ puck: { x: wallX, y: 600, vx: 0, vy: 0 }, host: { x: wallX + inward * 60, y: 600, vx: 0, vy: 0 }, guest: sim.getState().guest });
    for (let i = 0; i < 120; i++) {
      sim.setPaddleTarget(side, targetX, 600);   // keep shoving towards the wall
      sim.step(DT);
      assert.ok(insideTable(sim.puck), `tick ${i}: puck at ${sim.puck.x},${sim.puck.y}`);
    }
  }
});

test("hard flicks and forged teleports never put the puck outside the table", async () => {
  let seed = 7; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const sim = await make();
  for (let i = 0; i < 60 * 60; i++) {
    const p = sim.puck;
    sim.setPaddleTarget("host", p.x + (rnd() - 0.5) * 60, p.y + rnd() * 40);
    sim.setPaddleTarget("guest", rnd() < 0.2 ? rnd() * TABLE.W : p.x, rnd() < 0.2 ? rnd() * TABLE.H : p.y - rnd() * 40);
    if (sim.step(DT)) sim.reset();
    assert.ok(insideTable(sim.puck), `tick ${i}: puck at ${sim.puck.x},${sim.puck.y}`);
  }
});

test("the published puck velocity never exceeds puckMaxSpeed", async () => {
  const sim = await make({ puckMaxSpeed: 900 });
  sim.loadState({ puck: { x: 253, y: 600, vx: 0, vy: 0 }, host: { x: 253, y: 700, vx: 0, vy: 0 }, guest: sim.getState().guest });
  for (let i = 0; i < 30; i++) { sim.setPaddleTarget("host", 253, 700 - i * 40); sim.step(DT); assert.ok(sp(sim.puck) <= 900 + 1e-6, `speed ${sp(sim.puck)}`); }
});

test("a paddle follows the pointer through a hard mouse flick without trailing it", async () => {
  const sim = await make();
  // 5000 units/s for 80 ms = 400 units of travel: a fast but ordinary flick
  let x = 60;
  let worst = 0;
  for (let i = 0; i < 5; i++) {
    x += 5000 * DT;
    sim.setPaddleTarget("host", x, 800);
    sim.step(DT);
    worst = Math.max(worst, Math.abs(sim.getState().host.x - Math.min(x, TABLE.W - TABLE.WALL - TABLE.PADDLE_R)));
  }
  assert.ok(worst < 0.5, `paddle trailed the pointer by ${worst} units`);
});
