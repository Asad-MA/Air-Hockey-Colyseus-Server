import { Room } from "@colyseus/core";
import { LobbyState, Player } from "./schema/lobbySchema.js";
import { JWT } from "@colyseus/auth";
import { matchMaker } from "colyseus";

import { redisClient } from "../config/redis-connection.js";

export class LobbyRoom extends Room {
    maxClients = 100;
    state = new LobbyState();

    // REDIS
    async redisConnection() {
        // Subscribe for Challenge Room
        const subscriber = redisClient.duplicate();
        await subscriber.connect();

        await subscriber.subscribe('challenge_accepted', async (message) => {
            try {
                const data = JSON.parse(message);
                console.log('📨 Challenge Accepted:', data);

                // Same server-authoritative room as online matchmaking, reserved for exactly these two players.
                const room = await matchMaker.createRoom('AUTHENTICATED_GAME', {
                    gameType: 'challenge',
                    expected: [{ email: data.challenger }, { email: data.accepter }],
                });
                console.log('CHALLENGE GAME ROOM IS CREATED: ', room.roomId);

                this.sendRoomIdToPlayerByEmail(data.challenger, room.roomId);
                this.sendRoomIdToPlayerByEmail(data.accepter, room.roomId);
            } catch (err) {
                // never let a bad message / failed room creation take the process down
                console.error('Could not handle challenge_accepted:', err);
            }
        });

    }


    // END


    // Auth using JWT
    static async onAuth(client, options, context) {
        const userData = await JWT.verify(context.token);
        return userData;
    }

    onCreate(options) {

        this.redisConnection();

        this.onMessage("ping", (client, data) => {
            client.send("pong", data);
        });
    }

    onJoin(client, options, auth) {
        // Prevent duplicate connections for same email
        const existing = Array.from(this.state.p.values()).find(p => p.email === auth.email);
        if (existing) {
            client.send("error", "Already connected.");
            client.leave(1000);
            return;
        }

        const player = new Player();
        player.name = auth.name;
        player.id = client.sessionId;
        player.email = auth.email;
        player.client = client;

        this.state.p.set(client.sessionId, player);

        client.send("Player_Data", auth);
        console.log(`Player joined: ${auth.email}`);
    }

    onLeave(client) {
        console.log(`${client.sessionId} left Lobby`);
        this.state.p.delete(client.sessionId);
    }

    onDispose() {
        console.log(`LobbyRoom ${this.roomId} disposed`);
    }

    // ✅ Call this method from outside to send roomId to a player by email
    sendRoomIdToPlayerByEmail(email, roomId) {
        const player = Array.from(this.state.p.values()).find(p => p.email === email);
        if (player) {
            player.client.send("challenge_room", { roomId });
            console.log(`Sent challenge roomId to ${email}`);
            return true;
        }
        console.log(`Player with email ${email} not found in Lobby`);
        return false;
    }
}
