import crypto from 'node:crypto';
import { eq, desc } from 'drizzle-orm';
import type { AppDatabase } from '../database/client';
import { businesses, businessContacts, leads, websiteAudits, leadScores } from '../database/schema';
import { normalizeWebsiteUrl } from '../security/url-guard';
import type { AppLogger } from '../logging/logger';
import type { BusinessDTO, LeadDTO, WebsiteAuditDTO } from '../../shared/types';
import {
  createBusinessSchema,
  importCsvBusinessesSchema,
  type CreateBusinessInput,
  type ImportCsvBusinessesInput,
} from '../../shared/schemas';

export interface DiscoverySourceAdapter {
  readonly sourceId: string;
  readonly displayName: string;
  readonly description: string;
  readonly requiresAuthorization: boolean;
  discover(input: unknown): Promise<CreateBusinessInput[]>;
}

export function normalizeCountryCode(raw: string): string {
  const cleaned = raw.trim().toUpperCase();
  if (['US', 'USA', 'UNITED STATES', 'UNITED STATES OF AMERICA'].includes(cleaned)) return 'US';
  if (['UK', 'GB', 'GBR', 'UNITED KINGDOM', 'GREAT BRITAIN', 'ENGLAND'].includes(cleaned)) return 'UK';
  if (['AU', 'AUS', 'AUSTRALIA'].includes(cleaned)) return 'AU';
  if (['CA', 'CAN', 'CANADA'].includes(cleaned)) return 'CA';
  if (['AE', 'UAE', 'ARE', 'UNITED ARAB EMIRATES', 'DUBAI'].includes(cleaned)) return 'AE';
  return cleaned.slice(0, 40);
}

export function normalizeBusinessName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ');
}

export function computeBusinessDedupeKey(input: {
  normalizedName: string;
  country: string;
  city?: string | null;
  normalizedDomain?: string | null;
}): string {
  if (input.normalizedDomain) {
    return `domain:${input.normalizedDomain}`;
  }
  const cityPart = (input.city ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  return `name:${input.normalizedName}|${input.country}|${cityPart}`;
}

/**
 * RFC-4180 compliant CSV parser supporting quoted fields, embedded commas, and CRLF/LF.
 */
export function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    const next = csvText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.length > 0));
}

export class CsvDiscoveryAdapter implements DiscoverySourceAdapter {
  readonly sourceId = 'csv_import';
  readonly displayName = 'CSV File Import';
  readonly description = 'Import structured business lists from user-provided CSV files.';
  readonly requiresAuthorization = false;

  async discover(input: { csvText: string; discoverySource?: string }): Promise<CreateBusinessInput[]> {
    const rows = parseCsvRows(input.csvText);
    if (rows.length < 2) return [];
    const headers = rows[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));

    const findCol = (aliases: string[]): number =>
      headers.findIndex((h) => aliases.includes(h));

    const nameIdx = findCol(['name', 'businessname', 'company', 'business']);
    const countryIdx = findCol(['country', 'countrycode']);
    const cityIdx = findCol(['city', 'town', 'location']);
    const industryIdx = findCol(['industry', 'category', 'niche']);
    const websiteIdx = findCol(['website', 'websiteurl', 'url', 'domain']);
    const emailIdx = findCol(['email', 'publicemail', 'businessemail']);
    const phoneIdx = findCol(['phone', 'publicphone', 'businessphone', 'telephone']);
    const igIdx = findCol(['instagram', 'instagramurl', 'ig']);
    const ttIdx = findCol(['tiktok', 'tiktokurl']);

    if (nameIdx < 0) {
      throw new Error('CSV must include a "name" or "business_name" header column');
    }

    const out: CreateBusinessInput[] = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const name = r[nameIdx] ?? '';
      if (!name) continue;
      out.push({
        name,
        country: (countryIdx >= 0 ? r[countryIdx] : '') || 'US',
        city: cityIdx >= 0 ? r[cityIdx] || null : null,
        industry: (industryIdx >= 0 ? r[industryIdx] : '') || 'General Local Business',
        websiteUrl: websiteIdx >= 0 ? r[websiteIdx] || null : null,
        publicEmail: emailIdx >= 0 ? r[emailIdx] || null : null,
        publicPhone: phoneIdx >= 0 ? r[phoneIdx] || null : null,
        instagramUrl: igIdx >= 0 ? r[igIdx] || null : null,
        tiktokUrl: ttIdx >= 0 ? r[ttIdx] || null : null,
        discoverySource: input.discoverySource ?? 'csv_import',
      });
    }
    return out;
  }
}

