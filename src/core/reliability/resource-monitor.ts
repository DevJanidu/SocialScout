import dns from 'node:dns/promises';
import fs from 'node:fs';
import os from 'node:os';

export interface ResourceSnapshot {
  rssMb: number;
  heapUsedMb: number;
  heapTotalMb: number;
  systemFreeMb: number;
  systemTotalMb: number;
  memoryPressure: 'normal' | 'elevated' | 'critical';
  eventLoopLagMs: number;
  networkOnline: boolean;
  freeDiskGb?: number | null;
  lowDiskSpace?: boolean;
  checkedAt: string;
}

export interface ResourceMonitorOptions {
  softRssLimitMb?: number;
  criticalRssLimitMb?: number;
  minFreeDiskGb?: number;
  diskPath?: string;
  networkProbe?: () => Promise<boolean>;
  memoryProbe?: () => { rssMb: number; heapUsedMb: number; heapTotalMb: number };
  diskProbe?: () => number | null;
}

async function defaultNetworkProbe(): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      dns.lookup('one.one.one.one'),
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new Error('DNS_TIMEOUT')), 2500);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class ResourceMonitor {
  private readonly softRssLimitMb: number;
  private readonly criticalRssLimitMb: number;
  private readonly minFreeDiskGb: number;
  private networkProbe: () => Promise<boolean>;
  private memoryProbe: () => { rssMb: number; heapUsedMb: number; heapTotalMb: number };
  private diskProbe: () => number | null;
  private lastSnapshot: ResourceSnapshot;

  constructor(options: ResourceMonitorOptions = {}) {
    // Tuned for 16GB Windows i5 machines so app stays lightweight
    this.softRssLimitMb = options.softRssLimitMb ?? 750;
    this.criticalRssLimitMb = options.criticalRssLimitMb ?? 1200;
    this.minFreeDiskGb = options.minFreeDiskGb ?? 3;
    const diskPath = options.diskPath ?? process.cwd();
    this.networkProbe = options.networkProbe ?? defaultNetworkProbe;
    this.memoryProbe =
      options.memoryProbe ??
      (() => {
        const m = process.memoryUsage();
        return {
          rssMb: Math.round(m.rss / (1024 * 1024)),
          heapUsedMb: Math.round(m.heapUsed / (1024 * 1024)),
          heapTotalMb: Math.round(m.heapTotal / (1024 * 1024)),
        };
      });
    this.diskProbe =
      options.diskProbe ??
      (() => {
        try {
          const stat = fs.statfsSync(diskPath);
          const freeBytes = Number(stat.bavail) * Number(stat.bsize);
          return Math.round((freeBytes / (1024 ** 3)) * 100) / 100;
        } catch {
          return null;
        }
      });

    const initialMem = this.memoryProbe();
    const initialDiskGb = this.diskProbe();
    this.lastSnapshot = {
      ...initialMem,
      systemFreeMb: Math.round(os.freemem() / (1024 * 1024)),
      systemTotalMb: Math.round(os.totalmem() / (1024 * 1024)),
      memoryPressure: 'normal',
      eventLoopLagMs: 0,
      networkOnline: true,
      freeDiskGb: initialDiskGb,
      lowDiskSpace: initialDiskGb !== null && initialDiskGb < this.minFreeDiskGb,
      checkedAt: new Date().toISOString(),
    };
  }

  /**
   * Allows tests and diagnostics to inject deterministic network/memory/disk probes cleanly.
   */
  setProbes(probes: {
    networkProbe?: () => Promise<boolean>;
    memoryProbe?: () => { rssMb: number; heapUsedMb: number; heapTotalMb: number };
    diskProbe?: () => number | null;
  }): void {
    if (probes.networkProbe) this.networkProbe = probes.networkProbe;
    if (probes.memoryProbe) this.memoryProbe = probes.memoryProbe;
    if (probes.diskProbe) this.diskProbe = probes.diskProbe;
  }

  private measureEventLoopLag(): Promise<number> {
    return new Promise((resolve) => {
      const start = performance.now();
      setTimeout(() => {
        resolve(Math.max(0, Math.round(performance.now() - start - 10)));
      }, 10);
    });
  }

  async sample(): Promise<ResourceSnapshot> {
    const [networkOnline, eventLoopLagMs] = await Promise.all([
      this.networkProbe().catch(() => false),
      this.measureEventLoopLag(),
    ]);
    const mem = this.memoryProbe();
    const freeDiskGb = this.diskProbe();
    const lowDiskSpace = freeDiskGb !== null && freeDiskGb < this.minFreeDiskGb;
    const memoryPressure: ResourceSnapshot['memoryPressure'] =
      mem.rssMb >= this.criticalRssLimitMb
        ? 'critical'
        : mem.rssMb >= this.softRssLimitMb
          ? 'elevated'
          : 'normal';

    this.lastSnapshot = {
      rssMb: mem.rssMb,
      heapUsedMb: mem.heapUsedMb,
      heapTotalMb: mem.heapTotalMb,
      systemFreeMb: Math.round(os.freemem() / (1024 * 1024)),
      systemTotalMb: Math.round(os.totalmem() / (1024 * 1024)),
      memoryPressure,
      eventLoopLagMs,
      networkOnline,
      freeDiskGb,
      lowDiskSpace,
      checkedAt: new Date().toISOString(),
    };
    return this.lastSnapshot;
  }

  getLastSnapshot(): ResourceSnapshot {
    return { ...this.lastSnapshot };
  }
}
