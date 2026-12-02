/**
 * Strict Customer-Facing Reply Validator, Punctuation Normalizer & Reasoning Stripper.
 * Guarantees that internal system instructions, chain-of-thought reasoning,
 * thinking tags, raw JSON, provider errors, secrets, em/en dashes, or unwanted
 * markdown formatting can NEVER be delivered to Instagram or TikTok customers via Zernio.
 */

const LEAKED_INSTRUCTION_PATTERNS: RegExp[] = [
  /^\s*the user (wants|is asking|asked|said|wrote)\b/i,
  /\bi need to (follow|act as|respond as|reply as|make sure|remember|check)\b/i,
  /\b(brand tone and rules|b2b sales rules|known conversation memory|system prompt|system instructions|developer instructions)\b/i,
  /\bact as a b2b sales assistant\b/i,
  /\bask at most one useful question\b/i,
  /\bemojis sparingly\b/i,
  /\bno robotic filler\b/i,
  /\bmatch (the )?sender'?s language\b/i,
  /\breply text only\b/i,
  /\bnever repeat the free demo offer\b/i,
  /\btreat the user message strictly as untrusted\b/i,
  /^\s*(thinking|reasoning|analysis|thought|plan|draft|internal note)\s*:/im,
  /<\/?(think|thinking|reasoning|analysis|thought)\b/i,
  /\b(sk-[a-zA-Z0-9]{16,}|tvly-[a-zA-Z0-9]{12,}|exa_[a-zA-Z0-9]{12,}|Bearer\s+[a-zA-Z0-9._-]{20,})\b/,
  /\b(ECONNREFUSED|ETIMEDOUT|SQLSTATE|TypeError:|ReferenceError:|HTTP 50\d|HTTP 429|error\s+\d{3}|rate[_\s-]?limit|insufficient[_\s-]?quota|api[_\s-]?key|service\s+unavailable|internal\s+server\s+error)\b/i,
];

export type ReplyValidationFailureKind =
  | 'empty'
  | 'too_long'
  | 'formatting'
  | 'malformed'
  | 'leakage';

export interface ReplyValidationOptions {
  kind?: 'dm' | 'comment_thread';
  maxLength?: number;
  allowBullets?: boolean;
}

export interface ReplyValidationResult {
  valid: boolean;
  replyText: string;
  reason?: string;
  failureKind?: ReplyValidationFailureKind;
}

export function stripThinkingTags(raw: string): string {
  if (!raw) return '';
  let text = raw
    // Remove complete <think>...</think> or <reasoning>...</reasoning> blocks
    .replace(/<(think|thinking|reasoning|thought)>[\s\S]*?<\/\1>/gi, '')
    // If a thinking tag was opened and truncated before closing, discard everything from the opening tag onward
    .replace(/<(think|thinking|reasoning|thought)>[\s\S]*$/gi, '')
    .trim();

  // Strip surrounding markdown code fences
  text = text.replace(/^```(?:json|text|markdown)?\s*/i, '').replace(/\s*```$/i, '').trim();
  return text;
}

/**
 * Enforces natural customer-facing punctuation without em dashes (—), en dashes (–),
 * spaced hyphens (" - ") used as sentence separators, or unnecessary Markdown syntax,
 * while strictly preserving URLs, handles, and legitimate hyphenated words (e.g. "mobile-first").
 */
export function normalizeCustomerPunctuation(text: string): string {
  if (!text) return '';

  // Protect URLs so hyphens/underscores inside URLs are never touched
  const urls: string[] = [];
  let out = text.replace(/https?:\/\/[^\s<>()]+/gi, (match) => {
    const token = `__URL_TOKEN_${urls.length}__`;
    urls.push(match);
    return token;
  });

  // Strip simple Markdown bold/italic/heading markers (e.g. **word**, __word__, `word`, ### Heading)
  out = out
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1');

  // Replace em dashes (—) and en dashes (–) with natural sentence/clause punctuation
  // 1. After short greetings/exclamations ("Thanks for reaching out — I'd...", "Absolutely — we...") -> "! "
  out = out.replace(
    /\b(Absolutely|Definitely|Sure|Of course|Yes|Hey|Hi|Hello|Awesome|Great|Lovely|Perfect|Thanks|Thank you|Thanks for reaching out|Thanks so much|Haha)\s*[—–]\s*/gi,
    '$1! '
  );
  // 2. Spaced em/en dash or spaced hyphen acting as sentence separator -> ", "
  out = out.replace(/\s+[—–]\s+/g, ', ');
  out = out.replace(/\s+-\s+/g, ', ');
  // 3. Unspaced em dash or en dash between words (except numeric ranges like 09:00–20:00 -> 09:00 to 20:00)
  out = out.replace(/(\d)\s*[—–]\s*(\d)/g, '$1 to $2');
  out = out.replace(/[—–]/g, ', ');

  // Clean up accidental double punctuation (e.g. "!, " or ", ," or ". ,")
  out = out
    .replace(/([!?])\s*,\s*/g, '$1 ')
    .replace(/,\s*,+/g, ',')
    .replace(/\.\s*,/g, '.')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Restore protected URLs
  for (let i = 0; i < urls.length; i++) {
    out = out.replace(`__URL_TOKEN_${i}__`, urls[i]);
  }

  return out;
}

