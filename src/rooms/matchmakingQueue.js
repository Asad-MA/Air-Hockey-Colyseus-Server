import { Room , matchMaker } from "@colyseus/core";
import { LobbyState , Player } from "./schema/lobbySchema.js";
import { JWT } from "@colyseus/auth";
import { StateView } from "@colyseus/schema";

export class MatchMakingRoom extends Room {
    maxClients = 100;
    state =  new LobbyState();

    //Authenticate
    static async onAuth(client , options , context) {
        const userData =  await JWT.verify(context.token);
        //console.log("userData" , userData);
        return userData;
    }


    // Keeps the player record
    // Also implements the way where a user joins the room only once
    

    onCreate(options) {
        //console.log(options);
        this.onMessage("type", (client, message) => {

           // this.broadcast("type" ,message , {except: client} )
            //
            // handle "type" message.
            //
        });

        this.onMessage('ping', (client, data) => {
            
            client.send('pong', data);
        });

    }

   async onJoin(client, options , auth) {
        for (let [sessionId, player] of this.state.p.entries()) {
            if (player.email === auth.email) {
                console.log(`Player with email ${auth.email} is already in the room.`);
                client.send("error" , 'You are already in the room');
                client.leave(1000);
                return;
            }
        }

        

        console.log( Player) ;
        const player =  new Player();
        player.name = auth.name;
        player.id = client.sessionId;
        player.email = auth.email;     
        player.client = client;   
        this.state.p.set(client.sessionId, player);

        client.send("Player_Data" , auth);

        console.log(this.state.p.size);

        console.log(client.sessionId, "joined!");
        if(this.state.p.size > 1){
            console.log("Creating a new room");
            const room = await matchMaker.createRoom('GAME' , {name: 'GAME ROOM'});

            console.log('GAME ROOM IS CREATED: ' , room.roomId);

            const player1 = this.state.p.entries().next().value[1].client;
            const player2 = player.client;

            // console.log("Player1: " , player1);
            // console.log("Player2: " , player2);

            player1.send("match_found" , room.roomId);
            player2.send("match_found" , room.roomId);
            
        }
    }



    onLeave(client, consented) {
        console.log(client.sessionId, "left the Lobby Room!");
        if(this.state.p.has(client.sessionId))
            this.state.p.delete(client.sessionId);
    }

    onDispose() {
        console.log("room", this.roomId, "disposing...");
    }

  
    

}