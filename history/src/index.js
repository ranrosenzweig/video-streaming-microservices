const express = require("express");
const mongodb = require("mongodb");
const amqp = require('amqplib');
const bodyParser = require("body-parser");

if (!process.env.DBHOST) {
    throw new Error("Please specify the databse host using environment variable DBHOST.");
}

if (!process.env.DBNAME) {
    throw new Error("Please specify the name of the database using environment variable DBNAME");
}

if (!process.env.RABBIT) {
    throw new Error("Please specify the name of the RabbitMQ host using environment variable RABBIT");
}

const DBHOST = process.env.DBHOST;
const DBNAME = process.env.DBNAME;
const RABBIT = process.env.RABBIT;

//
// Connect to the database.
//
function connectDb() {
    return mongodb.MongoClient.connect(DBHOST) 
        .then(client => {
            return client.db(DBNAME);
        });
}

//
// Connect to the RabbitMQ server.
//
function connectRabbit(setupChannel) {

    console.log(`Connecting to RabbitMQ server at ${RABBIT}.`);

    return amqp.connect(RABBIT, {
            timeout: 10000, // Give up on a connection attempt that gets no answer.
            recovery: { // Reconnect whenever the connection is lost.
                maxDelay: 5000,
                setup: connection => connection.createChannel().then(setupChannel), // Runs on the first connection and every reconnection.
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
// Setup event handlers.
//
function setupHandlers(app, db) {

    const videosCollection = db.collection("videos");

    //
    // HTTP GET API to retrieve video viewing history.
    //
    app.get("/videos", (req, res) => {
        videosCollection.find() // Retreive video list from database.
            .toArray() // In a real application this should be paginated.
            .then(videos => {
                res.json({ videos });
            })
            .catch(err => {
                console.error("Failed to get videos collection.");
                console.error(err);
                res.sendStatus(500);
            });
    });
}

//
// Start receiving "viewed" messages.
//
function consumeViewedMessages(messageChannel, db) {

    const videosCollection = db.collection("videos");

    function consumeViewedMessage(msg) { // Handler for coming messages.
        console.log("Received a 'viewed' message");

        const parsedMsg = JSON.parse(msg.content.toString()); // Parse the JSON message.
        
        return videosCollection.insertOne({ videoId: parsedMsg.video.id, watched: new Date() }) // Record the "view" in the database.
            .then(() => {
                console.log("Acknowledging message was handled.");
                
                try {
                    messageChannel.ack(msg); // If there is no error, acknowledge the message.
                }
                catch (err) { // The connection was lost, so RabbitMQ will deliver the message again.
                    console.error("Failed to acknowledge message.", err);
                }
            });
    };

    return messageChannel.assertExchange("viewed", "fanout") // Assert that we have a "viewed" exchange.
        .then(() => {
            return messageChannel.assertQueue("history.viewed", {}); // A named queue keeps messages while this microservice is disconnected.
        })
        .then(response => {
            const queueName = response.queue;
            console.log(`Created queue ${queueName}, binding it to "viewed" exchange.`);
            return messageChannel.bindQueue(queueName, "viewed", "") // Bind the queue to the exchange.
                .then(() => {
                    return messageChannel.consume(queueName, consumeViewedMessage); // Start receiving messages from the queue.
                });
        });
}

//
// Start the HTTP server.
//
function startHttpServer(db) {
    return new Promise(resolve => { // Wrap in a promise so we can be notified when the server has started.
        const app = express();
        app.use(bodyParser.json()); // Enable JSON body for HTTP requests.
        setupHandlers(app, db);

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
    return connectDb()                                          // Connect to the database...
        .then(db => {                                           // then...
            return connectRabbit(messageChannel => consumeViewedMessages(messageChannel, db)) // connect to RabbitMQ...
                .then(() => {                                   // then...
                    return startHttpServer(db);                 // start the HTTP server.
                });
        });
}

main()
    .then(() => console.log("Microservice online."))
    .catch(err => {
        console.error("Microservice failed to start.");
        console.error(err && err.stack || err);
    });