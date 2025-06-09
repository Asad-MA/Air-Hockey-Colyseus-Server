import { Room } from "@colyseus/core";
import { LobbyState, Player } from "./schema/lobbySchema.js";
import { JWT } from "@colyseus/auth";
import { GameState } from "./schema/gameState.js";

import { BaseRoom } from "./baseRoom.js";

export class GameRoom extends BaseRoom {
  maxClients = 2;
  autoDispose = false;
  playersMeta = [];
  readyPlayers = new Map();
  gameId = null;
  Host = null;

  timer = null;
  matchDuration = 0.6 * 60 * 1000; // 3 minutes
  goalCount = new Map();


  // Keeps the player record
  // Also implements the way where a user joins the room only once


  onCreate(options) {

    this.state = new LobbyState();
    this.gameState = new GameState();
    this.challenger = options.challenger;
    this.opponent = options.opponent;
    this.setPrivate(true);

    // console.log('Game Room Created: ' , options);
    // console.log('Game State: ' , this.gameState);
    this.broadcast("welcome", "Welcome to the game room");
    this.onMessage("gameStart", (client, message) => {
      this.broadcast("gameStart", message, { except: client });
    });

    this.onMessage('ready', (client, data) => {
      this.state.p.get(client.sessionId).status = "ready";
      const readyPlayers = [...this.state.p.values()].filter(player => player.status === 'ready');
      if (readyPlayers.length === this.state.p.size) {
        //this.broadcast("ready" , data );
        readyPlayers[0].client.send('ready', { message: readyPlayers[1].name + 'is Ready!!!' });
        readyPlayers[1].client.send('ready', { message: readyPlayers[0].name + 'is Ready!!!' });

        // Populate Game Database here (1st Choice)

        // Initialize goal counts
        this.goalCount.set(readyPlayers[0].id, 0);
        this.goalCount.set(readyPlayers[1].id, 0);

        // Start match timer
        this.startMatchTimer();

      }
    });

    this.onMessage('position', (client, data) => {
      this.broadcast('clientInputs', data, { except: client });
    });

    // Network Physics Implementation (new)

    this.onMessage('game_state', (client, gameState) => {
      this.gameState.player1.x = 10;
      this.broadcast('game_state', gameState, { except: client });
    });

    this.onMessage('Goal', (client, data) => {
      if (data.goal == 'goal-top') {
        const current = this.goalCount.get(client.sessionId) || 0;
        this.goalCount.set(client.sessionId, current + 1);
      }
      if (data.goal == 'goal-bottom') {
        const player = [...this.state.p.values()].filter(player => player.isHost == false);
        const current = this.goalCount.get(player[0].id) || 0;
        this.goalCount.set(player[0].id, current + 1);
      }
      this.broadcast('Goal', data, { except: client });
    })

    this.onMessage('pause', (client, gameState) => {
      this.broadcast('pause', gameState, { except: client });
    });

    this.onMessage('resume', (client, gameState) => {
      this.broadcast('resume', gameState, { except: client });
    });

    // End
  }

  onJoin(client, options, auth) {
    for (let [sessionId, player] of this.state.p.entries()) {
      if (player.email === auth.email) {
        console.log(`Player with email ${auth.email} is already in the room.`);
        client.leave();
        return;
      }
    }

    // console.log(auth) ;
    const player = new Player();
    // console.log(this.state.p.size);
    player.name = auth.name;
    player.id = client.sessionId;
    player.email = auth.email;
    player.client = client;
    player.status = "waiting";
    player.isHost = this.state.p.size === 0;
    this.state.p.set(client.sessionId, player);



    // console.log('Room Locked:' , this.locked);
    // console.log('Total Players: ' , this.state.p.size);
    console.log(client.sessionId, "joined!");
    client.send("pre_player_join", { name: player.name, isHost: player.isHost });
    if (this.locked) {
      setTimeout(() => {
        const PLAYERS = [...this.state.p.values()];
        //  console.log(PLAYERS[1] , PLAYERS[0]);
        PLAYERS[0].client.send("player_join", { name: PLAYERS[1].name, isHost: PLAYERS[1].isHost });
        PLAYERS[1].client.send("player_join", { name: PLAYERS[0].name, isHost: PLAYERS[0].isHost });

        // Populate Game Database here (2nd Choice)

      }, 1000)

    }
    // this.broadcast("player_join" , {name: player.name});
  }

  startMatchTimer() {
    const matchEndTime = Date.now() + this.matchDuration;

    this.timer = setInterval(() => {
      const remaining = matchEndTime - Date.now();
      if (remaining <= 0) {
        clearInterval(this.timer);
        this.endGameDueToTimeout();
      } else {
        this.broadcast("match_timer", { remaining });
      }
    }, 1000);
  }

  endGameDueToTimeout() {
    const [p1, p2] = [...this.state.p.values()];
    const goals1 = this.goalCount.get(p1.id) || 0;
    const goals2 = this.goalCount.get(p2.id) || 0;

    let winner;
    if (goals1 > goals2) winner = p1.name;
    else if (goals2 > goals1) winner = p2.name;
    else winner = "Draw";

    this.broadcast("game_over", {
      reason: "time_up",
      scores: {
        [p1.name]: goals1,
        [p2.name]: goals2,
      },
      winner,
    });

    this.lock(); // Prevent further joins
    setTimeout(() => this.disconnect(), 5000); // Cleanup room
  }


  onLeave(client, consented) {
    console.log(client.sessionId, "left!");

    //Implement reconnection here


    // Declare Winner Loser Here


    //Populate GameRecord Here


    // Update Game Here


  }

  onDispose() {
    console.log("Game room: ", this.roomId, "disposing...");
  }

  onAbort() {

  }

  onFinished() {

  }

}
