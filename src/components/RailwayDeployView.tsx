import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

const DOCKERFILE_SNIPPET = `FROM node:22-bookworm-slim

WORKDIR /app

COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --legacy-peer-deps; else npm install --legacy-peer-deps; fi

# Install Playwright Chromium, system libraries, and Xvfb virtual display
RUN npx playwright install --with-deps chromium \\
  && apt-get update \\
  && apt-get install -y --no-install-recommends xvfb \\
  && rm -rf /var/lib/apt/lists/*

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/app/data
ENV DISPLAY=:99

EXPOSE 3000
CMD ["sh", "-c", "rm -f /tmp/.X99-lock && Xvfb :99 -screen 0 1280x720x24 -nolisten tcp >/dev/null 2>&1 & sleep 0.5 && exec npm start"]`;

const RAILWAY_JSON_SNIPPET = `{
  "$schema": "https://railway.com/railway.schema.json",
  "build": {
    "builder": "DOCKERFILE",
    "dockerfilePath": "Dockerfile"
  },
  "deploy": {
    "healthcheckPath": "/api/health",
    "healthcheckTimeout": 120,
    "restartPolicyType": "ALWAYS"
  }
}`;

const GIT_PUSH_COMMANDS = `git init
git add .
git commit -m "Initial KeepAlive Runner for Railway"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO.git
git push -u origin main`;

function CopyBlock({ title, filename, code }: { title: string; filename: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-900">{title}</p>
          <p className="text-xs font-mono text-slate-500">{filename}</p>
        </div>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="p-4 text-xs font-mono text-slate-800 bg-slate-50 overflow-x-auto leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function RailwayDeployView() {
  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <h2 className="text-lg font-semibold text-slate-900">
          GitHub + Railway 24/7 Deployment Guide
        </h2>
        <p className="mt-1.5 text-sm text-slate-600 max-w-3xl leading-relaxed">
          All deployment files (<span className="font-mono text-slate-800">Dockerfile</span>,{' '}
          <span className="font-mono text-slate-800">railway.json</span>,{' '}
          <span className="font-mono text-slate-800">.dockerignore</span>, and{' '}
          <span className="font-mono text-slate-800">README.md</span>) are already included in this project root.
          Push the project to GitHub and connect it to Railway to run headless Chromium sessions 24/7.
        </p>

        <div className="mt-6 grid grid-cols-1 md:grid-cols-3 gap-6 pt-5 border-t border-slate-100">
          <div>
            <p className="text-xs font-medium text-slate-500">01. Push to GitHub</p>
            <p className="mt-1 text-sm font-semibold text-slate-900">Upload repository code</p>
            <p className="mt-1 text-xs text-slate-600 leading-relaxed">
              Initialize Git, commit all generated files, and push to a public or private GitHub repository.
            </p>
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500">02. Deploy on Railway</p>
            <p className="mt-1 text-sm font-semibold text-slate-900">New Project → GitHub Repo</p>
            <p className="mt-1 text-xs text-slate-600 leading-relaxed">
              Railway detects <span className="font-mono">railway.json</span> and builds the Docker container with Chromium automatically.
            </p>
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500">03. Persist 24/7 Sessions</p>
            <p className="mt-1 text-sm font-semibold text-slate-900">Mount Volume & Set Passcode</p>
            <p className="mt-1 text-xs text-slate-600 leading-relaxed">
              Attach a Railway Volume at <span className="font-mono">/app/data</span> and set{' '}
              <span className="font-mono">ADMIN_PASSCODE</span> in Variables so active sessions auto-resume after restarts.
            </p>
          </div>
        </div>
      </div>

      <CopyBlock
        title="Push Repository to GitHub"
        filename="Terminal commands"
        code={GIT_PUSH_COMMANDS}
      />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <CopyBlock
          title="Railway Dockerfile (Included in repo)"
          filename="Dockerfile"
          code={DOCKERFILE_SNIPPET}
        />
        <CopyBlock
          title="Railway Service Config (Included in repo)"
          filename="railway.json"
          code={RAILWAY_JSON_SNIPPET}
        />
      </div>
    </div>
  );
}
