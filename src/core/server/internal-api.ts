import crypto from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AppRuntime } from '../container';

export interface InternalApiServer {
  address: string | null;
  authToken: string;
  start(port: number): Promise<string | null>;
  stop(): Promise<void>;
}

/**
 * Localhost-only Fastify internal service providing health, metrics, and SaaS-compatible
 * REST endpoints backed by the exact same Electron-independent AppRuntime container.
 * `/api/v1/*` routes are protected by a per-session random Bearer token.
 */
export function createInternalApiServer(runtime: AppRuntime): InternalApiServer {
  let server: FastifyInstance | null = null;
  let boundAddress: string | null = null;
  const authToken = crypto.randomBytes(24).toString('hex');

  return {
    get address() {
      return boundAddress;
    },
    get authToken() {
      return authToken;
    },
    async start(port: number): Promise<string | null> {
      if (server) return boundAddress;
      server = Fastify({ logger: false });

      server.addHook('onRequest', async (request, reply) => {
        const isTunneled = Boolean(request.headers['cf-connecting-ip'] || request.headers['x-forwarded-for']);
        if (isTunneled && !request.url.startsWith('/api/webhooks/zernio')) {
          return reply.code(403).send({ error: 'External tunnel access is restricted to /api/webhooks/zernio' });
        }
        if (request.url.startsWith('/api/v1/')) {
          const authHeader = request.headers.authorization ?? '';
          if (authHeader !== `Bearer ${authToken}`) {
            return reply.code(401).send({ error: 'Unauthorized local API request' });
          }
        }
      });

      server.get('/health', async () => {
        const db = await runtime.dbCtx.checkHealth();
        return {
          status: db.ok ? 'ok' : 'degraded',
          orchestratorMode: runtime.orchestrator.getMode(),
          database: db,
          timestamp: new Date().toISOString(),
        };
      });

      server.get('/api/v1/dashboard', async () => {
        return runtime.analytics.getDashboardSnapshot();
      });

      server.get('/api/v1/usage', async () => {
        return runtime.aiUsage.getSummary();
      });

      server.get('/api/v1/diagnostics', async () => {
        return runtime.supervisor.getDiagnostics();
      });

      server.post('/api/webhooks/zernio', async (request, reply) => {
        const payload = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
        const rawBody = JSON.stringify(payload);
        const eventId = String(
          request.headers['x-zernio-event-id'] ?? payload.id ?? payload.eventId ?? crypto.randomUUID()
        );
        const eventType = String(
          request.headers['x-zernio-event'] ?? payload.event ?? payload.type ?? 'unknown'
        );
        const signature = typeof request.headers['x-zernio-signature'] === 'string'
          ? request.headers['x-zernio-signature']
          : undefined;
        const secret = process.env.ZERNIO_WEBHOOK_SECRET || undefined;

        const res = await runtime.unifiedInbox.handleWebhookEvent({
          eventId,
          eventType,
          rawBody,
          signature,
          secret,
          payload,
        });

        if (!res.accepted) {
          return reply.code(401).send({ ok: false, error: res.reason ?? 'Unauthorized webhook' });
        }
        return reply.code(200).send({ ok: true, duplicate: Boolean(res.duplicate) });
      });

      try {
        boundAddress = await server.listen({ host: '127.0.0.1', port });
        runtime.logger.info('internal-api', `Internal Fastify service listening on ${boundAddress}`);
        return boundAddress;
      } catch (err) {
        runtime.logger.warn(
          'internal-api',
          `Could not bind internal Fastify API on port ${port}: ${err instanceof Error ? err.message : String(err)}`
        );
        await server.close().catch(() => {});
        server = null;
        boundAddress = null;
        return null;
      }
    },
    async stop(): Promise<void> {
      if (!server) return;
      await server.close().catch(() => {});
      server = null;
      boundAddress = null;
    },
  };
}
