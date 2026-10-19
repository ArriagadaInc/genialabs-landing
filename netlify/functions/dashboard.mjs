import { createHash, timingSafeEqual } from 'node:crypto';
import { json } from '../lib/voice-store.mjs';

export async function handleDashboard(request, { env = process.env, fetchImpl = fetch } = {}) {
  if (request.method !== 'GET') return json({ error: 'Método no permitido.' }, 405);
  if (!env.DASHBOARD_PASSWORD || env.DASHBOARD_PASSWORD.length < 20) return json({ error: 'Configura DASHBOARD_PASSWORD en Netlify (mínimo 20 caracteres).' }, 503);
  const token = (request.headers.get('authorization') || '').replace(/^Bearer /, '');
  const digest = value => createHash('sha256').update(value).digest();
  if (!timingSafeEqual(digest(token), digest(env.DASHBOARD_PASSWORD))) return json({ error: 'Clave de acceso incorrecta.' }, 401);
  let origin;
  try { const url = new URL(env.SUPABASE_URL); if (url.protocol !== 'https:' || !/^[a-z0-9]+\.supabase\.co$/.test(url.hostname)) throw Error(); origin = url.origin; } catch { return json({ error: 'Supabase no está configurado.' }, 503); }
  if (!env.SUPABASE_SECRET_KEY) return json({ error: 'Supabase no está configurado.' }, 503);
  const params = new URL(request.url).searchParams;
  const id = params.get('id');
  if (id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return json({ error: 'Identificador inválido.' }, 400);
  const days = Number(params.get('days') || 30);
  const page = Number(params.get('page') || 0);
  if (![7,30,90,365].includes(days) || !Number.isInteger(page) || page < 0 || page > 10000) return json({ error: 'Filtro inválido.' }, 400);
  const query = new URLSearchParams({ select: id ? '*' : 'id,created_at,updated_at,status,duration_seconds,summary,summary_kind', order: 'created_at.desc', limit: id ? '1' : '500' });
  if (id) query.set('id', `eq.${id}`);
  else { query.set('created_at', `gte.${new Date(Date.now()-days*86400000).toISOString()}`); query.set('offset', String(page*500)); }
  try {
    const key = env.SUPABASE_SECRET_KEY;
    const response = await fetchImpl(`${origin}/rest/v1/voice_conversations?${query}`, { headers: { apikey: key, ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}) }, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw Error();
    return json({ rows: await response.json() });
  } catch { return json({ error: 'No pudimos consultar Supabase. Intenta nuevamente.' }, 502); }
}
export default request => handleDashboard(request);
export const config = { rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ['ip','domain'], action: 'rate_limit' } };
