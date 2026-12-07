import assert from "assert";

// Short timings so the suite is fast. Must be set BEFORE the modules read them.
process.env.RECONNECT_GRACE_MS = "500";
process.env.RESUME_COUNTDOWN_MS = "150";
process.env.INITIAL_JOIN_TIMEOUT_MS = "800";
process.env.QUEUE_MAX_WAIT_MS = "60000";
process.env.JWT_SECRET = "test-secret";

const { boot } = await import("@colyseus/testing");
const { default: config } = await import("@colyseus/tools");
const { Client } = await import("colyseus.js");
const { matchMaker } = await import("@colyseus/core");
const { JWT } = await import("@colyseus/auth");
const { AuthorativeRoom, JOIN_ERROR } = await import("../src/rooms/authrativeRoom.js");
const { MatchMakingRoom, QUEUE_ERROR } = await import("../src/rooms/matchmakingQueue.js");
const { services } = await import("../src/services/matchSettlement.js");
const { activeMatches } = await import("../src/services/activeMatches.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class FakeSettlement {
  constructor() { this.coins = new Map(); this.settled = []; this.cancelled = []; }
  reset() { this.coins.clear(); this.settled = []; this.cancelled = []; }
  async loadSettings() { return { entryFee: 200, timeLimit: 1, rewardMultiplier: 2, puck: {} }; }
  async getCoins(id) { return this.coins.has(id) ? this.coins.get(id) : null; }
  async createGame() { return "game-1"; }
  async settle(m) { this.settled.push(m); }
  async cancel(id) { this.cancelled.push(id); }
}

/** A test player: owns a Colyseus client + a JWT, and records every message of its current room. */
class Player {
  constructor(name, url) {
    this.name = name;
    this.email = `${name}@test.dev`;
    this.userId = `uid-${name}`;
    this.url = url;
    this.inbox = [];
    this.room = null;
  }
  async login() {
    this.token = await JWT.sign({ userId: this.userId, email: this.email, name: this.name });
    this.client = new Client(this.url);
    this.client.auth.token = this.token;
    return this;
  }
  attach(room) {
    this.room = room;
    room.onMessage("*", (type, data) => this.inbox.push({ type, data }));
    room.send("hello", {});            // listeners are in place: now the server may talk to us
    return room;
  }
  async queue() { return this.attach(await this.client.joinOrCreate("MATCH_MAKING_QUEUE", {})); }
  async join(roomId) { return this.attach(await this.client.joinById(roomId, {})); }
  all(type) { return this.inbox.filter((m) => m.type === type).map((m) => m.data); }
  last(type) { return this.all(type).at(-1); }
  async waitFor(type, { timeout = 3000, after = 0 } = {}) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const hit = this.inbox.slice(after).find((m) => m.type === type);
      if (hit) return hit.data;
      await sleep(10);
    }
    throw new Error(`${this.name}: timed out waiting for "${type}" (got: ${this.inbox.map((m) => m.type).join(",")})`);
  }
  /** Behaves like the real client: answers player_join with ready, ready with client_loaded. */
  autoplay() {
    // NB: Colyseus delivers a message to its specific handler OR to "*", never both -> record here too.
    const on = (type, fn) => this.room.onMessage(type, (data) => { this.inbox.push({ type, data }); fn(data); });
    on("player_join", () => this.room.send("ready", {}));
    on("ready", () => this.room.send("client_loaded", {}));
    on("rejoin", () => this.room.send("client_loaded", {}));   // the Game scene is up again
    return this;
  }
  drop() { this.room.leave(false); }          // socket closes without consent (network loss / tab closed)
  leave() { this.room.leave(true); }          // explicit leave
  mark() { return this.inbox.length; }
}

