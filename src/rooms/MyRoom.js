import { Room } from "@colyseus/core";
import { lobbyState } from "./schema/lobbySchema.js";

export class MyRoom extends Room {
  maxClients = 4;
  state = new lobbyState();

  onCreate (options) {
    console.log(options);
    this.onMessage("type", (client, message) => {
      //
      // handle "type" message.
      //
    });

  }

  onJoin (client, options) {
    console.log(client , options);
    console.log(client.sessionId, "joined!");
  }

  onLeave (client, consented) {
    console.log(client.sessionId, "left!");
  }

  onDispose() {
    console.log("room", this.roomId, "disposing...");
  }

}
