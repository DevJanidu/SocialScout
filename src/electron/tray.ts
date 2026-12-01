import fs from 'node:fs';
import path from 'node:path';
import { Menu, Tray, nativeImage, type BrowserWindow } from 'electron';
import type { AppRuntime } from '../core/container';

function resolveTrayIcon(): Electron.NativeImage {
  const candidates = [
    path.join(process.cwd(), 'assets', 'socialscout-icon.png'),
    path.join(__dirname, '..', '..', 'assets', 'socialscout-icon.png'),
  ];
  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      const img = nativeImage.createFromPath(filePath);
      if (!img.isEmpty()) return img.resize({ width: 16, height: 16 });
    }
  }
  const svgIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#111111"/><circle cx="8" cy="8" r="4.5" fill="#34B87A"/></svg>`;
  return nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(svgIcon).toString('base64')}`
  );
}

export function createAppTray(
  runtime: AppRuntime,
  getWindow: () => BrowserWindow | null,
  requestQuit: () => void
): Tray {
  const icon = resolveTrayIcon();

  const tray = new Tray(icon);
  tray.setToolTip('SocialScout');

  const rebuildMenu = () => {
    const mode = runtime.orchestrator.getMode();
    const menu = Menu.buildFromTemplate([
      {
        label: 'Open SocialScout',
        click: () => {
          const win = getWindow();
          if (win) {
            win.show();
            win.focus();
          }
        },
      },
      { type: 'separator' },
      { label: `Orchestrator: ${mode.toUpperCase()}`, enabled: false },
      {
        label: 'Start Orchestrator',
        enabled: mode !== 'running',
        click: () => {
          void runtime.orchestrator.start().then(rebuildMenu);
        },
      },
      {
        label: 'Pause Orchestrator',
        enabled: mode === 'running',
        click: () => {
          void runtime.orchestrator.pause().then(rebuildMenu);
        },
      },
      {
        label: 'Emergency Stop',
        click: () => {
          void runtime.orchestrator.emergencyStop().then(rebuildMenu);
        },
      },
      { type: 'separator' },
      {
        label: 'Quit Application Completely',
        click: () => requestQuit(),
      },
    ]);
    tray.setContextMenu(menu);
  };

  rebuildMenu();
  tray.on('click', () => {
    const win = getWindow();
    if (win) {
      win.show();
      win.focus();
    }
  });
  tray.on('right-click', () => rebuildMenu());

  return tray;
}
