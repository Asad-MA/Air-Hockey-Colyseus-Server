import { Room } from "@colyseus/core";
import { JWT } from "@colyseus/auth";

export class BaseRoom extends Room {
  playersMeta = [];
  readyPlayers = new Map();

  static async onAuth(client, options, context) {
    const userData = await JWT.verify(context.token);
    // console.log('USerData: ' , userData);
    return userData;
  }

  isAlreadyInRoom(auth) {
    for (let [_, player] of this.state.p.entries()) {
      if (player.email === auth.email) return true;
    }
    return false;
  }
}
