import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import type { Browser, BrowserContext, Page } from 'playwright';
import { assertPublicHttpUrl, isUrlAllowedSync } from './urlGuard.ts';

export type SessionMode = 'full_reload' | 'soft_keepalive';
export type ViewportPreset = 'desktop' | 'mobile';
export type SessionStatus = 'running' | 'paused' | 'error';

export interface SessionRecord {
  id: string;
  label: string;
  url: string;
  reloadIntervalSec: number;
  mode: SessionMode;
  viewport: ViewportPreset;
  userAgent: string;
  status: SessionStatus;
  pageTitle: string;
  lastHttpStatus: number | null;
  lastError: string | null;
  reloadCount: number;
  createdAt: string;
  lastReloadAt: string | null;
  nextReloadAt: string | null;
}

export interface SessionLogEntry {
  id: string;
  sessionId: string;
  sessionLabel: string;
  level: 'info' | 'warn' | 'error';
  message: string;
  timestamp: string;
}

export interface CreateSessionInput {
  label?: string;
  url: string;
  reloadIntervalSec: number;
  mode?: SessionMode;
  viewport?: ViewportPreset;
  userAgent?: string;
}

export interface UpdateSessionInput {
  label?: string;
  reloadIntervalSec?: number;
  mode?: SessionMode;
  viewport?: ViewportPreset;
}

interface ActiveRuntime {
  context: BrowserContext;
  page: Page;
  reloadTimer: ReturnType<typeof setTimeout> | null;
  keepaliveTimer: ReturnType<typeof setInterval> | null;
  busy: boolean;
}

const DEFAULT_DESKTOP_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DEFAULT_MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

export class BrowserSessionManager extends EventEmitter {
  private readonly dataDir: string;
  private readonly storeFile: string;
  private readonly maxSessions: number;
  private browser: Browser | null = null;
  private browserLaunchPromise: Promise<Browser> | null = null;
  private browserError: string | null = null;
  private sessions = new Map<string, SessionRecord>();
  private runtimes = new Map<string, ActiveRuntime>();
  private logs: SessionLogEntry[] = [];
  private shuttingDown = false;

  constructor(options?: { dataDir?: string; maxSessions?: number }) {
    super();
    const baseDataDir = path.resolve(options?.dataDir || process.env.DATA_DIR || './data');
    this.dataDir = baseDataDir;
    const candidateFile = path.resolve(baseDataDir, 'sessions.json');
    if (!candidateFile.startsWith(baseDataDir + path.sep)) {
      throw new Error('Invalid DATA_DIR path.');
    }
    this.storeFile = candidateFile;
    this.maxSessions = Math.max(1, Math.min(25, options?.maxSessions ?? Number(process.env.MAX_SESSIONS || 10)));
  }

  public getMaxSessions(): number {
    return this.maxSessions;
  }

  public getBrowserState(): { ready: boolean; connected: boolean; error: string | null } {
    return {
      ready: Boolean(this.browser?.isConnected()),
      connected: Boolean(this.browser?.isConnected()),
      error: this.browserError,
    };
  }

