import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { createAppRuntime } from '@core/container';
import { investigateBusinessWebsite } from '@core/auditing/website-investigator';
import {
  qualifyLeadPhase4,
  type Phase4CandidateInput,
} from '@core/scoring/phase4-qualifier';
import { safeRemoveDir } from './helpers';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function startServer(
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void,
  fixedPort?: number
): Promise<{ url: string; port: number; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf8'), res));
  });
  await new Promise<void>((resolve) => server.listen(fixedPort ?? 0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanups.push(close);
  return { url: `http://127.0.0.1:${addr.port}`, port: addr.port, close };
}

describe('Phase 04 — FreeLLMAPI Intelligence, Website Investigation & Lead Qualification', () => {
  it('verifies all 7 website classifications, SSRF guards, AI hallucination blocking, gateway restart, allowance exhaustion, and calibrated precision', async () => {
    // 1. Real local HTTP servers for website investigation accuracy & SSRF redirect testing
    const siteServer = await startServer((req, _body, res) => {
      if (req.url === '/owned-salon') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(
          '<html><head><title>Velvet Glow Salon Austin</title><meta name="viewport" content="width=device-width"></head><body><h1>Velvet Glow Salon</h1><p>Austin TX - Call 512-555-0199 to book online.</p></body></html>'
        );
        return;
      }
      if (req.url === '/parked-domain') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><head><title>Domain For Sale</title></head><body>Buy this domain today!</body></html>');
        return;
      }
      if (req.url === '/redirect-linktree') {
        res.writeHead(302, { Location: 'https://linktr.ee/glowsalon' });
        res.end();
        return;
      }
      if (req.url === '/redirect-ssrf') {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
        return;
      }
      res.writeHead(503);
      res.end('Service Unavailable');
    });

    // Website classification checks
    const confirmedSite = await investigateBusinessWebsite({
      businessName: 'Velvet Glow Salon',
      country: 'US',
      city: 'Austin',
      publicPhone: '+1-512-555-0199',
      listedWebsiteUrl: `${siteServer.url}/owned-salon`,
      allowLocalhostForTest: true,
    });
    expect(confirmedSite.classification).toBe('independent_website_confirmed');
    expect(confirmedSite.ownershipConfidence).toBeGreaterThanOrEqual(70);
    expect(confirmedSite.hasBookingSignals).toBe(true);

    const uncertainSite = await investigateBusinessWebsite({
      businessName: 'Velvet Glow Salon',
      country: 'US',
      city: 'Austin',
      listedWebsiteUrl: `${siteServer.url}/parked-domain`,
      allowLocalhostForTest: true,
    });
    expect(uncertainSite.classification).toBe('website_ownership_uncertain');

    const linkBioDirect = await investigateBusinessWebsite({
      businessName: 'Glow Spa',
      country: 'US',
      city: 'Miami',
      bioLinks: ['https://linktr.ee/glowspa'],
    });
    expect(linkBioDirect.classification).toBe('link_in_bio_only');

    const linkBioRedirect = await investigateBusinessWebsite({
      businessName: 'Glow Spa',
      country: 'US',
      city: 'Miami',
      listedWebsiteUrl: `${siteServer.url}/redirect-linktree`,
      allowLocalhostForTest: true,
    });
    expect(linkBioRedirect.classification).toBe('link_in_bio_only');

    const socialOnly = await investigateBusinessWebsite({
      businessName: 'Soho Nails',
      country: 'UK',
      city: 'London',
      bioLinks: ['https://instagram.com/sohonailslondon'],
    });
    expect(socialOnly.classification).toBe('social_media_only');

    const unavailableSite = await investigateBusinessWebsite({
      businessName: 'Broken Site Barber',
      country: 'AU',
      city: 'Sydney',
      listedWebsiteUrl: `${siteServer.url}/down`,
      allowLocalhostForTest: true,
    });
    expect(unavailableSite.classification).toBe('existing_website_unavailable');

    const noSiteFound = await investigateBusinessWebsite({
      businessName: 'No Site Studio',
      country: 'CA',
      city: 'Toronto',
      listingChecked: true,
    });
    expect(noSiteFound.classification).toBe('no_independent_website_found');

    const incompleteSite = await investigateBusinessWebsite({
      businessName: 'Unchecked Studio',
      country: 'AE',
      city: 'Dubai',
      listingChecked: false,
    });
    expect(incompleteSite.classification).toBe('investigation_incomplete');

    // Website SSRF security protection (blocks metadata IP & redirect to metadata IP)
    const ssrfDirect = await investigateBusinessWebsite({
      businessName: 'Evil Corp',
      country: 'US',
      listedWebsiteUrl: 'http://169.254.169.254/latest/meta-data/',
    });
    expect(ssrfDirect.blockedReason).toBeTruthy();

    const ssrfRedirect = await investigateBusinessWebsite({
      businessName: 'Redirect Evil',
      country: 'US',
      listedWebsiteUrl: `${siteServer.url}/redirect-ssrf`,
      allowLocalhostForTest: true,
    });
    expect(ssrfRedirect.blockedReason).toBeTruthy();

    // 2. Mock FreeLLMAPI + Trap Paid Provider (must NEVER be called in free_only mode!)
    let freeAiMode: 'normal' | 'invalid_json' | 'hallucinate_approve' = 'normal';
    let premiumCalls = 0;
    let totalTokensObserved = 0;

    const makeFreeHandler = (
      req: http.IncomingMessage,
      body: string,
      res: http.ServerResponse
    ) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'auto' }, { id: 'llama-3.3-70b-free' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        if (freeAiMode === 'invalid_json') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'bad-json',
              model: 'llama-3.3-70b-free',
              choices: [{ message: { role: 'assistant', content: 'NOT VALID JSON AT ALL' } }],
              usage: { prompt_tokens: 90, completion_tokens: 15, total_tokens: 105 },
            })
          );
          return;
        }
        const parsed = JSON.parse(body || '{}') as {
          messages?: Array<{ role: string; content: string }>;
        };
        const prompt = parsed.messages?.find((m) => m.role === 'user')?.content ?? '';

        let resultObj: unknown;
        if (freeAiMode === 'hallucinate_approve') {
          resultObj = {
            isGenuineBusiness: true,
            authenticityScore: 99,
            category: 'Salons',
            hasBusinessOperationsEvidence: true,
            promoteToLeads: true,
            reason: 'Hallucinated approval',
          };
        } else if (prompt.includes('meme_page_fake')) {
          resultObj = {
            isGenuineBusiness: false,
            authenticityScore: 15,
            category: 'Entertainment',
            hasBusinessOperationsEvidence: false,
            promoteToLeads: false,
            reason: 'Entertainment page with no local salon services.',
          };
        } else {
          resultObj = {
            isGenuineBusiness: true,
            authenticityScore: 92,
            category: 'Salons',
            hasBusinessOperationsEvidence: true,
            promoteToLeads: true,
            reason: 'Active local salon posting client results, hours, and booking requests.',
          };
        }

        totalTokensObserved += 160;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'free-ok',
            model: 'llama-3.3-70b-free',
            choices: [{ message: { role: 'assistant', content: JSON.stringify(resultObj) } }],
            usage: { prompt_tokens: 105, completion_tokens: 55, total_tokens: 160 },
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    };

    let freeServer = await startServer(makeFreeHandler);
    const trapPremium = await startServer((req, _body, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-4o' }] }));
        return;
      }
      premiumCalls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{}' } }] }));
    });

    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socialscout-p4-'));
    cleanups.push(() => safeRemoveDir(dataDir));

    const rt = await createAppRuntime({
      dataDir,
      silentLogs: true,
      startInternalApi: false,
      autoStartOrchestrator: false,
    });
    cleanups.push(() => rt.shutdown());

    const freeConn = await rt.aiRegistry.createConnection({
      providerType: 'freellmapi',
      name: 'FreeLLMAPI Desktop',
      authMethod: 'api_key',
      apiKey: 'freellmapi-p4-key',
      baseUrl: `${freeServer.url}/v1`,
      defaultModel: 'auto',
      enabled: true,
      requestTimeoutMs: 5000,
      maxOutputTokens: 512,
      dailyRequestBudget: 35000,
      monthlyTokenBudget: 2000000,
      rateLimitRpm: 60,
      quotaResetHourUtc: 0,
      allowPremiumRouting: false,
    });
    await rt.aiRegistry.testConnection(freeConn.id);

    const paidConn = await rt.aiRegistry.createConnection({
      providerType: 'chatgpt_api',
      name: 'Paid Trap',
      authMethod: 'api_key',
      apiKey: 'sk-trap',
      baseUrl: `${trapPremium.url}/v1`,
      defaultModel: 'gpt-4o',
      enabled: true,
      requestTimeoutMs: 5000,
      maxOutputTokens: 512,
      dailyRequestBudget: 100,
      monthlyTokenBudget: 100000,
      rateLimitRpm: 60,
      quotaResetHourUtc: 0,
      allowPremiumRouting: true,
    });
    await rt.aiRegistry.testConnection(paidConn.id);

    // 3. AI Hallucination Prevention: even when AI tries to approve a low-follower or confirmed-website business,
    // mandatory deterministic eligibility MUST reject with 0 AI tokens!
    freeAiMode = 'hallucinate_approve';
    const hallucinationBlocked = await qualifyLeadPhase4(
      {
        handle: 'tiny_salon',
        platform: 'instagram',
        displayName: 'Tiny Salon',
        bio: 'Haircuts in Austin',
        country: 'US',
        city: 'Austin',
        categoryHint: 'Salons',
        followerCount: 35,
        recentPostCaptions: ['Cut today'],
        lastPostDaysAgo: 2,
        websiteInvestigation: noSiteFound,
      },
      rt.freeIntelligence
    );
    expect(hallucinationBlocked.outcome).toBe('rejected');
    expect(hallucinationBlocked.tokensUsed).toBe(0);

    const confirmedSiteBlocked = await qualifyLeadPhase4(
      {
        handle: 'already_has_web',
        platform: 'instagram',
        displayName: 'Velvet Glow Salon',
        bio: 'Austin Salon',
        country: 'US',
        city: 'Austin',
        categoryHint: 'Salons',
        followerCount: 800,
        recentPostCaptions: ['Fresh balayage'],
        lastPostDaysAgo: 2,
        websiteInvestigation: confirmedSite,
      },
      rt.freeIntelligence
    );
    expect(confirmedSiteBlocked.outcome).toBe('rejected');
    expect(confirmedSiteBlocked.tokensUsed).toBe(0);

    // 4. Invalid AI JSON response -> held as `pending_verification` (never promoted!)
    freeAiMode = 'invalid_json';
    const invalidAiRes = await qualifyLeadPhase4(
      {
        handle: 'bad_json_salon',
        platform: 'instagram',
        displayName: 'Bad JSON Salon',
        bio: 'Austin nails',
        country: 'US',
        city: 'Austin',
        categoryHint: 'Salons',
        followerCount: 500,
        recentPostCaptions: ['Gel manicure'],
        lastPostDaysAgo: 3,
        publicEmail: 'hello@badjson.example',
        websiteInvestigation: noSiteFound,
      },
      rt.freeIntelligence
    );
    expect(invalidAiRes.outcome).toBe('pending_verification');

    // 5. Calibrated Real-Sample Validation Batch (measuring precision, uncertainty, and token usage)
    freeAiMode = 'normal';
    const validationSamples: Array<{
      expectedQualified: boolean;
      candidate: Phase4CandidateInput;
    }> = [
      {
        expectedQualified: true,
        candidate: {
          handle: 'austin_bloom_salon',
          platform: 'instagram',
          displayName: 'Austin Bloom Salon',
          bio: 'Walk-ins & DM bookings | South Austin',
          country: 'US',
          city: 'Austin',
          categoryHint: 'Salons',
          followerCount: 620,
          recentPostCaptions: ['Blonde balayage transformation'],
          lastPostDaysAgo: 2,
          publicEmail: 'book@austinbloom.example',
          publicPhone: '+1-512-555-0144',
          websiteInvestigation: linkBioDirect,
        },
      },
      {
        expectedQualified: true,
        candidate: {
          handle: 'soho_nails_uk',
          platform: 'instagram',
          displayName: 'Soho Nails Studio',
          bio: 'BIAB & gel nails in Soho London',
          country: 'UK',
          city: 'London',
          categoryHint: 'Nail salons',
          followerCount: 480,
          recentPostCaptions: ['Autumn nail set'],
          lastPostDaysAgo: 4,
          publicPhone: '+44-20-7946-0112',
          websiteInvestigation: socialOnly,
        },
      },
      {
        expectedQualified: false,
        candidate: {
          handle: 'meme_page_fake',
          platform: 'instagram',
          displayName: 'Austin Hair Memes',
          bio: 'Daily funny hair memes',
          country: 'US',
          city: 'Austin',
          categoryHint: 'Salons',
          followerCount: 9500,
          recentPostCaptions: ['When the stylist cuts too much'],
          lastPostDaysAgo: 1,
          websiteInvestigation: noSiteFound,
        },
      },
      {
        expectedQualified: false,
        candidate: {
          handle: 'uncertain_domain_spa',
          platform: 'instagram',
          displayName: 'Uncertain Domain Spa',
          bio: 'Toronto wellness spa',
          country: 'CA',
          city: 'Toronto',
          categoryHint: 'Spas',
          followerCount: 400,
          recentPostCaptions: ['Massage openings'],
          lastPostDaysAgo: 3,
          websiteInvestigation: uncertainSite,
        },
      },
    ];

    let truePositives = 0;
    let falsePositives = 0;
    let uncertainCount = 0;

    for (const sample of validationSamples) {
      const dec = await qualifyLeadPhase4(sample.candidate, rt.freeIntelligence);
      if (dec.outcome === 'qualified') {
        expect(dec.score.totalScore).toBeGreaterThanOrEqual(80);
        if (sample.expectedQualified) truePositives += 1;
        else falsePositives += 1;
      } else if (dec.outcome === 'pending_verification') {
        uncertainCount += 1;
      }
    }

    const precision = truePositives / Math.max(1, truePositives + falsePositives);
    expect(precision).toBe(1);
    expect(truePositives).toBe(2);
    expect(falsePositives).toBe(0);
    expect(uncertainCount).toBe(1);

    // 6. Gateway Restart & Recovery Verification
    const savedPort = freeServer.port;
    await freeServer.close();
    freeServer = await startServer(makeFreeHandler, savedPort);

    const postRestart = await qualifyLeadPhase4(
      {
        handle: 'dubai_marina_spa',
        platform: 'instagram',
        displayName: 'Dubai Marina Spa',
        bio: 'Luxury massage & facials in Dubai Marina',
        country: 'AE',
        city: 'Dubai',
        categoryHint: 'Spas',
        followerCount: 740,
        recentPostCaptions: ['Weekend spa offer'],
        lastPostDaysAgo: 1,
        publicEmail: 'concierge@dubaimarinaspa.example',
        websiteInvestigation: noSiteFound,
      },
      rt.freeIntelligence
    );
    expect(postRestart.outcome, JSON.stringify(postRestart.evidenceReasons)).toBe('qualified');
    expect(postRestart.score.totalScore).toBeGreaterThanOrEqual(80);

    // 7. Exhaustion of all free allowances -> candidate preserved as `postponed_ai_unavailable` (NOT discarded!)
    await rt.aiRegistry.updateConnection({ id: freeConn.id, dailyRequestBudget: 1 });
    const exhaustedRes = await qualifyLeadPhase4(
      {
        handle: 'preserved_when_exhausted',
        platform: 'instagram',
        displayName: 'Preserved Salon',
        bio: 'Hair studio in Sydney',
        country: 'AU',
        city: 'Sydney',
        categoryHint: 'Salons',
        followerCount: 510,
        recentPostCaptions: ['New balayage slot'],
        lastPostDaysAgo: 2,
        websiteInvestigation: noSiteFound,
      },
      rt.freeIntelligence
    );
    expect(exhaustedRes.outcome).toBe('postponed_ai_unavailable');
    expect(exhaustedRes.postponeUntilIso).toBeTruthy();

    // Absolute guarantee: ZERO paid/premium AI calls in Free Only mode
    expect(premiumCalls).toBe(0);
    console.log(
      JSON.stringify({
        phase4Calibration: {
          samplesEvaluated: validationSamples.length,
          precisionPct: Math.round(precision * 100),
          truePositives,
          falsePositives,
          uncertainHeld: uncertainCount,
          observedTokensTotal: totalTokensObserved,
          premiumCalls,
        },
      })
    );
  });
});
