import mongoose from "mongoose";

const gameSchema = new mongoose.Schema({
    // userID: {type: mongoose.Schema.Types.ObjectId , ref: 'User' , required: true},
    gameMode: {type: String, enum: ['PVP' , 'PVC'] , required: true},
    timeLimit: {type: String, default: '5' , required: true},
    
    type: {type: String, enum: ['challenge' , 'online' , 'room'] , default: 'normal', required: true},
    status: { type: String, enum: ['inprogress' , 'finished'] , default: 'inprogress' },
    endReason: {type: String , enum: ['aborted' , 'network' , 'finished' , 'unknown'] , default: 'unknown'},
    createdAt: { type: Date, default: Date.now },
} , {collection: "Game"});

export default mongoose.model("Game", gameSchema);