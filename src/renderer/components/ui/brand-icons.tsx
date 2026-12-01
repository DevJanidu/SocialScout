import { cn } from '@renderer/lib/utils';
import socialScoutLogoUrl from '@renderer/assets/socialscout-logo.png';
import antigravityIconUrl from '@renderer/assets/icons/antigravity.svg';
import claudeIconUrl from '@renderer/assets/icons/claude.svg';
import codexIconUrl from '@renderer/assets/icons/codex.svg';
import instagramIconUrl from '@renderer/assets/icons/instagram.svg';
import ollamaIconUrl from '@renderer/assets/icons/ollama-filled.svg';
import openaiIconUrl from '@renderer/assets/icons/openai-chatgpt.svg';
import tiktokIconUrl from '@renderer/assets/icons/tiktok.svg';

interface IconProps {
  className?: string;
}

export function AppBrandLogo({ className }: IconProps) {
  return (
    <img
      src={socialScoutLogoUrl}
      alt="SocialScout"
      draggable={false}
      className={cn('h-6 w-6 rounded-[6px] object-contain select-none', className)}
    />
  );
}

export function ClaudeLogo({ className }: IconProps) {
  return (
    <img
      src={claudeIconUrl}
      alt="Claude"
      draggable={false}
      className={cn('h-5 w-5 object-contain select-none', className)}
    />
  );
}

export function CodexLogo({ className }: IconProps) {
  return (
    <img
      src={codexIconUrl}
      alt="Codex"
      draggable={false}
      className={cn('h-5 w-5 object-contain select-none', className)}
    />
  );
}

export function OpenAILogo({ className }: IconProps) {
  return (
    <img
      src={openaiIconUrl}
      alt="OpenAI"
      draggable={false}
      className={cn('h-5 w-5 object-contain select-none icon-invert-dark opacity-95', className)}
    />
  );
}

export function GoogleGeminiLogo({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn('h-5 w-5', className)}>
      <path
        d="M12 2.5C12.8 8 16 11.2 21.5 12C16 12.8 12.8 16 12 21.5C11.2 16 8 12.8 2.5 12C8 11.2 11.2 8 12 2.5Z"
        fill="url(#geminiGrad)"
      />
      <defs>
        <linearGradient id="geminiGrad" x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
          <stop stopColor="#60a5fa" />
          <stop offset="1" stopColor="#a78bfa" />
        </linearGradient>
      </defs>
    </svg>
  );
}

export function AntigravityLogo({ className }: IconProps) {
  return (
    <img
      src={antigravityIconUrl}
      alt="Google Antigravity"
      draggable={false}
      className={cn('h-5 w-5 object-contain select-none', className)}
    />
  );
}

export function FreeLLMAPILogo({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn('h-5 w-5', className)}>
      <path
        d="M4.5 8.5L12 4L19.5 8.5V15.5L12 20L4.5 15.5V8.5Z"
        stroke="#22c55e"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path d="M12 4V12M12 12L19.5 8.5M12 12L4.5 8.5" stroke="#22c55e" strokeWidth="1.6" />
      <circle cx="12" cy="12" r="2" fill="#22c55e" />
    </svg>
  );
}

export function OllamaLogo({ className }: IconProps) {
  return (
    <img
      src={ollamaIconUrl}
      alt="Ollama"
      draggable={false}
      className={cn('h-5 w-5 object-contain select-none icon-invert-dark opacity-95', className)}
    />
  );
}

export function CustomAPILogo({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn('h-5 w-5', className)}>
      <path
        d="M8 8L4 12L8 16M16 8L20 12L16 16M13.5 6L10.5 18"
        stroke="#9ca3af"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function InstagramLogo({ className }: IconProps) {
  return (
    <img
      src={instagramIconUrl}
      alt="Instagram"
      draggable={false}
      className={cn('h-5 w-5 object-contain select-none rounded-[5px]', className)}
    />
  );
}

export function TikTokLogo({ className }: IconProps) {
  return (
    <img
      src={tiktokIconUrl}
      alt="TikTok"
      draggable={false}
      className={cn('h-5 w-5 object-contain select-none rounded-[5px]', className)}
    />
  );
}

export function FacebookLogo({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn('h-5 w-5', className)}>
      <circle cx="12" cy="12" r="9.5" fill="#1877f2" />
      <path
        d="M14.8 8.2H13.3C12.7 8.2 12.5 8.5 12.5 9.1V10.6H14.7L14.4 12.8H12.5V19H10.1V12.8H8.3V10.6H10.1V8.9C10.1 7.1 11.2 6 13.1 6C13.9 6 14.5 6.1 14.8 6.1V8.2Z"
        fill="white"
      />
    </svg>
  );
}

export function LinkedInLogo({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn('h-5 w-5', className)}>
      <rect x="3" y="3" width="18" height="18" rx="4" fill="#0a66c2" />
      <path
        d="M8 10.2V16.5M8 7.5V7.6M11.5 16.5V10.2M11.5 12.3C11.5 10.9 12.7 10 14 10C15.5 10 16.2 11 16.2 12.6V16.5"
        stroke="white"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ProviderGlyph({
  provider,
  modelId,
  className,
}: {
  provider?: string;
  modelId?: string;
  className?: string;
}) {
  const m = (modelId ?? '').toLowerCase();
  if (m) {
    if (m.includes('claude')) return <ClaudeLogo className={className} />;
    if (m.includes('gemini') || m.includes('gemma')) return <AntigravityLogo className={className} />;
    if (m.includes('codex')) return <CodexLogo className={className} />;
    if (m.includes('gpt') || /^o[134]-?/.test(m)) {
      return provider === 'openai_codex' ? (
        <CodexLogo className={className} />
      ) : (
        <OpenAILogo className={className} />
      );
    }
    if (m.includes('llama') || m.includes('qwen') || m.includes('mistral') || m.includes('deepseek')) {
      return provider === 'ollama' ? (
        <OllamaLogo className={className} />
      ) : (
        <FreeLLMAPILogo className={className} />
      );
    }
  }

  switch (provider) {
    case 'claude':
    case 'custom_anthropic':
      return <ClaudeLogo className={className} />;
    case 'openai_codex':
      return <CodexLogo className={className} />;
    case 'chatgpt_api':
      return <OpenAILogo className={className} />;
    case 'google_gemini':
      return <GoogleGeminiLogo className={className} />;
    case 'google_antigravity':
      return <AntigravityLogo className={className} />;
    case 'freellmapi':
      return <FreeLLMAPILogo className={className} />;
    case 'ollama':
      return <OllamaLogo className={className} />;
    case 'instagram':
      return <InstagramLogo className={className} />;
    case 'tiktok':
      return <TikTokLogo className={className} />;
    case 'facebook':
      return <FacebookLogo className={className} />;
    case 'linkedin':
      return <LinkedInLogo className={className} />;
    default:
      return <CustomAPILogo className={className} />;
  }
}

export function ProviderIconBadge({
  provider,
  size = 'md',
}: {
  provider: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const boxSize =
    size === 'sm' ? 'h-8 w-8' : size === 'lg' ? 'h-11 w-11' : 'h-10 w-10';
  const iconSize =
    size === 'sm' ? 'h-4 w-4' : size === 'lg' ? 'h-6 w-6' : 'h-5 w-5';

  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)]',
        boxSize
      )}
    >
      <ProviderGlyph provider={provider} className={iconSize} />
    </div>
  );
}
