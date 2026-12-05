import config from "@colyseus/tools";
import cors from "cors";
// import { auth } from "@colyseus/auth";
import { monitor } from "@colyseus/monitor";
import { playground } from "@colyseus/playground";
import { redisClient, connectRedis } from "./config/redis-connection.js";
import Database from "./config/db.js";

import { matchMaker } from "colyseus";

/**
 * Import your Room files
 */
import { GameRoom } from "./rooms/gameRoom.js";
import { LobbyRoom } from "./rooms/lobbyRoom.js";
import { ChallengeRoom } from "./rooms/challengeRoom.js";
import { MatchMakingRoom } from "./rooms/matchmakingQueue.js";

import { AuthorativeRoom } from "./rooms/authrativeRoom.js";

export default config({

    initializeGameServer: async (gameServer) => {
        /**
         * Define your room handlers:
        
        */

        // gameServer.simulateLatency(100);

        gameServer.define('LOBBY', LobbyRoom);
        gameServer.define('GAME', GameRoom);
        gameServer.define('AUTHENTICATED_GAME', AuthorativeRoom)
        gameServer.define('CHALLENGE', ChallengeRoom);
        gameServer.define('MATCH_MAKING_QUEUE', MatchMakingRoom);



    },

    initializeExpress: (app) => {
        app.use(cors({ origin: true, credentials: true }));

        // connectRedis();

        // app.use(auth.prefix, auth.routes());

        /**
         * Bind your custom express routes here:
         * Read more: https://expressjs.com/en/starter/basic-routing.html
         */
        app.get("/hello_world", (req, res) => {
            res.send("It's time to kick ass and chew bubblegum!");
        });

        app.get("/monitor/health", (req, res) => {
            res.status(200).json({
                status: 'ok',
                service: 'Game Server', // Change per service
                uptime: process.uptime(),
                timestamp: new Date(),
            });
        })

        /**
         * Use @colyseus/playground
         * (It is not recommended to expose this route in a production environment)
         */
        if (process.env.NODE_ENV !== "production") {
            app.use("/", playground());
        }

        /**
         * Bind @colyseus/monitor
         * It is recommended to protect this route with a password.
         * Read more: https://docs.colyseus.io/colyseus/tools/monitor/#restrict-access-to-the-panel-using-a-password
         */
        app.use("/monitor", monitor());
    },

    beforeListen: () => {
        /**
         * Before before gameServer.listen() is called.
         */
    }

});
