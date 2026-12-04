import fs from 'node:fs';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import Groq from 'groq-sdk';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';

dotenv.config({ path: '../.env' });

const app = express();
const PORT = process.env.AI_SERVICE_PORT || 4003;
const ROOM_SERVICE_URL = process.env.ROOM_SERVICE_URL || 'http://localhost:4002';
const WIKI_SERVICE_URL = process.env.WIKI_SERVICE_URL || 'http://localhost:4004';
const SERVICE_API_KEY = process.env.SERVICE_API_KEY || 'devrooms-internal-key';

const AI_MODEL =
    process.env.GROQ_MODEL || process.env.AI_MODEL || 'llama-3.3-70b-versatile';
const GROQ_API_KEY = process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY || '';
const AI_MODE = String(process.env.AI_MODE || '').toLowerCase();
const AI_MOCK =
    AI_MODE === 'mock' ||
    String(process.env.AI_MOCK || '').toLowerCase() === 'true';

const MAX_TOOL_CALLS = 5;
const REQUEST_TIMEOUT_MS = 15000;

const groq = GROQ_API_KEY ? new Groq({ apiKey: GROQ_API_KEY }) : null;

app.use(cors());
app.use(express.json());

// Swagger UI at /docs (public)
const openapiDoc = YAML.parse(
    fs.readFileSync(new URL('./openapi.yaml', import.meta.url), 'utf8'),
);
app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapiDoc));

/**
 * GET /health (public)
 */
app.get('/health', (req, res) => {
    res.status(200).json({
        service: 'ai-service',
        status: 'ok',
        port: Number(PORT),
        mockMode: AI_MOCK || !GROQ_API_KEY,
        maxToolCalls: MAX_TOOL_CALLS,
    });
});

// Internal x-api-key guard for all routes except /health and /docs
app.use((req, res, next) => {
    if (req.path === '/health' || req.path.startsWith('/docs')) {
        return next();
    }
    if (req.get('x-api-key') !== SERVICE_API_KEY) {
        return res.status(401).json({ error: 'Invalid or missing x-api-key.' });
    }
    next();
});

/**
 * Tool 1: Fetch messages from room-service internal endpoint (with x-api-key).
 * room-service returns newest-first; reverse into chronological order for summarization.
 */
async function getRoomMessages(roomId, limit = 50) {
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
    const url = `${ROOM_SERVICE_URL}/internal/rooms/${encodeURIComponent(
        roomId,
    )}/messages?limit=${safeLimit}`;

    const response = await fetch(url, {
        headers: { 'x-api-key': SERVICE_API_KEY },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw new Error(`room-service returned ${response.status}: ${errText}`);
    }

    const payload = await response.json();
    const rows = Array.isArray(payload) ? payload : payload.data || [];

    return rows
        .slice()
        .reverse()
        .map((msg) => ({
            message_id: msg.message_id || msg.id,
            poster_id: msg.poster_id || msg.username || 'unknown',
            body: msg.body || msg.message || msg.content || '',
            created_at: msg.created_at,
        }));
}

/**
 * Tool 2: Look up a short technology definition via wiki-service (with x-api-key).
 */
async function lookupWikipediaTerm(term) {
    const cleanTerm = String(term || '').trim();
    if (!cleanTerm) {
        return { term: '', found: false, definition: 'Empty search term.', url: null };
    }

    const url = `${WIKI_SERVICE_URL}/wiki/summary/${encodeURIComponent(cleanTerm)}`;

    try {
        const res = await fetch(url, {
            headers: { 'x-api-key': SERVICE_API_KEY },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });

        if (res.status === 404) {
            return {
                term: cleanTerm,
                found: false,
                definition: `No Wikipedia summary found for "${cleanTerm}".`,
                url: null,
            };
        }

        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            return {
                term: cleanTerm,
                found: false,
                definition: `wiki-service returned ${res.status}: ${errText}`,
                url: null,
            };
        }

        return await res.json();
    } catch (err) {
        return {
            term: cleanTerm,
            found: false,
            definition: `wiki-service lookup failed for "${cleanTerm}": ${err.message}`,
            url: null,
        };
    }
}

/**
 * Tool definitions exposed to Groq.
 */
