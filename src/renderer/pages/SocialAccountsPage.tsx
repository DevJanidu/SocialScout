import { PageContainer, PageHeader } from '@renderer/components/ui/primitives';
import { MetaInstagramPanel } from '@renderer/components/connections/MetaInstagramPanel';

export function SocialAccountsPage() {
  return (
    <PageContainer size="comfortable">
      <PageHeader
        title="Social Accounts"
        subtitle="Manage your connected Instagram account."
      />
      <MetaInstagramPanel />
    </PageContainer>
  );
}
