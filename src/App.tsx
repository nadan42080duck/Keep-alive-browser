import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Globe,
  Lock,
  Plus,
  Rocket,
  Search,
} from 'lucide-react';
import { NewSessionModal } from './components/NewSessionModal';
import { RailwayDeployView } from './components/RailwayDeployView';
import { SessionInspector } from './components/SessionInspector';
import type { InteractionRequest } from './components/SessionInspector';
import type {
  SessionLogEntry,
  SessionMode,
  SessionRecord,
  SystemInfo,
  ViewportPreset,
} from './types';

type NavTab = 'sessions' | 'logs' | 'deploy';
type StatusFilter = 'all' | 'running' | 'paused' | 'error';

function formatUptime(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${sec % 60}s`;
}

function formatCountdown(nextReloadAt: string | null, nowMs: number): string {
  if (!nextReloadAt) return '—';
  const diffSec = Math.max(0, Math.ceil((new Date(nextReloadAt).getTime() - nowMs) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const m = Math.floor(diffSec / 60);
  const s = diffSec % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

export default function App() {
  const [authChecking, setAuthChecking] = useState(true);
  const [authRequired, setAuthRequired] = useState(false);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);

  const [activeTab, setActiveTab] = useState<NavTab>('sessions');
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [logs, setLogs] = useState<SessionLogEntry[]>([]);
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [loadingData, setLoadingData] = useState(true);

  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [logLevelFilter, setLogLevelFilter] = useState<'all' | 'info' | 'warn' | 'error'>('all');

  const [modalOpen, setModalOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const apiFetch = useCallback(
    async (input: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (authToken) {
        headers.set('Authorization', `Bearer ${authToken}`);
      }
      if (init?.body && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      return fetch(input, { ...init, headers });
    },
    [authToken]
  );

  // Check server auth requirement on mount
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch('/api/auth/status');
        const data = (await res.json()) as { authRequired: boolean; authenticated: boolean };
        if (!active) return;
        setAuthRequired(data.authRequired && !data.authenticated);
      } catch {
        if (!active) return;
        setAuthRequired(false);
      } finally {
        if (active) setAuthChecking(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const loadAllData = useCallback(async () => {
    if (authChecking || (authRequired && !authToken)) return;
    try {
      const [sessRes, logRes, sysRes] = await Promise.all([
        apiFetch('/api/sessions'),
        apiFetch('/api/logs'),
        apiFetch('/api/system'),
      ]);

      if (sessRes.status === 401) {
        setAuthRequired(true);
        setAuthToken(null);
        return;
      }

      if (sessRes.ok) {
        const data = (await sessRes.json()) as { sessions: SessionRecord[] };
        setSessions(data.sessions);
        setSelectedSessionId((prev) =>
          prev && data.sessions.some((s) => s.id === prev) ? prev : data.sessions[0]?.id ?? null
        );
      }
      if (logRes.ok) {
        const data = (await logRes.json()) as { logs: SessionLogEntry[] };
        setLogs(data.logs);
      }
      if (sysRes.ok) {
        const data = (await sysRes.json()) as SystemInfo;
        setSystemInfo(data);
      }
    } finally {
      setLoadingData(false);
    }
  }, [apiFetch, authChecking, authRequired, authToken]);

  useEffect(() => {
    void loadAllData();
  }, [loadAllData]);

  // 1-second tick for countdown timers
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Periodic system memory/uptime refresh
  useEffect(() => {
    if (authChecking || (authRequired && !authToken)) return;
    const timer = setInterval(async () => {
      try {
        const res = await apiFetch('/api/system');
        if (res.ok) {
          setSystemInfo((await res.json()) as SystemInfo);
        }
      } catch {
        // ignore transient poll error
      }
    }, 10000);
    return () => clearInterval(timer);
  }, [apiFetch, authChecking, authRequired, authToken]);

  // Real-time SSE via fetch stream (supports Bearer auth header)
  useEffect(() => {
    if (authChecking || (authRequired && !authToken)) return;
    const controller = new AbortController();

    const connectStream = async () => {
      try {
        const res = await apiFetch('/api/events', { signal: controller.signal });
        if (!res.ok || !res.body) return;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';

          for (const frame of frames) {
            const line = frame.split('\n').find((l) => l.startsWith('data: '));
            if (!line) continue;
            try {
              const payload = JSON.parse(line.slice(6)) as {
                type: string;
                session?: SessionRecord;
                log?: SessionLogEntry;
                id?: string;
              };
              if (payload.type === 'session:created' && payload.session) {
                const created = payload.session;
                setSessions((prev) =>
                  prev.some((s) => s.id === created.id) ? prev : [created, ...prev]
                );
              } else if (payload.type === 'session:updated' && payload.session) {
                const updated = payload.session;
                setSessions((prev) =>
                  prev.map((s) => (s.id === updated.id ? updated : s))
                );
              } else if (payload.type === 'session:deleted' && payload.id) {
                setSessions((prev) => prev.filter((s) => s.id !== payload.id));
              } else if (payload.type === 'log:added' && payload.log) {
                const entry = payload.log;
                setLogs((prev) => [entry, ...prev].slice(0, 150));
              }
            } catch {
              // ignore malformed event
            }
          }
        }
      } catch {
        // stream aborted or closed
      }
    };

    void connectStream();
    return () => controller.abort();
  }, [apiFetch, authChecking, authRequired, authToken]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoggingIn(true);
    setLoginError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: passcodeInput }),
      });
      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        setLoginError(data.error || 'Invalid passcode.');
        return;
      }
      setAuthToken(data.token);
      setAuthRequired(false);
      setPasscodeInput('');
    } catch {
      setLoginError('Unable to reach server.');
    } finally {
      setLoggingIn(false);
    }
  };

  const handleCreateSession = async (payload: {
    label: string;
    url: string;
    reloadIntervalSec: number;
    mode: SessionMode;
    viewport: ViewportPreset;
  }) => {
    setCreating(true);
    setCreateError(null);
    try {
      const res = await apiFetch('/api/sessions', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { session?: SessionRecord; error?: string };
      if (!res.ok || !data.session) {
        setCreateError(data.error || 'Failed to launch browser session.');
        return;
      }
      const created = data.session;
      setSessions((prev) =>
        prev.some((s) => s.id === created.id) ? prev.map((s) => (s.id === created.id ? created : s)) : [created, ...prev]
      );
      setSelectedSessionId(created.id);
      setModalOpen(false);
      setActiveTab('sessions');
    } catch {
      setCreateError('Network error while starting session.');
    } finally {
      setCreating(false);
    }
  };

  const handlePause = async (id: string) => {
    const res = await apiFetch(`/api/sessions/${id}/pause`, { method: 'POST' });
    if (res.ok) {
      const { session } = (await res.json()) as { session: SessionRecord };
      setSessions((prev) => prev.map((s) => (s.id === id ? session : s)));
    }
  };

  const handleResume = async (id: string) => {
    const res = await apiFetch(`/api/sessions/${id}/resume`, { method: 'POST' });
    if (res.ok) {
      const { session } = (await res.json()) as { session: SessionRecord };
      setSessions((prev) => prev.map((s) => (s.id === id ? session : s)));
    }
  };

  const handleReloadNow = async (id: string) => {
    const res = await apiFetch(`/api/sessions/${id}/reload`, { method: 'POST' });
    if (res.ok) {
      const { session } = (await res.json()) as { session: SessionRecord };
      setSessions((prev) => prev.map((s) => (s.id === id ? session : s)));
    }
  };

  const handleDelete = async (id: string) => {
    const res = await apiFetch(`/api/sessions/${id}`, { method: 'DELETE' });
    if (res.ok) {
      setSessions((prev) => {
        const remaining = prev.filter((s) => s.id !== id);
        if (selectedSessionId === id) {
          setSelectedSessionId(remaining[0]?.id ?? null);
        }
        return remaining;
      });
    }
  };

  const handleUpdateConfig = async (
    id: string,
    patch: { reloadIntervalSec: number; mode: SessionMode }
  ) => {
    const res = await apiFetch(`/api/sessions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const { session } = (await res.json()) as { session: SessionRecord };
      setSessions((prev) => prev.map((s) => (s.id === id ? session : s)));
    }
  };

  const handleInteract = async (id: string, action: InteractionRequest) => {
    const res = await apiFetch(`/api/sessions/${id}/interact`, {
      method: 'POST',
      body: JSON.stringify(action),
    });
    const data = (await res.json()) as { session?: SessionRecord; error?: string };
    if (!res.ok || !data.session) {
      throw new Error(data.error || 'Interaction failed.');
    }
    const updated = data.session;
    setSessions((prev) => prev.map((s) => (s.id === id ? updated : s)));
  };

  const handleResetProfile = async (id: string) => {
    const res = await apiFetch(`/api/sessions/${id}/reset-profile`, { method: 'POST' });
    if (res.ok) {
      const { session } = (await res.json()) as { session: SessionRecord };
      setSessions((prev) => prev.map((s) => (s.id === id ? session : s)));
    }
  };

  const handleImportCookies = async (id: string, cookies: unknown[]): Promise<number> => {
    const res = await apiFetch(`/api/sessions/${id}/cookies`, {
      method: 'POST',
      body: JSON.stringify({ cookies }),
    });
    const data = (await res.json()) as {
      session?: SessionRecord;
      importedCount?: number;
      error?: string;
    };
    if (!res.ok || !data.session) {
      throw new Error(data.error || 'Failed to import cookies.');
    }
    const updated = data.session;
    setSessions((prev) => prev.map((s) => (s.id === id ? updated : s)));
    return data.importedCount ?? cookies.length;
  };

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sessions.filter((s) => {
      if (statusFilter !== 'all' && s.status !== statusFilter) return false;
      if (!q) return true;
      return (
        s.label.toLowerCase().includes(q) ||
        s.url.toLowerCase().includes(q) ||
        s.pageTitle.toLowerCase().includes(q)
      );
    });
  }, [sessions, statusFilter, searchQuery]);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return logs.filter((entry) => {
      if (logLevelFilter !== 'all' && entry.level !== logLevelFilter) return false;
      if (!q) return true;
      return (
        entry.sessionLabel.toLowerCase().includes(q) ||
        entry.message.toLowerCase().includes(q)
      );
    });
  }, [logs, logLevelFilter, searchQuery]);

  const selectedSession = useMemo(
    () => sessions.find((s) => s.id === selectedSessionId) ?? null,
    [sessions, selectedSessionId]
  );

  const activeCount = useMemo(
    () => sessions.filter((s) => s.status === 'running').length,
    [sessions]
  );

  if (authChecking) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <p className="text-sm text-slate-600">Connecting to session server...</p>
      </div>
    );
  }

  if (authRequired && !authToken) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4">
        <div className="w-full max-w-sm bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex items-center gap-2.5 text-slate-900">
            <Lock className="w-4 h-4 text-slate-700" />
            <h1 className="text-base font-semibold">KeepAlive Runner</h1>
          </div>
          <p className="mt-1.5 text-xs text-slate-600">
            This server is protected with an access passcode.
          </p>
          <form onSubmit={handleLogin} className="mt-5 space-y-4">
            <div>
              <label htmlFor="admin-passcode" className="block text-xs font-medium text-slate-700 mb-1">
                Admin Passcode
              </label>
              <input
                id="admin-passcode"
                type="password"
                required
                value={passcodeInput}
                onChange={(e) => setPasscodeInput(e.target.value)}
                className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>
            {loginError && (
              <p className="text-xs font-medium text-red-700">{loginError}</p>
            )}
            <button
              type="submit"
              disabled={loggingIn}
              className="w-full py-2 px-4 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors"
            >
              {loggingIn ? 'Verifying...' : 'Unlock Console'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:shrink-0 bg-white border-r border-slate-200">
        <div className="h-16 px-6 flex items-center border-b border-slate-200">
          <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            KeepAlive Runner
          </span>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1" aria-label="Primary navigation">
          <button
            type="button"
            onClick={() => setActiveTab('sessions')}
            className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
              activeTab === 'sessions'
                ? 'bg-slate-100 text-slate-900'
                : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
            }`}
          >
            <Globe className="w-4 h-4 shrink-0" />
            Browser Sessions
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('logs')}
            className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
              activeTab === 'logs'
                ? 'bg-slate-100 text-slate-900'
                : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
            }`}
          >
            <Activity className="w-4 h-4 shrink-0" />
            Activity Logs
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('deploy')}
            className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
              activeTab === 'deploy'
                ? 'bg-slate-100 text-slate-900'
                : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
            }`}
          >
            <Rocket className="w-4 h-4 shrink-0" />
            Railway Deploy Kit
          </button>
        </nav>

        <div className="p-5 border-t border-slate-200 space-y-2.5 text-xs">
          <p className="font-medium text-slate-900">Server Runtime</p>
          <div className="flex items-center justify-between text-slate-600">
            <span>Active sessions</span>
            <span className="font-mono tabular-nums font-medium text-slate-900">
              {activeCount} / {systemInfo?.maxSessions ?? 10}
            </span>
          </div>
          <div className="flex items-center justify-between text-slate-600">
            <span>Server uptime</span>
            <span className="font-mono tabular-nums font-medium text-slate-900">
              {systemInfo ? formatUptime(systemInfo.uptimeSec) : '—'}
            </span>
          </div>
          <div className="flex items-center justify-between text-slate-600">
            <span>Process memory</span>
            <span className="font-mono tabular-nums font-medium text-slate-900">
              {systemInfo ? `${systemInfo.rssMb} MB` : '—'}
            </span>
          </div>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Header */}
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-4 min-w-0">
            <span className="lg:hidden text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
              KeepAlive Runner
            </span>
            <h1 className="hidden lg:block text-sm font-medium text-slate-600 whitespace-nowrap truncate">
              {activeTab === 'sessions'
                ? 'Workspace / 24/7 Browser Sessions'
                : activeTab === 'logs'
                ? 'Workspace / Activity Logs'
                : 'Workspace / GitHub & Railway Deployment'}
            </h1>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => {
                setCreateError(null);
                setModalOpen(true);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              New Session
            </button>
          </div>
        </header>

        {/* Mobile Tab Switcher */}
        <div className="lg:hidden bg-white border-b border-slate-200 px-4 py-2 flex items-center gap-2 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('sessions')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
              activeTab === 'sessions' ? 'bg-slate-900 text-white' : 'text-slate-600'
            }`}
          >
            Sessions ({sessions.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('logs')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
              activeTab === 'logs' ? 'bg-slate-900 text-white' : 'text-slate-600'
            }`}
          >
            Activity Logs
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('deploy')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
              activeTab === 'deploy' ? 'bg-slate-900 text-white' : 'text-slate-600'
            }`}
          >
            Railway Deploy
          </button>
        </div>

        {/* Viewport Content */}
        <main className="flex-1 p-4 sm:p-8 max-w-[1440px] w-full mx-auto">
          {activeTab === 'sessions' && (
            <div className="space-y-6">
              {/* Summary & Filter Toolbar */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className="text-xl font-semibold text-slate-900">
                    Background Browser Sessions
                  </h2>
                  <p className="mt-0.5 text-sm text-slate-600">
                    Each session runs inside headless Chromium on the server and loops automatically 24/7.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      placeholder="Filter URL or name..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="pl-9 pr-3 py-1.5 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 w-52"
                    />
                  </div>

                  <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
                    {(['all', 'running', 'paused', 'error'] as StatusFilter[]).map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setStatusFilter(st)}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors capitalize whitespace-nowrap ${
                          statusFilter === st
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {st === 'running' ? 'Active' : st}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {loadingData ? (
                <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
                  <div className="h-10 bg-slate-100 rounded-lg animate-pulse" />
                  <div className="h-10 bg-slate-100 rounded-lg animate-pulse" />
                  <div className="h-10 bg-slate-100 rounded-lg animate-pulse" />
                </div>
              ) : sessions.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
                  <h3 className="text-base font-semibold text-slate-900">
                    No active browser sessions yet
                  </h3>
                  <p className="mt-1.5 text-sm text-slate-600 max-w-md mx-auto">
                    Add any public webpage URL and set an auto-reload interval. The server keeps the Chromium tab live 24/7 even after you close this dashboard.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setCreateError(null);
                      setModalOpen(true);
                    }}
                    className="mt-5 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors"
                  >
                    <Plus className="w-4 h-4" />
                    Start First Session
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
                  {/* Left: Sessions Data Table */}
                  <div className="xl:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                            <th className="py-3 px-4">Session</th>
                            <th className="py-3 px-3">State</th>
                            <th className="py-3 px-3 text-right">Loop</th>
                            <th className="py-3 px-4 text-right">Next Reload</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-sm">
                          {filteredSessions.length === 0 ? (
                            <tr>
                              <td colSpan={4} className="py-8 px-4 text-center text-xs text-slate-500">
                                No sessions match your current filter.
                              </td>
                            </tr>
                          ) : (
                            filteredSessions.map((session) => {
                              const isSelected = session.id === selectedSessionId;
                              return (
                                <tr
                                  key={session.id}
                                  onClick={() => setSelectedSessionId(session.id)}
                                  className={`cursor-pointer transition-colors ${
                                    isSelected ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                                  }`}
                                >
                                  <td className="py-3 px-4 max-w-[220px]">
                                    <p className="font-medium text-slate-900 truncate">
                                      {session.label}
                                    </p>
                                    <p className="text-xs font-mono text-slate-500 truncate">
                                      {session.url}
                                    </p>
                                  </td>
                                  <td className="py-3 px-3 whitespace-nowrap text-xs font-medium">
                                    {session.status === 'running' ? (
                                      <span className="text-emerald-700">Active</span>
                                    ) : session.status === 'paused' ? (
                                      <span className="text-amber-700">Paused</span>
                                    ) : (
                                      <span className="text-red-700">Error</span>
                                    )}
                                  </td>
                                  <td className="py-3 px-3 text-right font-mono tabular-nums text-xs text-slate-700 whitespace-nowrap">
                                    {session.reloadIntervalSec}s
                                  </td>
                                  <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-slate-900 whitespace-nowrap">
                                    {session.status === 'running'
                                      ? formatCountdown(session.nextReloadAt, nowMs)
                                      : '—'}
                                  </td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Right: Live Browser Viewport Inspector */}
                  <div className="xl:col-span-6">
                    <SessionInspector
                      session={selectedSession}
                      authToken={authToken}
                      nowMs={nowMs}
                      onPause={handlePause}
                      onResume={handleResume}
                      onReloadNow={handleReloadNow}
                      onDelete={handleDelete}
                      onResetProfile={handleResetProfile}
                      onImportCookies={handleImportCookies}
                      onInteract={handleInteract}
                      onUpdateConfig={handleUpdateConfig}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'logs' && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className="text-xl font-semibold text-slate-900">Server Activity Logs</h2>
                  <p className="mt-0.5 text-sm text-slate-600">
                    Live stream of background page loads, auto-reload cycles, and Chromium status events.
                  </p>
                </div>

                <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg self-start">
                  {(['all', 'info', 'warn', 'error'] as const).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => setLogLevelFilter(lvl)}
                      className={`px-3 py-1 text-xs font-medium rounded-md capitalize transition-colors ${
                        logLevelFilter === lvl
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {lvl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                {filteredLogs.length === 0 ? (
                  <div className="p-10 text-center text-sm text-slate-500">
                    No activity logs recorded yet. Launch a browser session to monitor reload cycles.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {filteredLogs.map((entry) => (
                      <div
                        key={entry.id}
                        className="px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 text-xs"
                      >
                        <span className="font-mono tabular-nums text-slate-400 shrink-0">
                          {new Date(entry.timestamp).toLocaleTimeString()}
                        </span>
                        <span
                          className={`font-medium w-14 shrink-0 ${
                            entry.level === 'error'
                              ? 'text-red-700'
                              : entry.level === 'warn'
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                          }`}
                        >
                          {entry.level === 'error'
                            ? 'Error'
                            : entry.level === 'warn'
                            ? 'Warning'
                            : 'Info'}
                        </span>
                        <span className="font-medium text-slate-900 shrink-0 max-w-[180px] truncate">
                          {entry.sessionLabel}
                        </span>
                        <span className="text-slate-600 font-mono break-all">{entry.message}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'deploy' && <RailwayDeployView />}
        </main>
      </div>

      <NewSessionModal
        open={modalOpen}
        submitting={creating}
        error={createError}
        onClose={() => setModalOpen(false)}
        onCreate={handleCreateSession}
      />
    </div>
  );
}
