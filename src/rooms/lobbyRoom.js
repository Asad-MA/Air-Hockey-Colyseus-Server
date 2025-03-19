import { Room } from "@colyseus/core";
import { lobbyState } from "./schema/lobbySchema.js";

export class LobbyRoom extends Room {
    maxClients = 100;
    state = new lobbyState();

    //Authenticate


    // Keeps the player record
    // Also implements the way where a user joins the room only once
    

    onCreate(options) {
        console.log(options);
        this.onMessage("type", (client, message) => {

            this.broadcast("type" ,message , {except: client} )
            //
            // handle "type" message.
            //
        });

    }

    onJoin(client, options) {
        console.log(options);
        console.log(client.sessionId, "joined!");
    }

    onLeave(client, consented) {
        console.log(client.sessionId, "left!");
    }

    onDispose() {
        console.log("room", this.roomId, "disposing...");
    }

}