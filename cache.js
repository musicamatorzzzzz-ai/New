import NodeCache from 'node-cache';
const ttl = Number(process.env.CACHE_TTL_SECONDS || 5);
export const cache = new NodeCache({ stdTTL: ttl, checkperiod: Math.max(1, Math.floor(ttl/2)) });
