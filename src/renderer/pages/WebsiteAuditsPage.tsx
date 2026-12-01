import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Globe, Play, AlertCircle, XCircle } from 'lucide-react';
import { getApi } from '@renderer/lib/api';
import { formatRelativeTime } from '@renderer/lib/utils';
import { useUIStore } from '@renderer/stores/ui-store';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  PageContainer,
  PageHeader,
  Select,
} from '@renderer/components/ui/primitives';

export function WebsiteAuditsPage() {
  const qc = useQueryClient();
  const { pushToast, setRoute } = useUIStore();
  const [selectedBusinessId, setSelectedBusinessId] = useState('');

  const auditsQ = useQuery({
    queryKey: ['audits'],
    queryFn: () => getApi().audits.list(),
  });

  const bizQ = useQuery({
    queryKey: ['businesses-for-audit'],
    queryFn: () => getApi().businesses.list(),
  });

  const runAuditMut = useMutation({
    mutationFn: (businessId: string) => getApi().audits.run(businessId, false),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['audits'] });
      void qc.invalidateQueries({ queryKey: ['leads'] });
      pushToast('success', 'Website check finished and lead score updated.');
    },
    onError: (err) => pushToast('error', String(err)),
  });

  const businessesWithWeb = (bizQ.data ?? []).filter((b) => Boolean(b.websiteUrl));
  const bizNameMap = new Map((bizQ.data ?? []).map((b) => [b.id, b.name]));
  const audits = auditsQ.data ?? [];

  return (
    <PageContainer size="wide">
      <PageHeader
        title="Website Audit"
        subtitle="Inspect whether discovered business websites are mobile-ready, secure, fast, and equipped with online booking."
      />

      {/* Simple 2-Step Runner Card */}
      <Card className="p-5">
        <div className="flex flex-wrap items-end gap-3.5">
          <div className="flex-1 min-w-[260px]">
            <label className="mb-1.5 block text-[13.5px] font-medium text-[var(--text-primary)]">
              Choose a business to check
            </label>
            <Select
              className="w-full"
              value={selectedBusinessId}
              onChange={(e) => setSelectedBusinessId(e.target.value)}
            >
              <option value="">
                {businessesWithWeb.length === 0
                  ? 'No businesses with a website yet'
                  : 'Select a business...'}
              </option>
              {businessesWithWeb.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.normalizedDomain ?? b.websiteUrl})
                </option>
              ))}
            </Select>
          </div>
          <Button
            variant="default"
            size="md"
            disabled={!selectedBusinessId || runAuditMut.isPending}
            onClick={() => runAuditMut.mutate(selectedBusinessId)}
          >
            <Play className="h-4 w-4" />
            {runAuditMut.isPending ? 'Checking website...' : 'Start website check'}
          </Button>
        </div>
      </Card>

      {audits.length === 0 ? (
        <EmptyState
          icon={Globe}
          title="No website checks yet"
          description="Pick any business with a website above to inspect mobile readiness, HTTPS security, broken links, and online booking opportunities."
          action={
            businessesWithWeb.length === 0 ? (
              <Button variant="default" size="md" onClick={() => setRoute('discover')}>
                Add a business first
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-4">
          {audits.map((audit) => (
            <Card key={audit.id} className="overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
                <div>
                  <div className="text-[16px] font-semibold text-[var(--text-primary)]">
                    {bizNameMap.get(audit.businessId) ?? audit.url}
                  </div>
                  <div className="mt-0.5 text-[13px] text-[var(--text-secondary)]">
                    {audit.url} · Checked {formatRelativeTime(audit.auditedAt)}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={audit.isReachable ? 'success' : 'danger'}>
                    {audit.isReachable ? 'Online' : 'Unreachable'}
                  </Badge>
                  <Badge tone={audit.hasHttps ? 'success' : 'danger'}>
                    {audit.hasHttps ? 'Secure (HTTPS)' : 'Not secure'}
                  </Badge>
                  <Badge tone={audit.hasMobileViewport ? 'success' : 'warning'}>
                    {audit.hasMobileViewport ? 'Mobile-friendly' : 'Needs mobile fix'}
                  </Badge>
                </div>
              </div>

              <div className="p-5 space-y-4">
                {/* Summary Highlights */}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-lg bg-[var(--bg-input)] p-3">
                    <div className="text-[12px] text-[var(--text-muted)]">Online booking</div>
                    <div className="mt-1 text-[14px] font-medium">
                      {audit.hasBookingIndicator ? 'Detected' : 'Not found'}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-input)] p-3">
                    <div className="text-[12px] text-[var(--text-muted)]">Broken links</div>
                    <div className="mt-1 text-[14px] font-medium">
                      {audit.brokenInternalLinksCount} of {audit.checkedInternalLinksCount}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-input)] p-3">
                    <div className="text-[12px] text-[var(--text-muted)]">Page load speed</div>
                    <div className="mt-1 text-[14px] font-medium">
                      {audit.performanceLoadMs ? `${(audit.performanceLoadMs / 1000).toFixed(2)}s` : 'N/A'}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-input)] p-3">
                    <div className="text-[12px] text-[var(--text-muted)]">Accessibility basics</div>
                    <div className="mt-1 text-[14px] font-medium">
                      {audit.accessibilityScore ?? 'N/A'} / 100
                    </div>
                  </div>
                </div>

                {/* Clear Findings List */}
                <div className="space-y-2">
                  {audit.findings.map((f, idx) => (
                    <div
                      key={`${f.check}-${idx}`}
                      className="flex items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-[13.5px]"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {f.status === 'pass' ? (
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                        ) : f.status === 'warn' ? (
                          <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />
                        ) : (
                          <XCircle className="h-4 w-4 shrink-0 text-red-500" />
                        )}
                        <span className="text-[var(--text-primary)]">{f.summary}</span>
                      </div>
                      <Badge tone={f.certainty === 'confirmed' ? 'info' : 'neutral'}>
                        {f.certainty === 'confirmed' ? 'Verified' : 'Estimate'}
                      </Badge>
                    </div>
                  ))}
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </PageContainer>
  );
}
