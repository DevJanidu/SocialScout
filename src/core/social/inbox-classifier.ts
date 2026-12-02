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

const PURE_EMOJI_REGEX =
  /^[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\u200D\u{1F3FB}-\u{1F3FF}\s!?.]+$/u;

const NEGATIVE_OR_SENSITIVE_EMOJI_REGEX =
  /[😡🤬😠👎🤮🤢🖕💩💔😢😭😤😒🙄😕😟😣😖😞😩😫🤨😒💀🤡]/u;

const GREETING_EMOJI_REGEX = /[👋🙋🤗]/u;
const ACKNOWLEDGEMENT_EMOJI_REGEX = /[👍👌✅🙏🫡🤝]/u;
const LAUGHTER_EMOJI_REGEX = /[😂🤣😆😹]/u;
const POSITIVE_EMOJI_REGEX =
  /[🔥❤️🩷🧡💛💚💙💜🖤🤍🤎🫶😍🥰🤩👏🙌💯✨🎉🥳💪⭐🌟💖💗💓💞💕❣️😊😁😄😃😉😎🥹🤍]/u;

export type EmojiIntent =
  | 'none'
  | 'appreciation'
  | 'laughter'
  | 'greeting'
  | 'acknowledgement'
  | 'negative_or_sensitive'
  | 'ambiguous';

export function detectMessageLanguage(text: string): 'en' | 'si' {
  if (SINHALA_UNICODE_REGEX.test(text) || SINHALA_ROMANIZED_REGEX.test(text)) {
    return 'si';
  }
  return 'en';
}

export function containsPromptInjection(text: string): boolean {
  return PROMPT_INJECTION_REGEX.test(text);
}

export function analyzeEmojiMessage(text: string): {
  isEmojiOnly: boolean;
  intent: EmojiIntent;
} {
  const t = text.trim();
  if (!t) return { isEmojiOnly: false, intent: 'none' };
  const hasEmoji = /[\p{Emoji_Presentation}\p{Extended_Pictographic}]/u.test(t);
  if (!hasEmoji) return { isEmojiOnly: false, intent: 'none' };

  const isEmojiOnly = PURE_EMOJI_REGEX.test(t);
  if (!isEmojiOnly) {
    return { isEmojiOnly: false, intent: 'none' };
  }
  if (NEGATIVE_OR_SENSITIVE_EMOJI_REGEX.test(t)) {
    return { isEmojiOnly: true, intent: 'negative_or_sensitive' };
  }
  if (GREETING_EMOJI_REGEX.test(t)) {
    return { isEmojiOnly: true, intent: 'greeting' };
  }
  if (ACKNOWLEDGEMENT_EMOJI_REGEX.test(t) && !POSITIVE_EMOJI_REGEX.test(t)) {
    return { isEmojiOnly: true, intent: 'acknowledgement' };
  }
  if (LAUGHTER_EMOJI_REGEX.test(t)) {
    return { isEmojiOnly: true, intent: 'laughter' };
  }
  if (POSITIVE_EMOJI_REGEX.test(t)) {
    return { isEmojiOnly: true, intent: 'appreciation' };
  }
  return { isEmojiOnly: true, intent: 'ambiguous' };
}

