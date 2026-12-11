/**
 * ╔══════════════════════════════════════════════════════════════════════════════════════════╗
 * ║  AIR HOCKEY – GAME SETTINGS  (edit this file, then restart the game server)             ║
 * ╚══════════════════════════════════════════════════════════════════════════════════════════╝
 *
 * This is the single place for the values that must be identical on the server and in every client.
 * The server reads this file and sends the relevant parts to both players when a match starts (and again on a
 * re-join), so the client simulation always runs with exactly the server's numbers: there is nothing to edit
 * in the client repo.
 *
 * Units: table units (the table is 506 x 900), seconds. Speeds are table units per second.
 */

export const GAME_SETTINGS = {

  /* ───────────────────────────── 1. SERVER TICK RATE ─────────────────────────────────────────
   * How many times per second the server simulates the match, reads player input and sends a snapshot.
   * Common values: 20, 30, 40, 50, 60, 90, 120, 144, 240   (any whole number from 10 to 240 works).
   *
   *   lower  -> less CPU and bandwidth, but input and hits feel less immediate
   *   higher -> smoother and more responsive, but every player costs `tickRate` messages per second each way
   *
   * 60 is the sensible default. 120+ only makes sense on a fast LAN with a few players.
   * The client follows automatically (it runs the same fixed time step as the server).
   * Environment override: TICK_RATE=120
   */
  tickRate: 60,

  /* ───────────────────────────── 2. PHYSICS (server AND client) ──────────────────────────────
   * Handled by Arcade Physics on both sides (yandeu/arcade-physics on the server, Phaser Arcade in the browser).
   */
  physics: {
    puckMaxSpeed: 900,    // the puck can never move faster than this
    paddleMaxSpeed: 8000, // cap on how fast a paddle may travel (also stops teleporting with forged input).
                          // Keep it above a hard mouse flick (4-6k units/s) or the paddle visibly lags the pointer.
    puckDrag: 0.15,       // air drag: the puck loses speed like exp(-puckDrag * seconds). 0 = ice without friction
    puckBounce: 0.93,     // bounciness for walls AND paddles: 1 = no energy lost, 0.8 = dead puck
    puckMass: 1,          // Arcade reflects the puck in the paddle's frame when the two masses are equal.
    paddleMass: 1,        //   Make the paddle heavier for harder hits that move the puck more, lighter for softer ones.
    physicsHz: 240,       // Arcade steps per second inside every tick (higher = safer against tunnelling, more CPU)
    restSpeed: 3,         // below this speed the puck counts as stopped
    minHitSpeed: 40,      // impacts slower than this make no hit sound / spark
  },

  /* ───────────────────────────── 3. SOUND (client) ───────────────────────────────────────────
   * Sent to the clients together with the physics settings.
   */
  audio: {
    // Goal sound. A file name inside Air-Hockey-Multiplayer/public/game-core/assets/sfx/ (the original is
    // 'glitch-c.wav'), or 'synth' for the generated stadium horn / crowd sound.
    goalSound: 'glitch-c.wav',
    // The sting that used to play when the match starts ("GO!"). Off by default; the 3-2-1 beeps stay.
    gameStartSound: false,
  },

  /* ───────────────────────────── 4. ADMIN PANEL ──────────────────────────────────────────────
   * The admin panel ("Manage Game") stores puck max speed and friction in the database.
   * true : those two values from the database win over puckMaxSpeed / puckDrag above (once the admin saved them)
   * false: this file always wins
   */
  adminPanelOverrides: true,
};

/* ═══════════════════════════ nothing below needs editing ═══════════════════════════ */

export const TICK_RATE_RANGE = Object.freeze({ min: 10, max: 240 });
export const COMMON_TICK_RATES = Object.freeze([20, 30, 40, 50, 60, 90, 120, 144, 240]);

const num = (v, fallback, { min = -Infinity, max = Infinity } = {}) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/**
 * Validated copy of the settings for one match. Bad values fall back to safe ones (with a warning) instead of
 * taking the server down. `admin` = { puckMaxSpeed, puckDrag } from the database, if any.
 */
export function resolveSettings(admin = {}, source = GAME_SETTINGS, env = process.env) {
  const warn = (msg) => console.warn(`[gameSettings] ${msg}`);

  let tickRate = Math.round(num(env.TICK_RATE ?? source.tickRate, 60));
  if (tickRate < TICK_RATE_RANGE.min || tickRate > TICK_RATE_RANGE.max) {
    warn(`tickRate ${tickRate} is outside ${TICK_RATE_RANGE.min}-${TICK_RATE_RANGE.max}, using 60`);
    tickRate = 60;
  }

  const p = source.physics || {};
  const physics = {
    puckMaxSpeed: num(p.puckMaxSpeed, 900, { min: 50, max: 5000 }),
    paddleMaxSpeed: num(p.paddleMaxSpeed, 8000, { min: 100, max: 20000 }),
    puckDrag: num(p.puckDrag, 0.15, { min: 0, max: 20 }),
    puckBounce: num(p.puckBounce, 0.93, { min: 0, max: 1.5 }),
    puckMass: num(p.puckMass, 1, { min: 0.01, max: 1000 }),
    paddleMass: num(p.paddleMass, 1, { min: 0.01, max: 1000 }),
    physicsHz: Math.round(num(p.physicsHz, 240, { min: 30, max: 1000 })),
    restSpeed: num(p.restSpeed, 3, { min: 0, max: 100 }),
    minHitSpeed: num(p.minHitSpeed, 40, { min: 0, max: 1000 }),
  };

  const applied = [];
  if (source.adminPanelOverrides) {
    if (Number(admin.puckMaxSpeed) > 0) { physics.puckMaxSpeed = Number(admin.puckMaxSpeed); applied.push('puckMaxSpeed'); }
    if (typeof admin.puckDrag === 'number' && admin.puckDrag >= 0) { physics.puckDrag = admin.puckDrag; applied.push('puckDrag'); }
  }

  const a = source.audio || {};
  const audio = {
    goalSound: typeof a.goalSound === 'string' && a.goalSound.trim() ? a.goalSound.trim() : 'synth',
    gameStartSound: !!a.gameStartSound,
  };

  return { tickRate, physics, audio, adminApplied: applied };
}
