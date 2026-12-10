import { resolveSettings, GAME_SETTINGS, COMMON_TICK_RATES } from "../src/config/gameSettings.js";
import assert from "node:assert/strict";
import test from "node:test";

test("defaults are valid", () => {
  const r = resolveSettings({}, GAME_SETTINGS, {});
  assert.equal(r.tickRate, 60);
  assert.equal(r.audio.goalSound, "glitch-c.wav");
  assert.equal(r.audio.gameStartSound, false);
});
test("every common tick rate is accepted", () => {
  for (const hz of COMMON_TICK_RATES) assert.equal(resolveSettings({}, { ...GAME_SETTINGS, tickRate: hz }, {}).tickRate, hz);
});
test("TICK_RATE env wins; nonsense falls back to 60", () => {
  assert.equal(resolveSettings({}, GAME_SETTINGS, { TICK_RATE: "120" }).tickRate, 120);
  assert.equal(resolveSettings({}, { ...GAME_SETTINGS, tickRate: 5000 }, {}).tickRate, 60);
  assert.equal(resolveSettings({}, { ...GAME_SETTINGS, tickRate: "abc" }, {}).tickRate, 60);
});
test("admin panel values override only when enabled", () => {
  const admin = { puckMaxSpeed: 700, puckDrag: 0.4 };
  assert.equal(resolveSettings(admin, GAME_SETTINGS, {}).physics.puckMaxSpeed, 700);
  assert.equal(resolveSettings(admin, { ...GAME_SETTINGS, adminPanelOverrides: false }, {}).physics.puckMaxSpeed, 900);
});
test("out-of-range physics values are clamped", () => {
  const r = resolveSettings({}, { ...GAME_SETTINGS, physics: { puckBounce: 9, puckMaxSpeed: -1 } }, {});
  assert.equal(r.physics.puckBounce, 1.5);
  assert.equal(r.physics.puckMaxSpeed, 50);
});
