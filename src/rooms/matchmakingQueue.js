import { Room, matchMaker } from "@colyseus/core";
import { LobbyState, Player } from "./schema/lobbySchema.js";
import { auth, JWT } from "@colyseus/auth";
import { StateView } from "@colyseus/schema";
import user from "../models/user.js";

export class MatchMakingRoom extends Room {
    maxClients = 100;
    state = new LobbyState();
    ENTRY_FEE = 200; // Example entry fee for the game

    //Authenticate
    static async onAuth(client, options, context) {
        const authData = await JWT.verify(context.token);

       

        //console.log("userData" , userData);
        return authData; // Return the auth data to be used in onJoin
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

    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    async onJoin(client, options, auth) {

        console.log("Player joined the MatchMaking Room: ", auth.userId);
        // check if the player have sufficient coins to participate in the game
        const userData = await user.findOne({ _id: auth.userId });
        if (!userData) {
            console.log(`User with ID ${auth.userId} not found.`);
            client.send("error", 'User not found');
            // client.leave(1000);
            return;
            // throw new Error('User not found')
        }

        if (userData.coins < this.ENTRY_FEE) {
            console.log(`User with ID ${auth.userId} has insufficient coins.`);
            // client.send("error", 'Insufficient coins to join the room');
            throw new Error('Insufficient coins to participate in the game. Collect daily rewards or play more games to earn coins.');
            
        }

        for (let [sessionId, player] of this.state.p.entries()) {
            if (player.email === auth.email) {
                console.log(`Player with email ${auth.email} is already in the room.`);
                client.send("error", 'You are already in the room');
                client.leave(1000);
                return;
            }
        }



        console.log(Player);
        const player = new Player();
        player.name = auth.name;
        player.id = client.sessionId;
        player.email = auth.email;
        player.client = client;
        this.state.p.set(client.sessionId, player);

        client.send("Player_Data", auth);

        console.log(this.state.p.size);

        console.log(client.sessionId, "joined!");
        if (this.state.p.size > 1) {
            console.log("Creating a new room");
            const room = await matchMaker.createRoom('AUTHENTICATED_GAME', { name: 'GAME ROOM' });

            console.log('GAME ROOM IS CREATED: ', room.roomId);

            const player1 = this.state.p.entries().next().value[1].client;
            const player2 = player.client;

            // console.log("Player1: " , player1);
            // console.log("Player2: " , player2);

            player1.send("match_found", room.roomId);
            player2.send("match_found", room.roomId);

        }
    }



    onLeave(client, consented) {
        console.log(client.sessionId, "left the Lobby Room!");
        if (this.state.p.has(client.sessionId))
            this.state.p.delete(client.sessionId);
    }

    onDispose() {
        console.log("room", this.roomId, "disposing...");
    }




}