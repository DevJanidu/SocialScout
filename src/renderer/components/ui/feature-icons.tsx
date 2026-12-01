import { cn } from '@renderer/lib/utils';

interface FeatureIconProps {
  className?: string;
}

/**
 * Centralized 24x24 geometric SVG feature icon registry adhering to UI_STANDARD.md.
 * Consistent stroke geometry across light and dark themes, restrained natural color usage.
 */
export function BusinessDiscoveryIcon({ className }: FeatureIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn('h-5 w-5', className)} aria-hidden="true">
      <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="1.75" />
      <path d="M20 20L16.2 16.2" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      <path d="M11 8.2V13.8M8.2 11H13.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function QualifiedLeadsIcon({ className }: FeatureIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn('h-5 w-5', className)} aria-hidden="true">
      <circle cx="9.5" cy="8.5" r="3.5" stroke="currentColor" strokeWidth="1.75" />
      <path
        d="M3.5 19.5C3.5 16.4 6.2 14.5 9.5 14.5C12.8 14.5 15.5 16.4 15.5 19.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <path
        d="M15.8 11.2L17.6 13L21 9.4"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function WebsiteAuditIcon({ className }: FeatureIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn('h-5 w-5', className)} aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2.5" stroke="currentColor" strokeWidth="1.75" />
      <path d="M3 8.5H21" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M8.5 14.2L10.8 16.4L15.6 11.6"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function EngagementIcon({ className }: FeatureIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn('h-5 w-5', className)} aria-hidden="true">
      <path
        d="M4 6.5C4 5.1 5.1 4 6.5 4H17.5C18.9 4 20 5.1 20 6.5V14.5C20 15.9 18.9 17 17.5 17H9.5L5.2 20V17H6.5C5.1 17 4 15.9 4 14.5V6.5Z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
      <path d="M8 9.2H16M8 12.6H13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function CampaignsIcon({ className }: FeatureIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn('h-5 w-5', className)} aria-hidden="true">
      <path
        d="M4 13.5V9.5C4 8.7 4.7 8 5.5 8H9L16.5 4.5V18.5L9 15H5.5C4.7 15 4 14.3 4 13.5Z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
      <path d="M19.5 9.2C20.3 10.1 20.3 12.9 19.5 13.8" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

export function ActiveAgentsIcon({ className }: FeatureIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn('h-5 w-5', className)} aria-hidden="true">
      <rect x="4" y="6" width="16" height="12" rx="3" stroke="currentColor" strokeWidth="1.75" />
      <circle cx="9.2" cy="12" r="1.2" fill="currentColor" />
      <circle cx="14.8" cy="12" r="1.2" fill="currentColor" />
      <path d="M12 3V6" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

export function ScheduledTasksIcon({ className }: FeatureIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn('h-5 w-5', className)} aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.75" />
      <path d="M12 7.5V12L15 14" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function AIConnectionsIcon({ className }: FeatureIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn('h-5 w-5', className)} aria-hidden="true">
      <rect x="7" y="7" width="10" height="10" rx="2" stroke="currentColor" strokeWidth="1.75" />
      <path
        d="M10 3.5V7M14 3.5V7M10 17V20.5M14 17V20.5M3.5 10H7M3.5 14H7M17 10H20.5M17 14H20.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function ReviewQueueIcon({ className }: FeatureIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn('h-5 w-5', className)} aria-hidden="true">
      <path d="M5 7H19M5 12H14M5 17H11" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      <path d="M15.5 16L17.3 17.8L20.5 14.2" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function AnalyticsIcon({ className }: FeatureIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn('h-5 w-5', className)} aria-hidden="true">
      <path d="M4 19.5H20" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      <rect x="6" y="12" width="3" height="7.5" rx="1" stroke="currentColor" strokeWidth="1.6" />
      <rect x="10.5" y="8" width="3" height="11.5" rx="1" stroke="currentColor" strokeWidth="1.6" />
      <rect x="15" y="5" width="3" height="14.5" rx="1" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

export function AutomationsIcon({ className }: FeatureIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn('h-5 w-5', className)} aria-hidden="true">
      <circle cx="6.5" cy="6.5" r="2.5" stroke="currentColor" strokeWidth="1.75" />
      <circle cx="17.5" cy="17.5" r="2.5" stroke="currentColor" strokeWidth="1.75" />
      <path d="M9 6.5H14C15.9 6.5 17.5 8.1 17.5 10V15" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

export function AccountSafetyIcon({ className }: FeatureIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn('h-5 w-5', className)} aria-hidden="true">
      <path
        d="M12 3.5L19 6.5V11.8C19 16.1 16 19.3 12 20.5C8 19.3 5 16.1 5 11.8V6.5L12 3.5Z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
      <path d="M9.2 12L11.2 14L15 10" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ContentManagementIcon({ className }: FeatureIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn('h-5 w-5', className)} aria-hidden="true">
      <rect x="4" y="4" width="16" height="16" rx="2.5" stroke="currentColor" strokeWidth="1.75" />
      <path d="M8 9H16M8 13H16M8 17H12.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export const FEATURE_ICON_REGISTRY = {
  business_discovery: BusinessDiscoveryIcon,
  qualified_leads: QualifiedLeadsIcon,
  website_audit: WebsiteAuditIcon,
  engagement: EngagementIcon,
  campaigns: CampaignsIcon,
  active_agents: ActiveAgentsIcon,
  scheduled_tasks: ScheduledTasksIcon,
  ai_connections: AIConnectionsIcon,
  review_queue: ReviewQueueIcon,
  analytics: AnalyticsIcon,
  automations: AutomationsIcon,
  account_safety: AccountSafetyIcon,
  content_management: ContentManagementIcon,
} as const;
