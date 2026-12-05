import React, { useState } from 'react';
import { X } from 'lucide-react';
import type { SessionMode, ViewportPreset } from '../types';

interface NewSessionModalProps {
  open: boolean;
  submitting: boolean;
  error: string | null;
  onClose: () => void;
  onCreate: (payload: {
    label: string;
    url: string;
    reloadIntervalSec: number;
    mode: SessionMode;
    viewport: ViewportPreset;
  }) => Promise<void>;
}

const INTERVAL_PRESETS = [
  { label: '15s', value: 15 },
  { label: '30s', value: 30 },
  { label: '1m', value: 60 },
  { label: '5m', value: 300 },
  { label: '15m', value: 900 },
  { label: '1h', value: 3600 },
];

export function NewSessionModal({
  open,
  submitting,
  error,
  onClose,
  onCreate,
}: NewSessionModalProps) {
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('https://');
  const [reloadIntervalSec, setReloadIntervalSec] = useState(60);
  const [mode, setMode] = useState<SessionMode>('full_reload');
  const [viewport, setViewport] = useState<ViewportPreset>('desktop');

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onCreate({
      label: label.trim(),
      url: url.trim(),
      reloadIntervalSec,
      mode,
      viewport,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-session-title"
    >
      <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <h2 id="new-session-title" className="text-base font-semibold text-slate-900">
            Start 24/7 Browser Session
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition-colors"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          <div>
            <label htmlFor="session-url" className="block text-sm font-medium text-slate-800 mb-1.5">
              Target Webpage URL
            </label>
            <input
              id="session-url"
              type="url"
              required
              placeholder="https://example.com"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
            <p className="mt-1.5 text-xs text-slate-500">
              Runs inside headless Chromium on your server and stays open continuously.
            </p>
          </div>

          <div>
            <label htmlFor="session-label" className="block text-sm font-medium text-slate-800 mb-1.5">
              Session Name (Optional)
            </label>
            <input
              id="session-label"
              type="text"
              maxLength={80}
              placeholder="Production App Keep-Alive"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="reload-interval" className="text-sm font-medium text-slate-800">
                Auto-Reload Loop Interval (Seconds)
              </label>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                Min 5s · Max 86400s
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5 mb-2.5">
              {INTERVAL_PRESETS.map((preset) => (
                <button
                  key={preset.value}
                  type="button"
                  onClick={() => setReloadIntervalSec(preset.value)}
                  className={`px-3 py-1.5 text-xs font-mono font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                    reloadIntervalSec === preset.value
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <input
              id="reload-interval"
              type="number"
              min={5}
              max={86400}
              required
              value={reloadIntervalSec}
              onChange={(e) => setReloadIntervalSec(Number(e.target.value))}
              className="w-full px-3.5 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-800 mb-1.5">
                Keep-Alive Behavior
              </label>
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => setMode('full_reload')}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    mode === 'full_reload'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Full Reload
                </button>
                <button
                  type="button"
                  onClick={() => setMode('soft_keepalive')}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    mode === 'soft_keepalive'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Active + Reload
                </button>
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-800 mb-1.5">
                Browser Viewport
              </label>
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => setViewport('desktop')}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    viewport === 'desktop'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Desktop 1280px
                </button>
                <button
                  type="button"
                  onClick={() => setViewport('mobile')}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    viewport === 'mobile'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Mobile 390px
                </button>
              </div>
            </div>
          </div>

          {error && (
            <div className="px-3.5 py-2.5 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              {submitting ? 'Launching Browser...' : 'Launch Session'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
