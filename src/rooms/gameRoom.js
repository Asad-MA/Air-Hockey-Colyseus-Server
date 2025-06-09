import { Room } from "@colyseus/core";
import { LobbyState, Player } from "./schema/lobbySchema.js";
import { JWT } from "@colyseus/auth";
import { GameState } from "./schema/gameState.js";

import { BaseRoom } from "./baseRoom.js";

import user from "../models/user.js";

// Importing models
import game from "../models/game.js";
// Assuming you have a GameRecord model imported
import gameRecord from "../models/gameRecord.js";

export class GameRoom extends BaseRoom {
  maxClients = 2;
  autoDispose = false;
  playersMeta = [];
  readyPlayers = new Map();
  gameId = null;
  Host = null;
  ENTRY_FEE = 200; // Example entry fee for the game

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

    this.onMessage('ready', async (client, data) => {
      this.state.p.get(client.sessionId).status = "ready";
      const readyPlayers = [...this.state.p.values()].filter(player => player.status === 'ready');
      if (readyPlayers.length === this.state.p.size) {
        //this.broadcast("ready" , data );
        readyPlayers[0].client.send('ready', { message: readyPlayers[1].name + 'is Ready!!!' });
        readyPlayers[1].client.send('ready', { message: readyPlayers[0].name + 'is Ready!!!' });

        // Populate Game Database here (1st Choice)
        // Populate Game Data
        const gameData = await game.create({ gameMode: 'PVP', timeLimit: '10', type: 'online' });

        this.gameId = gameData._id;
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
    if (this.isAlreadyInRoom(auth)) {
      client.leave();
      return;
    }

    const player = new Player();
    player.name = auth.name;
    player.id = client.sessionId;
    player.userId = auth.userId;
    player.email = auth.email;
    player.client = client;
    player.status = "waiting";
    player.isHost = this.state.p.size === 0;
    this.state.p.set(client.sessionId, player);

    client.send("pre_player_join", {
      name: player.name,
      isHost: player.isHost,
    });

    if (this.state.p.size === 2) {
      clearTimeout(this.challengeTimeout);
      const [p1, p2] = [...this.state.p.values()];
      p1.client.send("player_join", { name: p2.name, isHost: p2.isHost });
      p2.client.send("player_join", { name: p1.name, isHost: p1.isHost });
    }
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

    let earnedCoins1 = 0;
    let earnedCoins2 = 0; 

    let winner;
    if (goals1 > goals2){
       winner = p1.name;
       earnedCoins1 = this.ENTRY_FEE;
       earnedCoins2 = 0;
       this.doTransaction(p1.userId , 'ADD');
       this.doTransaction(p2.userId , 'DEDUCT');
    }
    else if (goals2 > goals1) {
      winner = p2.name;
      earnedCoins1 = 0;
      earnedCoins2 = this.ENTRY_FEE;
      this.doTransaction(p2.userId , 'ADD');
      this.doTransaction(p1.userId , 'DEDUCT');
    }
    else{ 
      winner = "Draw";
    }

    // Update game status to finished
        game.findByIdAndUpdate(this.gameId, {
          status: 'finished',
          endReason: 'time_up',
          updatedAt: new Date(),
        })
          .then(() => {
            console.log("Game status updated successfully.");
          })
          .catch((error) => {
            console.error("Error updating game status:", error);
          });

    // Save game record to database
    this.saveGameRecord({
      gameID: this.gameId,
      players: [
        { user: p1.userId, score: goals1 , coinsEarned: earnedCoins1 },
        { user: p2.userId, score: goals2, coinsEarned: earnedCoins2 },
      ],
      winner: winner === "Draw" ? null : (winner === p1.name ? p1.userId : p2.userId),
      startTime: new Date(),
      endTime: new Date(),
    });

    this.broadcast("game_over", {
      reason: "time_up",
      scores: {
        [p1.name]: goals1,
        [p2.name]: goals2,
      },
      winner,
    });

    this.lock(); // Prevent further joins
    // setTimeout(() => this.disconnect(), 5000); // Cleanup room
  }

  doTransaction(playerId, transaction) {
    // Implement transaction logic here
    switch(transaction){
      case 'ADD':
      user.findByIdAndUpdate(playerId, { $inc: { coins: this.ENTRY_FEE } })
        .then(() => {
          console.log(`Coins added to player ${playerId}`);
        })
        .catch((error) => {
          console.error("Error adding coins:", error);
        });
      break;
      case 'DEDUCT':
      // Deduct coins from the player
      user.findByIdAndUpdate(playerId, { $inc: { coins: -this.ENTRY_FEE } })
        .then(() => {
          console.log(`Coins deducted from player ${playerId}`);
        })
        .catch((error) => {
          console.error("Error deducting coins:", error);
        });
      
      break;
    }


    // For example, deducting coins from the player
    console.log(`Transaction for ${playerId}:`, transaction);
  }

  onDispose() {
    // Optionally notify Redis to clean challenge state
    console.log("ChallengeRoom disposed:", this.roomId);
  }

  saveGameRecord(record) {
      
  
      gameRecord.create(record)
        .then(() => {
          console.log("Game record saved successfully.");
        })
        .catch((error) => {
          console.error("Error saving game record:", error);
        });
    }
}
