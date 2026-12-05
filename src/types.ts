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

export interface SystemInfo {
  nodeVersion: string;
  platform: string;
  uptimeSec: number;
  rssMb: number;
  heapUsedMb: number;
  maxSessions: number;
  browser: {
    ready: boolean;
    connected: boolean;
    error: string | null;
  };
}
