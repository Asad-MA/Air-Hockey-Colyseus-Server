import { runMatch } from "./lab.mjs";
import * as PC from "../../src/game/predictionCore.js";

export async function avgRuns(opts, seeds = [1, 2, 3, 4], seconds = 60) {
  const acc = {}; let n = 0; let goals = 0;
  for (const seed of seeds) {
    const r = await runMatch({ ...opts, seed, seconds }); n++; goals += r.goals;
    for (const [k, v] of Object.entries(r.summary)) acc[k] = (acc[k] || 0) + v;
  }
  for (const k of Object.keys(acc)) acc[k] /= n;
  return { summary: acc, goals: goals / n, hits: 0 };
}
export const row = (s) => `puckErr ${s.puckErr.toFixed(0).padStart(3)}/${s.puckErrP95.toFixed(0).padStart(3)} oppErr ${s.oppErr.toFixed(0).padStart(3)}/${s.oppErrP95.toFixed(0).padStart(3)} puckPops ${s.popPuck.toFixed(0).padStart(5)}u/min (${s.bigPuck.toFixed(0).padStart(3)} big) oppPops ${s.popOpp.toFixed(0).padStart(5)} (${s.bigOpp.toFixed(0).padStart(3)} big) replay ${s.replay.toFixed(0).padStart(4)}/s`;

if (process.argv[1].endsWith("sweep.mjs")) {
  const which = process.argv[2] || "extrap";
  if (which === "extrap") {
    console.log("opponent extrapolation cap sweep (legacy smoothing), mean/p95 error in units");
    for (const rtt of [200, 400, 600]) {
      for (const cap of [0, 0.133, 0.25, 0.4, 0.6]) {
        const t = { ...PC.LEGACY_TUNING, oppExtrapMaxS: cap };
        const r = await avgRuns({ rtt, jitter: rtt * 0.1, tuningFor: () => t });
        console.log(`rtt ${rtt} cap ${String(cap).padEnd(5)} ${row(r.summary)}`);
      }
    }
  }
}
