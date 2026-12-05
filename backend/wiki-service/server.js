import fs from 'node:fs';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';

dotenv.config({ path: '../.env' });

const app = express();
const PORT = process.env.WIKI_SERVICE_PORT || 4004;
const SERVICE_API_KEY = process.env.SERVICE_API_KEY || 'devrooms-internal-key';

app.use(cors());
app.use(express.json());

// Swagger UI at /docs
const openapiDoc = YAML.parse(
    fs.readFileSync(new URL('./openapi.yaml', import.meta.url), 'utf8'),
);
app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapiDoc));

// Public health check
app.get('/health', (req, res) => {
    res.status(200).json({
        status: 'ok',
        service: 'wiki-service',
        port: Number(PORT),
    });
});

// Internal API key protection for all routes except /health and /docs
app.use((req, res, next) => {
    if (req.path === '/health' || req.path.startsWith('/docs')) {
        return next();
    }
    if (req.get('x-api-key') !== SERVICE_API_KEY) {
        return res.status(401).json({ error: 'Invalid or missing x-api-key.' });
    }
    next();
});

const WIKI_HEADERS = {
    Accept: 'application/json',
    'User-Agent': 'DevRooms-Wiki-Service/1.0 (TCSS460 DevRooms Project)',
};

function shortenDefinition(text = '') {
    const cleaned = String(text).replace(/\s+/g, ' ').trim();
    if (!cleaned) return '';
    const sentences = cleaned.match(/[^.!?]+[.!?]+/g) || [cleaned];
    return sentences.slice(0, 2).join(' ').trim();
}

async function fetchRestSummary(title) {
    const slug = encodeURIComponent(title.replace(/\s+/g, '_'));
    const res = await fetch(
        `https://en.wikipedia.org/api/rest_v1/page/summary/${slug}`,
        { headers: WIKI_HEADERS, signal: AbortSignal.timeout(8000) },
    );
    if (!res.ok) return null;
    return res.json();
}

/**
 * GET /wiki/summary/:term
 * Wraps the Wikipedia REST API summary endpoint with OpenSearch fallback.
 */
app.get('/wiki/summary/:term', async (req, res) => {
    const cleanTerm = String(req.params.term || '').trim();
    if (!cleanTerm || cleanTerm.length > 100) {
        return res
            .status(400)
            .json({ error: 'Term must be between 1 and 100 characters.' });
    }

    try {
        let data = await fetchRestSummary(cleanTerm);

        if (!data || data.type === 'disambiguation' || !data.extract) {
            const searchRes = await fetch(
                `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(
                    `${cleanTerm} software`,
                )}&limit=1&namespace=0&format=json`,
                { headers: WIKI_HEADERS, signal: AbortSignal.timeout(8000) },
            );

            if (searchRes.ok) {
                const searchJson = await searchRes.json();
                const bestTitle = searchJson?.[1]?.[0];
                if (bestTitle) {
                    data = await fetchRestSummary(bestTitle);
                }
            }
        }

        if (!data || !data.extract) {
            return res.status(404).json({
                error: `No Wikipedia summary found for "${cleanTerm}".`,
            });
        }

        return res.status(200).json({
            term: cleanTerm,
            title: data.title || cleanTerm,
            found: true,
            definition: shortenDefinition(data.extract),
            url: data.content_urls?.desktop?.page || null,
        });
    } catch (err) {
        console.error(`[wiki-service] Lookup failed for "${cleanTerm}":`, err);
        return res.status(503).json({
            error: 'Wikipedia external API is temporarily unavailable.',
        });
    }
});

/**
 * GET /wiki/search?q=<query>&limit=5
 * Wraps Wikipedia OpenSearch API.
 */
app.get('/wiki/search', async (req, res) => {
    const query = String(req.query.q || '').trim();
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 5, 1), 10);

    if (!query || query.length > 100) {
        return res
            .status(400)
            .json({ error: 'Query parameter "q" must be 1 to 100 characters.' });
    }

    try {
        const searchRes = await fetch(
            `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(
                query,
            )}&limit=${limit}&namespace=0&format=json`,
            { headers: WIKI_HEADERS, signal: AbortSignal.timeout(8000) },
        );

        if (!searchRes.ok) {
            return res
                .status(503)
                .json({ error: 'Wikipedia search API returned an error.' });
        }

        const [, titles = [], , urls = []] = await searchRes.json();
        const results = titles.map((title, idx) => ({
            title,
            url: urls[idx] || null,
        }));

        return res.status(200).json({ query, results });
    } catch (err) {
        console.error(`[wiki-service] Search failed for "${query}":`, err);
        return res.status(503).json({
            error: 'Wikipedia external API is temporarily unavailable.',
        });
    }
});

app.listen(PORT, () => {
    console.log(`wiki-service listening on port ${PORT}`);
});