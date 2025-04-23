import config from "@colyseus/tools";
// import { auth } from "@colyseus/auth";
import { monitor } from "@colyseus/monitor";
import { playground } from "@colyseus/playground";

import { matchMaker } from "colyseus"; 

/**
 * Import your Room files
 */
import { GameRoom } from "./rooms/gameRoom.js";
import { LobbyRoom } from "./rooms/lobbyRoom.js";

export default config({

    initializeGameServer: (gameServer) => {
        /**
         * Define your room handlers:
        
        */

        // gameServer.simulateLatency(100);

        gameServer.define('LOBBY', LobbyRoom);
        gameServer.define('GAME', GameRoom);

        // const room = matchMaker.createRoom('LOBBY' , {name: 'LOBBY ROOM'});
        // room.then(r => {
        //     console.log("Room: " , r);
        // })
        // .catch(e  => console.log(e.message))
        
    },

    initializeExpress: (app) => {

        // app.use(auth.prefix, auth.routes());

        /**
         * Bind your custom express routes here:
         * Read more: https://expressjs.com/en/starter/basic-routing.html
         */
        app.get("/hello_world", (req, res) => {
            res.send("It's time to kick ass and chew bubblegum!");
        });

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
