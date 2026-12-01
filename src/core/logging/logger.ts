import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import pino, { type Logger as PinoLogger } from 'pino';
import { desc, eq, and, lt, lte, sql } from 'drizzle-orm';
import type { AppDatabase } from '../database/client';
import { activityLogs } from '../database/schema';
import { redactSecretsInObject, redactSecretsInString } from '../security/url-guard';
import type { ActivityLogDTO } from '../../shared/types';

export interface AppLogger {
  debug(category: string, message: string, metadata?: Record<string, unknown>): void;
  info(
    category: string,
    message: string,
    metadata?: Record<string, unknown>,
    entity?: { type: string; id: string }
  ): void;
  warn(
    category: string,
    message: string,
    metadata?: Record<string, unknown>,
    entity?: { type: string; id: string }
  ): void;
  error(
    category: string,
    message: string,
    metadata?: Record<string, unknown>,
    entity?: { type: string; id: string }
  ): void;
  listActivityLogs(filters?: {
    level?: string;
    category?: string;
    limit?: number;
  }): Promise<ActivityLogDTO[]>;
  pruneOldLogs(options?: { maxRows?: number; maxAgeDays?: number }): Promise<number>;
  rotateLogsIfNeeded(forceCheck?: boolean): void;
  flush(): Promise<void>;
}

const MAX_LOG_FILE_BYTES = 5 * 1024 * 1024; // 5MB rotation threshold
const MAX_ROTATED_FILES = 5;
const ROTATION_CHECK_EVERY_N_WRITES = 50;

