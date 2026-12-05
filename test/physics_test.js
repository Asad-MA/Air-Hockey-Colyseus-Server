import assert from "assert";
import { AirHockeyPhysics, TABLE, MOUTH_L, MOUTH_R, paddleBounds } from "../src/game/airHockeyPhysics.js";

const DT = 1 / 60;
const parkPaddles = (sim) => {
  for (const side of ["host", "guest"]) {
    const p = sim.paddles[side];
    p.x = p.tx = 60;
  }
};
const run = (sim, seconds) => {
  let goal = null;
  for (let i = 0; i < seconds * 60 && !goal; i++) goal = sim.step(DT);
  return goal;
};

describe("AirHockeyPhysics", () => {
  it("bounces off side walls and stays inside the table", () => {
    const sim = new AirHockeyPhysics();
    sim.puck.x = 100; sim.puck.y = 450; sim.puck.vx = -400; sim.puck.vy = 0;
    run(sim, 3);
    assert.ok(sim.puck.x >= TABLE.WALL + TABLE.PUCK_R - 1e-6);
    assert.ok(sim.puck.x <= TABLE.W - TABLE.WALL - TABLE.PUCK_R + 1e-6);
  });

  it("bounces off the end wall outside the goal mouth", () => {
    const sim = new AirHockeyPhysics();
    sim.puck.x = 60; sim.puck.y = 200; sim.puck.vx = 0; sim.puck.vy = -500;
    const goal = run(sim, 2);
    assert.strictEqual(goal, null);
    assert.ok(sim.puck.y >= TABLE.WALL + TABLE.PUCK_R - 1e-6);
  });

  it("awards a goal to host when puck enters the top mouth", () => {
    const sim = new AirHockeyPhysics();
    parkPaddles(sim);
    sim.puck.x = TABLE.W / 2; sim.puck.y = 300; sim.puck.vy = -500;
    assert.strictEqual(run(sim, 2), "host");
  });

  it("awards a goal to guest when puck enters the bottom mouth", () => {
    const sim = new AirHockeyPhysics();
    parkPaddles(sim);
    sim.puck.x = TABLE.W / 2; sim.puck.y = 600; sim.puck.vy = 500;
    assert.strictEqual(run(sim, 2), "guest");
  });

  it("bounces off the goal post instead of passing through it", () => {
    const sim = new AirHockeyPhysics();
    sim.puck.x = MOUTH_L - 2; sim.puck.y = 150; sim.puck.vy = -600;
    assert.strictEqual(run(sim, 2), null);
  });

  it("never tunnels through a fast paddle", () => {
    const sim = new AirHockeyPhysics();
    sim.puck.x = 253; sim.puck.y = 500; sim.puck.vx = 0; sim.puck.vy = 0;
    // host paddle slams upward through the puck at max allowed speed
    sim.paddles.host.x = 253; sim.paddles.host.y = 700;
    sim.paddles.host.tx = 253; sim.paddles.host.ty = 700;
    sim.setPaddleTarget("host", 253, paddleBounds("host").minY);
    for (let i = 0; i < 60; i++) sim.step(DT);
    assert.ok(sim.puck.vy < 0, "puck should be knocked toward the opponent");
    assert.ok(sim.puck.y < sim.paddles.host.y, "puck must stay ahead of the paddle");
  });

  it("caps puck speed", () => {
    const sim = new AirHockeyPhysics({ puckMaxSpeed: 500 });
    sim.puck.vx = 3000; sim.puck.vy = 3000;
    sim.step(DT);
    assert.ok(Math.hypot(sim.puck.vx, sim.puck.vy) <= 500 + 1e-6);
  });

  it("keeps paddles inside their own half", () => {
    const sim = new AirHockeyPhysics();
    sim.setPaddleTarget("host", -999, 0);
    sim.setPaddleTarget("guest", 9999, 9999);
    run(sim, 1);
    assert.ok(sim.paddles.host.y >= TABLE.H / 2);
    assert.ok(sim.paddles.guest.y <= TABLE.H / 2);
  });

  it("ignores non-finite input", () => {
    const sim = new AirHockeyPhysics();
    const { tx, ty } = sim.paddles.host;
    sim.setPaddleTarget("host", NaN, Infinity);
    assert.strictEqual(sim.paddles.host.tx, tx);
    assert.strictEqual(sim.paddles.host.ty, ty);
  });

  it("is deterministic", () => {
    const a = new AirHockeyPhysics(), b = new AirHockeyPhysics();
    for (const s of [a, b]) { s.puck.vx = 321; s.puck.vy = -222; s.setPaddleTarget("host", 100, 700); }
    run(a, 5); run(b, 5);
    assert.deepStrictEqual(a.puck, b.puck);
  });

  it("soak: random play never produces NaN or escapes the table", () => {
    const sim = new AirHockeyPhysics();
    let seed = 42;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
    for (let i = 0; i < 60 * 120; i++) {
      if (i % 10 === 0) {
        sim.setPaddleTarget("host", rnd() * TABLE.W, TABLE.H / 2 + rnd() * 400);
        sim.setPaddleTarget("guest", rnd() * TABLE.W, rnd() * 450);
      }
      if (sim.step(DT)) sim.reset();
      const p = sim.puck;
      assert.ok(Number.isFinite(p.x + p.y + p.vx + p.vy));
      assert.ok(p.x > 0 && p.x < TABLE.W && p.y > -TABLE.PUCK_R && p.y < TABLE.H + TABLE.PUCK_R);
    }
  });

  it("stepPaddles moves paddles but never the puck", () => {
    const sim = new AirHockeyPhysics();
    sim.puck.vx = 300;
    sim.setPaddleTarget("host", 100, 700);
    for (let i = 0; i < 30; i++) sim.stepPaddles(DT);
    assert.strictEqual(sim.puck.x, TABLE.W / 2);
    assert.ok(Math.abs(sim.paddles.host.x - 100) < 1e-6);
  });

  it("client reconciliation: loadState + input replay equals the continuous simulation", () => {
    // "server" runs N ticks with inputs; "client" snapshots at tick K, then replays K+1..N
    const inputs = [];
    for (let i = 0; i < 240; i++) {
      inputs.push({
        host: { x: 253 + 150 * Math.sin(i / 17), y: 700 - 120 * Math.abs(Math.sin(i / 23)) },
        guest: { x: 253 + 120 * Math.cos(i / 19), y: 150 + 60 * Math.sin(i / 29) },
      });
    }
    const tick = (sim, i) => {
      sim.setPaddleTarget("host", inputs[i].host.x, inputs[i].host.y);
      sim.setPaddleTarget("guest", inputs[i].guest.x, inputs[i].guest.y);
      sim.step(DT);
    };
    const server = new AirHockeyPhysics();
    server.puck.vx = 250; server.puck.vy = -420;
    let snap = null;
    const K = 100;
    for (let i = 0; i < 240; i++) {
      tick(server, i);
      if (i === K) snap = server.getState();
    }
    const client = new AirHockeyPhysics();
    client.loadState(snap);
    for (let i = K + 1; i < 240; i++) tick(client, i);
    assert.deepStrictEqual(client.getState(), server.getState());
  });

  it("a puck pinned between paddle and end wall slides out instead of sinking into the paddle", () => {
    const sim = new AirHockeyPhysics();
    sim.puck.x = 120; sim.puck.y = TABLE.H - TABLE.WALL - TABLE.PUCK_R; // resting on the bottom wall
    const b = paddleBounds("host");
    sim.paddles.host.x = sim.paddles.host.tx = 125;
    sim.paddles.host.y = sim.paddles.host.ty = b.maxY - 20;
    sim.setPaddleTarget("host", 125, b.maxY);
    for (let i = 0; i < 30; i++) sim.step(DT);
    const p = sim.paddles.host;
    const d = Math.hypot(sim.puck.x - p.x, sim.puck.y - p.y);
    assert.ok(d >= TABLE.PUCK_R + TABLE.PADDLE_R - 1, "puck must not stay inside the paddle (distance " + d.toFixed(1) + ")");
  });

  it("soak with an aggressive paddle: puck never stays deeply inside it", () => {
    const sim = new AirHockeyPhysics();
    let seed = 7;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
    let worst = 0;
    for (let i = 0; i < 60 * 180; i++) {
      if (i % 6 === 0) {
        sim.setPaddleTarget("host", sim.puck.x + (rnd() - 0.5) * 60, sim.puck.y + (rnd() - 0.2) * 80);
        // (both paddles squeezing one puck against the same wall is a degenerate pinch – tested separately)
        sim.setPaddleTarget("guest", 253, 80);
      }
      if (sim.step(DT)) sim.reset();
      for (const side of ["host", "guest"]) {
        const p = sim.paddles[side];
        const depth = TABLE.PUCK_R + TABLE.PADDLE_R - Math.hypot(sim.puck.x - p.x, sim.puck.y - p.y);
        if (depth > worst) worst = depth;
      }
    }
    assert.ok(worst < 12, "worst overlap " + worst.toFixed(1));
  });
});
