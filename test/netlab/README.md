# Network lab

Headless matches at any ping, to MEASURE prediction / reconciliation changes instead of guessing.

* `lab.mjs`   - the lab: a server loop that mirrors `rooms/authrativeRoom.js` (one input per tick, queue collapse, acks,
                epoch bump on goals, mirrored guest snapshots) + two predicting clients built on `src/game/predictionCore.js`
                (the same functions the game scene runs) + delay lines with jitter / stalls + two bots that play.
* `run.mjs`   - `npm run netlab`: legacy vs adaptive tuning table.
* `sweep.mjs` - helper for parameter sweeps (`avgRuns`, `row`).
* `../netlab.test.mjs` - regression tests (part of `npm test`).

`src/game/predictionCore.js` must stay byte-identical with `public/game-core/physics/predictionCore.js` in the client repo.
After tuning, change `HIGH_PING_TUNING` / `FULL_AT_MS` there, run `npm run netlab`, copy the file across.
