import test from "node:test";
import assert from "node:assert/strict";
import { runMatch } from "./netlab/lab.mjs";
import * as PC from "../src/game/predictionCore.js";

// Deterministic (seeded bots, seeded delay lines), ~1 s each. These guard the high-ping tuning: if a future change makes
// play at 200-450 ms jerkier again, or changes how a good connection plays, one of these fails.

const adaptive = (rtt) => PC.netTuning(rtt);

test("netlab: a 20 ms connection plays exactly as it did before the high-ping tuning", async () => {
  const a = await runMatch({ rtt: 20, jitter: 2, seconds: 25, seed: 3 });
  const b = await runMatch({ rtt: 20, jitter: 2, seconds: 25, seed: 3, tuningFor: adaptive });
  assert.deepEqual(b.summary, a.summary);
});

for (const rtt of [200, 400, 450]) {
  test(`netlab: at ${rtt} ms the puck and opponent glide instead of teleporting`, async () => {
    const opts = { rtt, jitter: rtt * 0.1, seconds: 45 };
    const legacy = [await runMatch({ ...opts, seed: 1 }), await runMatch({ ...opts, seed: 2 })];
    const tuned = [await runMatch({ ...opts, seed: 1, tuningFor: adaptive }), await runMatch({ ...opts, seed: 2, tuningFor: adaptive })];
    const sum = (rs, k) => rs.reduce((s, r) => s + r.summary[k], 0);
    assert.ok(sum(tuned, "popPuck") < sum(legacy, "popPuck") * 0.85, `puck teleport distance ${sum(tuned, "popPuck")} vs ${sum(legacy, "popPuck")}`);
    assert.ok(sum(tuned, "bigPuck") < sum(legacy, "bigPuck") * 0.85, `big puck pops ${sum(tuned, "bigPuck")} vs ${sum(legacy, "bigPuck")}`);
    assert.ok(sum(tuned, "bigOpp") < sum(legacy, "bigOpp") * (rtt >= 300 ? 0.1 : 0.5), `big opponent pops ${sum(tuned, "bigOpp")} vs ${sum(legacy, "bigOpp")}`);
    // honesty: smoother must not mean a wildly wrong picture (puck error grew <= ~25% in measurements)
    assert.ok(sum(tuned, "puckErr") < sum(legacy, "puckErr") * 1.35, `puck error ${sum(tuned, "puckErr")} vs ${sum(legacy, "puckErr")}`);
  });
}

test("netlab: the ping estimate from input acks matches the simulated round trip", async () => {
  const r = await runMatch({ rtt: 400, jitter: 20, seconds: 20, seed: 5, tuningFor: adaptive });
  assert.ok(r.summary.rttEst > 380 && r.summary.rttEst < 470, `estimated ${r.summary.rttEst} ms for a 400 ms link`);
});

test("netlab: coalescing snapshots cuts replay work after stalls without hurting smoothness", async () => {
  const opts = { rtt: 400, jitter: 160, spikeMs: 600, spikeEveryS: 8, seconds: 40, seed: 4, tuningFor: adaptive };
  const each = await runMatch(opts);
  const once = await runMatch({ ...opts, coalesce: true });
  assert.ok(once.summary.replay < each.summary.replay * 0.6, `replay ${once.summary.replay} vs ${each.summary.replay} ticks/s`);
  assert.ok(once.summary.bigPuck < each.summary.bigPuck * 1.25 + 5, `big pops ${once.summary.bigPuck} vs ${each.summary.bigPuck}`);
});
