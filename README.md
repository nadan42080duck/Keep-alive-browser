# KeepAlive Runner — 24/7 Server-Side Browser Sessions

Run real headless Chromium browser sessions in the background on your Railway server with configurable auto-reload intervals, live viewport snapshots, and automatic session recovery after restarts.

## Features

- **24/7 Background Browser Sessions**: Uses Playwright Chromium running inside the Node.js Express server (`server.ts`). Sessions continue running even when your dashboard tab is closed.
- **Configurable Auto-Reload Loop**: Set any interval from `5` seconds up to `24` hours (`86400`s) per URL, with optional active presence keep-alive events between reloads.
- **Live Viewport Inspector**: Capture real JPEG screenshots directly from the server-side browser tab.
- **Restart Recovery**: Session configs are saved to `DATA_DIR/sessions.json` and automatically resume when Railway restarts or redeploys.
- **Optional Passcode Protection**: Set `ADMIN_PASSCODE` in Railway environment variables to lock public access to your console.

---

## Push to GitHub & Deploy on Railway

### 1. Push Code to GitHub
```bash
git init
git add .
git commit -m "Initial KeepAlive Runner for Railway"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO.git
git push -u origin main
```

### 2. Deploy on Railway
1. Open [Railway](https://railway.app) and click **New Project → Deploy from GitHub repo**.
2. Select your repository. Railway automatically reads `railway.json` and builds the `Dockerfile` with Chromium installed.
3. Open **Variables** on your Railway service and optionally set:
   - `ADMIN_PASSCODE=your-strong-passcode` (recommended for public deployments)
   - `MAX_SESSIONS=10` (adjust based on your Railway service RAM)
4. *(Recommended for 24/7 persistence)* Open **Volumes** on your Railway service and attach a volume mounted at `/app/data` (`DATA_DIR` defaults to `/app/data` inside Docker).
5. Click **Generate Domain** under **Settings → Networking** to open your live dashboard.