export class BusinessDiscoveryService {
  private readonly adapters = new Map<string, DiscoverySourceAdapter>();
  private onBusinessCreatedHook?: (businessId: string) => Promise<void>;

  constructor(
    private readonly db: AppDatabase,
    private readonly logger: AppLogger
  ) {
    this.registerAdapter(new CsvDiscoveryAdapter());
  }

  setOnBusinessCreated(hook: (businessId: string) => Promise<void>): void {
    this.onBusinessCreatedHook = hook;
  }

  registerAdapter(adapter: DiscoverySourceAdapter): void {
    this.adapters.set(adapter.sourceId, adapter);
  }

  listAdapters(): Array<{
    sourceId: string;
    displayName: string;
    description: string;
    requiresAuthorization: boolean;
  }> {
    return Array.from(this.adapters.values()).map((a) => ({
      sourceId: a.sourceId,
      displayName: a.displayName,
      description: a.description,
      requiresAuthorization: a.requiresAuthorization,
    }));
  }

  async createBusiness(
    rawInput: CreateBusinessInput,
    extra: {
      campaignId?: string | null;
      sourceReference?: string | null;
      address?: string | null;
      discoveredAt?: string;
      verificationConfidence?: number | null;
    } = {}
  ): Promise<{
    business: BusinessDTO;
    duplicate: boolean;
  }> {
    const input = createBusinessSchema.parse(rawInput);
    const country = normalizeCountryCode(input.country);
    const normalizedName = normalizeBusinessName(input.name);
    const { url: websiteUrl, domain: normalizedDomain } = normalizeWebsiteUrl(input.websiteUrl);
    const dedupeKey = computeBusinessDedupeKey({
      normalizedName,
      country,
      city: input.city,
      normalizedDomain,
    });

    // Check duplicate by dedupeKey OR by normalized domain OR by exact normalizedName+country+city
    const existingRows = await this.db
      .select()
      .from(businesses)
      .where(eq(businesses.dedupeKey, dedupeKey))
      .limit(1);

    let duplicateRow = existingRows[0] ?? null;
    if (!duplicateRow && normalizedDomain) {
      const byDomain = await this.db
        .select()
        .from(businesses)
        .where(eq(businesses.normalizedDomain, normalizedDomain))
        .limit(1);
      duplicateRow = byDomain[0] ?? null;
    }

    if (duplicateRow) {
      const dto = await this.getBusinessById(duplicateRow.id);
      return { business: dto!, duplicate: true };
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    await this.db.insert(businesses).values({
      id,
      name: input.name.trim(),
      normalizedName,
      country,
      city: input.city?.trim() || null,
      industry: input.industry.trim(),
      websiteUrl,
      normalizedDomain,
      publicEmail: input.publicEmail?.trim().toLowerCase() || null,
      publicPhone: input.publicPhone?.trim() || null,
      instagramUrl: input.instagramUrl?.trim() || null,
      tiktokUrl: input.tiktokUrl?.trim() || null,
      discoverySource: input.discoverySource,
      discoveredAt: extra.discoveredAt ?? now,
      campaignId: extra.campaignId ?? null,
      sourceReference: extra.sourceReference ?? null,
      address: extra.address ?? null,
      verificationConfidence: extra.verificationConfidence ?? null,
      verificationStatus: 'unverified',
      dedupeKey,
      createdAt: now,
      updatedAt: now,
    });

    // Insert contacts
    if (input.publicEmail?.trim()) {
      await this.db
        .insert(businessContacts)
        .values({
          id: crypto.randomUUID(),
          businessId: id,
          contactType: 'email',
          value: input.publicEmail.trim().toLowerCase(),
          source: input.discoverySource,
          verified: false,
          createdAt: now,
        })
        .onConflictDoNothing();
    }
    if (input.publicPhone?.trim()) {
      await this.db
        .insert(businessContacts)
        .values({
          id: crypto.randomUUID(),
          businessId: id,
          contactType: 'phone',
          value: input.publicPhone.trim(),
          source: input.discoverySource,
          verified: false,
          createdAt: now,
        })
        .onConflictDoNothing();
    }

    // Create associated Lead record
    await this.db.insert(leads).values({
      id: crypto.randomUUID(),
      businessId: id,
      stage: 'new',
      score: 0,
      createdAt: now,
      updatedAt: now,
    });

    if (this.onBusinessCreatedHook) {
      await this.onBusinessCreatedHook(id);
    }

    this.logger.info(
      'discovery',
      `Added business "${input.name}" (${country}, ${input.industry}) via ${input.discoverySource}`,
      { businessId: id, country, industry: input.industry },
      { type: 'business', id }
    );

    const dto = await this.getBusinessById(id);
    return { business: dto!, duplicate: false };
  }

  async importCsv(rawInput: ImportCsvBusinessesInput): Promise<{
    imported: number;
    duplicates: number;
    invalid: number;
    errors: string[];
  }> {
    const input = importCsvBusinessesSchema.parse(rawInput);
    const csvAdapter = this.adapters.get('csv_import') as CsvDiscoveryAdapter;
    const records = await csvAdapter.discover({
      csvText: input.csvText,
      discoverySource: input.discoverySource,
    });

    let imported = 0;
    let duplicates = 0;
    let invalid = 0;
    const errors: string[] = [];

    for (let i = 0; i < records.length; i++) {
      try {
        const res = await this.createBusiness(records[i]);
        if (res.duplicate) {
          duplicates += 1;
        } else {
          imported += 1;
        }
      } catch (err) {
        invalid += 1;
        errors.push(`Row ${i + 2}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    this.logger.info(
      'discovery',
      `CSV import finished: ${imported} imported, ${duplicates} duplicates skipped, ${invalid} invalid`,
      { imported, duplicates, invalid }
    );

    return { imported, duplicates, invalid, errors: errors.slice(0, 20) };
  }

  async getBusinessById(id: string): Promise<BusinessDTO | null> {
    const rows = await this.db.select().from(businesses).where(eq(businesses.id, id)).limit(1);
    const row = rows[0];
    if (!row) return null;

    const [auditRows, leadRows] = await Promise.all([
      this.db
        .select()
        .from(websiteAudits)
        .where(eq(websiteAudits.businessId, id))
        .orderBy(desc(websiteAudits.auditedAt))
        .limit(1),
      this.db.select().from(leads).where(eq(leads.businessId, id)).limit(1),
    ]);

    let latestAudit: WebsiteAuditDTO | null = null;
    if (auditRows[0]) {
      const a = auditRows[0];
      latestAudit = {
        id: a.id,
        businessId: a.businessId,
        url: a.url,
        auditEngine: a.auditEngine as WebsiteAuditDTO['auditEngine'],
        status: a.status as WebsiteAuditDTO['status'],
        httpStatus: a.httpStatus,
        isReachable: a.isReachable,
        hasHttps: a.hasHttps,
        hasMobileViewport: a.hasMobileViewport,
        responsiveIndicator: a.responsiveIndicator,
        pageTitle: a.pageTitle,
        metaDescription: a.metaDescription,
        brokenInternalLinksCount: a.brokenInternalLinksCount,
        checkedInternalLinksCount: a.checkedInternalLinksCount,
        hasContactInfo: a.hasContactInfo,
        hasBookingIndicator: a.hasBookingIndicator,
        accessibilityScore: a.accessibilityScore,
        performanceLoadMs: a.performanceLoadMs,
        findings: JSON.parse(a.findingsJson),
        screenshotPath: a.screenshotPath,
        auditedAt: a.auditedAt,
      };
    }

    let lead: LeadDTO | null = null;
    if (leadRows[0]) {
      const l = leadRows[0];
      const scoreRows = await this.db
        .select()
        .from(leadScores)
        .where(eq(leadScores.leadId, l.id))
        .orderBy(desc(leadScores.calculatedAt))
        .limit(1);
      lead = {
        id: l.id,
        businessId: l.businessId,
        businessName: row.name,
        country: row.country,
        city: row.city,
        industry: row.industry,
        websiteUrl: row.websiteUrl,
        stage: l.stage as LeadDTO['stage'],
        score: l.score,
        reasons: scoreRows[0] ? JSON.parse(scoreRows[0].reasonsJson) : [],
        aiSummary: l.aiSummary,
        createdAt: l.createdAt,
        updatedAt: l.updatedAt,
      };
    }

    return {
      id: row.id,
      name: row.name,
      normalizedName: row.normalizedName,
      country: row.country,
      city: row.city,
      industry: row.industry,
      websiteUrl: row.websiteUrl,
      normalizedDomain: row.normalizedDomain,
      publicEmail: row.publicEmail,
      publicPhone: row.publicPhone,
      instagramUrl: row.instagramUrl,
      tiktokUrl: row.tiktokUrl,
      discoverySource: row.discoverySource,
      discoveredAt: row.discoveredAt,
      verificationStatus: row.verificationStatus as BusinessDTO['verificationStatus'],
      latestAudit,
      lead,
    };
  }

  async listBusinesses(filters: {
    search?: string;
    country?: string;
    industry?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<BusinessDTO[]> {
    // Batch-fetch in 4 flat queries (O(1) SQL roundtrips instead of 3N+1!)
    const [rows, auditRows, leadRows, scoreRows] = await Promise.all([
      this.db.select().from(businesses).orderBy(desc(businesses.createdAt)),
      this.db.select().from(websiteAudits).orderBy(desc(websiteAudits.auditedAt)),
      this.db.select().from(leads),
      this.db.select().from(leadScores).orderBy(desc(leadScores.calculatedAt)),
    ]);

    const filtered = rows.filter((r) => {
      if (filters.country && filters.country !== 'all' && r.country !== filters.country) {
        return false;
      }
      if (filters.industry && filters.industry !== 'all' && r.industry !== filters.industry) {
        return false;
      }
      if (filters.search && filters.search.trim()) {
        const q = filters.search.trim().toLowerCase();
        const hay = `${r.name} ${r.city ?? ''} ${r.industry} ${r.websiteUrl ?? ''} ${r.publicEmail ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const offset = Math.max(0, filters.offset ?? 0);
    const paged =
      filters.limit !== undefined
        ? filtered.slice(offset, offset + Math.max(1, filters.limit))
        : offset > 0
          ? filtered.slice(offset)
          : filtered;

    const latestAuditByBiz = new Map<string, WebsiteAuditDTO>();
    for (const a of auditRows) {
      if (latestAuditByBiz.has(a.businessId)) continue;
      latestAuditByBiz.set(a.businessId, {
        id: a.id,
        businessId: a.businessId,
        url: a.url,
        auditEngine: a.auditEngine as WebsiteAuditDTO['auditEngine'],
        status: a.status as WebsiteAuditDTO['status'],
        httpStatus: a.httpStatus,
        isReachable: a.isReachable,
        hasHttps: a.hasHttps,
        hasMobileViewport: a.hasMobileViewport,
        responsiveIndicator: a.responsiveIndicator,
        pageTitle: a.pageTitle,
        metaDescription: a.metaDescription,
        brokenInternalLinksCount: a.brokenInternalLinksCount,
        checkedInternalLinksCount: a.checkedInternalLinksCount,
        hasContactInfo: a.hasContactInfo,
        hasBookingIndicator: a.hasBookingIndicator,
        accessibilityScore: a.accessibilityScore,
        performanceLoadMs: a.performanceLoadMs,
        findings: JSON.parse(a.findingsJson),
        screenshotPath: a.screenshotPath,
        auditedAt: a.auditedAt,
      });
    }

    const latestReasonsByLead = new Map<string, LeadDTO['reasons']>();
    for (const s of scoreRows) {
      if (!latestReasonsByLead.has(s.leadId)) {
        latestReasonsByLead.set(s.leadId, JSON.parse(s.reasonsJson));
      }
    }

    const leadByBiz = new Map<string, typeof leads.$inferSelect>();
    for (const l of leadRows) {
      leadByBiz.set(l.businessId, l);
    }

    return paged.map((row) => {
      const l = leadByBiz.get(row.id);
      const lead: LeadDTO | null = l
        ? {
            id: l.id,
            businessId: l.businessId,
            businessName: row.name,
            country: row.country,
            city: row.city,
            industry: row.industry,
            websiteUrl: row.websiteUrl,
            stage: l.stage as LeadDTO['stage'],
            score: l.score,
            reasons: latestReasonsByLead.get(l.id) ?? [],
            aiSummary: l.aiSummary,
            createdAt: l.createdAt,
            updatedAt: l.updatedAt,
          }
        : null;

      return {
        id: row.id,
        name: row.name,
        normalizedName: row.normalizedName,
        country: row.country,
        city: row.city,
        industry: row.industry,
        websiteUrl: row.websiteUrl,
        normalizedDomain: row.normalizedDomain,
        publicEmail: row.publicEmail,
        publicPhone: row.publicPhone,
        instagramUrl: row.instagramUrl,
        tiktokUrl: row.tiktokUrl,
        discoverySource: row.discoverySource,
        discoveredAt: row.discoveredAt,
        verificationStatus: row.verificationStatus as BusinessDTO['verificationStatus'],
        latestAudit: latestAuditByBiz.get(row.id) ?? null,
        lead,
      };
    });
  }

  async deleteBusiness(id: string): Promise<{ deleted: boolean }> {
    const res = await this.db.delete(businesses).where(eq(businesses.id, id)).returning();
    if (res.length > 0) {
      this.logger.info('discovery', `Deleted business ${id}`, { businessId: id });
      return { deleted: true };
    }
    return { deleted: false };
  }
}
