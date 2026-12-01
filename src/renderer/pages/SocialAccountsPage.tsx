import { PageContainer, PageHeader } from '@renderer/components/ui/primitives';
import { SocialAccountsPanel } from '@renderer/components/connections/SocialAccountsPanel';

export function SocialAccountsPage() {
  return (
    <PageContainer size="comfortable">
      <PageHeader
        title="Social Accounts"
        subtitle="Manage your connected Instagram and TikTok accounts."
      />
      <SocialAccountsPanel />
    </PageContainer>
  );
}