export function createAppLogger(options: {
  logDir?: string;
  db?: AppDatabase;
  silent?: boolean;
}): AppLogger {
  let logFilePath: string | null = null;
  let fileStream: fs.WriteStream | null = null;
  let writesSinceCheck = 0;

  if (options.logDir) {
    fs.mkdirSync(options.logDir, { recursive: true });
    logFilePath = path.join(options.logDir, 'agent-os.log');
    fileStream = fs.createWriteStream(logFilePath, { flags: 'a' });
  }

  // Proxy Writable stream so Pino always writes to the active file stream even after rotation!
  const rotatingDestination = logFilePath
    ? new Writable({
        write(chunk, encoding, callback) {
          if (fileStream && !fileStream.destroyed && fileStream.writable) {
            fileStream.write(chunk, encoding, callback);
          } else {
            callback();
          }
        },
      })
    : undefined;

  const pinoLogger: PinoLogger = pino(
    {
      level: options.silent ? 'silent' : 'debug',
      redact: {
        paths: [
          '*.apiKey',
          '*.api_key',
          '*.token',
          '*.secret',
          '*.password',
          '*.authorization',
          'headers.authorization',
          'headers["x-api-key"]',
        ],
        censor: '[REDACTED]',
      },
    },
    rotatingDestination
  );

  const rotateLogsIfNeeded = (forceCheck = false) => {
    if (!logFilePath) return;
    writesSinceCheck += 1;
    if (!forceCheck && writesSinceCheck < ROTATION_CHECK_EVERY_N_WRITES) return;
    writesSinceCheck = 0;

    if (!fs.existsSync(logFilePath)) return;
    try {
      const stat = fs.statSync(logFilePath);
      if (stat.size < MAX_LOG_FILE_BYTES) return;
      const oldStream = fileStream;
      fileStream = null;
      oldStream?.end();

      for (let i = MAX_ROTATED_FILES - 1; i >= 1; i--) {
        const src = `${logFilePath}.${i}`;
        const dst = `${logFilePath}.${i + 1}`;
        if (fs.existsSync(src)) fs.renameSync(src, dst);
      }
      fs.renameSync(logFilePath, `${logFilePath}.1`);
      fileStream = fs.createWriteStream(logFilePath, { flags: 'a' });
    } catch {
      // Recover stream if rotation failed on Windows file lock
      if (!fileStream && logFilePath) {
        try {
          fileStream = fs.createWriteStream(logFilePath, { flags: 'a' });
        } catch {
          // Do not crash application on log rotation failure
        }
      }
    }
  };

  const pendingWrites = new Set<Promise<unknown>>();

  const persistActivity = (
    level: 'debug' | 'info' | 'warn' | 'error',
    category: string,
    message: string,
    metadata?: Record<string, unknown>,
    entity?: { type: string; id: string }
  ) => {
    if (!options.db || level === 'debug') return;
    const safeMsg = redactSecretsInString(message);
    const safeMeta = metadata ? redactSecretsInObject(metadata) : null;
    const p = Promise.resolve(
      options.db
        .insert(activityLogs)
        .values({
          id: crypto.randomUUID(),
          level,
          category,
          message: safeMsg,
          entityType: entity?.type ?? null,
          entityId: entity?.id ?? null,
          metadataJson: safeMeta ? JSON.stringify(safeMeta) : null,
          createdAt: new Date().toISOString(),
        })
        .catch(() => {
          // Logging sink must never throw unhandled rejections
        })
    ).finally(() => {
      pendingWrites.delete(p);
    });
    pendingWrites.add(p);
  };

  return {
    debug(category, message, metadata) {
      pinoLogger.debug(
        { category, ...(metadata ? redactSecretsInObject(metadata) : {}) },
        redactSecretsInString(message)
      );
    },
    info(category, message, metadata, entity) {
      rotateLogsIfNeeded();
      pinoLogger.info(
        { category, ...(metadata ? redactSecretsInObject(metadata) : {}) },
        redactSecretsInString(message)
      );
      persistActivity('info', category, message, metadata, entity);
    },
    warn(category, message, metadata, entity) {
      rotateLogsIfNeeded();
      pinoLogger.warn(
        { category, ...(metadata ? redactSecretsInObject(metadata) : {}) },
        redactSecretsInString(message)
      );
      persistActivity('warn', category, message, metadata, entity);
    },
    error(category, message, metadata, entity) {
      rotateLogsIfNeeded();
      pinoLogger.error(
        { category, ...(metadata ? redactSecretsInObject(metadata) : {}) },
        redactSecretsInString(message)
      );
      persistActivity('error', category, message, metadata, entity);
    },
    async listActivityLogs(filters = {}) {
      if (!options.db) return [];
      const conditions = [];
      if (filters.level && filters.level !== 'all') {
        conditions.push(eq(activityLogs.level, filters.level));
      }
      if (filters.category && filters.category !== 'all') {
        conditions.push(eq(activityLogs.category, filters.category));
      }
      const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
      const rows =
        conditions.length > 0
          ? await options.db
              .select()
              .from(activityLogs)
              .where(and(...conditions))
              .orderBy(desc(activityLogs.createdAt))
              .limit(limit)
          : await options.db
              .select()
              .from(activityLogs)
              .orderBy(desc(activityLogs.createdAt))
              .limit(limit);

      return rows.map((row) => ({
        id: row.id,
        level: row.level as ActivityLogDTO['level'],
        category: row.category,
        message: row.message,
        entityType: row.entityType,
        entityId: row.entityId,
        metadata: row.metadataJson ? (JSON.parse(row.metadataJson) as Record<string, unknown>) : null,
        createdAt: row.createdAt,
      }));
    },
    async pruneOldLogs(pruneOpts = {}) {
      if (!options.db) return 0;
      const maxRows = Math.max(100, pruneOpts.maxRows ?? 5000);
      const maxAgeDays = Math.max(1, pruneOpts.maxAgeDays ?? 30);
      const cutoffIso = new Date(Date.now() - maxAgeDays * 24 * 60 * 60 * 1000).toISOString();

      let deleted = 0;
      const aged = await options.db
        .delete(activityLogs)
        .where(lt(activityLogs.createdAt, cutoffIso))
        .returning({ id: activityLogs.id });
      deleted += aged.length;

      const countRes = await options.db
        .select({ count: sql<number>`count(*)` })
        .from(activityLogs);
      const total = Number(countRes[0]?.count ?? 0);

      if (total > maxRows) {
        const boundary = await options.db
          .select({ createdAt: activityLogs.createdAt })
          .from(activityLogs)
          .orderBy(desc(activityLogs.createdAt))
          .limit(1)
          .offset(maxRows);
        if (boundary[0]) {
          const overflow = await options.db
            .delete(activityLogs)
            .where(lte(activityLogs.createdAt, boundary[0].createdAt))
            .returning({ id: activityLogs.id });
          deleted += overflow.length;
        }
      }
      return deleted;
    },
    rotateLogsIfNeeded,
    async flush() {
      if (pendingWrites.size > 0) {
        await Promise.allSettled(Array.from(pendingWrites));
      }
      if (fileStream) {
        const active = fileStream;
        fileStream = null;
        await new Promise<void>((resolve) => {
          active.end(() => resolve());
        });
      }
    },
  };
}
