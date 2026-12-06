import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  ChevronDown,
  ChevronUp,
  CornerDownLeft,
  Eraser,
  ExternalLink,
  KeyRound,
  MousePointerClick,
  Pause,
  Play,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { SessionMode, SessionRecord } from '../types';

export type InteractionRequest =
  | { type: 'click'; xRatio: number; yRatio: number }
  | { type: 'type'; text: string }
  | { type: 'key'; key: string }
  | { type: 'scroll'; deltaY: number }
  | { type: 'navigate'; url: string }
  | { type: 'back' }
  | { type: 'forward' };

interface SessionInspectorProps {
  session: SessionRecord | null;
  authToken: string | null;
  nowMs: number;
  onPause: (id: string) => Promise<void>;
  onResume: (id: string) => Promise<void>;
  onReloadNow: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onResetProfile: (id: string) => Promise<void>;
  onImportCookies: (id: string, cookies: unknown[]) => Promise<number>;
  onInteract: (id: string, action: InteractionRequest) => Promise<void>;
  onUpdateConfig: (id: string, patch: { reloadIntervalSec: number; mode: SessionMode }) => Promise<void>;
}

function formatCountdown(nextReloadAt: string | null, nowMs: number, mode: SessionMode): string {
  if (mode === 'keepalive_only') return 'No reload (Always-on)';
  if (!nextReloadAt) return '—';
  const diffSec = Math.max(0, Math.ceil((new Date(nextReloadAt).getTime() - nowMs) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const m = Math.floor(diffSec / 60);
  const s = diffSec % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

export function SessionInspector({
  session,
  authToken,
  nowMs,
  onPause,
  onResume,
  onReloadNow,
  onDelete,
  onResetProfile,
  onImportCookies,
  onInteract,
  onUpdateConfig,
}: SessionInspectorProps) {
  const [snapshotUrl, setSnapshotUrl] = useState<string | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [autoPreview, setAutoPreview] = useState(true);
  const [remoteControl, setRemoteControl] = useState(true);

  const [addressDraft, setAddressDraft] = useState('');
  const [typeDraft, setTypeDraft] = useState('');
  const [clickMarker, setClickMarker] = useState<{ xPct: number; yPct: number } | null>(null);
  const [interactBusy, setInteractBusy] = useState(false);
  const [interactError, setInteractError] = useState<string | null>(null);

  const [cookiePanelOpen, setCookiePanelOpen] = useState(false);
  const [cookieJsonDraft, setCookieJsonDraft] = useState('');
  const [cookieBusy, setCookieBusy] = useState(false);
  const [cookieFeedback, setCookieFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(
    null
  );

  const [intervalDraft, setIntervalDraft] = useState(60);
  const [modeDraft, setModeDraft] = useState<SessionMode>('full_reload');
  const [saving, setSaving] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    if (session) {
      setIntervalDraft(session.reloadIntervalSec);
      setModeDraft(session.mode);
      setAddressDraft(session.currentUrl || session.url);
      setInteractError(null);
      setCookieFeedback(null);
    }
  }, [session?.id, session?.reloadIntervalSec, session?.mode, session?.currentUrl, session?.url]);

  const fetchSnapshot = useCallback(async () => {
    if (!session || session.status !== 'running') {
      setSnapshotUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      return;
    }

    setSnapshotLoading(true);
    setSnapshotError(null);
    try {
      const headers: Record<string, string> = {};
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
      }
      const res = await fetch(`/api/sessions/${session.id}/screenshot?t=${Date.now()}`, { headers });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(text || 'Snapshot unavailable');
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      setSnapshotUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return objectUrl;
      });
    } catch (err) {
      setSnapshotError(err instanceof Error ? err.message : 'Unable to capture live browser view.');
    } finally {
      setSnapshotLoading(false);
    }
  }, [session?.id, session?.status, authToken]);

  useEffect(() => {
    void fetchSnapshot();
    if (!autoPreview || !session || session.status !== 'running') {
      return;
    }
    const intervalMs = remoteControl ? 2000 : 6000;
    const timer = setInterval(() => {
      void fetchSnapshot();
    }, intervalMs);
    return () => clearInterval(timer);
  }, [fetchSnapshot, autoPreview, remoteControl, session?.id, session?.status]);

  useEffect(() => {
    return () => {
      if (snapshotUrl) URL.revokeObjectURL(snapshotUrl);
    };
  }, [snapshotUrl]);

  if (!session) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 flex flex-col items-center justify-center text-center min-h-[420px]">
        <p className="text-sm font-medium text-slate-900">No session selected</p>
        <p className="mt-1 text-xs text-slate-500 max-w-xs">
          Select an active browser session from the list to control it remotely, import cookies, or adjust its reload timer.
        </p>
      </div>
    );
  }

  const runAction = async (fn: () => Promise<void>) => {
    setActionBusy(true);
    try {
      await fn();
      await fetchSnapshot();
    } finally {
      setActionBusy(false);
    }
  };

  const sendInteraction = async (action: InteractionRequest) => {
    if (session.status !== 'running') return;
    setInteractBusy(true);
    setInteractError(null);
    try {
      await onInteract(session.id, action);
      await fetchSnapshot();
    } catch (err) {
      setInteractError(err instanceof Error ? err.message : 'Remote interaction failed.');
    } finally {
      setInteractBusy(false);
    }
  };

  const handleImageClick = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!remoteControl || session.status !== 'running' || !imgRef.current) return;
    const rect = imgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const xRatio = (e.clientX - rect.left) / rect.width;
    const yRatio = (e.clientY - rect.top) / rect.height;

    setClickMarker({ xPct: xRatio * 100, yPct: yRatio * 100 });
    setTimeout(() => setClickMarker(null), 500);

    void sendInteraction({ type: 'click', xRatio, yRatio });
  };

  const handleViewportKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!remoteControl || session.status !== 'running') return;
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    const mappedKeys = new Set([
      'Enter',
      'Backspace',
      'Tab',
      'Escape',
      'Delete',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
    ]);

    if (mappedKeys.has(e.key)) {
      e.preventDefault();
      void sendInteraction({ type: 'key', key: e.key });
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      void sendInteraction({ type: 'type', text: e.key });
    }
  };

  const handleNavigateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = addressDraft.trim();
    if (!trimmed) return;
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    void sendInteraction({ type: 'navigate', url: withScheme });
  };

  const handleSendText = (e: React.FormEvent) => {
    e.preventDefault();
    if (!typeDraft) return;
    const text = typeDraft;
    setTypeDraft('');
    void sendInteraction({ type: 'type', text });
  };

  const handleImportCookiesSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCookieBusy(true);
    setCookieFeedback(null);
    try {
      const parsed = JSON.parse(cookieJsonDraft) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { cookies?: unknown[] }).cookies)
        ? (parsed as { cookies: unknown[] }).cookies
        : null;

      if (!list) {
        throw new Error('Paste a valid JSON array of cookies (e.g. exported from Cookie-Editor).');
      }
      const count = await onImportCookies(session.id, list);
      setCookieFeedback({
        kind: 'ok',
        text: `Imported ${count} cookie(s) and reloaded session.`,
      });
      setCookieJsonDraft('');
      await fetchSnapshot();
    } catch (err) {
      setCookieFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Invalid JSON cookie format.',
      });
    } finally {
      setCookieBusy(false);
    }
  };

  const handleSaveTimer = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onUpdateConfig(session.id, {
        reloadIntervalSec: intervalDraft,
        mode: modeDraft,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
      {/* Header */}
      <div className="px-4 sm:px-5 py-4 border-b border-slate-200 flex flex-col gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span
              className={
                session.status === 'running'
                  ? 'font-medium text-emerald-700'
                  : session.status === 'paused'
                  ? 'font-medium text-amber-700'
                  : 'font-medium text-red-700'
              }
            >
              {session.status === 'running' ? 'Active' : session.status === 'paused' ? 'Paused' : 'Error'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {session.viewport === 'mobile' ? '390×844' : '1280×720'}
            </span>
            <span aria-hidden="true">·</span>
            <span>Persistent Profile</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">Reloads: {session.reloadCount}</span>
          </div>
          <h3 className="mt-1 text-base font-semibold text-slate-900 truncate">{session.label}</h3>
          <a
            href={session.currentUrl || session.url}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-0.5 inline-flex items-center gap-1 text-xs font-mono text-slate-500 hover:text-blue-600 truncate max-w-full"
          >
            <span className="truncate">{session.currentUrl || session.url}</span>
            <ExternalLink className="w-3 h-3 shrink-0" />
          </a>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {session.status === 'running' ? (
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void runAction(() => onPause(session.id))}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
            >
              <Pause className="w-3.5 h-3.5" />
              Pause
            </button>
          ) : (
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void runAction(() => onResume(session.id))}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              Resume
            </button>
          )}
          <button
            type="button"
            disabled={session.status !== 'running'}
            onClick={() => setCookiePanelOpen((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap disabled:opacity-50 ${
              cookiePanelOpen
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            Import Cookies
          </button>
          <button
            type="button"
            disabled={actionBusy}
            onClick={() => void runAction(() => onResetProfile(session.id))}
            title="Clear saved cookies and log out"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <Eraser className="w-3.5 h-3.5" />
            Clear Cookies
          </button>
          <button
            type="button"
            disabled={actionBusy}
            onClick={() => void onDelete(session.id)}
            aria-label="Delete session"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:text-red-600 bg-white border border-slate-200 rounded-lg hover:border-red-200 transition-colors ml-auto"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Collapsible Import Cookies Drawer */}
      {cookiePanelOpen && (
        <form
          onSubmit={handleImportCookiesSubmit}
          className="p-4 sm:p-5 border-b border-slate-200 bg-slate-50 space-y-3"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-slate-900">
                Import Logged-In Browser Cookies (JSON)
              </p>
              <p className="mt-0.5 text-xs text-slate-600 leading-relaxed">
                If Google blocks direct password login on a cloud server IP, sign in on your own browser, export cookies as JSON (for example with the Cookie-Editor extension), and paste them below.
              </p>
            </div>
          </div>
          <textarea
            rows={4}
            required
            value={cookieJsonDraft}
            onChange={(e) => setCookieJsonDraft(e.target.value)}
            placeholder='[{"name":"SID","value":"...","domain":".google.com","path":"/","secure":true,"httpOnly":true}]'
            className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
          />
          {cookieFeedback && (
            <p
              className={`text-xs font-medium ${
                cookieFeedback.kind === 'ok' ? 'text-emerald-700' : 'text-red-700'
              }`}
            >
              {cookieFeedback.text}
            </p>
          )}
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setCookiePanelOpen(false)}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={cookieBusy || !cookieJsonDraft.trim()}
              className="px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50"
            >
              {cookieBusy ? 'Applying...' : 'Apply Cookies & Reload'}
            </button>
          </div>
        </form>
      )}

      {/* Interactive Browser Bar & Viewport */}
      <div className="p-4 sm:p-5 border-b border-slate-200 bg-slate-50/70 space-y-3">
        {/* Browser Navigation Bar */}
        <form onSubmit={handleNavigateSubmit} className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            disabled={interactBusy || session.status !== 'running'}
            onClick={() => void sendInteraction({ type: 'back' })}
            aria-label="Back"
            className="p-1.5 text-slate-600 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 disabled:opacity-40 shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={interactBusy || session.status !== 'running'}
            onClick={() => void sendInteraction({ type: 'forward' })}
            aria-label="Forward"
            className="p-1.5 text-slate-600 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 disabled:opacity-40 shrink-0"
          >
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={actionBusy}
            onClick={() => void runAction(() => onReloadNow(session.id))}
            aria-label="Reload page"
            className="p-1.5 text-slate-600 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 disabled:opacity-40 shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${actionBusy ? 'animate-spin' : ''}`} />
          </button>
          <input
            type="text"
            value={addressDraft}
            onChange={(e) => setAddressDraft(e.target.value)}
            placeholder="https://accounts.google.com"
            disabled={session.status !== 'running'}
            className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 disabled:bg-slate-100"
          />
          <button
            type="submit"
            disabled={interactBusy || session.status !== 'running'}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 disabled:opacity-40 whitespace-nowrap shrink-0"
          >
            Go
          </button>
        </form>

        {/* Control Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-slate-600">
            <span className="font-mono tabular-nums">
              Next reload: {session.status === 'running' ? formatCountdown(session.nextReloadAt, nowMs, session.mode) : 'Paused'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setRemoteControl((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                remoteControl
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <MousePointerClick className="w-3.5 h-3.5" />
              {remoteControl ? 'Remote Control: On' : 'Remote Control: Off'}
            </button>

            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoPreview}
                onChange={(e) => setAutoPreview(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
              />
              Live feed
            </label>

            <button
              type="button"
              onClick={() => void fetchSnapshot()}
              disabled={snapshotLoading || session.status !== 'running'}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 disabled:opacity-40 whitespace-nowrap"
            >
              <Camera className="w-3.5 h-3.5" />
              {snapshotLoading ? 'Syncing...' : 'Refresh'}
            </button>
          </div>
        </div>

        {/* Clickable & Focusable Browser Viewport */}
        <div
          tabIndex={0}
          onKeyDown={handleViewportKeyDown}
          className={`relative aspect-video w-full bg-slate-900 rounded-lg overflow-hidden border flex items-center justify-center focus:outline-none ${
            remoteControl && session.status === 'running'
              ? 'border-blue-500 ring-2 ring-blue-500/15'
              : 'border-slate-200'
          }`}
        >
          {session.status !== 'running' ? (
            <div className="text-center px-6">
              <p className="text-sm font-medium text-slate-200">
                {session.status === 'paused' ? 'Session is paused' : 'Session encountered an error'}
              </p>
              <p className="mt-1 text-xs text-slate-400 max-w-sm">
                {session.lastError || 'Resume this session to reopen your persistent Chromium profile.'}
              </p>
            </div>
          ) : snapshotUrl ? (
            <div className="relative w-full h-full flex items-center justify-center">
              <img
                ref={imgRef}
                src={snapshotUrl}
                onClick={handleImageClick}
                alt={`Interactive server browser view for ${session.label}`}
                className={`max-w-full max-h-full object-contain bg-white select-none ${
                  remoteControl ? 'cursor-crosshair' : ''
                }`}
                draggable={false}
              />
              {clickMarker && (
                <span
                  style={{ left: `${clickMarker.xPct}%`, top: `${clickMarker.yPct}%` }}
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-5 h-5 rounded-full border-2 border-blue-600 bg-blue-500/20"
                />
              )}
            </div>
          ) : (
            <div className="text-center px-6">
              <p className="text-xs text-slate-300">
                {snapshotError ? snapshotError : 'Loading live screenshot from headless Chromium...'}
              </p>
            </div>
          )}
        </div>

        {/* Remote Keyboard & Scroll Controls */}
        {remoteControl && session.status === 'running' && (
          <div className="space-y-2">
            <form onSubmit={handleSendText} className="flex items-center gap-2 min-w-0">
              <input
                type="text"
                value={typeDraft}
                onChange={(e) => setTypeDraft(e.target.value)}
                placeholder="Type text to send..."
                className="flex-1 min-w-0 px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
              <button
                type="submit"
                disabled={interactBusy || !typeDraft}
                className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                Send Text
              </button>
            </form>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={interactBusy}
                onClick={() => void sendInteraction({ type: 'key', key: 'Enter' })}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-mono text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100"
              >
                <CornerDownLeft className="w-3 h-3" />
                Enter
              </button>
              <button
                type="button"
                disabled={interactBusy}
                onClick={() => void sendInteraction({ type: 'key', key: 'Backspace' })}
                className="px-2.5 py-1 text-xs font-mono text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100"
              >
                Backspace
              </button>
              <button
                type="button"
                disabled={interactBusy}
                onClick={() => void sendInteraction({ type: 'key', key: 'Tab' })}
                className="px-2.5 py-1 text-xs font-mono text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100"
              >
                Tab
              </button>
              <button
                type="button"
                disabled={interactBusy}
                onClick={() => void sendInteraction({ type: 'key', key: 'Escape' })}
                className="px-2.5 py-1 text-xs font-mono text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100"
              >
                Esc
              </button>
              <button
                type="button"
                disabled={interactBusy}
                onClick={() => void sendInteraction({ type: 'scroll', deltaY: -450 })}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100"
              >
                <ChevronUp className="w-3 h-3" />
                Scroll Up
              </button>
              <button
                type="button"
                disabled={interactBusy}
                onClick={() => void sendInteraction({ type: 'scroll', deltaY: 450 })}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100"
              >
                <ChevronDown className="w-3 h-3" />
                Scroll Down
              </button>
            </div>
          </div>
        )}

        {(interactError || (session.lastError && session.status === 'running')) && (
          <p className="text-xs text-amber-700 font-medium">
            {interactError || `Last warning: ${session.lastError}`}
          </p>
        )}
      </div>

      {/* Inline Auto-Reload Config */}
      <form onSubmit={handleSaveTimer} className="p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex-1 min-w-[160px]">
            <label htmlFor="edit-interval" className="block text-xs font-medium text-slate-700 mb-1">
              Auto-Reload Interval (seconds)
            </label>
            <input
              id="edit-interval"
              type="number"
              min={5}
              max={86400}
              disabled={modeDraft === 'keepalive_only'}
              value={intervalDraft}
              onChange={(e) => setIntervalDraft(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 disabled:bg-slate-100"
            />
          </div>

          <div className="flex-1 min-w-[180px]">
            <label htmlFor="edit-mode" className="block text-xs font-medium text-slate-700 mb-1">
              Loop Mode
            </label>
            <select
              id="edit-mode"
              value={modeDraft}
              onChange={(e) => setModeDraft(e.target.value as SessionMode)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            >
              <option value="full_reload">Full Page Reload</option>
              <option value="soft_keepalive">Active Presence + Reload</option>
              <option value="keepalive_only">Always-On (No Auto-Reload)</option>
            </select>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            {saving ? 'Saving...' : 'Update Loop'}
          </button>
        </div>

        <div className="pt-3 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
          <div>
            <span className="text-slate-500 block">Page Title</span>
            <span className="mt-0.5 font-medium text-slate-900 block truncate" title={session.pageTitle}>
              {session.pageTitle || '—'}
            </span>
          </div>
          <div>
            <span className="text-slate-500 block">HTTP Status</span>
            <span className="mt-0.5 font-mono tabular-nums font-medium text-slate-900 block">
              {session.lastHttpStatus ?? '—'}
            </span>
          </div>
          <div>
            <span className="text-slate-500 block">Last Reload</span>
            <span className="mt-0.5 font-mono tabular-nums font-medium text-slate-900 block">
              {session.lastReloadAt ? new Date(session.lastReloadAt).toLocaleTimeString() : '—'}
            </span>
          </div>
          <div>
            <span className="text-slate-500 block">Profile Storage</span>
            <span className="mt-0.5 font-medium text-emerald-700 block">
              Saved on disk
            </span>
          </div>
        </div>
      </form>
    </div>
  );
}
