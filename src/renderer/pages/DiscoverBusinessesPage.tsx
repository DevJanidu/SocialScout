import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Globe, MapPin, Play, Plus, Search, Square, Trash2, Upload } from 'lucide-react';
import { INITIAL_INDUSTRIES, TARGET_COUNTRIES } from '@shared/constants/domain';
import { getApi } from '@renderer/lib/api';
import { useUIStore } from '@renderer/stores/ui-store';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  GroupedList,
  Input,
  Modal,
  PageContainer,
  PageHeader,
  Select,
  StatusIndicator,
  Textarea,
} from '@renderer/components/ui/primitives';

const SAMPLE_CSV = `name,country,city,industry,website_url,public_email,public_phone,instagram_url,tiktok_url
Luxe Glow Salon,US,Austin,Salons,,hello@luxeglowaustin.example,+1-512-555-0142,https://instagram.com/luxeglowaustin,https://tiktok.com/@luxeglowaustin
Harbour Espresso Co,AU,Sydney,Cafés,https://example.com,info@harbourespresso.example,+61-2-5550-1922,https://instagram.com/harbourespresso,
Camden Pet Spa,UK,London,Pet grooming,,bookings@camdenpetspa.example,+44-20-7946-0192,https://instagram.com/camdenpetspa,https://tiktok.com/@camdenpetspa`;

