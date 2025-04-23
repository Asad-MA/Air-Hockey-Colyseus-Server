import { Room } from "@colyseus/core";
import { LobbyState , Player } from "./schema/lobbySchema.js";
import { JWT } from "@colyseus/auth";
import { GameState } from "./schema/gameState.js";

export class GameRoom extends Room {
  maxClients = 2;
  autoDispose = false;
  state =  new LobbyState();
  gameState = new GameState();
  playersMeta = [];
  readyPlayers = new Map();

      //Authenticate
      static async onAuth(client , options , context) {
        const userData =  await JWT.verify(context.token);
        //console.log("userData" , userData);
        return userData;
    }


    // Keeps the player record
    // Also implements the way where a user joins the room only once
    

    onCreate(options) {
        // console.log('Game Room Created: ' , options);
        console.log('Game State: ' , this.gameState);
        this.broadcast("welcome" , "Welcome to the game room");
        this.onMessage("gameStart", (client, message) => {
          this.broadcast("gameStart" , message , {except: client} );
        });

        this.onMessage('ready', (client, data) => {
            this.state.p.get(client.sessionId).status = "ready";
            const readyPlayers = [...this.state.p.values()].filter(player => player.status === 'ready');
            if(readyPlayers.length === this.state.p.size){ 
              //this.broadcast("ready" , data );
              readyPlayers[0].client.send('ready' , {message: readyPlayers[1].name + 'is Ready!!!'});
              readyPlayers[1].client.send('ready' , {message: readyPlayers[0].name + 'is Ready!!!'})
             }
            
        }

        
        );

        this.onMessage('position' , (client , data) => {
          this.broadcast('clientInputs' , data , {except: client});
        });
      
        // Network Physics Implementation (new)

        this.onMessage('game_state' , (client , gameState) => {
          this.gameState.player1.x = 10;
          this.broadcast('game_state' , gameState , {except: client});
        });

        this.onMessage('Goal' , (client , data) => {
          this.broadcast('Goal' , data, {except: client} );
        })

        this.onMessage('pause' , (client , gameState ) => {
          this.broadcast('pause' , gameState, {except: client} );
        });

        this.onMessage('resume' , (client , gameState ) => {
          this.broadcast('resume' , gameState , {except: client});
        });

        // End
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
        console.log(this.state.p.size);
        player.name = auth.name;
        player.id = client.sessionId;
        player.email = auth.email;       
        player.client = client;
        player.status = "waiting"; 
        player.isHost = this.state.p.size === 0;
        this.state.p.set(client.sessionId, player);
        

        
        console.log('Room Locked:' , this.locked);
        console.log('Total Players: ' , this.state.p.size);
        console.log(client.sessionId, "joined!");
        client.send("pre_player_join" , {name: player.name , isHost: player.isHost});
        if(this.locked){
          setTimeout(()=>{
            const PLAYERS = [...this.state.p.values()];
          //  console.log(PLAYERS[1] , PLAYERS[0]);
            PLAYERS[0].client.send("player_join" , {name: PLAYERS[1].name , isHost: PLAYERS[1].isHost});
            PLAYERS[1].client.send("player_join" ,  {name: PLAYERS[0].name , isHost: PLAYERS[0].isHost});
          }, 1000)
          
        }
          // this.broadcast("player_join" , {name: player.name});
    }

  onLeave (client, consented) {
    console.log(client.sessionId, "left!");
  }

  onDispose() {
    console.log("Game room: ", this.roomId, "disposing...");
  }

}
