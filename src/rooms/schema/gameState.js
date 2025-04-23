import { Schema, defineTypes, MapSchema, type } from "@colyseus/schema";


class PuckState extends Schema {
    constructor() {
        super();
        this.x = 0;
        this.y = 0;
        this.vx = 0;
        this.vy = 0;
    }
}

class PaddleState extends Schema {
    constructor() {
        super();
        this.x = 0;
        this.y = 0;
        this.vx = 0;
        this.vy = 0;
    }
}

defineTypes(PuckState, {
    x: "number",
    y: "number",
    vx: "number",
    vy: "number",
});

defineTypes(PaddleState, {
    x: "number",
    y: "number",
    vx: "number",
    vy: "number",
});


export class GameState extends Schema {
    constructor() {
        super();
        this.puck = new PuckState();
        this.player1 = new PaddleState();
        this.player2 = new PaddleState();
    }
}

defineTypes(GameState, {
    puck: PuckState,
    player1: PaddleState,
    player2: PaddleState,
});