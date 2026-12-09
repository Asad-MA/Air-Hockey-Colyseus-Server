/**
 * Server adapter: Arcade Physics without Phaser (https://github.com/yandeu/arcade-physics).
 * Same interface as the client's public/game-core/physics/arcadeEngine.js, see airHockeyPhysics.js.
 */
import { LoadArcadePhysics } from "arcade-physics";

export async function createArcadeEngine({ width, height }) {
  const physics = await LoadArcadePhysics({ width, height, gravity: { x: 0, y: 0 } });
  const world = physics.world;
  world.fixedStep = false;     // we drive the fixed time step ourselves: exactly one Arcade step per engine.step()

  return {
    world,
    /** Dynamic circle body centred on (x, y). */
    circle(x, y, r) {
      const body = physics.add.body(x - r, y - r, r * 2, r * 2);
      body.setCircle(r);
      return body;
    },
    /** Static box with its top-left corner at (x, y). */
    box(x, y, w, h) {
      return physics.add.staticBody(x, y, w, h);
    },
    collide(a, b, callback) {
      return physics.add.collider(a, b, callback);
    },
    /** Teleport a circle body so its CENTRE is at (cx, cy), keeping its velocity. */
    place(body, cx, cy) {
      const vx = body.velocity.x; const vy = body.velocity.y;
      body.reset(cx - body.halfWidth, cy - body.halfHeight);
      body.setVelocity(vx, vy);
    },
    /** One Arcade step of `dt` seconds. */
    step(dt) {
      world.update(0, dt * 1000);
      world.postUpdate();
    },
    destroy() {
      world.destroy?.();
    },
  };
}