export function DiscoverBusinessesPage() {
  const qc = useQueryClient();
  const { pushToast, setRoute } = useUIStore();

  const [search, setSearch] = useState('');
  const [countryFilter, setCountryFilter] = useState('all');
  const [industryFilter, setIndustryFilter] = useState('all');
  const [visibleLimit, setVisibleLimit] = useState(50);

  const [manualOpen, setManualOpen] = useState(false);
  const [csvOpen, setCsvOpen] = useState(false);
  const [csvText, setCsvText] = useState('');

  const [bizForm, setBizForm] = useState({
    name: '',
    country: 'US',
    city: '',
    industry: INITIAL_INDUSTRIES[0] as string,
    websiteUrl: '',
    publicEmail: '',
    publicPhone: '',
    instagramUrl: '',
    tiktokUrl: '',
  });

  const bizQ = useQuery({
    queryKey: ['businesses', search, countryFilter, industryFilter],
    queryFn: () =>
      getApi().businesses.list({
        search: search || undefined,
        country: countryFilter,
        industry: industryFilter,
      }),
  });

  const discoveryQ = useQuery({
    queryKey: ['discovery-snapshot'],
    queryFn: () => getApi().discovery!.getSnapshot(),
    enabled: Boolean(getApi().discovery),
    refetchInterval: 6000,
  });

  const campaignsQ = useQuery({
    queryKey: ['campaigns'],
    queryFn: () => getApi().campaigns.list(),
    refetchInterval: 10000,
  });

  const activeDbCampaign =
    (campaignsQ.data ?? []).find((c) => c.status === 'active') ?? (campaignsQ.data ?? [])[0] ?? null;

  const runBatchMut = useMutation({
    mutationFn: () =>
      getApi().discovery!.runBatch({
        country: countryFilter !== 'all' ? countryFilter : undefined,
        industry: industryFilter !== 'all' ? industryFilter : undefined,
        limit: 20,
      }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['discovery-snapshot'] });
      void qc.invalidateQueries({ queryKey: ['businesses'] });
      void qc.invalidateQueries({ queryKey: ['leads'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      if (res.error) {
        pushToast('error', res.error);
      } else {
        pushToast(
          'success',
          `Scanned ${res.scannedCount} candidates: ${res.promotedCount} qualified, ${res.pendingVerificationCount} pending verification, ${res.rejectedCount} rejected.`
        );
      }
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const createMut = useMutation({
    mutationFn: () =>
      getApi().businesses.create({
        name: bizForm.name,
        country: bizForm.country,
        city: bizForm.city || null,
        industry: bizForm.industry,
        websiteUrl: bizForm.websiteUrl || null,
        publicEmail: bizForm.publicEmail || null,
        publicPhone: bizForm.publicPhone || null,
        instagramUrl: bizForm.instagramUrl || null,
        tiktokUrl: bizForm.tiktokUrl || null,
        discoverySource: 'manual',
      }),
    onSuccess: (res) => {
      setManualOpen(false);
      setBizForm({
        name: '',
        country: 'US',
        city: '',
        industry: INITIAL_INDUSTRIES[0],
        websiteUrl: '',
        publicEmail: '',
        publicPhone: '',
        instagramUrl: '',
        tiktokUrl: '',
      });
      void qc.invalidateQueries({ queryKey: ['businesses'] });
      void qc.invalidateQueries({ queryKey: ['leads'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast(
        res.duplicate ? 'info' : 'success',
        res.duplicate
          ? `"${res.business.name}" is already in your list (duplicate skipped).`
          : `Added "${res.business.name}" and scored it automatically.`
      );
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const importCsvMut = useMutation({
    mutationFn: () => getApi().businesses.importCsv({ csvText, discoverySource: 'csv_import' }),
    onSuccess: (res) => {
      setCsvOpen(false);
      setCsvText('');
      void qc.invalidateQueries({ queryKey: ['businesses'] });
      void qc.invalidateQueries({ queryKey: ['leads'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast(
        'success',
        `Imported ${res.imported} business${res.imported === 1 ? '' : 'es'}${
          res.duplicates > 0 ? ` (${res.duplicates} duplicates skipped)` : ''
        }.`
      );
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const auditMut = useMutation({
    mutationFn: (businessId: string) => getApi().audits.run(businessId, false),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['businesses'] });
      void qc.invalidateQueries({ queryKey: ['audits'] });
      void qc.invalidateQueries({ queryKey: ['leads'] });
      pushToast('success', 'Website check complete. Lead score updated.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => getApi().businesses.delete(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['businesses'] });
      void qc.invalidateQueries({ queryKey: ['leads'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      pushToast('info', 'Business removed.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setCsvText(String(reader.result ?? ''));
    reader.readAsText(file);
  };

  const rows = bizQ.data ?? [];
  const visibleRows = rows.slice(0, visibleLimit);
  const hasMoreRows = rows.length > visibleLimit;

  const snap = discoveryQ.data;
  const primaryProvider = snap?.providers[0];

  return (
    <PageContainer size="wide">
      <PageHeader
        title="Discovery"
        subtitle="Discover genuine local businesses automatically from commercially permitted sources."
        actions={
          <>
            {snap?.status === 'running' || runBatchMut.isPending ? (
              <Button
                variant="secondary"
                size="md"
                onClick={() => void getApi().discovery?.cancel()}
              >
                <Square className="h-4 w-4" />
                Cancel scan
              </Button>
            ) : (
              <Button
                variant="default"
                size="md"
                disabled={!primaryProvider?.available || runBatchMut.isPending}
                onClick={() => runBatchMut.mutate()}
              >
                <Play className="h-4 w-4" />
                Run discovery batch
              </Button>
            )}
            <Button variant="secondary" size="md" onClick={() => setManualOpen(true)}>
              <Plus className="h-4 w-4" />
              Add Business
            </Button>
            <Button variant="ghost" size="md" onClick={() => setCsvOpen(true)}>
              <Upload className="h-4 w-4" />
              Import CSV
            </Button>
          </>
        }
      />

      {/* Autonomous Discovery Campaign & Real Progress Bar */}
      {snap && (
        <Card className="px-5 py-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-4 text-[14px]">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <StatusIndicator
                tone={
                  snap.status === 'running'
                    ? 'info'
                    : snap.status === 'error'
                      ? 'danger'
                      : primaryProvider?.available
                        ? 'success'
                        : 'warning'
                }
                label={
                  primaryProvider
                    ? `${primaryProvider.displayName}: ${primaryProvider.available ? 'Ready' : 'Unavailable'}`
                    : 'No discovery provider'
                }
                className="font-medium text-[var(--text-primary)]"
              />
              <span className="text-[var(--text-secondary)]">
                Campaign:{' '}
                <span className="text-[var(--text-primary)] font-medium">
                  {activeDbCampaign ? activeDbCampaign.name : 'No active campaign'}
                </span>
              </span>
              <span className="text-[var(--text-secondary)]">
                Markets:{' '}
                <span className="text-[var(--text-primary)]">
                  {activeDbCampaign && activeDbCampaign.targetCountries.length > 0
                    ? activeDbCampaign.targetCountries.join(', ')
                    : 'Not configured'}
                </span>
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[13.5px] text-[var(--text-secondary)] tabular-nums">
              <span>
                Candidates: <strong className="text-[var(--text-primary)]">{snap.metrics.candidatesFound}</strong>
              </span>
              <span>
                Pending verification:{' '}
                <strong className="text-[var(--text-primary)]">{snap.metrics.pendingVerification}</strong>
              </span>
              <span>
                Rejected: <strong className="text-[var(--text-primary)]">{snap.metrics.rejectedCandidates}</strong>
              </span>
              <span>
                Qualified leads:{' '}
                <strong className="text-[var(--success)]">{snap.metrics.qualifiedLeads}</strong>
              </span>
            </div>
          </div>

          {snap.lastError && (
            <div className="rounded-[8px] border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3.5 py-2 text-[13px] text-[var(--danger)]">
              {snap.lastError}
            </div>
          )}
        </Card>
      )}

      {/* Clean Search & Filter Row */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-[var(--text-muted)]" />
          <Input
            className="pl-10"
            placeholder="Search by business name, city, or email..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Select value={countryFilter} onChange={(e) => setCountryFilter(e.target.value)}>
          <option value="all">All countries</option>
          {TARGET_COUNTRIES.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
        </Select>
        <Select value={industryFilter} onChange={(e) => setIndustryFilter(e.target.value)}>
          <option value="all">All industries</option>
          {INITIAL_INDUSTRIES.map((ind) => (
            <option key={ind} value={ind}>
              {ind}
            </option>
          ))}
        </Select>
      </div>

      {/* Clean Spacious Business Rows */}
      {rows.length === 0 ? (
        <EmptyState
          icon={Building2}
          title="Ready to discover local businesses"
          description="Press Start Work on the Home dashboard to let SocialScout find and qualify businesses automatically, or add a business manually / import a CSV list."
          action={
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <Button variant="default" size="md" onClick={() => setRoute('overview')}>
                Go to Control Center
              </Button>
              <Button variant="secondary" size="md" onClick={() => setManualOpen(true)}>
                <Plus className="h-4 w-4" />
                Add Business
              </Button>
              <Button variant="ghost" size="md" onClick={() => setCsvOpen(true)}>
                <Upload className="h-4 w-4" />
                Import CSV
              </Button>
            </div>
          }
        />
      ) : (
        <GroupedList>
          {visibleRows.map((b) => (
            <div
              key={b.id}
              className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 hover:bg-[var(--bg-hover)]/45 transition-colors"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-[15.5px] font-medium text-[var(--text-primary)]">
                    {b.name}
                  </span>
                  <Badge tone="neutral">{b.industry}</Badge>
                  {b.instagramUrl && <Badge tone="info">Instagram</Badge>}
                  {b.tiktokUrl && <Badge tone="info">TikTok</Badge>}
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13.5px] text-[var(--text-secondary)]">
                  <span className="flex items-center gap-1">
                    <MapPin className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    {b.city ? `${b.city}, ` : ''}
                    {b.country}
                  </span>
                  <span>
                    {b.websiteUrl ? (
                      <span className="text-[var(--success)] font-medium">
                        {b.normalizedDomain ?? b.websiteUrl}
                      </span>
                    ) : (
                      <span className="text-[var(--text-muted)]">No website listed</span>
                    )}
                  </span>
                  {(b.publicEmail || b.publicPhone) && (
                    <span className="text-[var(--text-muted)]">
                      {b.publicEmail || b.publicPhone}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setRoute('leads')}
                  className="cursor-pointer"
                  title="View lead score breakdown"
                >
                  <Badge
                    tone={
                      (b.lead?.score ?? 0) >= 70
                        ? 'success'
                        : (b.lead?.score ?? 0) >= 45
                          ? 'warning'
                          : 'neutral'
                    }
                  >
                    Score {b.lead?.score ?? 0}
                  </Badge>
                </button>
                {b.websiteUrl && (
                  <Button
                    size="sm"
                    variant="pill"
                    disabled={auditMut.isPending}
                    onClick={() => auditMut.mutate(b.id)}
                  >
                    <Globe className="h-3.5 w-3.5" />
                    Check site
                  </Button>
                )}
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={() => deleteMut.mutate(b.id)}
                  title="Remove business"
                >
                  <Trash2 className="h-4 w-4 text-red-400" />
                </Button>
              </div>
            </div>
          ))}
        </GroupedList>
      )}

      {hasMoreRows && (
        <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-[13px] text-[var(--text-secondary)]">
          <span>
            Showing {visibleRows.length} of {rows.length} businesses
          </span>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setVisibleLimit((prev) => prev + 50)}
          >
            Load 50 more
          </Button>
        </div>
      )}

      {/* Add Business Modal */}
      <Modal
        open={manualOpen}
        onOpenChange={setManualOpen}
        title="Add a business"
        description="Save a local business to score its potential and check its website."
        wide
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            createMut.mutate();
          }}
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-[13.5px] font-medium">Business name</label>
              <Input
                required
                value={bizForm.name}
                onChange={(e) => setBizForm({ ...bizForm, name: e.target.value })}
                placeholder="e.g. Luxe Glow Salon"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[13.5px] font-medium">Business type</label>
              <Select
                className="w-full"
                value={bizForm.industry}
                onChange={(e) => setBizForm({ ...bizForm, industry: e.target.value })}
              >
                {INITIAL_INDUSTRIES.map((ind) => (
                  <option key={ind} value={ind}>
                    {ind}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-[13.5px] font-medium">Country</label>
              <Select
                className="w-full"
                value={bizForm.country}
                onChange={(e) => setBizForm({ ...bizForm, country: e.target.value })}
              >
                {TARGET_COUNTRIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label className="mb-1.5 block text-[13.5px] font-medium">City</label>
              <Input
                value={bizForm.city}
                onChange={(e) => setBizForm({ ...bizForm, city: e.target.value })}
                placeholder="e.g. Austin, London, Sydney"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1.5 block text-[13.5px] font-medium">Website (optional)</label>
              <Input
                value={bizForm.websiteUrl}
                onChange={(e) => setBizForm({ ...bizForm, websiteUrl: e.target.value })}
                placeholder="https://..."
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[13.5px] font-medium">Email (optional)</label>
              <Input
                value={bizForm.publicEmail}
                onChange={(e) => setBizForm({ ...bizForm, publicEmail: e.target.value })}
                placeholder="hello@business.com"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[13.5px] font-medium">Phone (optional)</label>
              <Input
                value={bizForm.publicPhone}
                onChange={(e) => setBizForm({ ...bizForm, publicPhone: e.target.value })}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-[13.5px] font-medium">Instagram link</label>
              <Input
                value={bizForm.instagramUrl}
                onChange={(e) => setBizForm({ ...bizForm, instagramUrl: e.target.value })}
                placeholder="https://instagram.com/..."
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[13.5px] font-medium">TikTok link</label>
              <Input
                value={bizForm.tiktokUrl}
                onChange={(e) => setBizForm({ ...bizForm, tiktokUrl: e.target.value })}
                placeholder="https://tiktok.com/@..."
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setManualOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="default" disabled={createMut.isPending}>
              Save business
            </Button>
          </div>
        </form>
      </Modal>

      {/* CSV Import Modal */}
      <Modal
        open={csvOpen}
        onOpenChange={setCsvOpen}
        title="Import businesses from CSV"
        description="Upload a spreadsheet or paste CSV rows below. Duplicates are automatically skipped."
        wide
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={handleFileUpload}
              className="text-[13.5px] text-[var(--text-secondary)]"
            />
            <Button size="sm" variant="pill" onClick={() => setCsvText(SAMPLE_CSV)}>
              Load sample businesses
            </Button>
          </div>
          <Textarea
            rows={7}
            className="max-h-[360px] text-[13px]"
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            placeholder="Paste your CSV list here..."
          />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setCsvOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="default"
              disabled={!csvText.trim() || importCsvMut.isPending}
              onClick={() => importCsvMut.mutate()}
            >
              {importCsvMut.isPending ? 'Importing...' : 'Import & score'}
            </Button>
          </div>
        </div>
      </Modal>
    </PageContainer>
  );
}