  public async init(): Promise<void> {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (fs.existsSync(this.storeFile)) {
      try {
        const raw = fs.readFileSync(this.storeFile, 'utf8');
        const parsed = JSON.parse(raw) as SessionRecord[];
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item && typeof item.id === 'string' && typeof item.url === 'string') {
              this.sessions.set(item.id, {
                ...item,
                nextReloadAt: null,
              });
            }
          }
        }
      } catch (err) {
        this.addLog('system', 'System', 'warn', `Could not read saved sessions: ${String(err)}`);
      }
    }

    // Resume all sessions that were running prior to restart (24x7 continuity)
    const toResume = Array.from(this.sessions.values()).filter((s) => s.status === 'running');
    if (toResume.length > 0) {
      this.addLog('system', 'System', 'info', `Auto-resuming ${toResume.length} persisted 24/7 session(s).`);
      for (const session of toResume) {
        void this.startSessionRuntime(session.id);
      }
    }
  }

  public listSessions(): SessionRecord[] {
    return Array.from(this.sessions.values()).sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }

  public getSession(id: string): SessionRecord | undefined {
    return this.sessions.get(id);
  }

  public getLogs(limit = 100): SessionLogEntry[] {
    return this.logs.slice(0, limit);
  }

  public async createSession(input: CreateSessionInput): Promise<SessionRecord> {
    if (this.sessions.size >= this.maxSessions) {
      throw new Error(`Session limit reached (${this.maxSessions} max). Delete an idle session or raise MAX_SESSIONS.`);
    }

    const validatedUrl = await assertPublicHttpUrl(input.url);
    const intervalSec = this.clampInterval(input.reloadIntervalSec);
    const viewport: ViewportPreset = input.viewport === 'mobile' ? 'mobile' : 'desktop';
    const mode: SessionMode = input.mode === 'soft_keepalive' ? 'soft_keepalive' : 'full_reload';
    const cleanLabel = (input.label || '').trim().slice(0, 80) || validatedUrl.hostname;
    const customUa = (input.userAgent || '').trim().slice(0, 300);

    const record: SessionRecord = {
      id: crypto.randomUUID(),
      label: cleanLabel,
      url: validatedUrl.toString(),
      reloadIntervalSec: intervalSec,
      mode,
      viewport,
      userAgent: customUa || (viewport === 'mobile' ? DEFAULT_MOBILE_UA : DEFAULT_DESKTOP_UA),
      status: 'running',
      pageTitle: 'Connecting...',
      lastHttpStatus: null,
      lastError: null,
      reloadCount: 0,
      createdAt: new Date().toISOString(),
      lastReloadAt: null,
      nextReloadAt: null,
    };

    this.sessions.set(record.id, record);
    this.persist();
    this.emitUpdate('session:created', record);
    this.addLog(record.id, record.label, 'info', `Session created for ${record.url} (loop every ${intervalSec}s).`);

    await this.startSessionRuntime(record.id);
    return this.sessions.get(record.id)!;
  }

  public async updateSession(id: string, patch: UpdateSessionInput): Promise<SessionRecord> {
    const session = this.sessions.get(id);
    if (!session) {
      throw new Error('Session not found.');
    }

    if (typeof patch.label === 'string' && patch.label.trim()) {
      session.label = patch.label.trim().slice(0, 80);
    }
    if (typeof patch.reloadIntervalSec === 'number') {
      session.reloadIntervalSec = this.clampInterval(patch.reloadIntervalSec);
    }
    if (patch.mode === 'full_reload' || patch.mode === 'soft_keepalive') {
      session.mode = patch.mode;
    }
    if (patch.viewport === 'desktop' || patch.viewport === 'mobile') {
      session.viewport = patch.viewport;
      const runtime = this.runtimes.get(id);
      if (runtime) {
        const size = patch.viewport === 'mobile' ? { width: 390, height: 844 } : { width: 1280, height: 720 };
        await runtime.page.setViewportSize(size).catch(() => {});
      }
    }

    this.persist();
    if (session.status === 'running') {
      this.scheduleNextReload(id);
      this.configureKeepalivePing(id);
    }
    this.emitUpdate('session:updated', session);
    this.addLog(
      session.id,
      session.label,
      'info',
      `Updated config: reload every ${session.reloadIntervalSec}s, mode=${session.mode}.`
    );
    return session;
  }

  public async pauseSession(id: string): Promise<SessionRecord> {
    const session = this.sessions.get(id);
    if (!session) {
      throw new Error('Session not found.');
    }
    await this.stopSessionRuntime(id);
    session.status = 'paused';
    session.nextReloadAt = null;
    this.persist();
    this.emitUpdate('session:updated', session);
    this.addLog(session.id, session.label, 'info', 'Session paused (browser tab closed to free memory).');
    return session;
  }

  public async resumeSession(id: string): Promise<SessionRecord> {
    const session = this.sessions.get(id);
    if (!session) {
      throw new Error('Session not found.');
    }
    session.status = 'running';
    session.lastError = null;
    this.persist();
    this.emitUpdate('session:updated', session);
    this.addLog(session.id, session.label, 'info', 'Resuming 24/7 browser session...');
    await this.startSessionRuntime(id);
    return this.sessions.get(id)!;
  }

  public async triggerReloadNow(id: string): Promise<SessionRecord> {
    const session = this.sessions.get(id);
    if (!session) {
      throw new Error('Session not found.');
    }
    if (session.status !== 'running' || !this.runtimes.has(id)) {
      return this.resumeSession(id);
    }
    await this.performReload(id, 'manual');
    return this.sessions.get(id)!;
  }

  public async deleteSession(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) {
      throw new Error('Session not found.');
    }
    await this.stopSessionRuntime(id);
    this.sessions.delete(id);
    this.persist();
    this.emit('event', { type: 'session:deleted', id });
    this.addLog(id, session.label, 'info', 'Session stopped and removed.');
  }

  public async captureScreenshot(id: string): Promise<Buffer> {
    const runtime = this.runtimes.get(id);
    if (!runtime || runtime.page.isClosed()) {
      throw new Error('No live browser tab is currently running for this session.');
    }
    const buffer = await runtime.page.screenshot({
      type: 'jpeg',
      quality: 72,
      fullPage: false,
      timeout: 10000,
    });
    return buffer;
  }

  public async shutdown(): Promise<void> {
    this.shuttingDown = true;
    for (const id of Array.from(this.runtimes.keys())) {
      await this.stopSessionRuntime(id);
    }
    if (this.browser) {
      await this.browser.close().catch(() => {});
      this.browser = null;
    }
  }

  private clampInterval(seconds: number): number {
    if (!Number.isFinite(seconds)) return 60;
    return Math.max(5, Math.min(86400, Math.round(seconds)));
  }

  private async ensureBrowser(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) {
      return this.browser;
    }
    if (this.browserLaunchPromise) {
      return this.browserLaunchPromise;
    }

    this.browserLaunchPromise = (async () => {
      try {
        const browser = await chromium.launch({
          headless: true,
          args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu',
            '--no-zygote',
          ],
        });
        browser.on('disconnected', () => {
          if (!this.shuttingDown) {
            this.browser = null;
            this.addLog('system', 'System', 'warn', 'Headless Chromium disconnected; will relaunch on next cycle.');
          }
        });
        this.browser = browser;
        this.browserError = null;
        return browser;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.browserError = msg;
        throw err;
      } finally {
        this.browserLaunchPromise = null;
      }
    })();

    return this.browserLaunchPromise;
  }

  private async startSessionRuntime(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session || this.shuttingDown) return;

    await this.stopSessionRuntime(id);

    try {
      await assertPublicHttpUrl(session.url);
      const browser = await this.ensureBrowser();
      const viewportSize = session.viewport === 'mobile' ? { width: 390, height: 844 } : { width: 1280, height: 720 };

      const context = await browser.newContext({
        viewport: viewportSize,
        userAgent: session.userAgent,
        ignoreHTTPSErrors: false,
      });

      const page = await context.newPage();

      // Block subresources or redirects pointing to private/local/metadata networks
      await page.route('**/*', async (route) => {
        const reqUrl = route.request().url();
        if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:') || reqUrl.startsWith('about:')) {
          await route.continue();
          return;
        }
        if (!isUrlAllowedSync(reqUrl)) {
          await route.abort('blockedbyclient');
          return;
        }
        await route.continue();
      });

      const runtime: ActiveRuntime = {
        context,
        page,
        reloadTimer: null,
        keepaliveTimer: null,
        busy: true,
      };
      this.runtimes.set(id, runtime);

      try {
        const response = await page.goto(session.url, {
          waitUntil: 'domcontentloaded',
          timeout: 30000,
        });
        session.lastHttpStatus = response ? response.status() : null;
        session.pageTitle = (await page.title().catch(() => '')) || session.url;
        session.lastError = null;
        session.status = 'running';
        session.reloadCount += 1;
        session.lastReloadAt = new Date().toISOString();
        this.addLog(
          session.id,
          session.label,
          'info',
          `Loaded "${session.pageTitle}" (HTTP ${session.lastHttpStatus ?? 'OK'}).`
        );
      } finally {
        runtime.busy = false;
      }

      this.configureKeepalivePing(id);
      this.scheduleNextReload(id);
      this.persist();
      this.emitUpdate('session:updated', session);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      session.status = 'error';
      session.lastError = msg;
      session.nextReloadAt = null;
      await this.stopSessionRuntime(id);
      this.persist();
      this.emitUpdate('session:updated', session);
      this.addLog(session.id, session.label, 'error', `Failed to start browser session: ${msg}`);
    }
  }

  private configureKeepalivePing(id: string): void {
    const runtime = this.runtimes.get(id);
    const session = this.sessions.get(id);
    if (!runtime || !session) return;

    if (runtime.keepaliveTimer) {
      clearInterval(runtime.keepaliveTimer);
      runtime.keepaliveTimer = null;
    }

    if (session.mode === 'soft_keepalive') {
      runtime.keepaliveTimer = setInterval(() => {
        const current = this.runtimes.get(id);
        if (!current || current.busy || current.page.isClosed()) return;
        void current.page
          .evaluate(() => {
            window.dispatchEvent(new Event('mousemove'));
            window.scrollBy(0, 1);
            window.scrollBy(0, -1);
          })
          .catch(() => {});
      }, 25000);
    }
  }

  private scheduleNextReload(id: string): void {
    const runtime = this.runtimes.get(id);
    const session = this.sessions.get(id);
    if (!runtime || !session || session.status !== 'running' || this.shuttingDown) return;

    if (runtime.reloadTimer) {
      clearTimeout(runtime.reloadTimer);
      runtime.reloadTimer = null;
    }

    const delayMs = session.reloadIntervalSec * 1000;
    session.nextReloadAt = new Date(Date.now() + delayMs).toISOString();
    this.emitUpdate('session:updated', session);

    runtime.reloadTimer = setTimeout(() => {
      void this.performReload(id, 'scheduled');
    }, delayMs);
  }

  private async performReload(id: string, trigger: 'scheduled' | 'manual'): Promise<void> {
    const runtime = this.runtimes.get(id);
    const session = this.sessions.get(id);
    if (!runtime || !session || session.status !== 'running' || this.shuttingDown) return;

    if (runtime.busy) {
      this.scheduleNextReload(id);
      return;
    }

    runtime.busy = true;
    try {
      if (runtime.page.isClosed()) {
        await this.startSessionRuntime(id);
        return;
      }

      const response = await runtime.page.reload({
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });

      session.lastHttpStatus = response ? response.status() : null;
      session.pageTitle = (await runtime.page.title().catch(() => '')) || session.url;
      session.lastError = null;
      session.reloadCount += 1;
      session.lastReloadAt = new Date().toISOString();

      this.addLog(
        session.id,
        session.label,
        'info',
        `${trigger === 'manual' ? 'Manual' : 'Auto'} reload #${session.reloadCount} complete (HTTP ${session.lastHttpStatus ?? 'OK'}).`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      session.lastError = msg;
      this.addLog(session.id, session.label, 'warn', `Reload warning: ${msg}. Retrying next cycle.`);
    } finally {
      runtime.busy = false;
    }

    this.persist();
    this.scheduleNextReload(id);
  }

  private async stopSessionRuntime(id: string): Promise<void> {
    const runtime = this.runtimes.get(id);
    if (!runtime) return;
    this.runtimes.delete(id);

    if (runtime.reloadTimer) {
      clearTimeout(runtime.reloadTimer);
      runtime.reloadTimer = null;
    }
    if (runtime.keepaliveTimer) {
      clearInterval(runtime.keepaliveTimer);
      runtime.keepaliveTimer = null;
    }
    await runtime.page.close().catch(() => {});
    await runtime.context.close().catch(() => {});
  }

  private persist(): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const data = Array.from(this.sessions.values());
      fs.writeFileSync(this.storeFile, JSON.stringify(data, null, 2), 'utf8');
    } catch (err) {
      this.addLog('system', 'System', 'warn', `Failed to persist sessions: ${String(err)}`);
    }
  }

  private emitUpdate(type: string, session: SessionRecord): void {
    this.emit('event', { type, session });
  }

  private addLog(
    sessionId: string,
    sessionLabel: string,
    level: 'info' | 'warn' | 'error',
    message: string
  ): void {
    const entry: SessionLogEntry = {
      id: crypto.randomUUID(),
      sessionId,
      sessionLabel,
      level,
      message,
      timestamp: new Date().toISOString(),
    };
    this.logs.unshift(entry);
    if (this.logs.length > 200) {
      this.logs.length = 200;
    }
    this.emit('event', { type: 'log:added', log: entry });
  }
}