export function classifyIncomingComment(text: string): {
  category: CommentCategory;
  shouldReply: boolean;
  requiresAttention: boolean;
  relationshipHint: RelationshipStatus;
  emojiIntent: EmojiIntent;
  isEmojiOnly: boolean;
} {
  const t = text.trim();
  if (!t) {
    return {
      category: 'spam',
      shouldReply: false,
      requiresAttention: false,
      relationshipHint: 'general',
      emojiIntent: 'none',
      isEmojiOnly: false,
    };
  }

  // Handle emoji-only comments & messages meaningfully (never treat as empty or spam!)
  const emojiInfo = analyzeEmojiMessage(t);
  if (emojiInfo.isEmojiOnly) {
    if (emojiInfo.intent === 'negative_or_sensitive' || emojiInfo.intent === 'ambiguous') {
      return {
        category: 'needs_personal_attention',
        shouldReply: false,
        requiresAttention: true,
        relationshipHint: 'general',
        emojiIntent: emojiInfo.intent,
        isEmojiOnly: true,
      };
    }
    if (emojiInfo.intent === 'greeting') {
      return {
        category: 'general_question',
        shouldReply: true,
        requiresAttention: false,
        relationshipHint: 'general',
        emojiIntent: 'greeting',
        isEmojiOnly: true,
      };
    }
    if (emojiInfo.intent === 'acknowledgement') {
      return {
        category: 'compliment',
        shouldReply: true,
        requiresAttention: false,
        relationshipHint: 'general',
        emojiIntent: 'acknowledgement',
        isEmojiOnly: true,
      };
    }
    // Appreciation, excitement, positive feedback, or laughter -> compliment (NEVER purchase intent)
    return {
      category: 'compliment',
      shouldReply: true,
      requiresAttention: false,
      relationshipHint: 'general',
      emojiIntent: emojiInfo.intent,
      isEmojiOnly: true,
    };
  }

  if (t.length < 2) {
    return {
      category: 'spam',
      shouldReply: false,
      requiresAttention: false,
      relationshipHint: 'general',
      emojiIntent: 'none',
      isEmojiOnly: false,
    };
  }
  if (containsPromptInjection(t)) {
    return {
      category: 'needs_personal_attention',
      shouldReply: false,
      requiresAttention: true,
      relationshipHint: 'general',
      emojiIntent: 'none',
      isEmojiOnly: false,
    };
  }
  if (SPAM_REGEX.test(t)) {
    return {
      category: 'spam',
      shouldReply: false,
      requiresAttention: false,
      relationshipHint: 'general',
      emojiIntent: 'none',
      isEmojiOnly: false,
    };
  }
  if (ESCALATION_REGEX.test(t)) {
    return {
      category: 'needs_personal_attention',
      shouldReply: true,
      requiresAttention: true,
      relationshipHint: 'potential_client',
      emojiIntent: 'none',
      isEmojiOnly: false,
    };
  }
  if (/\b(bad|ugly|fake|hate|broken|sucks|waste of time)\b/i.test(t)) {
    return {
      category: 'negative_feedback',
      shouldReply: true,
      requiresAttention: true,
      relationshipHint: 'general',
      emojiIntent: 'none',
      isEmojiOnly: false,
    };
  }
  if (/\b(price|pricing|cost|how much|charge|rate|budget|kiyada|ganan|package|packages)\b/i.test(t)) {
    return {
      category: 'pricing_question',
      shouldReply: true,
      requiresAttention: false,
      relationshipHint: 'potential_client',
      emojiIntent: 'none',
      isEmojiOnly: false,
    };
  }
  if (
    /\b(need a (website|redesign|booking|portfolio)|want (a |you (to )?make |my )?(website|redesign|portfolio)|looking for a (website|redesign|portfolio)|build (a |my |our )?(website|app|dashboard|portfolio)|redesign (my|our) |booking system|e-?commerce|custom dashboard|admin dashboard|web app|website ekak|free demo|free concept)\b/i.test(
      t
    )
  ) {
    return {
      category: 'website_enquiry',
      shouldReply: true,
      requiresAttention: false,
      relationshipHint: 'interested',
      emojiIntent: 'none',
      isEmojiOnly: false,
    };
  }
  if (/\b(portfolio|examples|previous work|projects|past work|sample)\b/i.test(t)) {
    return {
      category: 'portfolio_request',
      shouldReply: true,
      requiresAttention: false,
      relationshipHint: 'potential_client',
      emojiIntent: 'none',
      isEmojiOnly: false,
    };
  }
  if (/\b(hire|work with you|available|contact|email|dm me|interested|business|website|websites)\b/i.test(t)) {
    return {
      category: 'potential_client',
      shouldReply: true,
      requiresAttention: false,
      relationshipHint: 'potential_client',
      emojiIntent: 'none',
      isEmojiOnly: false,
    };
  }
  if (/\b(react|next\.?js|tailwind|stack|hosting|seo|lighthouse|api|code|how did you build)\b/i.test(t)) {
    return {
      category: 'technical_question',
      shouldReply: true,
      requiresAttention: false,
      relationshipHint: 'general',
      emojiIntent: 'none',
      isEmojiOnly: false,
    };
  }
  if (/\b(suggest|improve|tip|could be better|feedback)\b/i.test(t)) {
    return {
      category: 'constructive_feedback',
      shouldReply: true,
      requiresAttention: false,
      relationshipHint: 'general',
      emojiIntent: 'none',
      isEmojiOnly: false,
    };
  }
  if (/\b(love|awesome|great|clean|fire|amazing|nice|cool|superb|well done|brilliant|lassanai|supiri)\b/i.test(t)) {
    return {
      category: 'compliment',
      shouldReply: true,
      requiresAttention: false,
      relationshipHint: 'general',
      emojiIntent: 'none',
      isEmojiOnly: false,
    };
  }
  if (/\?/.test(t)) {
    return {
      category: 'general_question',
      shouldReply: true,
      requiresAttention: false,
      relationshipHint: 'general',
      emojiIntent: 'none',
      isEmojiOnly: false,
    };
  }
  return {
    category: 'general_question',
    shouldReply: true,
    requiresAttention: false,
    relationshipHint: 'general',
    emojiIntent: 'none',
    isEmojiOnly: false,
  };
}

