import assert from "assert";
import { evaluateSeats, missingSides } from "../src/game/disconnectPolicy.js";

const seat = (side, connected, expired = false) => ({ side, connected, expired });
const seats = (h, g) => ({ host: h, guest: g });

describe("disconnectPolicy.evaluateSeats", () => {
  describe("before the match started", () => {
    it("waits while nobody has timed out", () => {
      const out = evaluateSeats(seats(seat("host", true), seat("guest", false)), { started: false });
      assert.deepStrictEqual(out, { type: "wait" });
    });
    it("cancels (no winner) when a player never shows up", () => {
      const out = evaluateSeats(seats(seat("host", true), seat("guest", false, true)), { started: false });
      assert.deepStrictEqual(out, { type: "cancel", reason: "opponent_no_show" });
    });
  });

  describe("live match", () => {
    it("keeps waiting while the away player is still inside the grace period", () => {
      const out = evaluateSeats(seats(seat("host", true), seat("guest", false)), { started: true });
      assert.deepStrictEqual(out, { type: "wait" });
    });
    it("connected player wins by forfeit when the other expires", () => {
      const out = evaluateSeats(seats(seat("host", true), seat("guest", false, true)), { started: true });
      assert.deepStrictEqual(out, { type: "forfeit", winner: "host", loser: "guest" });
    });
    it("works the same for the other side", () => {
      const out = evaluateSeats(seats(seat("host", false, true), seat("guest", true)), { started: true });
      assert.deepStrictEqual(out, { type: "forfeit", winner: "guest", loser: "host" });
    });
    it("does not decide yet when one expired but the other is ALSO away (they may still return)", () => {
      const out = evaluateSeats(seats(seat("host", false), seat("guest", false, true)), { started: true });
      assert.deepStrictEqual(out, { type: "wait" });
    });
    it("abandons when both expired", () => {
      const out = evaluateSeats(seats(seat("host", false, true), seat("guest", false, true)), { started: true });
      assert.deepStrictEqual(out, { type: "abandon" });
    });
    it("nobody expired -> wait", () => {
      assert.deepStrictEqual(evaluateSeats(seats(seat("host", true), seat("guest", true)), { started: true }), { type: "wait" });
    });
  });
});

describe("disconnectPolicy.missingSides", () => {
  it("lists only seats that are away and still inside their grace period", () => {
    assert.deepStrictEqual(missingSides(seats(seat("host", false), seat("guest", true))), ["host"]);
    assert.deepStrictEqual(missingSides(seats(seat("host", false, true), seat("guest", true))), []);
    assert.deepStrictEqual(missingSides(seats(seat("host", false), seat("guest", false))), ["host", "guest"]);
  });
});
