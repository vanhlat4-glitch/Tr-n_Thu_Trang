'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');
const { createServer } = require('./server');

const servers = [];

async function listen(server) {
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    servers.push(server);
    return `http://127.0.0.1:${server.address().port}`;
}

after(async () => {
    await Promise.all(servers.map(server => new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    })));
});

const validPayload = {
    question: 'Bạn nhận được yêu cầu cung cấp OTP.',
    options: ['Gửi OTP', 'Từ chối', 'Đăng lên mạng', 'Chuyển cho người gọi'],
    correctAnswer: 'Từ chối',
    selectedAnswer: 'Gửi OTP',
    existingExplanation: 'Không chia sẻ OTP.'
};

test('health endpoint reports whether AI is configured', async () => {
    const baseUrl = await listen(createServer({ apiKey: '' }));
    const response = await fetch(`${baseUrl}/api/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { aiConfigured: false, model: 'gpt-4o-mini' });
});

test('AI endpoint clearly reports missing server credentials', async () => {
    const baseUrl = await listen(createServer({ apiKey: '' }));
    const response = await fetch(`${baseUrl}/api/explain`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(validPayload)
    });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /AI_API_KEY/);
});

test('valid explanation requests are proxied without exposing the API key', async () => {
    let receivedAuthorization;
    let receivedPrompt;
    const provider = http.createServer(async (request, response) => {
        receivedAuthorization = request.headers.authorization;
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        receivedPrompt = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({
            choices: [{ message: { content: 'Không chia sẻ mã OTP vì có thể mất quyền truy cập tài khoản.' } }]
        }));
    });
    const providerUrl = await listen(provider);
    const baseUrl = await listen(createServer({
        apiKey: 'test-secret',
        apiUrl: providerUrl,
        model: 'test-model'
    }));

    const response = await fetch(`${baseUrl}/api/explain`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(validPayload)
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        explanation: 'Không chia sẻ mã OTP vì có thể mất quyền truy cập tài khoản.'
    });
    assert.equal(receivedAuthorization, 'Bearer test-secret');
    assert.equal(receivedPrompt.model, 'test-model');
    assert.match(receivedPrompt.messages[1].content, /Đáp án đúng: Từ chối/);
});

test('invalid explanation payloads are rejected before contacting the provider', async () => {
    const baseUrl = await listen(createServer({ apiKey: 'test-secret', apiUrl: 'http://127.0.0.1:1' }));
    const response = await fetch(`${baseUrl}/api/explain`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...validPayload, options: ['only one'] })
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /dữ liệu/);
});

test('leaderboard stores multiple players, ranks scores, and persists to disk', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyber-lb-'));
    const leaderboardFile = path.join(tempDir, 'leaderboard.json');
    try {
        const baseUrl = await listen(createServer({ apiKey: '', leaderboardFile }));
        const emptyRes = await fetch(`${baseUrl}/api/leaderboard`);
        assert.equal(emptyRes.status, 200);
        assert.deepEqual(await emptyRes.json(), { entries: [], totalPlayers: 0 });

        const p1 = await fetch(`${baseUrl}/api/leaderboard`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Lan', score: 180, correct: 12, total: 15 })
        });
        assert.equal(p1.status, 201);
        const r1 = await p1.json();
        assert.equal(r1.rank, 1);
        assert.equal(r1.totalPlayers, 1);

        const p2 = await fetch(`${baseUrl}/api/leaderboard`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Minh', score: 240, correct: 14, total: 15 })
        });
        assert.equal(p2.status, 201);
        const r2 = await p2.json();
        assert.equal(r2.rank, 1);
        assert.equal(r2.totalPlayers, 2);
        assert.equal(r2.entries[0].name, 'Minh');
        assert.equal(r2.entries[1].name, 'Lan');

        // Confirm persistence across a fresh server instance
        const secondUrl = await listen(createServer({ apiKey: '', leaderboardFile }));
        const listRes = await fetch(`${secondUrl}/api/leaderboard`);
        const list = await listRes.json();
        assert.equal(list.totalPlayers, 2);
        assert.equal(list.entries[0].name, 'Minh');
        assert.equal(list.entries[0].score, 240);
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});

test('leaderboard rejects invalid player names or scores', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyber-lb-bad-'));
    const leaderboardFile = path.join(tempDir, 'leaderboard.json');
    try {
        const baseUrl = await listen(createServer({ apiKey: '', leaderboardFile }));
        for (const payload of [
            { name: '   ', score: 100, correct: 10, total: 15 },
            { name: 'Trang', score: -5, correct: 10, total: 15 },
            { name: 'Trang', score: 100, correct: 16, total: 15 }
        ]) {
            const response = await fetch(`${baseUrl}/api/leaderboard`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            assert.equal(response.status, 400);
        }
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});

test('Vercel serverless api handlers work with pre-parsed JSON bodies', async () => {
    const healthHandler = require('./api/health');
    const leaderboardHandler = require('./api/leaderboard');
    const explainHandler = require('./api/explain');

    function mockResponse() {
        const res = {
            headers: {},
            statusCode: 200,
            body: '',
            setHeader(k, v) { this.headers[k] = v; },
            writeHead(code, hdrs) {
                this.statusCode = code;
                if (hdrs) Object.assign(this.headers, hdrs);
            },
            end(chunk) { this.body = chunk || ''; }
        };
        return res;
    }

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyber-vercel-'));
    const prevLb = process.env.LEADERBOARD_FILE;
    const prevKey = process.env.AI_API_KEY;
    const prevModel = process.env.AI_MODEL;
    process.env.LEADERBOARD_FILE = path.join(tempDir, 'leaderboard.json');
    process.env.AI_API_KEY = '';
    process.env.AI_MODEL = 'test-serverless-model';
    try {
        const healthRes = mockResponse();
        await healthHandler({ method: 'GET' }, healthRes);
        assert.equal(healthRes.statusCode, 200);
        assert.deepEqual(JSON.parse(healthRes.body), {
            aiConfigured: false,
            model: 'test-serverless-model'
        });

        const postRes = mockResponse();
        await leaderboardHandler({
            method: 'POST',
            headers: { 'x-forwarded-for': '203.0.113.10, 10.0.0.1' },
            body: { name: 'Trang', score: 210, correct: 13, total: 15 }
        }, postRes);
        assert.equal(postRes.statusCode, 201);
        assert.equal(JSON.parse(postRes.body).rank, 1);

        const getRes = mockResponse();
        await leaderboardHandler({ method: 'GET' }, getRes);
        assert.equal(getRes.statusCode, 200);
        assert.equal(JSON.parse(getRes.body).totalPlayers, 1);

        const explainRes = mockResponse();
        await explainHandler({ method: 'POST', body: validPayload }, explainRes);
        assert.equal(explainRes.statusCode, 503);
    } finally {
        if (prevLb === undefined) delete process.env.LEADERBOARD_FILE; else process.env.LEADERBOARD_FILE = prevLb;
        if (prevKey === undefined) delete process.env.AI_API_KEY; else process.env.AI_API_KEY = prevKey;
        if (prevModel === undefined) delete process.env.AI_MODEL; else process.env.AI_MODEL = prevModel;
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});