const TOOL_SCHEMAS = [
    {
        type: 'function',
        function: {
            name: 'get_room_messages',
            description:
                'Fetch recent chat messages for a DevRooms room from room-service.',
            parameters: {
                type: 'object',
                properties: {
                    roomId: { type: 'string', description: 'The room UUID.' },
                    limit: {
                        type: 'number',
                        description: 'Maximum number of messages to fetch (default 50).',
                    },
                },
                required: ['roomId'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'lookup_wikipedia_term',
            description:
                'Look up a short definition of a technology, framework, protocol, or developer term via wiki-service (Wikipedia REST API wrapper).',
            parameters: {
                type: 'object',
                properties: {
                    term: {
                        type: 'string',
                        description:
                            'The technology term to look up (e.g., "PostgreSQL", "JWT", "React", "WebSocket").',
                    },
                },
                required: ['term'],
            },
        },
    },
];

async function executeTool(name, args = {}) {
    if (name === 'get_room_messages') {
        return getRoomMessages(args.roomId, args.limit);
    }
    if (name === 'lookup_wikipedia_term') {
        return lookupWikipediaTerm(args.term);
    }
    return { error: `Unknown tool: ${name}` };
}

/**
 * Validates and normalizes the final structured JSON output before returning to clients.
 */
function validateSummaryPayload(payload, fallbackDefinitions = []) {
    if (!payload || typeof payload !== 'object') {
        throw new Error('Model output is not a valid JSON object.');
    }

    const title =
        typeof payload.title === 'string' && payload.title.trim()
            ? payload.title.trim()
            : 'Room summary';

    const summary =
        typeof payload.summary === 'string' && payload.summary.trim()
            ? payload.summary.trim()
            : '';

    if (!summary) {
        throw new Error('Validated summary output must include a non-empty summary.');
    }

    const points = Array.isArray(payload.points)
        ? payload.points
            .filter((p) => p && typeof p.text === 'string' && p.text.trim())
            .map((p) => ({
                label: typeof p.label === 'string' ? p.label.trim() : 'Note',
                text: p.text.trim(),
            }))
        : [];

    const definitionsSource =
        Array.isArray(payload.definitions) && payload.definitions.length > 0
            ? payload.definitions
            : fallbackDefinitions;

    const definitions = definitionsSource
        .filter((d) => d && typeof d.term === 'string' && typeof d.definition === 'string')
        .map((d) => ({
            term: d.term.trim(),
            definition: d.definition.trim(),
            url: typeof d.url === 'string' ? d.url : null,
        }));

    return { title, summary, points, definitions };
}

/**
 * Detects common technology terms in messages for mock mode.
 */
function detectTechTerms(messages) {
    const knownTerms = [
        'React',
        'Node.js',
        'Express',
        'PostgreSQL',
        'SQL',
        'JWT',
        'JSON Web Token',
        'WebSocket',
        'Socket.IO',
        'REST',
        'API',
        'Docker',
        'Kubernetes',
        'TypeScript',
        'JavaScript',
        'Vite',
        'GraphQL',
        'Redis',
        'Microservices',
        'OAuth',
        'HTTP',
        'CSS',
        'HTML',
        'Python',
        'Git',
        'OpenAPI',
        'Swagger',
    ];

    const combinedText = messages.map((m) => m.body || '').join(' ');
    const found = [];

    for (const term of knownTerms) {
        const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(`\\b${escaped}\\b`, 'i');
        if (regex.test(combinedText) && !found.includes(term)) {
            found.push(term);
        }
    }

    return found;
}

/**
 * Mock mode: calls real room-service + real wiki-service (capped at MAX_TOOL_CALLS = 5)
 * without requiring a Groq API key.
 */
async function runMockSummaryAgent(roomId, roomName = 'Room') {
    const toolsUsed = [];

    // Tool Call #1: room-service
    const messages = await getRoomMessages(roomId, 50);
    toolsUsed.push({ tool: 'get_room_messages', args: { roomId, limit: 50 } });

    const techTerms = detectTechTerms(messages);
    const definitions = [];

    // Tool Calls #2..#5: wiki-service
    for (const term of techTerms) {
        if (toolsUsed.length >= MAX_TOOL_CALLS) break;
        const result = await lookupWikipediaTerm(term);
        toolsUsed.push({ tool: 'lookup_wikipedia_term', args: { term } });
        if (result.found) {
            definitions.push({
                term: result.title || result.term,
                definition: result.definition,
                url: result.url,
            });
        }
    }

    const dateLabel = new Date().toLocaleDateString('en-US', {
        month: 'long',
        day: 'numeric',
    });

    if (messages.length === 0) {
        return {
            roomId,
            title: 'Room summary',
            roomName,
            dateLabel,
            summary: 'No messages were found in this room yet.',
            points: [{ label: 'Status', text: 'No conversation history to summarize.' }],
            definitions: [],
            toolsUsed,
            toolCallsUsed: toolsUsed.length,
            aiGenerated: true,
            mock: true,
            footerNote: 'Generated by DevAgent (Mock Mode) via room-service & wiki-service',
        };
    }

    const previewSnippets = messages
        .slice(-3)
        .map((m) => m.body)
        .filter(Boolean);

    const defSummaryClause =
        definitions.length > 0
            ? ` Mentioned technologies: ${definitions
                .map((d) => `${d.term} (${d.definition})`)
                .join(' ')}`
            : '';

    const points = [
        {
            label: 'Activity',
            text: `Reviewed ${messages.length} message(s) in ${roomName}.`,
        },
        {
            label: 'Recent focus',
            text: previewSnippets.join(' | '),
        },
        ...definitions.map((d) => ({
            label: `Term (${d.term})`,
            text: d.definition,
        })),
    ];

    const validated = validateSummaryPayload(
        {
            title: 'Room summary',
            summary: `Summary of ${messages.length} messages in ${roomName}: ${previewSnippets.join(' ')}.${defSummaryClause}`,
            points,
            definitions,
        },
        definitions,
    );

    return {
        roomId,
        ...validated,
        roomName,
        dateLabel,
        toolsUsed,
        toolCallsUsed: toolsUsed.length,
        aiGenerated: true,
        mock: true,
        footerNote: 'Generated by DevAgent (Mock Mode) via room-service & wiki-service',
    };
}

/**
 * Live Groq tool-calling agent loop (strictly capped at MAX_TOOL_CALLS = 5).
 */
async function runLiveSummaryAgent(roomId, roomName = 'Room') {
    if (!groq) {
        const err = new Error('GROQ_API_KEY is not configured.');
        err.status = 503;
        throw err;
    }

    const toolsUsed = [];
    const lookedUpDefinitions = [];

    const systemPrompt = `You are DevAgent, a concise developer collaboration assistant inside DevRooms.
Your ONLY job is to summarize a chat room using real tool results and inject short Wikipedia definitions for technologies mentioned in the messages.
Rules:
1. First call get_room_messages for roomId "${roomId}". Never invent messages.
2. Identify key technologies, frameworks, protocols, or tools mentioned in the messages.
3. Call lookup_wikipedia_term for the most important mentioned technologies (strict total budget: ${MAX_TOOL_CALLS} tool calls including get_room_messages).
4. Once you have the messages and definitions, return ONLY valid JSON matching this exact schema (no markdown fences):
{
  "title": "Room summary",
  "summary": "Concise paragraph summarizing the chat with technology definitions naturally woven in.",
  "points": [
    { "label": "Focus", "text": "..." },
    { "label": "Key discussion", "text": "..." },
    { "label": "Next step", "text": "..." }
  ],
  "definitions": [
    { "term": "Technology Name", "definition": "Short Wikipedia definition.", "url": "https://..." }
  ]
}`;

    const conversation = [
        { role: 'system', content: systemPrompt },
        {
            role: 'user',
            content: `Summarize room "${roomName}" (roomId: ${roomId}) and inject short Wikipedia definitions for any technologies mentioned.`,
        },
    ];

    async function callModel(includeTools = true) {
        const params = {
            model: AI_MODEL,
            messages: conversation,
            temperature: 0.2,
        };

        if (includeTools) {
            params.tools = TOOL_SCHEMAS;
            params.tool_choice = 'auto';
        }

        const completion = await groq.chat.completions.create(params, {
            timeout: REQUEST_TIMEOUT_MS,
        });

        return completion.choices?.[0]?.message;
    }

    let assistantMessage = await callModel(true);

    while (
        assistantMessage?.tool_calls &&
        assistantMessage.tool_calls.length > 0 &&
        toolsUsed.length < MAX_TOOL_CALLS
    ) {
        const remainingBudget = MAX_TOOL_CALLS - toolsUsed.length;
        const callsToRun = assistantMessage.tool_calls.slice(0, remainingBudget);

        conversation.push({
            role: 'assistant',
            content: assistantMessage.content || null,
            tool_calls: callsToRun,
        });

        for (const toolCall of callsToRun) {
            let parsedArgs = {};
            try {
                parsedArgs = JSON.parse(toolCall.function.arguments || '{}');
            } catch {
                parsedArgs = {};
            }

            if (toolCall.function.name === 'get_room_messages' && !parsedArgs.roomId) {
                parsedArgs.roomId = roomId;
            }

            const toolResult = await executeTool(toolCall.function.name, parsedArgs);
            toolsUsed.push({ tool: toolCall.function.name, args: parsedArgs });

            if (
                toolCall.function.name === 'lookup_wikipedia_term' &&
                toolResult?.found
            ) {
                lookedUpDefinitions.push({
                    term: toolResult.title || toolResult.term,
                    definition: toolResult.definition,
                    url: toolResult.url,
                });
            }

            conversation.push({
                role: 'tool',
                tool_call_id: toolCall.id,
                name: toolCall.function.name,
                content: JSON.stringify(toolResult),
            });
        }

        const canStillUseTools = toolsUsed.length < MAX_TOOL_CALLS;
        if (!canStillUseTools) {
            conversation.push({
                role: 'user',
                content:
                    'Tool call limit (5) reached. Produce the final JSON summary now using ONLY the gathered messages and Wikipedia definitions.',
            });
        }

        assistantMessage = await callModel(canStillUseTools);
    }

    const rawContent = String(assistantMessage?.content || '').trim();
    const stripped = rawContent
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```$/i, '')
        .trim();

    let parsed;
    try {
        parsed = JSON.parse(stripped);
    } catch {
        parsed = {
            title: 'Room summary',
            summary: rawContent || 'Summary generated.',
            points: [{ label: 'Summary', text: rawContent || 'Summary generated.' }],
            definitions: lookedUpDefinitions,
        };
    }

    const validated = validateSummaryPayload(parsed, lookedUpDefinitions);

    const dateLabel = new Date().toLocaleDateString('en-US', {
        month: 'long',
        day: 'numeric',
    });

    return {
        roomId,
        ...validated,
        roomName,
        dateLabel,
        toolsUsed,
        toolCallsUsed: toolsUsed.length,
        aiGenerated: true,
        mock: false,
        footerNote: 'Generated by DevAgent via room-service & wiki-service',
    };
}

/**
 *  summary handler 
 */
async function handleCreateSummary(req, res) {
    const roomId = req.params.id || req.body?.roomId;
    const roomName = String(
        req.body?.roomName || req.body?.title || req.query?.roomName || 'Room',
    ).trim();

    if (!roomId || typeof roomId !== 'string' || roomId.length > 100) {
        return res.status(400).json({ error: 'A valid roomId is required.' });
    }
    if (roomName.length > 120) {
        return res
            .status(400)
            .json({ error: 'roomName must be 120 characters or fewer.' });
    }

    try {
        const useMock = AI_MOCK || (!GROQ_API_KEY && AI_MODE !== 'live');
        const result = useMock
            ? await runMockSummaryAgent(roomId, roomName)
            : await runLiveSummaryAgent(roomId, roomName);

        return res.status(200).json(result);
    } catch (err) {
        console.error(`[ai-service] Error summarizing room ${roomId}:`, err);
        const status = err?.status === 429 ? 429 : 503;
        const message =
            status === 429
                ? 'The AI provider rate limit was reached. Please try again in a moment.'
                : 'The assistant is temporarily unavailable. Please try again later.';
        return res.status(status).json({ error: message });
    }
}

app.get('/rooms/:id/summary', handleCreateSummary);
app.post('/rooms/:id/summary', handleCreateSummary);
app.post('/rooms/:id/summaries', handleCreateSummary);
app.post('/ai/rooms/:id/summary', handleCreateSummary);
app.post('/summaries', handleCreateSummary);

app.listen(PORT, () => {
    console.log(
        `ai-service listening on port ${PORT} (mock=${AI_MOCK || !GROQ_API_KEY})`,
    );
});