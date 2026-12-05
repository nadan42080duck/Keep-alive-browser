import React, { useCallback, useEffect, useState } from 'react';
import { Camera, ExternalLink, Pause, Play, RefreshCw, Trash2 } from 'lucide-react';
import type { SessionMode, SessionRecord } from '../types';

interface SessionInspectorProps {
  session: SessionRecord | null;
  authToken: string | null;
  nowMs: number;
  onPause: (id: string) => Promise<void>;
  onResume: (id: string) => Promise<void>;
  onReloadNow: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onUpdateConfig: (id: string, patch: { reloadIntervalSec: number; mode: SessionMode }) => Promise<void>;
}

function formatCountdown(nextReloadAt: string | null, nowMs: number): string {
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
  onUpdateConfig,
}: SessionInspectorProps) {
  const [snapshotUrl, setSnapshotUrl] = useState<string | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [autoPreview, setAutoPreview] = useState(true);
  const [intervalDraft, setIntervalDraft] = useState(60);
  const [modeDraft, setModeDraft] = useState<SessionMode>('full_reload');
  const [saving, setSaving] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  useEffect(() => {
    if (session) {
      setIntervalDraft(session.reloadIntervalSec);
      setModeDraft(session.mode);
    }
  }, [session?.id, session?.reloadIntervalSec, session?.mode]);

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
    const timer = setInterval(() => {
      void fetchSnapshot();
    }, 6000);
    return () => clearInterval(timer);
  }, [fetchSnapshot, autoPreview, session?.id, session?.status]);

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
          Select an active browser session from the list to inspect its live server-side viewport and adjust its auto-reload timer.
        </p>
      </div>
    );
  }

  const handleAction = async (fn: () => Promise<void>) => {
    setActionBusy(true);
    try {
      await fn();
      await fetchSnapshot();
    } finally {
      setActionBusy(false);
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
      <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs text-slate-500">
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
            <span className="font-mono tabular-nums">
              Reloads: {session.reloadCount}
            </span>
          </div>
          <h3 className="mt-1 text-base font-semibold text-slate-900 truncate">{session.label}</h3>
          <a
            href={session.url}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-0.5 inline-flex items-center gap-1 text-xs font-mono text-slate-500 hover:text-blue-600 truncate max-w-full"
          >
            <span className="truncate">{session.url}</span>
            <ExternalLink className="w-3 h-3 shrink-0" />
          </a>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {session.status === 'running' ? (
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void handleAction(() => onPause(session.id))}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
            >
              <Pause className="w-3.5 h-3.5" />
              Pause
            </button>
          ) : (
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void handleAction(() => onResume(session.id))}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              Resume
            </button>
          )}
          <button
            type="button"
            disabled={actionBusy}
            onClick={() => void handleAction(() => onReloadNow(session.id))}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${actionBusy ? 'animate-spin' : ''}`} />
            Reload Now
          </button>
          <button
            type="button"
            disabled={actionBusy}
            onClick={() => void onDelete(session.id)}
            aria-label="Delete session"
            className="p-1.5 text-slate-500 hover:text-red-600 bg-white border border-slate-200 rounded-lg hover:border-red-200 transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Live Viewport Screenshot */}
      <div className="p-5 border-b border-slate-200 bg-slate-50/70">
        <div className="flex items-center justify-between mb-3">
          <div className="text-xs text-slate-600">
            <span className="font-medium text-slate-800">Server Browser Viewport</span>
            <span className="mx-1.5 text-slate-400">·</span>
            <span className="font-mono tabular-nums">
              Next reload: {session.status === 'running' ? formatCountdown(session.nextReloadAt, nowMs) : 'Paused'}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoPreview}
                onChange={(e) => setAutoPreview(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
              />
              Auto-refresh view
            </label>
            <button
              type="button"
              onClick={() => void fetchSnapshot()}
              disabled={snapshotLoading || session.status !== 'running'}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 disabled:opacity-40 whitespace-nowrap"
            >
              <Camera className="w-3.5 h-3.5" />
              {snapshotLoading ? 'Capturing...' : 'Capture'}
            </button>
          </div>
        </div>

        <div className="aspect-video w-full bg-slate-900 rounded-lg overflow-hidden border border-slate-200 flex items-center justify-center">
          {session.status !== 'running' ? (
            <div className="text-center px-6">
              <p className="text-sm font-medium text-slate-200">
                {session.status === 'paused' ? 'Session is paused' : 'Session encountered an error'}
              </p>
              <p className="mt-1 text-xs text-slate-400 max-w-sm">
                {session.lastError || 'Resume this session to reopen the server-side Chromium tab.'}
              </p>
            </div>
          ) : snapshotUrl ? (
            <img
              src={snapshotUrl}
              alt={`Live server browser view for ${session.label}`}
              className="w-full h-full object-contain bg-white"
            />
          ) : (
            <div className="text-center px-6">
              <p className="text-xs text-slate-300">
                {snapshotError ? snapshotError : 'Loading live screenshot from headless Chromium...'}
              </p>
            </div>
          )}
        </div>

        {session.lastError && session.status === 'running' && (
          <p className="mt-2 text-xs text-amber-700 font-medium">
            Last warning: {session.lastError}
          </p>
        )}
      </div>

      {/* Inline Auto-Reload Config */}
      <form onSubmit={handleSaveTimer} className="p-5 space-y-4">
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
              value={intervalDraft}
              onChange={(e) => setIntervalDraft(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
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
            <span className="text-slate-500 block">Created</span>
            <span className="mt-0.5 font-mono tabular-nums font-medium text-slate-900 block">
              {new Date(session.createdAt).toLocaleDateString()}
            </span>
          </div>
        </div>
      </form>
    </div>
  );
}
