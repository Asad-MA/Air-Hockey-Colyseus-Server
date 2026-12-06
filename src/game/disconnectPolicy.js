/**
 * Pure decision logic for "what happens to the match now that a seat changed?".
 * No timers, no Colyseus, no I/O -> trivially unit-testable.
 *
 * A seat looks like:
 *   { side: 'host'|'guest', connected: boolean, expired: boolean }
 * `expired` means: the player was away for longer than the grace period
 * (or never showed up in time) and has forfeited their place.
 *
 * Outcomes:
 *   { type: 'wait' }                       nothing to decide yet
 *   { type: 'cancel', reason }             match never started -> no result, no coins move
 *   { type: 'forfeit', winner, loser }     live match, the connected player wins
 *   { type: 'abandon' }                    live match, both players gone -> no winner, no coins move
 */
export const OTHER_SIDE = { host: "guest", guest: "host" };

export function evaluateSeats(seats, { started }) {
  const list = ["host", "guest"].map((s) => seats[s]).filter(Boolean);
  const expired = list.filter((s) => s.expired);

  if (!started) {
    // Before the first whistle nobody has won anything: any no-show cancels the match.
    return expired.length ? { type: "cancel", reason: "opponent_no_show" } : { type: "wait" };
  }

  if (expired.length >= 2) return { type: "abandon" };

  if (expired.length === 1) {
    const loser = expired[0];
    const winner = seats[OTHER_SIDE[loser.side]];
    if (winner && winner.connected && !winner.expired) {
      return { type: "forfeit", winner: winner.side, loser: loser.side };
    }
  }
  return { type: "wait" };
}

/** Which seats are currently the reason the match is paused? */
export function missingSides(seats) {
  return ["host", "guest"].filter((s) => seats[s] && !seats[s].connected && !seats[s].expired);
}