const INVALID_PLACEHOLDER_HANDLES = new Set([
  '_',
  '__',
  '-',
  '.',
  'contact',
  'commenter',
  'unknown',
  'user',
  'anonymous',
  'null',
  'undefined',
  'none',
]);

/**
 * Validates whether a string is a real, verified Instagram/TikTok handle.
 * Rejects malformed symbols ("_"), placeholders ("contact", "commenter"),
 * display names with spaces/emojis, or deleted-account tokens.
 */
export function isValidPlatformUsername(raw: string | null | undefined): boolean {
  if (!raw || typeof raw !== 'string') return false;
  const clean = raw.trim().replace(/^@+/, '');
  if (!clean || clean.length < 2 || clean.length > 64) return false;
  if (INVALID_PLACEHOLDER_HANDLES.has(clean.toLowerCase())) return false;
  if (/^__deleted__/i.test(clean)) return false;
  // Instagram & TikTok usernames contain only ASCII letters, digits, dots, underscores, and at least one alphanumeric char
  if (!/^[a-zA-Z0-9._]+$/.test(clean)) return false;
  if (!/[a-zA-Z0-9]/.test(clean)) return false;
  return true;
}

export function isDeletedAccountToken(raw: string | null | undefined): boolean {
  return typeof raw === 'string' && /^__deleted__/i.test(raw.trim());
}

export interface ExtractedParticipantIdentity {
  participantId: string | null;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  profileUrl: string | null;
  conversationUrl: string | null;
  isDeletedAccount: boolean;
}

/**
 * Extracts verified participant identity from Zernio conversation, message, comment, or webhook payloads.
 * NEVER fabricates a handle from a display name, and NEVER confuses the connected business account
 * with the external customer.
 */
