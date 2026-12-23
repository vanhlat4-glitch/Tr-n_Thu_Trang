'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {
    getDefaultLeaderboardFile,
    setSecurityHeaders,
    sendJson,
    handleHealth,
    handleLeaderboard,
    handleExplain
} = require('./api/_backend');

const INDEX_FILE = path.join(__dirname, 'index.html');

function createServer(config = {}) {
    const leaderboardFile = config.leaderboardFile || getDefaultLeaderboardFile();
    const requestTimes = new Map();
    const scoreRequestTimes = new Map();

    return http.createServer(async (request, response) => {
        setSecurityHeaders(response);
        const pathname = new URL(request.url, 'http://localhost').pathname;

        if (request.method === 'GET' && pathname === '/api/health') {
            return handleHealth(request, response, config);
        }

        if (pathname === '/api/leaderboard') {
            return handleLeaderboard(request, response, {
                leaderboardFile,
                rateBucket: scoreRequestTimes
            });
        }

        if (request.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
            response.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Cache-Control': 'no-cache'
            });
            return fs.createReadStream(INDEX_FILE).pipe(response);
        }

        if (request.method !== 'POST' || pathname !== '/api/explain') {
            return sendJson(response, 404, { error: 'Không tìm thấy tài nguyên.' });
        }

        return handleExplain(request, response, { ...config, rateBucket: requestTimes });
    });
}

if (require.main === module) {
    const port = Number(process.env.PORT) || 3000;
    const host = process.env.HOST || '127.0.0.1';
    const server = createServer();
    server.on('error', error => {
        console.error('Unable to start the game server:', error.message);
        process.exitCode = 1;
    });
    server.listen(port, host, () => {
        console.log(`Game available at http://${host}:${port}`);
        if (!process.env.AI_API_KEY) console.warn('AI explanations are disabled until AI_API_KEY is configured.');
    });
}

module.exports = { createServer };
