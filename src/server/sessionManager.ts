import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import type { BrowserContext, Cookie, Page } from 'playwright';
import { assertPublicHttpUrl, isUrlAllowedSync } from './urlGuard.ts';

export type SessionMode = 'full_reload' | 'soft_keepalive' | 'keepalive_only';
export type ViewportPreset = 'desktop' | 'mobile';
export type SessionStatus = 'running' | 'paused' | 'error';

export type InteractionPayload =
  | { type: 'click'; xRatio: number; yRatio: number }
  | { type: 'type'; text: string }
  | { type: 'key'; key: string }
  | { type: 'scroll'; deltaY: number }
  | { type: 'navigate'; url: string }
  | { type: 'back' }
  | { type: 'forward' };

export interface RawImportedCookie {
  name?: unknown;
  value?: unknown;
  domain?: unknown;
  path?: unknown;
  secure?: unknown;
  httpOnly?: unknown;
  sameSite?: unknown;
  expires?: unknown;
  expirationDate?: unknown;
  session?: unknown;
}

export interface SessionRecord {
  id: string;
  label: string;
  url: string;
  currentUrl: string;
  reloadIntervalSec: number;
  mode: SessionMode;
  viewport: ViewportPreset;
  userAgent: string;
  status: SessionStatus;
  pageTitle: string;
  lastHttpStatus: number | null;
  lastError: string | null;
  reloadCount: number;
  profilePersistent: boolean;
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

const ALLOWED_KEYS = new Set([
  'Enter',
  'Backspace',
  'Tab',
  'Escape',
  'Space',
  'Delete',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);

function normalizeSameSite(raw: unknown): 'Strict' | 'Lax' | 'None' {
  if (typeof raw !== 'string') return 'Lax';
  const val = raw.trim().toLowerCase();
  if (val === 'strict') return 'Strict';
  if (val === 'none' || val === 'no_restriction') return 'None';
  return 'Lax';
}

export class BrowserSessionManager extends EventEmitter {
  private readonly dataDir: string;
  private readonly profilesDir: string;
  private readonly storeFile: string;
  private readonly maxSessions: number;
  private browserError: string | null = null;
  private sessions = new Map<string, SessionRecord>();
  private runtimes = new Map<string, ActiveRuntime>();
  private logs: SessionLogEntry[] = [];
  private shuttingDown = false;

  constructor(options?: { dataDir?: string; maxSessions?: number }) {
    super();
    const baseDataDir = path.resolve(options?.dataDir || process.env.DATA_DIR || './data');
    this.dataDir = baseDataDir;

    const candidateProfiles = path.resolve(baseDataDir, 'profiles');
    const candidateFile = path.resolve(baseDataDir, 'sessions.json');
    if (
      !candidateProfiles.startsWith(baseDataDir + path.sep) ||
      !candidateFile.startsWith(baseDataDir + path.sep)
    ) {
      throw new Error('Invalid DATA_DIR path.');
    }

    this.profilesDir = candidateProfiles;
    this.storeFile = candidateFile;
    this.maxSessions = Math.max(
      1,
      Math.min(25, options?.maxSessions ?? Number(process.env.MAX_SESSIONS || 10))
    );
  }

  public getMaxSessions(): number {
    return this.maxSessions;
  }

  public getBrowserState(): { ready: boolean; connected: boolean; error: string | null } {
    return {
      ready: this.runtimes.size > 0 || this.browserError === null,
      connected: this.runtimes.size > 0,
      error: this.browserError,
    };
  }

  public async init(): Promise<void> {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.profilesDir, { recursive: true });

    if (fs.existsSync(this.storeFile)) {
      try {
        const raw = fs.readFileSync(this.storeFile, 'utf8');
        const parsed = JSON.parse(raw) as SessionRecord[];
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item && typeof item.id === 'string' && typeof item.url === 'string') {
              this.sessions.set(item.id, {
                ...item,
                currentUrl: item.currentUrl || item.url,
                profilePersistent: true,
                nextReloadAt: null,
              });
            }
          }
        }
      } catch (err) {
        this.addLog('system', 'System', 'warn', `Could not read saved sessions: ${String(err)}`);
      }
    }

    const toResume = Array.from(this.sessions.values()).filter((s) => s.status === 'running');
    if (toResume.length > 0) {
      this.addLog(
        'system',
        'System',
        'info',
        `Auto-resuming ${toResume.length} persistent 24/7 browser profile(s).`
      );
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
      throw new Error(
        `Session limit reached (${this.maxSessions} max). Delete an idle session or raise MAX_SESSIONS.`
      );
    }

    const validatedUrl = await assertPublicHttpUrl(input.url);
    const intervalSec = this.clampInterval(input.reloadIntervalSec);
    const viewport: ViewportPreset = input.viewport === 'mobile' ? 'mobile' : 'desktop';
    const mode: SessionMode =
      input.mode === 'soft_keepalive' || input.mode === 'keepalive_only'
        ? input.mode
        : 'full_reload';
    const cleanLabel = (input.label || '').trim().slice(0, 80) || validatedUrl.hostname;
    const customUa = (input.userAgent || '').trim().slice(0, 300);

    const record: SessionRecord = {
      id: crypto.randomUUID(),
      label: cleanLabel,
      url: validatedUrl.toString(),
      currentUrl: validatedUrl.toString(),
      reloadIntervalSec: intervalSec,
      mode,
      viewport,
      userAgent: customUa,
      status: 'running',
      pageTitle: 'Connecting...',
      lastHttpStatus: null,
      lastError: null,
      reloadCount: 0,
      profilePersistent: true,
      createdAt: new Date().toISOString(),
      lastReloadAt: null,
      nextReloadAt: null,
    };

    this.sessions.set(record.id, record);
    this.persist();
    this.emitUpdate('session:created', record);
    this.addLog(
      record.id,
      record.label,
      'info',
      `Persistent session created for ${record.url} (${mode === 'keepalive_only' ? 'always-on without reload' : `loop every ${intervalSec}s`}).`
    );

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
    if (
      patch.mode === 'full_reload' ||
      patch.mode === 'soft_keepalive' ||
      patch.mode === 'keepalive_only'
    ) {
      session.mode = patch.mode;
    }
    if (patch.viewport === 'desktop' || patch.viewport === 'mobile') {
      session.viewport = patch.viewport;
      const runtime = this.runtimes.get(id);
      if (runtime) {
        const size =
          patch.viewport === 'mobile' ? { width: 390, height: 844 } : { width: 1280, height: 720 };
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
      `Updated config: interval=${session.reloadIntervalSec}s, mode=${session.mode}.`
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
    this.addLog(
      session.id,
      session.label,
      'info',
      'Session paused (login cookies & profile saved on disk).'
    );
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
    this.addLog(session.id, session.label, 'info', 'Resuming persistent 24/7 browser profile...');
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

  public async interact(id: string, action: InteractionPayload): Promise<SessionRecord> {
    const session = this.sessions.get(id);
    const runtime = this.runtimes.get(id);
    if (!session || !runtime || runtime.page.isClosed()) {
      throw new Error('Session is not currently running.');
    }

    const page = runtime.page;
    const viewport =
      page.viewportSize() ??
      (session.viewport === 'mobile' ? { width: 390, height: 844 } : { width: 1280, height: 720 });

    if (action.type === 'click') {
      const rx = Math.max(0, Math.min(1, Number(action.xRatio)));
      const ry = Math.max(0, Math.min(1, Number(action.yRatio)));
      const x = Math.round(rx * viewport.width);
      const y = Math.round(ry * viewport.height);
      await page.mouse.click(x, y);
    } else if (action.type === 'type') {
      const text = typeof action.text === 'string' ? action.text.slice(0, 1000) : '';
      if (text) {
        await page.keyboard.type(text, { delay: 18 });
      }
    } else if (action.type === 'key') {
      if (!ALLOWED_KEYS.has(action.key)) {
        throw new Error(`Unsupported key: ${action.key}`);
      }
      await page.keyboard.press(action.key === 'Space' ? ' ' : action.key);
    } else if (action.type === 'scroll') {
      const dy = Math.max(-2000, Math.min(2000, Number(action.deltaY) || 0));
      await page.mouse.wheel(0, dy);
    } else if (action.type === 'navigate') {
      const parsed = await assertPublicHttpUrl(action.url);
      const response = await page.goto(parsed.toString(), {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });
      session.lastHttpStatus = response ? response.status() : session.lastHttpStatus;
      session.url = parsed.toString();
    } else if (action.type === 'back') {
      await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    } else if (action.type === 'forward') {
      await page.goForward({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    }

    await page.waitForTimeout(250);
    session.currentUrl = page.url() || session.currentUrl;
    session.pageTitle = (await page.title().catch(() => '')) || session.pageTitle;

    if (session.status === 'running' && session.mode !== 'keepalive_only') {
      const minPauseMs = Math.max(session.reloadIntervalSec * 1000, 60000);
      this.scheduleNextReload(id, minPauseMs);
    }

    this.persist();
    this.emitUpdate('session:updated', session);
    return session;
  }

  public async importCookies(
    id: string,
    rawList: RawImportedCookie[]
  ): Promise<{ session: SessionRecord; importedCount: number }> {
    const session = this.sessions.get(id);
    const runtime = this.runtimes.get(id);
    if (!session || !runtime || runtime.page.isClosed()) {
      throw new Error('Start or resume this session before importing cookies.');
    }

    if (!Array.isArray(rawList) || rawList.length === 0) {
      throw new Error('Provide a non-empty JSON array of cookies.');
    }

    if (rawList.length > 300) {
      throw new Error('Too many cookies in one import (max 300).');
    }

    const sanitized: Cookie[] = [];
    for (const item of rawList) {
      if (!item || typeof item.name !== 'string' || typeof item.value !== 'string') {
        continue;
      }
      const name = item.name.trim();
      const domain = typeof item.domain === 'string' ? item.domain.trim() : '';
      if (!name || !domain) {
        continue;
      }
      const pathVal = typeof item.path === 'string' && item.path.startsWith('/') ? item.path : '/';
      const sameSite = normalizeSameSite(item.sameSite);
      const secure = sameSite === 'None' ? true : Boolean(item.secure);
      const httpOnly = Boolean(item.httpOnly);

      let expires = -1;
      if (!item.session) {
        const rawExp =
          typeof item.expirationDate === 'number'
            ? item.expirationDate
            : typeof item.expires === 'number'
            ? item.expires
            : null;
        if (rawExp !== null && Number.isFinite(rawExp) && rawExp > 0) {
          expires = Math.round(rawExp);
        }
      }

      sanitized.push({
        name,
        value: item.value,
        domain,
        path: pathVal,
        expires,
        httpOnly,
        secure,
        sameSite,
      });
    }

    if (sanitized.length === 0) {
      throw new Error('No valid cookies with name, value, and domain were found.');
    }

    await runtime.context.addCookies(sanitized);
    await runtime.page
      .reload({ waitUntil: 'domcontentloaded', timeout: 30000 })
      .catch(() => {});

    session.currentUrl = runtime.page.url() || session.currentUrl;
    session.pageTitle = (await runtime.page.title().catch(() => '')) || session.pageTitle;
    session.lastError = null;
    this.persist();
    this.emitUpdate('session:updated', session);
    this.addLog(
      session.id,
      session.label,
      'info',
      `Imported ${sanitized.length} cookie(s) into persistent browser profile and reloaded.`
    );

    return { session, importedCount: sanitized.length };
  }

  public async clearProfileData(id: string): Promise<SessionRecord> {
    const session = this.sessions.get(id);
    if (!session) {
      throw new Error('Session not found.');
    }
    const wasRunning = session.status === 'running';
    await this.stopSessionRuntime(id);

    const profileDir = this.resolveProfileDir(id);
    fs.rmSync(profileDir, { recursive: true, force: true });

    session.reloadCount = 0;
    session.currentUrl = session.url;
    this.addLog(session.id, session.label, 'info', 'Cleared saved browser cookies and profile data.');

    if (wasRunning) {
      await this.startSessionRuntime(id);
    } else {
      this.persist();
      this.emitUpdate('session:updated', session);
    }
    return this.sessions.get(id)!;
  }

  public async deleteSession(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) {
      throw new Error('Session not found.');
    }
    await this.stopSessionRuntime(id);
    this.sessions.delete(id);

    const profileDir = this.resolveProfileDir(id);
    fs.rmSync(profileDir, { recursive: true, force: true });

    this.persist();
    this.emit('event', { type: 'session:deleted', id });
    this.addLog(id, session.label, 'info', 'Session and profile data removed.');
  }

  public async captureScreenshot(id: string): Promise<Buffer> {
    const runtime = this.runtimes.get(id);
    if (!runtime || runtime.page.isClosed()) {
      throw new Error('No live browser tab is currently running for this session.');
    }
    return runtime.page.screenshot({
      type: 'jpeg',
      quality: 75,
      fullPage: false,
      timeout: 10000,
    });
  }

  public async shutdown(): Promise<void> {
    this.shuttingDown = true;
    for (const id of Array.from(this.runtimes.keys())) {
      await this.stopSessionRuntime(id);
    }
  }

  private resolveProfileDir(id: string): string {
    const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeId) {
      throw new Error('Invalid session identifier.');
    }
    const candidate = path.resolve(this.profilesDir, safeId);
    if (!candidate.startsWith(this.profilesDir + path.sep)) {
      throw new Error('Invalid profile path.');
    }
    return candidate;
  }

  private clampInterval(seconds: number): number {
    if (!Number.isFinite(seconds)) return 60;
    return Math.max(5, Math.min(86400, Math.round(seconds)));
  }

  private async launchBrowserContext(
    profileDir: string,
    session: SessionRecord
  ): Promise<BrowserContext> {
    const viewportSize =
      session.viewport === 'mobile' ? { width: 390, height: 844 } : { width: 1280, height: 720 };
    const hasDisplay = Boolean(process.env.DISPLAY);
    const launchArgs = [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-blink-features=AutomationControlled',
      '--window-size=1280,720',
    ];

    const baseOptions = {
      viewport: viewportSize,
      locale: 'en-US',
      timezoneId: 'UTC',
      ignoreHTTPSErrors: false,
      ignoreDefaultArgs: ['--enable-automation'],
      args: launchArgs,
      ...(session.userAgent ? { userAgent: session.userAgent } : {}),
    };

    // 1. Prefer full Chromium binary (headed inside Xvfb on Railway, or --headless=new)
    try {
      return await chromium.launchPersistentContext(profileDir, {
        ...baseOptions,
        channel: 'chromium',
        headless: !hasDisplay,
      });
    } catch {
      // 2. Fallback to default Playwright headless binary if full chromium channel isn't installed
      return await chromium.launchPersistentContext(profileDir, {
        ...baseOptions,
        headless: true,
      });
    }
  }

  private async startSessionRuntime(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session || this.shuttingDown) return;

    await this.stopSessionRuntime(id);

    try {
      const targetUrl = session.currentUrl || session.url;
      await assertPublicHttpUrl(targetUrl);

      const profileDir = this.resolveProfileDir(id);
      fs.mkdirSync(profileDir, { recursive: true });

      const context = await this.launchBrowserContext(profileDir, session);
      this.browserError = null;

      await context.addInitScript(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
        Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
        if (!(window as unknown as Record<string, unknown>).chrome) {
          (window as unknown as Record<string, unknown>).chrome = { runtime: {} };
        }
      });

      const existingPages = context.pages();
      const page = existingPages[0] || (await context.newPage());

      context.on('page', (newPage) => {
        const currentRuntime = this.runtimes.get(id);
        if (currentRuntime) {
          currentRuntime.page = newPage;
          void newPage
            .waitForLoadState('domcontentloaded')
            .then(async () => {
              session.currentUrl = newPage.url() || session.currentUrl;
              session.pageTitle = (await newPage.title().catch(() => '')) || session.pageTitle;
              this.emitUpdate('session:updated', session);
            })
            .catch(() => {});
        }
      });

      await context.route('**/*', async (route) => {
        const reqUrl = route.request().url();
        if (
          reqUrl.startsWith('data:') ||
          reqUrl.startsWith('blob:') ||
          reqUrl.startsWith('about:') ||
          reqUrl.startsWith('chrome-error:')
        ) {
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

      context.on('close', () => {
        if (!this.shuttingDown && this.runtimes.get(id) === runtime) {
          this.runtimes.delete(id);
        }
      });

      try {
        const response = await page.goto(targetUrl, {
          waitUntil: 'domcontentloaded',
          timeout: 30000,
        });
        session.lastHttpStatus = response ? response.status() : null;
        session.currentUrl = page.url() || targetUrl;
        session.pageTitle = (await page.title().catch(() => '')) || session.currentUrl;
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
      this.browserError = msg;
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

    if (session.mode === 'soft_keepalive' || session.mode === 'keepalive_only') {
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

  private scheduleNextReload(id: string, overrideDelayMs?: number): void {
    const runtime = this.runtimes.get(id);
    const session = this.sessions.get(id);
    if (!runtime || !session || session.status !== 'running' || this.shuttingDown) return;

    if (runtime.reloadTimer) {
      clearTimeout(runtime.reloadTimer);
      runtime.reloadTimer = null;
    }

    if (session.mode === 'keepalive_only') {
      session.nextReloadAt = null;
      this.emitUpdate('session:updated', session);
      return;
    }

    const delayMs = overrideDelayMs ?? session.reloadIntervalSec * 1000;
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
      session.currentUrl = runtime.page.url() || session.currentUrl;
      session.pageTitle = (await runtime.page.title().catch(() => '')) || session.currentUrl;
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
      this.addLog(
        session.id,
        session.label,
        'warn',
        `Reload warning: ${msg}. Retrying next cycle.`
      );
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