export function extractParticipantIdentity(
  obj: Record<string, unknown>,
  ownIdentities: {
    username: string;
    displayName?: string | null;
    accountId?: string | null;
    platformUserId?: string | null;
    instagramScopedId?: string | null;
    tiktokCommentAuthorId?: string | null;
  },
  platform?: 'instagram' | 'tiktok'
): ExtractedParticipantIdentity {
  const ownLowerSet = new Set(
    [
      ownIdentities.username,
      ownIdentities.displayName,
      ownIdentities.accountId,
      ownIdentities.platformUserId,
      ownIdentities.instagramScopedId,
      ownIdentities.tiktokCommentAuthorId,
    ]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map((v) => v.trim().replace(/^@+/, '').toLowerCase())
  );

  const isOwn = (val: string | null | undefined): boolean => {
    if (!val) return false;
    return ownLowerSet.has(val.trim().replace(/^@+/, '').toLowerCase());
  };

  const candidates: Array<Record<string, unknown>> = [obj];
  const nestedKeys = ['participant', 'sender', 'contact', 'user', 'from', 'author', 'conversation'];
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
        const u = String(pr.username ?? pr.uniqueId ?? pr.handle ?? '');
        const pid = String(pr.id ?? pr.participantId ?? '');
        if (!isOwn(u) && !isOwn(pid)) {
          candidates.push(pr);
        }
      }
    }
  }

  let participantId: string | null = null;
  let username: string | null = null;
  let displayName: string | null = null;
  let avatarUrl: string | null = null;
  let profileUrl: string | null = null;
  let conversationUrl: string | null = null;
  let isDeletedAccount = false;

  for (const c of candidates) {
    if (!participantId) {
      const idVal =
        c.participantId ??
        c.senderId ??
        c.authorId ??
        c.userId ??
        c.contactId ??
        // Only take `id` from nested participant/sender/author objects (not top-level message id)
        (c !== obj ? c.id : null);
      if (typeof idVal === 'string' && idVal.trim() && !isOwn(idVal)) {
        participantId = idVal.trim();
      }
    }

    if (!username) {
      // Strictly check explicit username/handle fields — NEVER fall back to displayName!
      const h =
        c.participantUsername ??
        c.contactUsername ??
        c.senderUsername ??
        c.authorUsername ??
        c.uniqueId ??
        c.unique_id ??
        c.handle ??
        // Note: on conversation/account objects, `accountUsername` is OUR own account, so skip it;
        // `username` on nested sender/participant/author or comment objects is the customer's handle.
        (c === obj && obj.accountUsername ? null : c.username);
      if (typeof h === 'string' && h.trim()) {
        if (isDeletedAccountToken(h)) {
          isDeletedAccount = true;
        } else {
          const clean = h.trim().replace(/^@+/, '');
          if (!isOwn(clean) && isValidPlatformUsername(clean)) {
            username = clean;
          }
        }
      }
    }

    if (!displayName) {
      const n =
        c.participantName ??
        c.senderName ??
        c.commenterName ??
        c.authorName ??
        c.displayName ??
        c.display_name ??
        c.nickname ??
        (c !== obj ? c.name : null);
      if (typeof n === 'string' && n.trim()) {
        if (isDeletedAccountToken(n)) {
          isDeletedAccount = true;
        } else if (!isOwn(n)) {
          displayName = n.trim();
        }
      }
    }

    if (!avatarUrl) {
      const pic =
        c.participantPicture ??
        c.participantAvatar ??
        c.senderAvatar ??
        c.senderPicture ??
        c.authorAvatar ??
        c.profilePicture ??
        c.profilePictureUrl ??
        c.avatarUrl ??
        c.avatar;
      if (typeof pic === 'string' && /^https?:\/\//i.test(pic.trim())) {
        avatarUrl = pic.trim();
      }
    }

    if (!profileUrl) {
      const pu = c.participantProfileUrl ?? c.senderProfileUrl ?? c.authorProfileUrl ?? c.profileUrl;
      if (typeof pu === 'string' && /^https?:\/\//i.test(pu.trim())) {
        profileUrl = pu.trim();
      }
    }

    if (!conversationUrl) {
      const cu = c.conversationUrl ?? c.threadUrl ?? c.permalink ?? (c === obj ? c.url : null);
      if (typeof cu === 'string' && /^https?:\/\//i.test(cu.trim())) {
        conversationUrl = cu.trim();
      }
    }
  }

  // Some Zernio message endpoints put the actual Instagram handle into `senderName` when no separate
  // `senderUsername` is returned (e.g. `senderName: "dhakshitha.y"`). If `displayName` looks strictly
  // like a handle (contains no spaces, lowercase/dots/underscores only) and `username` is still null,
  // we still do NOT fabricate a handle from a stylized display name; only promote if it has a dot/underscore
  // and matches strict handle syntax with no uppercase/spaces (or keep username null so conversation-level username wins).
  if (!profileUrl && username && platform) {
    profileUrl =
      platform === 'instagram'
        ? `https://www.instagram.com/${username}/`
        : `https://www.tiktok.com/@${username}`;
  }

  if (isDeletedAccount && !displayName) {
    displayName = 'Deleted Account';
  }

  return {
    participantId,
    username,
    displayName,
    avatarUrl,
    profileUrl,
    conversationUrl,
    isDeletedAccount,
  };
}

/**
 * Legacy helper preserved for backwards compatibility with existing callers/tests.
 * Never fabricates malformed handles like "_" or "contact".
 */
export function extractParticipantInfo(
  obj: Record<string, unknown>,
  ownUsername: string,
  _fallbackHandle = ''
): { handle: string; name: string | null } {
  const id = extractParticipantIdentity(obj, { username: ownUsername });
  return {
    handle: id.username ?? '',
    name: id.displayName,
  };
}
