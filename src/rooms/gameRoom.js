import { Room } from "@colyseus/core";
import { LobbyState , Player } from "./schema/lobbySchema.js";
import { JWT } from "@colyseus/auth";

export class GameRoom extends Room {
  maxClients = 2;
  state =  new LobbyState();
  playersMeta = [];

      //Authenticate
      static async onAuth(client , options , context) {
        const userData =  await JWT.verify(context.token);
        //console.log("userData" , userData);
        return userData;
    }


    // Keeps the player record
    // Also implements the way where a user joins the room only once
    

    onCreate(options) {
        console.log('Game Room Created: ' , options);
        this.broadcast("welcome" , "Welcome to the game room");
        // this.onMessage("type", (client, message) => {

        // });

    }

    onJoin(client, options , auth) {
        for (let [sessionId, player] of this.state.p.entries()) {
            if (player.email === auth.email) {
                console.log(`Player with email ${auth.email} is already in the room.`);
                client.leave();
                return;
            }
        }

        // console.log(auth , this.state.p) ;
        const player = new Player();
        player.name = auth.name;
        player.id = client.sessionId;
        player.email = auth.email;        
        this.state.p.set(client.sessionId, player);

        console.log(this.state.p.size);
        console.log('Room Locked:' , this.locked);
        console.log(client.sessionId, "joined!");
        if(this.locked){
          this.state.p.forEach((player) => {
            this.playersMeta.push({playerId: player.id , name: player.name});
          });
          this.broadcast("Players" , this.playersMeta);
        }
          
    }

  onLeave (client, consented) {
    console.log(client.sessionId, "left!");
  }

  onDispose() {
    console.log("room", this.roomId, "disposing...");
  }

}