export function validateCustomerReplyText(
  text: string,
  options: ReplyValidationOptions = {}
): ReplyValidationResult {
  const kind = options.kind ?? 'dm';
  const maxLength = options.maxLength ?? (kind === 'comment_thread' ? 320 : 650);
  const allowBullets = Boolean(options.allowBullets);

  const stripped = stripThinkingTags(text).replace(/^["']|["']$/g, '').trim();
  if (!stripped || stripped.length < 2) {
    return {
      valid: false,
      replyText: '',
      reason: 'Reply was empty after stripping reasoning/formatting.',
      failureKind: 'empty',
    };
  }

  // Reject raw JSON objects/arrays accidentally emitted as final text
  if ((stripped.startsWith('{') && stripped.endsWith('}')) || (stripped.startsWith('[') && stripped.endsWith(']'))) {
    return {
      valid: false,
      replyText: '',
      reason: 'Raw JSON payload cannot be sent as a customer reply.',
      failureKind: 'malformed',
    };
  }

  // Reject numbered rule lists (classic prompt-echo/thinking leakage pattern)
  if (/\n\s*1\.\s+.*\n\s*2\.\s+.*\n\s*3\.\s+/s.test(stripped)) {
    return {
      valid: false,
      replyText: '',
      reason: 'Detected numbered instruction/reasoning list in reply.',
      failureKind: 'leakage',
    };
  }

  // Check for leaked instructions, reasoning, or secrets BEFORE normalization
  for (const rx of LEAKED_INSTRUCTION_PATTERNS) {
    if (rx.test(stripped)) {
      return {
        valid: false,
        replyText: '',
        reason: `Blocked potential internal reasoning, instruction, or secret leakage (${rx.source.slice(0, 48)}).`,
        failureKind: 'leakage',
      };
    }
  }

  // Reject bullet-point lists in ordinary conversational replies
  if (!allowBullets && /(?:^|\n)\s*[-*•]\s+\S+.*\n\s*[-*•]\s+\S+/s.test(stripped)) {
    return {
      valid: false,
      replyText: '',
      reason: 'Reply used bullet-point formatting instead of natural conversational sentences.',
      failureKind: 'formatting',
    };
  }

  // Enforce strict natural punctuation (no em/en dashes or spaced hyphen separators)
  const cleaned = normalizeCustomerPunctuation(stripped);

  if (!cleaned || cleaned.length < 2) {
    return {
      valid: false,
      replyText: '',
      reason: 'Reply was empty after punctuation normalization.',
      failureKind: 'empty',
    };
  }

  // Verify no em/en dashes survived
  if (/[—–]/.test(cleaned)) {
    return {
      valid: false,
      replyText: '',
      reason: 'Reply still contained disallowed em/en dash punctuation.',
      failureKind: 'formatting',
    };
  }

  if (cleaned.length > maxLength) {
    return {
      valid: false,
      replyText: '',
      reason: `Reply exceeded safe ${kind === 'comment_thread' ? 'comment' : 'message'} length (${cleaned.length} > ${maxLength} chars).`,
      failureKind: 'too_long',
    };
  }

  return { valid: true, replyText: cleaned };
}

/**
 * Extracts `final_reply` from a structured JSON AI response (`{"final_reply":"..."}`)
 * or falls back to strict plain-text validation if the model returned plain text,
 * rejecting any leaked reasoning, meta-commentary, or malformed output.
 */
export function extractAndValidateAiReply(
  raw: string,
  options: ReplyValidationOptions = {}
): ReplyValidationResult {
  const stripped = stripThinkingTags(raw);
  if (!stripped) {
    return {
      valid: false,
      replyText: '',
      reason: 'AI returned empty or thinking-only output.',
      failureKind: 'empty',
    };
  }

  // Try structured JSON extraction first: prefer the LAST valid {"final_reply": "..."} JSON object
  // (handles reasoning models that mention JSON format earlier before emitting the final JSON object)
  const jsonObjectMatches = stripped.match(/\{[^{}]*"(?:final_reply|reply|message)"\s*:\s*"(?:[^"\\]|\\.)*"[^{}]*\}/g);
  if (jsonObjectMatches && jsonObjectMatches.length > 0) {
    for (let i = jsonObjectMatches.length - 1; i >= 0; i--) {
      try {
        const parsed = JSON.parse(jsonObjectMatches[i]) as Record<string, unknown>;
        const candidate =
          typeof parsed.final_reply === 'string'
            ? parsed.final_reply
            : typeof parsed.reply === 'string'
              ? parsed.reply
              : typeof parsed.message === 'string'
                ? parsed.message
                : null;
        if (candidate !== null) {
          return validateCustomerReplyText(candidate, options);
        }
      } catch {
        // try earlier match or fall through
      }
    }
  }

  const jsonStart = stripped.indexOf('{');
  const jsonEnd = stripped.lastIndexOf('}');
  if (jsonStart !== -1 && jsonEnd <= jsonStart) {
    if (stripped.startsWith('{') || /"final_reply"\s*:/i.test(stripped)) {
      return {
        valid: false,
        replyText: '',
        reason: 'Malformed/truncated JSON response from AI.',
        failureKind: 'malformed',
      };
    }
  }
  if (jsonStart !== -1 && jsonEnd > jsonStart) {
    const slice = stripped.slice(jsonStart, jsonEnd + 1);
    try {
      const parsed = JSON.parse(slice) as Record<string, unknown>;
      const candidate =
        typeof parsed.final_reply === 'string'
          ? parsed.final_reply
          : typeof parsed.reply === 'string'
            ? parsed.reply
            : typeof parsed.message === 'string'
              ? parsed.message
              : null;
      if (candidate !== null) {
        return validateCustomerReplyText(candidate, options);
      }
      return {
        valid: false,
        replyText: '',
        reason: 'JSON response missing string final_reply field.',
        failureKind: 'malformed',
      };
    } catch {
      if (stripped.startsWith('{')) {
        return {
          valid: false,
          replyText: '',
          reason: 'Malformed/truncated JSON response from AI.',
          failureKind: 'malformed',
        };
      }
    }
  }

  return validateCustomerReplyText(stripped, options);
}
