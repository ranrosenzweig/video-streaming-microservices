const express = require("express");
const amqp = require('amqplib');
const http = require("http");

if (!process.env.RABBIT) {
    throw new Error("Please specify the name of the RabbitMQ host using environment variable RABBIT");
}

const RABBIT = process.env.RABBIT;

let messageChannel; // The current RabbitMQ messaging channel, replaced each time we reconnect.

//
// Connect to the RabbitMQ server.
//
function connectRabbit() {

    console.log(`Connecting to RabbitMQ server at ${RABBIT}.`);

    return amqp.connect(RABBIT, {
            timeout: 10000, // Give up on a connection attempt that gets no answer.
            recovery: { // Reconnect whenever the connection is lost.
                maxDelay: 5000,
                setup: setupChannel, // Runs on the first connection and every reconnection.
            },
        })
        .then(connection => {
            console.log("Connected to RabbitMQ.");

            connection.on("error", err => console.error("RabbitMQ connection error.", err)); // Without this listener an error ends the process.
            connection.on("disconnect", () => console.error("Lost connection to RabbitMQ, reconnecting."));
            connection.on("connect", () => console.log("Reconnected to RabbitMQ."));
        });
}

//
// Create the channel used to publish messages.
//
async function setupChannel(connection) {
    const channel = await connection.createChannel();
    await channel.assertExchange("viewed", "fanout"); // Assert that we have a "viewed" exchange.
    messageChannel = channel;
}

//
// Broadcast the "viewed" message.
//
function broadcastViewedMessage(videoId) {
    console.log(`Publishing message on "viewed" exchange.`);
        
    const msg = { video: { id: videoId } };
    const jsonMsg = JSON.stringify(msg);
    messageChannel.publish("viewed", "", Buffer.from(jsonMsg)); // Publish message to the "viewed" exchange.
}

//
// Setup event handlers.
//
function setupHandlers(app) {
    app.get("/video", (req, res) => { // Route for streaming video.
        const videoId = req.query.id;

        const forwardRequest = http.request( // Forward the request to the video storage microservice.
            {
                host: `video-storage`,
                path: `/video?id=${videoId}`,
                method: 'GET',
                headers: req.headers,
            }, 
            forwardResponse => {
                res.writeHeader(forwardResponse.statusCode, forwardResponse.headers);
                forwardResponse.pipe(res);
            }
        );
        
        req.pipe(forwardRequest);

        try {
            broadcastViewedMessage(videoId); // Send "viewed" message to indicate this video has been watched.
        }
        catch (err) { // The video can still be watched when RabbitMQ is unavailable.
            console.error(`Failed to publish "viewed" message for video ${videoId}.`, err);
        }
    });
}

//
// Start the HTTP server.
//
function startHttpServer() {
    return new Promise(resolve => { // Wrap in a promise so we can be notified when the server has started.
        const app = express();
        setupHandlers(app);

        const port = process.env.PORT && parseInt(process.env.PORT) || 3000;
        app.listen(port, () => {
            resolve(); // HTTP server is listening, resolve the promise.
        });
    });
}

//
// Application entry point.
//
function main() {
    return connectRabbit()                          // Connect to RabbitMQ...
        .then(() => {                               // then...
            return startHttpServer();               // start the HTTP server.
        });
}

main()
    .then(() => console.log("Microservice online."))
    .catch(err => {
        console.error("Microservice failed to start.");
        console.error(err && err.stack || err);
    });