describe("matchmaking + reconnection (real Colyseus server, fake persistence)", function () {
  this.timeout(15000);
  let server, url, fake, realSettlement;

  before(async () => {
    realSettlement = services.settlement;
    fake = services.settlement = new FakeSettlement();
    JWT.settings.secret = "test-secret";
    server = await boot(config({
      initializeGameServer: (gs) => {
        gs.define("AUTHENTICATED_GAME", AuthorativeRoom);
        gs.define("MATCH_MAKING_QUEUE", MatchMakingRoom);
      },
    }), 2599);
    url = "ws://127.0.0.1:2599";
  });
  after(async () => { services.settlement = realSettlement; await server.shutdown(); });
  beforeEach(async () => { await server.cleanup(); fake.reset(); });

  const makePlayers = async (...names) => {
    const ps = [];
    for (const n of names) { fake.coins.set(`uid-${n}`, 1000); ps.push(await new Player(n, url).login()); }
    return ps;
  };

  /** Pairs two players through the real queue and brings both to the countdown. */
  async function startMatch(a, b) {
    await a.queue(); await b.queue();
    const roomId = await a.waitFor("match_found");
    assert.strictEqual(await b.waitFor("match_found"), roomId);
    a.room.leave(); b.room.leave();
    await a.join(roomId); a.autoplay();
    await b.join(roomId); b.autoplay();
    await a.waitFor("game_start"); await b.waitFor("game_start");
    return matchMaker.getLocalRoomById(roomId);
  }

  /* ───────────── matchmaking ───────────── */

  it("pairs four players into two separate matches, nobody twice", async () => {
    const [a, b, c, d] = await makePlayers("a", "b", "c", "d");
    for (const p of [a, b, c, d]) await p.queue();
    const ids = await Promise.all([a, b, c, d].map((p) => p.waitFor("match_found")));
    assert.strictEqual(ids[0], ids[1]);
    assert.strictEqual(ids[2], ids[3]);
    assert.notStrictEqual(ids[0], ids[2]);
    assert.strictEqual(matchMaker.getLocalRoomById(ids[0]).seats.host.email, "a@test.dev");
    assert.strictEqual(matchMaker.getLocalRoomById(ids[2]).seats.host.email, "c@test.dev");
  });

  it("tells both players what is at stake when the opponent is known", async () => {
    const [a, b] = await makePlayers("a", "b");
    await startMatch(a, b);
    assert.deepStrictEqual(a.last("player_join").stake, { entryFee: 200, reward: 400 });
    assert.deepStrictEqual(b.last("player_join").stake, { entryFee: 200, reward: 400 });
  });

  it("a third player waits instead of being paired with an already matched player", async () => {
    const [a, b, c] = await makePlayers("a", "b", "c");
    await a.queue(); await b.queue();
    await a.waitFor("match_found");
    await c.queue();
    await sleep(200);
    assert.strictEqual(c.all("match_found").length, 0);
    assert.ok(c.last("queue_status"));
  });

  it("the same player queueing twice keeps only one entry (newest wins)", async () => {
    const [a] = await makePlayers("a");
    const first = await a.queue();
    const a2 = new Player("a", url); await a2.login();
    await a2.queue();
    await sleep(100);
    assert.ok(a.all("queue_replaced").length === 1);
    assert.strictEqual(a2.all("queue_status").at(-1).waiting, 1);
  });

  it("rejects players who cannot afford the entry fee with a clear error", async () => {
    const [a] = await makePlayers("a");
    fake.coins.set("uid-a", 5);
    await assert.rejects(() => a.queue(), (e) => e.message === QUEUE_ERROR.INSUFFICIENT_COINS);
  });

  it("rejects unknown users", async () => {
    const [a] = await makePlayers("a");
    fake.coins.delete("uid-a");
    await assert.rejects(() => a.queue(), (e) => e.message === QUEUE_ERROR.USER_NOT_FOUND);
  });

  it("sends a player who already has a live match back to it", async () => {
    const [a, b] = await makePlayers("a", "b");
    const room = await startMatch(a, b);
    const a2 = new Player("a", url); await a2.login();
    await a2.queue();
    assert.strictEqual(await a2.waitFor("match_found"), room.roomId);
  });

  it("game room only accepts its two players", async () => {
    const [a, b, eve] = await makePlayers("a", "b", "eve");
    const room = await startMatch(a, b);
    await assert.rejects(() => eve.join(room.roomId), (e) => e.message === JOIN_ERROR.NOT_A_PARTICIPANT);
    a.drop(); await sleep(50);                 // also while a seat is free
    await assert.rejects(() => eve.join(room.roomId), (e) => e.message === JOIN_ERROR.NOT_A_PARTICIPANT);
  });

  /* ───────────── pause / resume ───────────── */

  it("pauses for both and tells the remaining player why; resumes when the player is back in time", async () => {
    const [a, b] = await makePlayers("a", "b");
    const room = await startMatch(a, b);
    await sleep(3100);                         // countdown is over, the puck is in play
    assert.strictEqual(room.phase, "playing");
    const sinceB = b.mark();

    a.drop();
    const paused = await b.waitFor("game_paused", { after: sinceB });
    assert.strictEqual(paused.reason, "opponent_disconnected");
    assert.strictEqual(paused.player, "a");
    assert.ok(paused.graceMs > 0 && paused.graceMs <= 500);
    assert.ok(paused.message.includes("a"));
    assert.strictEqual(room.paused, true);

    const frozenTick = room.tick;
    await sleep(150);
    assert.strictEqual(room.tick, frozenTick, "simulation must be frozen while paused");

    // a comes back (new socket, same seat) well inside the grace period
    const rejoined = new Player("a", url); await rejoined.login();
    await rejoined.join(room.roomId); rejoined.autoplay();
    const info = await rejoined.waitFor("rejoin");
    assert.strictEqual(info.phase, room.phase);
    assert.ok(info.physics && info.scores);

    const resumed = await b.waitFor("game_resumed", { after: sinceB });
    assert.ok(resumed.resumeInMs > 0);
    await rejoined.waitFor("game_resumed");
    await sleep(250);
    assert.strictEqual(room.paused, false);
    assert.ok(room.tick > frozenTick, "simulation runs again after resume");
    assert.strictEqual(fake.settled.length, 0, "nothing is settled for a short disconnect");
  });

  it("a drop during the pre-game countdown restarts the countdown once both are back", async () => {
    const [a, b] = await makePlayers("a", "b");
    const room = await startMatch(a, b);
    assert.strictEqual(room.phase, "countdown");
    const sinceB = b.mark();
    a.drop();
    await b.waitFor("game_paused", { after: sinceB });
    const re = new Player("a", url); await re.login(); await re.join(room.roomId); re.autoplay();
    await b.waitFor("game_start", { after: sinceB });          // fresh countdown for both
    assert.strictEqual(room.paused, false);
    assert.strictEqual(room.phase, "countdown");
  });

  it("a new connection of the same player replaces a half-dead old one (no 'room is locked')", async () => {
    const [a, b] = await makePlayers("a", "b");
    const room = await startMatch(a, b);
    await sleep(3100);
    const sinceB = b.mark();
    const second = new Player("a", url); await second.login();
    await second.join(room.roomId); second.autoplay();        // old socket of "a" is still open
    await second.waitFor("rejoin");
    await b.waitFor("game_resumed", { after: sinceB });
    assert.strictEqual(room.seats.host.client.sessionId, second.room.sessionId);
    assert.strictEqual(fake.settled.length, 0);
  });

  it("an explicit leave is handled exactly like a drop (pause + grace)", async () => {
    const [a, b] = await makePlayers("a", "b");
    const room = await startMatch(a, b);
    const sinceB = b.mark();
    a.leave();
    await b.waitFor("game_paused", { after: sinceB });
    assert.strictEqual(room.paused, true);
  });

  it("the match clock does not run while paused", async () => {
    const [a, b] = await makePlayers("a", "b");
    const room = await startMatch(a, b);
    await sleep(3100);                         // countdown (3s) is over, match is playing
    assert.strictEqual(room.phase, "playing");
    const before = room.matchEnd - Date.now();
    a.drop(); await sleep(250);
    const re = new Player("a", url); await re.login(); await re.join(room.roomId); re.autoplay();
    await re.waitFor("game_resumed");
    await sleep(400);
    const after = room.matchEnd - Date.now();
    assert.ok(after > before - 400, `lost ${before - after}ms of match time to the pause`);
  });

  /* ───────────── forfeit ───────────── */

  it("declares the connected player the winner when the other does not return within the grace period", async () => {
    const [a, b] = await makePlayers("a", "b");
    await startMatch(a, b);
    const sinceB = b.mark();
    a.drop();
    const over = await b.waitFor("game_over", { after: sinceB, timeout: 2000 });
    assert.strictEqual(over.reason, "opponent_timeout");
    assert.strictEqual(over.winner, "b");
    assert.ok(over.message);
    assert.strictEqual(over.winnerSide, "guest");
    assert.deepStrictEqual(over.goals, { host: 0, guest: 0 });
    assert.strictEqual(over.entryFee, 200);
    assert.strictEqual(over.reward, 400, "winner reward = entryFee x multiplier, as settled");
    await sleep(50);
    assert.strictEqual(fake.settled.length, 1);
    assert.strictEqual(fake.settled[0].winnerSide, "guest");
    assert.strictEqual(fake.settled[0].reason, "opponent_timeout");
    assert.strictEqual(await activeMatches.get("a@test.dev"), null, "players are released for new matches");
  });

  it("a player who comes back after the grace period is refused", async () => {
    const [a, b] = await makePlayers("a", "b");
    const room = await startMatch(a, b);
    a.drop();
    await b.waitFor("game_over", { timeout: 2000 });
    const late = new Player("a", url); await late.login();
    await assert.rejects(() => late.join(room.roomId), (e) => e.message === JOIN_ERROR.GRACE_EXPIRED);
  });

  it("both players away -> abandoned, no winner, no coins move", async () => {
    const [a, b] = await makePlayers("a", "b");
    await startMatch(a, b);
    const watcher = await new Player("w", url).login();
    a.drop(); b.drop();
    await sleep(900);
    assert.strictEqual(fake.settled.length, 1);
    assert.strictEqual(fake.settled[0].winnerSide, null);
    assert.strictEqual(fake.settled[0].reason, "abandoned");
    void watcher;
  });

  it("if A expires first while B is also away, B still wins by returning inside its own grace period", async () => {
    const [a, b] = await makePlayers("a", "b");
    const room = await startMatch(a, b);
    a.drop();
    await sleep(250);
    b.drop();
    await sleep(350);                          // A (500ms) expired, B (at ~250+500) still has time
    const back = new Player("b", url); await back.login();
    await back.join(room.roomId); back.autoplay();
    await back.waitFor("rejoin");
    const over = await back.waitFor("game_over", { timeout: 2000 });
    assert.strictEqual(over.winner, "b");
    assert.strictEqual(fake.settled[0].winnerSide, "guest");
  });

  /* ───────────── no-show before the game starts ───────────── */

  it("cancels the match (nobody pays) when the opponent never joins", async () => {
    const [a, b] = await makePlayers("a", "b");
    await a.queue(); await b.queue();
    const roomId = await a.waitFor("match_found");
    a.room.leave(); b.room.leave();
    await a.join(roomId);                      // b never shows up
    const cancelled = await a.waitFor("match_cancelled", { timeout: 2500 });
    assert.strictEqual(cancelled.reason, "opponent_no_show");
    assert.strictEqual(fake.settled.length, 0);
    assert.strictEqual(await activeMatches.get("a@test.dev"), null);
  });
});
