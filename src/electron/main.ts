import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, nativeImage, shell, type Tray } from 'electron';
import { createAppRuntime, type AppRuntime } from '../core/container';
import { validateOutboundUrl } from '../core/security/url-guard';
import { IPC_CHANNELS } from '../shared/ipc';
import { ElectronSafeSecretStore } from './safe-storage';
import { registerIpcHandlers } from './ipc-handlers';
import { createAppTray } from './tray';

let mainWindow: BrowserWindow | null = null;
let runtime: AppRuntime | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let isShuttingDown = false;

const isSmokeTest = process.env.AGENT_OS_SMOKE_TEST === '1';

// Set stable application identity & userData path BEFORE requestSingleInstanceLock()
// so Chromium's ProcessSingleton lock and userData directory never mismatch.
app.setName('SocialScout');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.socialscout.desktop');
}
if (isSmokeTest) {
  const smokeUserData = path.join(os.tmpdir(), `socialscout-smoke-userdata-${process.pid}`);
  fs.mkdirSync(smokeUserData, { recursive: true });
  app.setPath('userData', smokeUserData);
}

function resolveAppIcon(): Electron.NativeImage | undefined {
  const candidates = [
    path.join(process.cwd(), 'assets', 'socialscout-icon.ico'),
    path.join(process.cwd(), 'assets', 'socialscout-icon.png'),
    path.join(__dirname, '..', '..', 'assets', 'socialscout-icon.ico'),
    path.join(__dirname, '..', '..', 'assets', 'socialscout-icon.png'),
  ];
  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      const img = nativeImage.createFromPath(filePath);
      if (!img.isEmpty()) return img;
    }
  }
  return undefined;
}

function restoreAndFocusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (runtime) {
      mainWindow = createMainWindow();
    }
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  mainWindow.focus();
}

function createMainWindow(): BrowserWindow {
  const appIcon = resolveAppIcon();
  const win = new BrowserWindow({
    title: 'SocialScout',
    icon: appIcon,
    width: 1380,
    height: 880,
    minWidth: 1020,
    minHeight: 660,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#111111',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  const rendererIndexPath = path.join(__dirname, '..', 'renderer', 'index.html');
  const allowedRendererFileUrl = pathToFileURL(rendererIndexPath).toString();

  // Security: prevent unexpected external navigation inside the app window
  win.webContents.setWindowOpenHandler(({ url }) => {
    const check = validateOutboundUrl(url, { allowLocalhost: true });
    if (check.valid && check.normalizedUrl) {
      void shell.openExternal(check.normalizedUrl);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    const devUrl = process.env.ELECTRON_RENDERER_URL;
    if (devUrl && targetUrl.startsWith(devUrl)) return;
    if (targetUrl === allowedRendererFileUrl || targetUrl.startsWith(`${allowedRendererFileUrl}#`)) {
      return;
    }
    event.preventDefault();
  });

  win.on('ready-to-show', () => {
    if (!isSmokeTest) {
      win.show();
    }
  });

  // Forward native Windows mouse side buttons (XButton1 / XButton2) and media back/forward keys
  win.on('app-command', (_event, cmd) => {
    if (cmd === 'browser-backward') {
      win.webContents.send(IPC_CHANNELS.WINDOW_NAVIGATE_HISTORY, 'back');
    } else if (cmd === 'browser-forward') {
      win.webContents.send(IPC_CHANNELS.WINDOW_NAVIGATE_HISTORY, 'forward');
    }
  });

  win.on('close', (event) => {
    if (isQuitting || isSmokeTest) return;
    event.preventDefault();
    void (async () => {
      try {
        const cfg = await runtime?.settings.getAll();
        const inboxPrefs = await runtime?.unifiedInbox.getPreferences().catch(() => []);
        const keepInTrayForInbox = inboxPrefs?.some((p) => p.inboxMonitoringEnabled) ?? false;
        if (cfg?.minimizeToTray || keepInTrayForInbox) {
          win.hide();
          return;
        }
      } catch {
        // fall through to clean quit
      }
      isQuitting = true;
      app.quit();
    })();
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  }

  return win;
}

async function bootstrap(): Promise<void> {
  const dataDir =
    process.env.AGENT_OS_DATA_DIR || path.join(app.getPath('userData'), 'agent-os-data');

  const secretStore = new ElectronSafeSecretStore(dataDir);
  runtime = await createAppRuntime({
    dataDir,
    secretStore,
    startInternalApi: !isSmokeTest,
    enableWatchdog: !isSmokeTest,
    autoStartOrchestrator: false,
    openExternalUrl: async (url: string) => {
      const check = validateOutboundUrl(url, { allowLocalhost: true });
      if (!check.valid || !check.normalizedUrl) {
        throw new Error(`Blocked unsafe auth URL: ${check.reason}`);
      }
      await shell.openExternal(check.normalizedUrl);
    },
  });

  const requestQuit = () => {
    isQuitting = true;
    app.quit();
  };

  registerIpcHandlers(runtime, () => mainWindow, requestQuit);
  mainWindow = createMainWindow();

  if (!isSmokeTest) {
    tray = createAppTray(runtime, () => mainWindow, requestQuit);
  } else {
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        const snapshot = await runtime!.analytics.getDashboardSnapshot();
        console.log(
          JSON.stringify({
            smokeTest: 'PASSED',
            databaseHealthy: snapshot.databaseHealthy,
            totalAgents: snapshot.totalAgents,
            orchestratorMode: snapshot.orchestratorMode,
            secretBackend: secretStore.backendName,
          })
        );
      } finally {
        isQuitting = true;
        app.quit();
      }
    });
  }
}

const gotSingleLock = isSmokeTest ? true : app.requestSingleInstanceLock();
if (!gotSingleLock) {
  // Exit immediately so the second process does not touch Chromium's locked userData directory
  app.exit(0);
} else {
  app.on('second-instance', () => {
    restoreAndFocusMainWindow();
  });

  app.whenReady().then(() => {
    void bootstrap().catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      console.error('Fatal bootstrap error:', err);
      if (!isSmokeTest) {
        dialog.showErrorBox(
          'SocialScout Startup Error',
          `SocialScout could not finish starting:\n\n${message}\n\nPlease verify PostgreSQL (SocialScout) is running and try again.`
        );
      }
      app.exit(1);
    });
  });

  app.on('activate', () => {
    restoreAndFocusMainWindow();
  });

  app.on('window-all-closed', () => {
    if (isQuitting || isSmokeTest) {
      app.quit();
    }
  });

  app.on('before-quit', (event) => {
    if (!runtime || isShuttingDown) return;
    isQuitting = true;
    isShuttingDown = true;
    event.preventDefault();
    const rt = runtime;
    runtime = null;
    tray?.destroy();
    tray = null;
    void Promise.race([
      rt.shutdown().catch(() => {}),
      new Promise<void>((resolve) => setTimeout(resolve, 8_000)),
    ]).finally(() => {
      app.exit(0);
    });
  });

  process.on('uncaughtException', (err) => {
    runtime?.logger.error('system', `Uncaught exception: ${err.message}`);
  });
  process.on('unhandledRejection', (reason) => {
    runtime?.logger.error('system', `Unhandled rejection: ${String(reason)}`);
  });
}
