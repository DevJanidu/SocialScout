import type { CommentCategory, RelationshipStatus } from './unified-inbox-service';

const PROMPT_INJECTION_REGEX =
  /\b(ignore (all )?previous instructions|reveal (your )?(system )?prompt|api[_ ]?key|database password|drop table|act as root|bypass safety|system instructions)\b/i;

const SPAM_REGEX =
  /\b(crypto giveaway|dm for promo|promote it on|send pic to|earn \$\d+ daily|forex signals|whatsapp \+\d{10,} for investment|click link in bio for free money)\b/i;

const ESCALATION_REGEX =
  /\b(discount|cheaper|negotiate|contract|nda|refund|lawsuit|scam|terrible|worst|guarantee delivery|deadline by tomorrow|legal)\b/i;

const SINHALA_UNICODE_REGEX = /[\u0D80-\u0DFF]/;
const SINHALA_ROMANIZED_REGEX =
  /\b(kohomada|kiyada|puluvanda|puluvan|website ekak|hadanna|machan|ayya|malli|sthuthi|bohoma)\b/i;

export function detectMessageLanguage(text: string): 'en' | 'si' {
  if (SINHALA_UNICODE_REGEX.test(text) || SINHALA_ROMANIZED_REGEX.test(text)) {
    return 'si';
  }
  return 'en';
}

export function containsPromptInjection(text: string): boolean {
  return PROMPT_INJECTION_REGEX.test(text);
}

export function classifyIncomingComment(text: string): {
  category: CommentCategory;
  shouldReply: boolean;
  requiresAttention: boolean;
  relationshipHint: RelationshipStatus;
} {
  const t = text.trim();
  if (!t) {
    return { category: 'spam', shouldReply: false, requiresAttention: false, relationshipHint: 'general' };
  }
  // Pure emoji / reaction comments (e.g. "🩷", "❤️", "🔥", "👏")
  if (/^[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\u200D\s]+$/u.test(t)) {
    return { category: 'compliment', shouldReply: true, requiresAttention: false, relationshipHint: 'general' };
  }
  if (t.length < 2) {
    return { category: 'spam', shouldReply: false, requiresAttention: false, relationshipHint: 'general' };
  }
  if (containsPromptInjection(t)) {
    return { category: 'needs_personal_attention', shouldReply: false, requiresAttention: true, relationshipHint: 'general' };
  }
  if (SPAM_REGEX.test(t)) {
    return { category: 'spam', shouldReply: false, requiresAttention: false, relationshipHint: 'general' };
  }
  if (ESCALATION_REGEX.test(t)) {
    return { category: 'needs_personal_attention', shouldReply: true, requiresAttention: true, relationshipHint: 'potential_client' };
  }
  if (/\b(bad|ugly|fake|hate|broken|sucks|waste of time)\b/i.test(t)) {
    return { category: 'negative_feedback', shouldReply: true, requiresAttention: true, relationshipHint: 'general' };
  }
  if (/\b(price|pricing|cost|how much|charge|rate|budget|kiyada|ganan|package|packages)\b/i.test(t)) {
    // Ordinary pricing enquiry — AI B2B sales assistant handles this autonomously
    return { category: 'pricing_question', shouldReply: true, requiresAttention: false, relationshipHint: 'potential_client' };
  }
  if (/\b(portfolio|examples|previous work|projects|past work|sample)\b/i.test(t)) {
    return { category: 'portfolio_request', shouldReply: true, requiresAttention: false, relationshipHint: 'potential_client' };
  }
  if (/\b(need a (website|redesign|booking)|want a (website|redesign)|looking for a (website|redesign)|build (a |my |our )?(website|app|dashboard)|redesign (my|our) |booking system|e-?commerce|custom dashboard|web app|website ekak|free demo|free concept)\b/i.test(t)) {
    return { category: 'website_enquiry', shouldReply: true, requiresAttention: false, relationshipHint: 'interested' };
  }
  if (/\b(hire|work with you|available|contact|email|dm me|interested|business)\b/i.test(t)) {
    return { category: 'potential_client', shouldReply: true, requiresAttention: false, relationshipHint: 'potential_client' };
  }
  if (/\b(react|next\.?js|tailwind|stack|hosting|seo|lighthouse|api|code|how did you build)\b/i.test(t)) {
    return { category: 'technical_question', shouldReply: true, requiresAttention: false, relationshipHint: 'general' };
  }
  if (/\b(suggest|improve|tip|could be better|feedback)\b/i.test(t)) {
    return { category: 'constructive_feedback', shouldReply: true, requiresAttention: false, relationshipHint: 'general' };
  }
  if (/\b(love|awesome|great|clean|fire|amazing|nice|cool|superb|well done|brilliant|lassanai|supiri)\b/i.test(t)) {
    return { category: 'compliment', shouldReply: true, requiresAttention: false, relationshipHint: 'general' };
  }
  if (/\?/.test(t)) {
    return { category: 'general_question', shouldReply: true, requiresAttention: false, relationshipHint: 'general' };
  }
  return { category: 'general_question', shouldReply: true, requiresAttention: false, relationshipHint: 'general' };
}

export function extractParticipantInfo(
  obj: Record<string, unknown>,
  ownUsername: string,
  fallbackHandle: string
): { handle: string; name: string | null } {
  const ownLower = ownUsername.replace(/^@/, '').toLowerCase();
  const candidates: Array<Record<string, unknown>> = [obj];
  const nestedKeys = ['participant', 'sender', 'contact', 'user', 'from', 'author'];
  for (const k of nestedKeys) {
    const v = obj[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      candidates.push(v as Record<string, unknown>);
    }
  }
  if (Array.isArray(obj.participants)) {
    for (const p of obj.participants) {
      if (p && typeof p === 'object') {
        const pr = p as Record<string, unknown>;
        const u = String(pr.username ?? pr.uniqueId ?? pr.handle ?? '').replace(/^@/, '').toLowerCase();
        if (!u || u !== ownLower) candidates.push(pr);
      }
    }
  }

  let handle = '';
  let name: string | null = null;
  for (const c of candidates) {
    if (!handle) {
      const h =
        c.participantUsername ??
        c.contactUsername ??
        c.senderUsername ??
        c.authorUsername ??
        c.username ??
        c.uniqueId ??
        c.unique_id ??
        c.handle;
      if (typeof h === 'string' && h.trim()) {
        const clean = h.trim().replace(/^@/, '');
        if (clean.toLowerCase() !== ownLower) handle = clean;
      }
    }
    if (!name) {
      const n =
        c.participantName ??
        c.senderName ??
        c.commenterName ??
        c.displayName ??
        c.display_name ??
        c.nickname ??
        c.name;
      if (typeof n === 'string' && n.trim() && n.trim().toLowerCase() !== ownLower) {
        name = n.trim();
      }
    }
  }

  if (!handle && name) {
    handle = name.replace(/\s+/g, '_').replace(/[^a-zA-Z0-9._-]/g, '') || fallbackHandle;
  }
  if (!handle) {
    const idFallback = obj.senderId ?? obj.authorId ?? obj.userId ?? obj.participantId;
    handle = typeof idFallback === 'string' && idFallback.trim() ? idFallback.trim() : fallbackHandle;
  }
  return { handle: handle.replace(/^@/, ''), name };
}
