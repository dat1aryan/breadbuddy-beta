import 'dotenv/config';
import http from 'http';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { settleAll } from './subscriptions';
import { migrateLedger } from './ledger';
import './db/database';
import authRoutes from './routes/auth';
import expenseRoutes, { EXPENSE_CATEGORIES } from './routes/expenses';
import chatRoutes from './routes/chat';
import aiRoutes from './routes/ai';
import fidgetRoutes from './routes/fidget';
import goalsRoutes from './routes/goals';
import kvRoutes from './routes/kv';
import onboardingRoutes from './routes/onboarding';
import reviewRoutes from './routes/reviews';
import { attachLiveVoiceWebSocket } from './ai/liveVoiceBridge';
import { pruneAllExpiredAiData } from './ai/agents/contextAgent';
import path from 'path';

migrateLedger.immediate();

const app = express();
const trustProxy =
  process.env.TRUST_PROXY !== undefined
    ? Number(process.env.TRUST_PROXY)
    : process.env.NODE_ENV === 'production'
      ? 1
      : 0;
if (Number.isFinite(trustProxy) && trustProxy > 0) {
  app.set('trust proxy', trustProxy);
}

const PORT = Number(process.env.BREADBUDDY_PORT || process.env.PORT) || 4000;
const CORS_ORIGINS = (process.env.CORS_ORIGIN || 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

// Helmet with explicit CSP configuration
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        // WebKit otherwise upgrades loopback HTTP assets to HTTPS during local previews.
        upgradeInsecureRequests: process.env.HOST === '127.0.0.1' ? null : [],
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    // Prevent clickjacking
    frameguard: { action: 'deny' },
  })
);

app.use(cors({ origin: CORS_ORIGINS.length === 1 ? CORS_ORIGINS[0] : CORS_ORIGINS, credentials: true }));
// Allow larger JSON payloads strictly for base64 voice dictation uploads (max 10MB decoded audio -> ~14MB base64)
app.use('/api/ai/voice/transcribe', express.json({ limit: '15mb' }));
app.use(express.json({ limit: '6mb' }));

// Global rate limiter — 120 requests per minute per IP across all /api routes.
// This prevents brute-force data flooding on write endpoints like POST /expenses.
const globalLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests bestie. Slow down! 🧊' },
});
app.use('/api', globalLimiter);

// Stricter limiter for unauthenticated credential endpoints specifically (brute-force defense)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many auth attempts bestie, chill for a bit 🧊' },
});
app.use(['/api/auth/login', '/api/auth/signup', '/api/auth/forgot-password', '/api/auth/reset-password'], authLimiter);

// Stricter limiter for AI chat (more expensive + abuse surface)
const chatLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'AI Bro needs a breather. Slow down with the messages! 🤖' },
});
app.use('/api/chat', chatLimiter);

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', app: 'BreadBuddy', vibes: 'immaculate' });
});

app.get('/api/categories', (_req, res) => {
  res.json({ categories: EXPENSE_CATEGORIES });
});

// Stricter limiter for public review submissions
const reviewLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 2,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many reviews sent recently. You can send up to 2 reviews per hour.' },
});

app.use('/api/auth', authRoutes);
app.use('/api/expenses', expenseRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/fidget', fidgetRoutes);
app.use('/api/goals', goalsRoutes);
app.use('/api/kv', kvRoutes);
app.use('/api/onboarding', onboardingRoutes);
app.use('/api/reviews', reviewLimiter, reviewRoutes);

// Serve Vite SPA (client/dist) in production if running from server/dist
if (process.env.NODE_ENV === 'production') {
  const clientDist = path.join(__dirname, '../../client/dist');
  app.use(express.static(clientDist));
  app.get(/^(?!\/api).*/, (_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

app.use('/api/*', (_req, res) => {
  res.status(404).json({ error: 'Not found bestie 🫠' });
});

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = (err as Error & {status?:number}).status;
  if (status === 413 || status === 400) return res.status(status).json({error:'Invalid or oversized request.'});
  console.error('Server error:', err.name);
  res.status(500).json({error:'Unable to complete request.'});
});

export function createHttpServer(): http.Server {
  const server = http.createServer(app);
  attachLiveVoiceWebSocket(server);
  return server;
}

if (require.main === module) {
  const host = process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
  const httpServer = createHttpServer();
  httpServer.listen(PORT, host, () => {
    settleAll();
    pruneAllExpiredAiData();
    setInterval(settleAll, 60_000).unref();
    setInterval(pruneAllExpiredAiData, 60 * 60 * 1000).unref();
    console.log(`BreadBuddy listening on http://${host}:${PORT}`);
  }).on('error', (error) => {
    console.error('Could not start BreadBuddy:', error.message);
    process.exitCode = 1;
  });
}

export { app };
export default app;
