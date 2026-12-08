import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import argon2 from 'argon2';
import connectPgSimple from 'connect-pg-simple';
import express from 'express';
import session from 'express-session';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import pg from 'pg';
import { z } from 'zod';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isProduction = process.env.NODE_ENV === 'production';
const port = Number(process.env.PORT || 3000);

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL não foi configurada. Copie .env.example para .env e configure o PostgreSQL.');
}
if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32 || process.env.SESSION_SECRET.startsWith('SUBSTITUA_')) {
  throw new Error('SESSION_SECRET precisa ter pelo menos 32 caracteres aleatórios.');
}

const app = express();
if (process.env.TRUST_PROXY === 'true') app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: true } : undefined,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});

const PgSessionStore = connectPgSimple(session);
const sessionStore = new PgSessionStore({
  pool,
  tableName: 'user_sessions',
  createTableIfMissing: true,
  pruneSessionInterval: 15 * 60,
});

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      imgSrc: ["'self'", 'data:'],
      objectSrc: ["'none'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      upgradeInsecureRequests: isProduction ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
}));
app.use(express.json({ limit: '4mb', strict: true }));
app.use(session({
  name: 'gastos.sid',
  secret: process.env.SESSION_SECRET,
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  },
}));

const emptyData = () => ({
  tx: [], lim: {}, cb: {}, cats: [], acc: [], pat: [], snap: [],
});

const amount = z.number().finite().min(0).max(1_000_000_000);
const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 2000 && year <= 2200 && date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}, 'Data inválida.');
const transactionSchema = z.object({
  id: z.union([z.string().min(1).max(60), z.number().finite()]),
  t: z.enum(['i', 'e']),
  n: z.string().trim().min(1).max(80),
  v: amount,
  c: z.string().min(1).max(30),
  d: dateString,
  p: z.boolean().optional(),
  a: z.string().max(40).optional(),
  g: z.object({ k: z.number().int().min(1).max(60), n: z.number().int().min(2).max(60) })
    .refine((value) => value.k <= value.n).optional(),
}).strict();
const accountSchema = z.object({
  id: z.string().min(1).max(40),
  n: z.string().trim().min(1).max(40),
  t: z.enum(['conta', 'cartao']),
  v: amount,
  f: z.number().int().min(1).max(28).optional(),
}).strict();
const propertySchema = z.object({
  id: z.string().min(1).max(40),
  n: z.string().trim().min(1).max(40),
  t: z.enum(['ativo', 'divida']),
  v: amount,
}).strict();
const snapshotSchema = z.object({
  d: dateString,
  v: z.number().finite().min(-1_000_000_000).max(1_000_000_000),
}).strict();
const financeDataSchema = z.object({
  tx: z.array(transactionSchema).max(20_000),
  lim: z.record(amount).default({}),
  cb: z.record(amount).default({}),
  cats: z.array(z.string().trim().min(1).max(30)).max(30).default([]),
  acc: z.array(accountSchema).max(50).default([]),
  pat: z.array(propertySchema).max(100).default([]),
  snap: z.array(snapshotSchema).max(120).default([]),
  bkAt: dateString.optional(),
}).strict();

const registerSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(12).max(128),
}).strict();
const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128),
}).strict();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' },
});

const dummyPasswordHash = await argon2.hash(crypto.randomBytes(32), {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
});

function sendError(res, status, message) {
  return res.status(status).json({ error: message });
}

function validateBody(schema, req, res) {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 400, 'Os dados enviados são inválidos. Confira os campos e tente novamente.');
    return null;
  }
  return parsed.data;
}

function csrfGuard(req, res, next) {
  const expected = req.session?.csrfToken;
  const supplied = req.get('x-csrf-token');
  if (typeof expected !== 'string' || typeof supplied !== 'string') {
    return sendError(res, 403, 'Token de segurança ausente. Atualize a página e tente novamente.');
  }
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return sendError(res, 403, 'Token de segurança inválido. Atualize a página e tente novamente.');
  }
  const origin = req.get('origin');
  if (origin) {
    try {
      if (new URL(origin).host !== req.get('host')) {
        return sendError(res, 403, 'Origem da requisição não permitida.');
      }
    } catch {
      return sendError(res, 403, 'Origem da requisição inválida.');
    }
  }
  next();
}

function requireAuth(req, res, next) {
  if (!req.session?.userId) return sendError(res, 401, 'Faça login para continuar.');
  next();
}

function regenerateSession(req, userId) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => {
      if (error) return reject(error);
      req.session.userId = userId;
      req.session.csrfToken = crypto.randomBytes(32).toString('hex');
      req.session.save((saveError) => saveError ? reject(saveError) : resolve());
    });
  });
}

async function ensureUserData(userId) {
  await pool.query(
    `INSERT INTO user_finance_data (user_id, data)
     VALUES ($1, $2::jsonb)
     ON CONFLICT (user_id) DO NOTHING`,
    [userId, JSON.stringify(emptyData())],
  );
}

