import crypto from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AppRuntime } from '../container';

export interface InternalApiServer {
  address: string | null;
  port: number | null;
  authToken: string;
  start(port: number): Promise<string | null>;
  restart(port: number): Promise<string | null>;
  stop(): Promise<void>;
}

/**
 * Localhost-only Fastify integration & internal service backed by AppRuntime.
 * - Exposes ONLY minimal public integration routes when tunneled via Cloudflare Tunnel:
 *     GET  /health
 *     GET  /api/webhooks/instagram        (and /api/webhooks/meta/instagram alias)
 *     POST /api/webhooks/instagram        (and /api/webhooks/meta/instagram alias)
 *     GET  /api/auth/meta/instagram/callback
 *     POST /api/webhooks/zernio           (TikTok Zernio webhook, preserved)
 * - Internal `/api/v1/*` routes are strictly localhost-only and require a per-session Bearer token.
 */
export function createInternalApiServer(runtime: AppRuntime): InternalApiServer {
  let server: FastifyInstance | null = null;
  let boundAddress: string | null = null;
  let boundPort: number | null = null;
  const authToken = crypto.randomBytes(24).toString('hex');

  const handleMetaWebhookGet = async (
    request: { query: unknown },
    reply: { code: (c: number) => { type: (t: string) => { send: (b: unknown) => unknown }; send: (b: unknown) => unknown } }
  ) => {
    const q = (request.query && typeof request.query === 'object' ? request.query : {}) as Record<string, unknown>;
    const check = await runtime.metaInstagram.verifyWebhookChallenge({
      mode: typeof q['hub.mode'] === 'string' ? q['hub.mode'] : undefined,
      verifyToken: typeof q['hub.verify_token'] === 'string' ? q['hub.verify_token'] : undefined,
      challenge: typeof q['hub.challenge'] === 'string' ? q['hub.challenge'] : undefined,
    });
    if (!check.ok || !check.challenge) {
      return reply.code(403).send('Forbidden');
    }
    return reply.code(200).type('text/plain; charset=utf-8').send(check.challenge);
  };

  const handleMetaWebhookPost = async (
    request: { body: unknown; headers: Record<string, unknown> },
    reply: { code: (c: number) => { send: (b: unknown) => unknown } }
  ) => {
    const payload = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
    const rawBody = (request as unknown as { rawBody?: string }).rawBody ?? JSON.stringify(payload);
    const sig =
      typeof request.headers['x-hub-signature-256'] === 'string'
        ? request.headers['x-hub-signature-256']
        : undefined;
    const res = await runtime.metaInstagram.handleWebhookEvent({
      rawBody,
      signatureHeader: sig,
      payload,
    });
    if (!res.accepted) {
      return reply.code(403).send({ ok: false, error: res.reason ?? 'Invalid webhook signature' });
    }
    return reply.code(200).send({
      ok: true,
      processed: res.processed,
      duplicates: res.duplicates,
      ignoredUnauthorized: res.ignoredUnauthorized,
    });
  };

  const startServer = async (port: number): Promise<string | null> => {
    if (server) return boundAddress;
    server = Fastify({ logger: false });

    // Preserve exact raw UTF-8 JSON body for HMAC-SHA256 webhook signature verification
    server.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
      const raw = typeof body === 'string' ? body : body.toString('utf8');
      (req as unknown as { rawBody?: string }).rawBody = raw;
      try {
        done(null, raw ? JSON.parse(raw) : {});
      } catch (err) {
        done(err as Error, undefined);
      }
    });

    server.addHook('onRequest', async (request, reply) => {
      const urlPath = request.url.split('?')[0] ?? request.url;
      const isTunneled = Boolean(request.headers['cf-connecting-ip'] || request.headers['x-forwarded-for']);
      const isAllowedPublicRoute =
        urlPath === '/health' ||
        urlPath === '/api/webhooks/instagram' ||
        urlPath === '/api/webhooks/meta/instagram' ||
        urlPath === '/api/auth/meta/instagram/callback' ||
        urlPath === '/api/webhooks/zernio';

      if (isTunneled && !isAllowedPublicRoute) {
        return reply
          .code(403)
          .send({ error: 'External tunnel access is restricted to health, webhook, and OAuth callback routes.' });
      }
      if (urlPath.startsWith('/api/v1/')) {
        const authHeader = request.headers.authorization ?? '';
        if (authHeader !== `Bearer ${authToken}`) {
          return reply.code(401).send({ error: 'Unauthorized local API request' });
        }
      }
    });

    // Minimal public health check — never exposes secrets, DB credentials, or internal configuration
    server.get('/health', async () => {
      return {
        status: 'ok',
        service: 'socialscout-integration',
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
      const rawBody = (request as unknown as { rawBody?: string }).rawBody ?? JSON.stringify(payload);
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

    // Official Meta Instagram Webhook Verification Handshake (GET) + Event Receiver (POST)
    server.get('/api/webhooks/instagram', handleMetaWebhookGet);
    server.post('/api/webhooks/instagram', handleMetaWebhookPost);
    // Backward-compatible alias
    server.get('/api/webhooks/meta/instagram', handleMetaWebhookGet);
    server.post('/api/webhooks/meta/instagram', handleMetaWebhookPost);

    // Official Meta Instagram Unified Login OAuth Callback (server-side code exchange; never leaks tokens)
    server.get('/api/auth/meta/instagram/callback', async (request, reply) => {
      const q = (request.query && typeof request.query === 'object' ? request.query : {}) as Record<string, unknown>;
      const errorMsg = typeof q.error_description === 'string' ? q.error_description : typeof q.error === 'string' ? q.error : null;
      if (errorMsg) {
        const safeErr = errorMsg.replace(/[<>&]/g, '');
        return reply
          .code(400)
          .type('text/html; charset=utf-8')
          .send(`<html><body style="font-family:sans-serif;padding:32px;background:#111;color:#eee"><h2>Instagram Connection Cancelled</h2><p>${safeErr || 'Authorization was cancelled in Meta.'}</p><p>Return to SocialScout to retry connecting with Meta.</p></body></html>`);
      }
      const code = typeof q.code === 'string' ? q.code : '';
      const state = typeof q.state === 'string' ? q.state : '';
      try {
        const out = await runtime.metaInstagram.handleOAuthCallback({ code, state });
        const message = out.requiresAccountSelection
          ? 'Authorization received! Return to SocialScout to choose which Instagram Professional account to connect.'
          : `Connected @${out.account.username ?? out.account.instagramAccountId} via Meta Unified Login! You can close this tab and return to SocialScout.`;
        return reply
          .code(200)
          .type('text/html; charset=utf-8')
          .send(`<html><body style="font-family:sans-serif;padding:32px;background:#111;color:#eee"><h2>SocialScout — Instagram Connected</h2><p>${message}</p></body></html>`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Authorization failed';
        return reply
          .code(400)
          .type('text/html; charset=utf-8')
          .send(`<html><body style="font-family:sans-serif;padding:32px;background:#111;color:#eee"><h2>Instagram Connection Error</h2><p>${msg.replace(/[<>&]/g, '')}</p><p>Return to SocialScout to check your Meta configuration and try again.</p></body></html>`);
      }
    });

    try {
      boundAddress = await server.listen({ host: '127.0.0.1', port });
      boundPort = port;
      runtime.logger.info('internal-api', `SocialScout integration server listening on ${boundAddress}`);
      return boundAddress;
    } catch (err) {
      runtime.logger.warn(
        'internal-api',
        `Could not bind SocialScout integration server on port ${port}: ${err instanceof Error ? err.message : String(err)}`
      );
      await server.close().catch(() => {});
      server = null;
      boundAddress = null;
      boundPort = null;
      return null;
    }
  };

  const stopServer = async (): Promise<void> => {
    if (!server) return;
    await server.close().catch(() => {});
    server = null;
    boundAddress = null;
    boundPort = null;
  };

  return {
    get address() {
      return boundAddress;
    },
    get port() {
      return boundPort;
    },
    get authToken() {
      return authToken;
    },
    start: startServer,
    async restart(port: number): Promise<string | null> {
      await stopServer();
      return startServer(port);
    },
    stop: stopServer,
  };
}
