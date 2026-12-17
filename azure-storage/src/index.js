const express = require("express");
const { BlobServiceClient, StorageSharedKeyCredential } = require("@azure/storage-blob");
const { pipeline } = require("stream/promises");

const app = express();

if (!process.env.STORAGE_ACCOUNT_NAME) {
    throw new Error("Please specify the name of an Azure storage account in environment variable STORAGE_ACCOUNT_NAME.");
}

const STORAGE_ACCOUNT_NAME = process.env.STORAGE_ACCOUNT_NAME;
console.log(`Serving videos from Azure storage account ${STORAGE_ACCOUNT_NAME}.`);

if (!process.env.STORAGE_ACCESS_KEY) {
    throw new Error("Please specify the access key to an Azure storage account in environment variable STORAGE_ACCESS_KEY.");
}

const STORAGE_ACCESS_KEY = process.env.STORAGE_ACCESS_KEY;
const AZURE_STORAGE_CONTAINER_NAME = "videos";

//
// Create the client used to access the videos container in Azure storage.
//
const containerClient = new BlobServiceClient(
    `https://${STORAGE_ACCOUNT_NAME}.blob.core.windows.net`,
    new StorageSharedKeyCredential(STORAGE_ACCOUNT_NAME, STORAGE_ACCESS_KEY)
).getContainerClient(AZURE_STORAGE_CONTAINER_NAME);

//
// Upload a Node.js stream to Azure storage.
//
async function uploadStreamToAzure(incomingStream, mimeType, azureFilePath) {
    console.log("Uploading stream to Azure storage as " + azureFilePath);
    await containerClient.getBlockBlobClient(azureFilePath).uploadStream(incomingStream, undefined, undefined, {
        blobHTTPHeaders: {
            blobContentType: mimeType,
        },
    });
}

//
// Stream a video from Azure storage.
//
async function streamVideoFromAzure(videoId, res) {
    const download = await containerClient.getBlobClient(videoId).download();
    res.writeHead(200, {
        "Content-Length": download.contentLength,
        "Content-Type": "video/mp4",
    });
    await pipeline(download.readableStreamBody, res);
}

//
// HTTP GET route to stream a video from Azure storage.
//
app.get("/video", (req, res) => {

    const videoId = req.query.id;
    console.log(`Streaming video ${videoId}.`);
    
    streamVideoFromAzure(videoId, res)
        .catch(err => {
            console.error(`Error occurred getting video ${AZURE_STORAGE_CONTAINER_NAME}/${videoId} to stream.`);
            console.error(err && err.stack || err);
            if (!res.headersSent) { // Once streaming has started it is too late to send an error status.
                res.sendStatus(500);
            }
        });
});

//
// HTTP POST route to upload a video to Azure storage.
//
app.post("/upload", (req, res) => {

    const videoId = req.headers.id;
    const mimeType = req.headers["content-type"];

    uploadStreamToAzure(req, mimeType, videoId)
        .then(() => {
            res.sendStatus(200);
        })
        .catch(err => {
            console.error(`Upload to Azure failed for video ${videoId}.`);
            console.error(err);
            res.sendStatus(500);
        });    
});

const port = process.env.PORT && parseInt(process.env.PORT) || 3000;
app.listen(port, () => {
    console.log(`Microservice online`);
});