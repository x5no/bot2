# Project Overview

This project is a Node.js 22 background worker for Forgebot. It polls the configured Forgebot service and manages Discord gateway WebSocket sessions for bots that are toggled on through the remote website.

# Project Structure

- `forgebot-worker.js` - Main worker process. Uses Node.js built-in `fetch` and `WebSocket`, so no package dependencies are required.
- `package.json` - Project metadata and `npm start` script.
- `.replit` - Replit runtime configuration using Node.js 22.

# Running on Replit

The app is a background worker, not a web frontend. It runs as a console workflow with:

```bash
npm start
```

# Deployment

Use an always-running VM deployment because the worker maintains long-lived Discord gateway WebSocket connections and periodic polling.
