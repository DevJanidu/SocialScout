import { spawn } from 'node:child_process';

function run(cmd: string, args: string[], env: Record<string, string> = {}) {
  return spawn(cmd, args, {
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, ...env },
  });
}

async function main() {
  // Build main & preload first
  const buildMain = run('pnpm', ['run', 'build:main']);
  await new Promise<void>((res, rej) => {
    buildMain.on('exit', (code) => (code === 0 ? res() : rej(new Error(`build:main exited ${code}`))));
  });
  const buildPreload = run('pnpm', ['run', 'build:preload']);
  await new Promise<void>((res, rej) => {
    buildPreload.on('exit', (code) =>
      code === 0 ? res() : rej(new Error(`build:preload exited ${code}`))
    );
  });

  // Start Vite dev server
  const vite = run('pnpm', ['exec', 'vite']);
  await new Promise((r) => setTimeout(r, 2000));

  // Launch Electron pointing to Vite dev server
  const electron = run('pnpm', ['exec', 'electron', '.'], {
    ELECTRON_RENDERER_URL: 'http://localhost:5173',
  });

  electron.on('exit', () => {
    vite.kill();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