function publicUser(row) {
  return { id: row.id, email: row.email, createdAt: row.created_at };
}

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  } catch {
    sendError(res, 503, 'Banco de dados indisponível.');
  }
});

app.get('/api/csrf', (req, res) => {
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  res.set('Cache-Control', 'no-store');
  res.json({ csrfToken: req.session.csrfToken });
});

app.post('/api/auth/register', authLimiter, csrfGuard, async (req, res, next) => {
  const body = validateBody(registerSchema, req, res);
  if (!body) return;
  const email = body.email.toLowerCase();
  try {
    const passwordHash = await argon2.hash(body.password, {
      type: argon2.argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
    });
    const client = await pool.connect();
    let user;
    try {
      await client.query('BEGIN');
      const created = await client.query(
        'INSERT INTO app_users (email, password_hash) VALUES ($1, $2) RETURNING id, email, created_at',
        [email, passwordHash],
      );
      user = created.rows[0];
      await client.query(
        'INSERT INTO user_finance_data (user_id, data) VALUES ($1, $2::jsonb)',
        [user.id, JSON.stringify(emptyData())],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      if (error.code === '23505') return sendError(res, 409, 'Já existe uma conta com este e-mail.');
      throw error;
    } finally {
      client.release();
    }
    await regenerateSession(req, user.id);
    res.status(201).json({ user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/login', authLimiter, csrfGuard, async (req, res, next) => {
  const body = validateBody(loginSchema, req, res);
  if (!body) return;
  try {
    const result = await pool.query(
      'SELECT id, email, password_hash, created_at FROM app_users WHERE email = $1 LIMIT 1',
      [body.email.toLowerCase()],
    );
    const user = result.rows[0];
    const passwordHash = user?.password_hash || dummyPasswordHash;
    const valid = await argon2.verify(passwordHash, body.password).catch(() => false);
    if (!user || !valid) return sendError(res, 401, 'E-mail ou senha incorretos.');

    await ensureUserData(user.id);
    await regenerateSession(req, user.id);
    res.set('Cache-Control', 'no-store');
    res.json({ user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});

app.get('/api/auth/me', async (req, res, next) => {
  if (!req.session?.userId) return sendError(res, 401, 'Sessão não encontrada.');
  try {
    const result = await pool.query(
      'SELECT id, email, created_at FROM app_users WHERE id = $1 LIMIT 1',
      [req.session.userId],
    );
    if (!result.rowCount) {
      req.session.destroy(() => {});
      return sendError(res, 401, 'Sessão expirada. Entre novamente.');
    }
    res.set('Cache-Control', 'no-store');
    res.json({ user: publicUser(result.rows[0]) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/logout', requireAuth, csrfGuard, (req, res, next) => {
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie('gastos.sid', {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      path: '/',
    });
    res.status(204).end();
  });
});

app.get('/api/data', requireAuth, async (req, res, next) => {
  try {
    await ensureUserData(req.session.userId);
    const result = await pool.query(
      'SELECT data, updated_at FROM user_finance_data WHERE user_id = $1',
      [req.session.userId],
    );
    res.set('Cache-Control', 'no-store');
    res.json({ data: result.rows[0].data, updatedAt: result.rows[0].updated_at });
  } catch (error) {
    next(error);
  }
});

app.put('/api/data', requireAuth, csrfGuard, async (req, res, next) => {
  const parsed = validateBody(financeDataSchema, req, res);
  if (!parsed) return;
  const serialized = JSON.stringify(parsed);
  if (Buffer.byteLength(serialized, 'utf8') > 3 * 1024 * 1024) {
    return sendError(res, 413, 'Os dados ultrapassam o limite de 3 MB. Faça um backup e remova itens antigos.');
  }
  try {
    const result = await pool.query(
      `INSERT INTO user_finance_data (user_id, data, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (user_id)
       DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()
       RETURNING updated_at`,
      [req.session.userId, serialized],
    );
    res.set('Cache-Control', 'no-store');
    res.json({ saved: true, updatedAt: result.rows[0].updated_at });
  } catch (error) {
    next(error);
  }
});

// Entrega somente os arquivos explicitamente permitidos. Não exponha a raiz do
// repositório com express.static: ela contém o servidor e arquivos de ambiente.
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, 'index.html')));
for (const asset of ['index.html', 'manifest.webmanifest', 'sw.js', 'auth-client.js', 'icon-192.png', 'icon-512.png']) {
  app.get(`/${asset}`, (_req, res) => res.sendFile(path.join(__dirname, asset)));
}

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return sendError(res, 404, 'Rota da API não encontrada.');
  res.status(404).type('text').send('Página não encontrada.');
});

app.use((error, _req, res, _next) => {
  // Não retorne mensagens internas, SQL, hashes ou segredos ao navegador.
  console.error('Erro interno:', error.message);
  if (res.headersSent) return;
  sendError(res, 500, 'Ocorreu um erro interno. Tente novamente.');
});

const server = app.listen(port, () => {
  console.log(`Controle de Gastos disponível em http://localhost:${port}`);
});

async function shutdown() {
  server.close(() => {});
  await sessionStore.close?.();
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
