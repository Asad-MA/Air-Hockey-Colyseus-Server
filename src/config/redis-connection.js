import { createClient } from 'redis';

const redisUrl = process.env.REDIS_URL;

if (!redisUrl) {
    throw new Error('REDIS_URL is required. Set it in the server environment.');
}

const redisClient = createClient({ url: redisUrl });

redisClient.on('error', (err) =>{
    if (err.code === 'ECONNREFUSED') {
        console.error('Redis connection refused. Please check your Redis server.');
    } else if (err.code === 'ENOTFOUND') {
        console.error('Redis server not found. Please check the host and port.');  
    }
    console.error('Redis Client Error:', err);
});

// Connect Redis client
async function connectRedis() {
    await redisClient.connect();
    console.log('Connected to Redis');
}

// Export the client and connection function
export { redisClient, connectRedis };
