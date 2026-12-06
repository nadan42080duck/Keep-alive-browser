import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { BrowserSessionManager } from './src/server/sessionManager.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const ADMIN_PASSCODE = (process.env.ADMIN_PASSCODE || '').trim();
const SESSION_SIGNING_KEY = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

const manager = new BrowserSessionManager({
  dataDir: process.env.DATA_DIR || './data',
  maxSessions: Number(process.env.MAX_SESSIONS) || 10,
});

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function createAuthToken(): string {
  const payload = Buffer.from(
    JSON.stringify({
      exp: Date.now() + 24 * 60 * 60 * 1000,
      nonce: crypto.randomBytes(8).toString('hex'),
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SIGNING_KEY).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyAuthToken(token: string | undefined): boolean {
  if (!ADMIN_PASSCODE) return true;
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SIGNING_KEY).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return false;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { exp?: number };
    return typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

function extractBearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return undefined;
  return header.slice('Bearer '.length).trim();
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!ADMIN_PASSCODE) {
    next();
    return;
  }
  const token = extractBearerToken(req);
  if (!verifyAuthToken(token)) {
    res.status(401).json({ error: 'Authentication required. Enter your ADMIN_PASSCODE.' });
    return;
  }
  next();
}

async function main(): Promise<void> {
  await manager.init();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '512kb' }));

  // Public health check for Railway
  app.get('/api/health', (_req: Request, res: Response) => {
    const sessions = manager.listSessions();
    const activeCount = sessions.filter((s) => s.status === 'running').length;
    const browserState = manager.getBrowserState();
    res.json({
      ok: true,
      uptimeSec: Math.round(process.uptime()),
      activeSessions: activeCount,
      totalSessions: sessions.length,
      browserConnected: browserState.connected,
    });
  });

  // Auth status & login
  app.get('/api/auth/status', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    res.json({
      authRequired: Boolean(ADMIN_PASSCODE),
      authenticated: verifyAuthToken(token),
    });
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    if (!ADMIN_PASSCODE) {
      res.json({ token: createAuthToken(), authRequired: false });
      return;
    }
    const candidate = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    const match = crypto.timingSafeEqual(sha256Buffer(candidate), sha256Buffer(ADMIN_PASSCODE));
    if (!match) {
      res.status(401).json({ error: 'Invalid passcode.' });
      return;
    }
    res.json({ token: createAuthToken(), authRequired: true });
  });

  // Protected API routes
  app.get('/api/system', requireAuth, (_req: Request, res: Response) => {
    const mem = process.memoryUsage();
    res.json({
      nodeVersion: process.version,
      platform: process.platform,
      uptimeSec: Math.round(process.uptime()),
      rssMb: Math.round(mem.rss / (1024 * 1024)),
      heapUsedMb: Math.round(mem.heapUsed / (1024 * 1024)),
      maxSessions: manager.getMaxSessions(),
      browser: manager.getBrowserState(),
    });
  });

  app.get('/api/sessions', requireAuth, (_req: Request, res: Response) => {
    res.json({ sessions: manager.listSessions() });
  });

  app.post('/api/sessions', requireAuth, async (req: Request, res: Response) => {
    try {
      const url = typeof req.body?.url === 'string' ? req.body.url : '';
      const label = typeof req.body?.label === 'string' ? req.body.label : undefined;
      const reloadIntervalSec = Number(req.body?.reloadIntervalSec ?? 60);
      const mode = req.body?.mode === 'soft_keepalive' ? 'soft_keepalive' : 'full_reload';
      const viewport = req.body?.viewport === 'mobile' ? 'mobile' : 'desktop';
      const userAgent = typeof req.body?.userAgent === 'string' ? req.body.userAgent : undefined;

      const session = await manager.createSession({
        url,
        label,
        reloadIntervalSec,
        mode,
        viewport,
        userAgent,
      });
      res.status(201).json({ session });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to create session.';
      res.status(400).json({ error: msg });
    }
  });

  app.patch('/api/sessions/:id', requireAuth, async (req: Request, res: Response) => {
    try {
      const session = await manager.updateSession(String(req.params.id), {
        label: typeof req.body?.label === 'string' ? req.body.label : undefined,
        reloadIntervalSec:
          req.body?.reloadIntervalSec !== undefined ? Number(req.body.reloadIntervalSec) : undefined,
        mode: req.body?.mode,
        viewport: req.body?.viewport,
      });
      res.json({ session });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to update session.';
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/sessions/:id/pause', requireAuth, async (req: Request, res: Response) => {
    try {
      const session = await manager.pauseSession(String(req.params.id));
      res.json({ session });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to pause session.';
      res.status(404).json({ error: msg });
    }
  });

  app.post('/api/sessions/:id/resume', requireAuth, async (req: Request, res: Response) => {
    try {
      const session = await manager.resumeSession(String(req.params.id));
      res.json({ session });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to resume session.';
      res.status(404).json({ error: msg });
    }
  });

  app.post('/api/sessions/:id/reload', requireAuth, async (req: Request, res: Response) => {
    try {
      const session = await manager.triggerReloadNow(String(req.params.id));
      res.json({ session });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reload session.';
      res.status(404).json({ error: msg });
    }
  });

  app.post('/api/sessions/:id/interact', requireAuth, async (req: Request, res: Response) => {
    try {
      const session = await manager.interact(String(req.params.id), req.body);
      res.json({ session });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Interaction failed.';
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/sessions/:id/reset-profile', requireAuth, async (req: Request, res: Response) => {
    try {
      const session = await manager.clearProfileData(String(req.params.id));
      res.json({ session });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reset profile.';
      res.status(404).json({ error: msg });
    }
  });

  app.get('/api/sessions/:id/screenshot', requireAuth, async (req: Request, res: Response) => {
    try {
      const jpeg = await manager.captureScreenshot(String(req.params.id));
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'no-store');
      res.send(jpeg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Screenshot unavailable.';
      res.status(404).json({ error: msg });
    }
  });

  app.delete('/api/sessions/:id', requireAuth, async (req: Request, res: Response) => {
    try {
      await manager.deleteSession(String(req.params.id));
      res.json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Session not found.';
      res.status(404).json({ error: msg });
    }
  });

  app.get('/api/logs', requireAuth, (_req: Request, res: Response) => {
    res.json({ logs: manager.getLogs(120) });
  });

  app.get('/api/events', requireAuth, (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const onEvent = (payload: unknown) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    manager.on('event', onEvent);
    const keepalive = setInterval(() => {
      res.write(': ping\n\n');
    }, 20000);

    req.on('close', () => {
      clearInterval(keepalive);
      manager.off('event', onEvent);
    });
  });

  // Frontend serving (Vite dev middleware in dev, static dist in production)
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`KeepAlive Runner listening on http://0.0.0.0:${PORT}`);
  });

  const gracefulExit = async () => {
    await manager.shutdown();
    server.close(() => process.exit(0));
  };

  process.on('SIGTERM', () => {
    void gracefulExit();
  });
  process.on('SIGINT', () => {
    void gracefulExit();
  });
}

main().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
