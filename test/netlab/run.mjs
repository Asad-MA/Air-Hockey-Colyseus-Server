/**
 * Network lab report: plays whole matches headlessly at different pings and prints how smooth / truthful the screen is.
 *
 *   npm run netlab                      legacy vs adaptive tuning at 20-600 ms (4 seeds x 60 s each, ~1 min)
 *   RTTS=200,400 SECS=30 npm run netlab custom pings / match length
 *   JITTER=0.4 SPIKE=600 npm run netlab  jitter as a fraction of the ping, and a stall (ms) every 8 s
 *
 * Columns: puckErr / oppErr = mean / p95 distance (table units) between what is on screen and what the server will say
 * when my input reaches it; pops = visible teleports (units per minute, and how many are larger than 15 units);
 * replay = physics ticks re-simulated per second by reconciliation (CPU).
 */
import { avgRuns, row } from "./sweep.mjs";
import * as PC from "../../src/game/predictionCore.js";

const secs = Number(process.env.SECS || 60);
const rtts = (process.env.RTTS || "20,100,200,300,400,450,600").split(",").map(Number);
const jit = Number(process.env.JITTER || 0.1);
const spikeMs = Number(process.env.SPIKE || 0);
console.log(`legacy vs adaptive tuning, ${secs}s matches x 4 seeds, jitter ${jit * 100}% of ping${spikeMs ? `, ${spikeMs} ms stall every 8 s` : ""}`);
for (const rtt of rtts) {
  const base = { rtt, jitter: rtt * jit, spikeMs, spikeEveryS: 8 };
  const a = await avgRuns(base, [1, 2, 3, 4], secs);
  const b = await avgRuns({ ...base, tuningFor: PC.netTuning, coalesce: true }, [1, 2, 3, 4], secs);
  console.log(`rtt ${String(rtt).padStart(3)} legacy   ${row(a.summary)}\n        adaptive ${row(b.summary)}`);
}
