import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AppLogger } from '../logging/logger';

export interface WatchdogStatusDTO {
  running: boolean;
  pid: number | null;
  lastHeartbeatAt: string | null;
  missedHeartbeats: number;
  stallEvents: number;
}

/**
 * Pure JavaScript standalone watchdog script executed in an independent OS process.
 * Works identically under Node.js (Vitest/CLI) and Electron (via ELECTRON_RUN_AS_NODE=1)
 * without requiring separate bundler entries.
 */
const WATCHDOG_PROCESS_CODE = `
const fs = require('node:fs');
const heartbeatFile = process.argv[1];
const eventsLogFile = process.argv[2];
const stallThresholdMs = Number(process.argv[3] || 15000);
const checkIntervalMs = Math.max(100, Math.min(2000, Math.floor(stallThresholdMs / 3)));

let lastBeatMs = Date.now();
let stallReported = false;

function logEvent(evt) {
  try {
    if (fs.existsSync(eventsLogFile) && fs.statSync(eventsLogFile).size > 2 * 1024 * 1024) {
      fs.renameSync(eventsLogFile, eventsLogFile + '.1');
    }
    fs.appendFileSync(eventsLogFile, JSON.stringify({ ...evt, at: new Date().toISOString() }) + '\\n');
  } catch {}
}

process.stdin.setEncoding('utf8');
let buf = '';
process.stdin.on('data', (chunk) => {
  buf += chunk;
  const lines = buf.split('\\n');
  buf = lines.pop() || '';
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.type === 'heartbeat') {
        lastBeatMs = Date.now();
        stallReported = false;
        fs.writeFileSync(heartbeatFile, JSON.stringify({ ...msg, receivedAt: new Date().toISOString(), watchdogPid: process.pid }));
        process.stdout.write(JSON.stringify({ type: 'ack', receivedAt: new Date().toISOString() }) + '\\n');
      } else if (msg.type === 'shutdown') {
        logEvent({ type: 'clean_shutdown', pid: process.pid });
        process.exit(0);
      }
    } catch {}
  }
});

const timer = setInterval(() => {
  const age = Date.now() - lastBeatMs;
  if (age > stallThresholdMs && !stallReported) {
    stallReported = true;
    const evt = { type: 'stall_detected', missedMs: age, watchdogPid: process.pid };
    logEvent(evt);
    process.stdout.write(JSON.stringify(evt) + '\\n');
  }
}, checkIntervalMs);

process.stdin.on('end', () => {
  clearInterval(timer);
  process.exit(0);
});
`;

export class WatchdogController {
  private child: ChildProcess | null = null;
  private lastHeartbeatAt: string | null = null;
  private missedHeartbeats = 0;
  private stallEvents = 0;
  private onStallCallback?: (missedMs: number) => void;
  readonly heartbeatFile: string;
  readonly eventsLogFile: string;

  constructor(
    dataDir: string,
    private readonly logger: AppLogger,
    private readonly stallThresholdMs = 30_000
  ) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.heartbeatFile = path.join(dataDir, 'watchdog-heartbeat.json');
    this.eventsLogFile = path.join(dataDir, 'watchdog-events.log');
  }

  onStall(cb: (missedMs: number) => void): void {
    this.onStallCallback = cb;
  }

  start(): void {
    if (this.child && !this.child.killed) return;

    this.child = spawn(
      process.execPath,
      [
        '-e',
        WATCHDOG_PROCESS_CODE,
        this.heartbeatFile,
        this.eventsLogFile,
        String(this.stallThresholdMs),
      ],
      {
        stdio: ['pipe', 'pipe', 'ignore'],
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
        },
        windowsHide: true,
      }
    );

    let outBuf = '';
    this.child.stdout?.setEncoding('utf8');
    this.child.stdout?.on('data', (chunk: string) => {
      outBuf += chunk;
      const lines = outBuf.split('\n');
      outBuf = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line) as { type: string; missedMs?: number };
          if (msg.type === 'stall_detected') {
            this.stallEvents += 1;
            this.missedHeartbeats += 1;
            this.logger.warn(
              'watchdog',
              `Independent watchdog detected heartbeat stall (${msg.missedMs ?? 0}ms without beat)`
            );
            this.onStallCallback?.(msg.missedMs ?? this.stallThresholdMs);
          }
        } catch {
          // ignore malformed stdout frame
        }
      }
    });

    this.child.on('exit', () => {
      this.child = null;
    });

    this.sendHeartbeat({ boot: true });
    this.logger.info('watchdog', `Independent watchdog process started (PID ${this.child.pid})`);
  }

  sendHeartbeat(payload: Record<string, unknown> = {}): void {
    if (!this.child || this.child.killed || !this.child.stdin?.writable) return;
    const nowIso = new Date().toISOString();
    this.lastHeartbeatAt = nowIso;
    try {
      this.child.stdin.write(
        `${JSON.stringify({ type: 'heartbeat', sentAt: nowIso, parentPid: process.pid, ...payload })}\n`
      );
    } catch {
      this.missedHeartbeats += 1;
    }
  }

  getStatus(): WatchdogStatusDTO {
    return {
      running: Boolean(this.child && !this.child.killed),
      pid: this.child?.pid ?? null,
      lastHeartbeatAt: this.lastHeartbeatAt,
      missedHeartbeats: this.missedHeartbeats,
      stallEvents: this.stallEvents,
    };
  }

  async stop(): Promise<void> {
    if (!this.child || this.child.killed) return;
    const proc = this.child;
    this.child = null;
    try {
      proc.stdin?.write(`${JSON.stringify({ type: 'shutdown' })}\n`);
      proc.stdin?.end();
    } catch {
      // ignore
    }
    await new Promise<void>((resolve) => {
      const killTimer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
        resolve();
      }, 1000);
      proc.once('exit', () => {
        clearTimeout(killTimer);
        resolve();
      });
    });
  }
}
