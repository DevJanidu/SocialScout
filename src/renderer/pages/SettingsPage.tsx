import { Settings } from 'lucide-react';
import { useUIStore } from '@renderer/stores/ui-store';
import { Button, EmptyState, PageContainer, PageHeader } from '@renderer/components/ui/primitives';

export function SettingsPage() {
  const { openSettings } = useUIStore();

  return (
    <PageContainer size="settings">
      <PageHeader
        title="Settings"
        subtitle="Manage AI connections, appearance, preferences, and Advanced Mode."
      />
      <EmptyState
        icon={Settings}
        title="Open Settings"
        description="Press Ctrl+, at any time or click below to open the Settings panel."
        action={
          <Button variant="default" size="md" onClick={() => openSettings('overview')}>
            Open Settings panel
          </Button>
        }
      />
    </PageContainer>
  );
}
