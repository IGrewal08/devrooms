import dotenv from 'dotenv';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const app = express();
const PORT = process.env.WIKI_SERVICE_PORT || 4004;
const INTERNAL_API_KEY =
    process.env.INTERNAL_API_KEY || 'devrooms-internal-key';
const WIKI_USER_AGENT =
    process.env.WIKI_USER_AGENT || 'DevRoomsApp/1.0 (internal-wiki-service)';

app.use(express.json());

/**
 * Public health check (the only non-internal route on this service).
 */
app.get('/health', (req, res) => {
    res.status(200).json({
        status: 'ok',
        service: 'wiki-service',
        port: Number(PORT),
    });
});

/**
 * Strict internal guard: blocks any non-internal caller missing the shared internal key.
 */
function requireInternalAccess(req, res, next) {
    const providedKey = req.get('x-internal-key');
    if (!providedKey || providedKey !== INTERNAL_API_KEY) {
        return res.status(403).json({
            error: 'Forbidden: wiki-service only accepts internal microservice calls.',
        });
    }
    next();
}

async function fetchWikiSummaryByTitle(title) {
    const encoded = encodeURIComponent(title.trim().replace(/\s+/g, '_'));
    const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encoded}`;

    const response = await fetch(url, {
        headers: {
            Accept: 'application/json',
            'User-Agent': WIKI_USER_AGENT,
        },
    });

    if (response.status === 404) {
        return null;
    }

    if (!response.ok) {
        throw new Error(`Wikipedia REST API returned ${response.status}`);
    }

    const data = await response.json();
    if (
        !data ||
        data.type === 'disambiguation' ||
        data.type === 'https://mediawiki.org/wiki/HyperSwitch/errors/not_found'
    ) {
        return null;
    }

    return {
        found: true,
        term: title.trim(),
        title: data.title || title.trim(),
        description: data.description || '',
        extract: data.extract || '',
        url:
            data.content_urls?.desktop?.page ||
            `https://en.wikipedia.org/wiki/${encoded}`,
    };
}

async function searchWikiTitles(query, limit = 3) {
    const params = new URLSearchParams({
        action: 'opensearch',
        search: query.trim(),
        limit: String(Math.min(Math.max(Number(limit) || 3, 1), 10)),
        namespace: '0',
        format: 'json',
    });

    const response = await fetch(
        `https://en.wikipedia.org/w/api.php?${params.toString()}`,
        {
            headers: {
                Accept: 'application/json',
                'User-Agent': WIKI_USER_AGENT,
            },
        },
    );

    if (!response.ok) {
        throw new Error(`Wikipedia search API returned ${response.status}`);
    }

    const [, titles = [], descriptions = [], urls = []] = await response.json();
    return titles.map((title, idx) => ({
        title,
        description: descriptions[idx] || '',
        url: urls[idx] || '',
    }));
}

/**
 * GET /internal/wiki/summary?term=<term>
 * Fetches a concise Wikipedia definition for a technical term (falls back to software-biased OpenSearch).
 */
app.get('/internal/wiki/summary', requireInternalAccess, async (req, res) => {
    const term = typeof req.query.term === 'string' ? req.query.term.trim() : '';
    if (!term) {
        return res.status(400).json({ error: 'Query parameter "term" is required.' });
    }

    try {
        let summary = await fetchWikiSummaryByTitle(term);

        if (!summary || !summary.extract) {
            const softwareMatches = await searchWikiTitles(`${term} software`, 3);
            const fallbackMatches =
                softwareMatches.length > 0
                    ? softwareMatches
                    : await searchWikiTitles(term, 3);

            for (const match of fallbackMatches) {
                summary = await fetchWikiSummaryByTitle(match.title);
                if (summary && summary.extract) {
                    summary.term = term;
                    break;
                }
            }
        }

        if (!summary || !summary.extract) {
            return res.status(404).json({
                found: false,
                term,
                error: `No Wikipedia definition found for "${term}".`,
            });
        }

        return res.status(200).json(summary);
    } catch (err) {
        console.error(`[wiki-service] Lookup error for "${term}":`, err);
        return res.status(502).json({
            found: false,
            term,
            error: 'Failed to reach Wikipedia external API.',
        });
    }
});

/**
 * GET /internal/wiki/search?q=<query>&limit=5
 * Internal OpenSearch helper for ai-service tooling.
 */
app.get('/internal/wiki/search', requireInternalAccess, async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!q) {
        return res.status(400).json({ error: 'Query parameter "q" is required.' });
    }

    try {
        const results = await searchWikiTitles(q, req.query.limit);
        return res.status(200).json({ query: q, results });
    } catch (err) {
        console.error(`[wiki-service] Search error for "${q}":`, err);
        return res.status(502).json({ error: 'Failed to reach Wikipedia external API.' });
    }
});

// Reject all non-internal / unknown routes strictly
app.use((req, res) => {
    res.status(404).json({ error: 'Route not found on internal wiki-service.' });
});

app.listen(PORT, () => {
    console.log(`wiki-service listening on port ${PORT}.`);
});