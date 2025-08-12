import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import morgan from 'morgan';
import dotenv from 'dotenv';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import { quoteHandler, streamHandler } from './services/quotes.js';
import { logger, morganMiddleware } from './logger.js';
import { validateQuoteQuery } from './validators/quoteValidator.js';
import { cache } from './cache.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);

const app = express();

app.use(helmet());
app.use(cors());
app.use(express.json());
app.use(morgan(morganMiddleware));
app.use(rateLimit({
  windowMs: 60_000,
  max: 60, // max requests per minute per IP
  standardHeaders: true,
  legacyHeaders: false,
}));

// Serve static UI
app.use(express.static(path.join(__dirname, '..')));

app.get('/health', (req, res) => res.json({ ok: true, ts: Date.now() }));

app.get('/quote', validateQuoteQuery, async (req, res) => {
  try {
    const { from, to, amount, slippage } = req.validatedQuery;
    // cache key
    const cacheKey = JSON.stringify({ from, to, amount, slippage });
    const cached = cache.get(cacheKey);
    if (cached) {
      logger.info('cache hit', { cacheKey });
      return res.json({ cached: true, ...cached });
    }
    const agg = await quoteHandler(from, to, amount, slippage);
    cache.set(cacheKey, agg);
    res.json(agg);
  } catch (e) {
    logger.error('quote error', { error: e && e.message ? e.message : String(e) });
    res.status(500).json({ error: e?.message ?? String(e) });
  }
});

app.get('/stream', validateQuoteQuery, (req, res) => streamHandler(req, res));

app.use((err, req, res, next) => {
  logger.error('unhandled error', { message: err.message || String(err) });
  res.status(500).json({ error: 'internal_error' });
});

app.listen(PORT, () => {
  logger.info(`Aggregator listening on ${PORT}`);
  console.log(`Open http://localhost:${PORT}`);
});
