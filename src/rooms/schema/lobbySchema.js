import {Schema , MapSchema , type } from "@colyseus/schema";

class Player extends Schema{
  id =  "string";
  userId = "string";
  name = "string";
  email = "string";
  status = "string";
  // client: any; 
};

class LobbyState extends  Schema{
   p = new MapSchema();
  // p: new MapSchema(),
};

export { LobbyState , Player };