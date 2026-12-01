import { PageContainer, PageHeader } from '@renderer/components/ui/primitives';
import { AppsDirectoryPanel } from '@renderer/components/connections/AppsDirectoryPanel';

export function IntegrationsPage() {
  return (
    <PageContainer size="wide">
      <PageHeader
        title="Apps & Integrations"
        subtitle="Connect Zernio, local AI gateways, and discovery tools that power SocialScout's autonomous workflows."
      />
      <AppsDirectoryPanel />
    </PageContainer>
  );
}
