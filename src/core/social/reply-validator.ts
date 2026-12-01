/**
 * Strict Customer-Facing Reply Validator & Reasoning Stripper.
 * Guarantees that internal system instructions, chain-of-thought reasoning,
 * thinking tags, raw JSON, provider errors, or secrets can NEVER be delivered
 * to Instagram or TikTok customers via Zernio.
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
  /^\s*(thinking|reasoning|analysis|thought|plan)\s*:/im,
  /<\/?(think|thinking|reasoning|analysis|thought)\b/i,
  /\b(sk-[a-zA-Z0-9]{16,}|tvly-[a-zA-Z0-9]{12,}|exa_[a-zA-Z0-9]{12,}|Bearer\s+[a-zA-Z0-9._-]{20,})\b/,
  /\b(ECONNREFUSED|ETIMEDOUT|SQLSTATE|TypeError:|ReferenceError:|HTTP 50\d|HTTP 429|error\s+\d{3}|rate[_\s-]?limit|insufficient[_\s-]?quota|api[_\s-]?key|service\s+unavailable|internal\s+server\s+error)\b/i,
];

export function stripThinkingTags(raw: string): string {
  if (!raw) return '';
  let text = raw
    // Remove complete <think>...</think> or <reasoning>...</reasoning> blocks
    .replace(/<(think|thinking|reasoning|thought)>[\s\S]*?<\/\1>/gi, '')
    // If a thinking tag was opened and truncated before closing, discard everything from the opening tag onward
    .replace(/<(think|thinking|reasoning|thought)>[\s\S]*$/gi, '')
    .trim();

  // Strip surrounding markdown code fences
  text = text.replace(/^```(?:json|text)?\s*/i, '').replace(/\s*```$/i, '').trim();
  return text;
}

export function validateCustomerReplyText(text: string): {
  valid: boolean;
  replyText: string;
  reason?: string;
} {
  const cleaned = stripThinkingTags(text).replace(/^["']|["']$/g, '').trim();
  if (!cleaned || cleaned.length < 2) {
    return { valid: false, replyText: '', reason: 'Reply was empty after stripping reasoning/formatting.' };
  }
  if (cleaned.length > 1200) {
    return { valid: false, replyText: '', reason: 'Reply exceeded safe customer message length (1200 chars).' };
  }
  // Reject raw JSON objects/arrays accidentally emitted as final text
  if ((cleaned.startsWith('{') && cleaned.endsWith('}')) || (cleaned.startsWith('[') && cleaned.endsWith(']'))) {
    return { valid: false, replyText: '', reason: 'Raw JSON payload cannot be sent as a customer reply.' };
  }
  // Reject numbered rule lists (classic prompt-echo/thinking leakage pattern)
  if (/\n\s*1\.\s+.*\n\s*2\.\s+.*\n\s*3\.\s+/s.test(cleaned)) {
    return { valid: false, replyText: '', reason: 'Detected numbered instruction/reasoning list in reply.' };
  }
  for (const rx of LEAKED_INSTRUCTION_PATTERNS) {
    if (rx.test(cleaned)) {
      return {
        valid: false,
        replyText: '',
        reason: `Blocked potential internal reasoning, instruction, or secret leakage (${rx.source.slice(0, 48)}).`,
      };
    }
  }
  return { valid: true, replyText: cleaned };
}

/**
 * Extracts `final_reply` from a structured JSON AI response (`{"final_reply":"..."}`)
 * or falls back to strict plain-text validation if the model returned plain text,
 * rejecting any leaked reasoning, meta-commentary, or malformed output.
 */
export function extractAndValidateAiReply(raw: string): {
  valid: boolean;
  replyText: string;
  reason?: string;
} {
  const stripped = stripThinkingTags(raw);
  if (!stripped) {
    return { valid: false, replyText: '', reason: 'AI returned empty or thinking-only output.' };
  }

  // Try structured JSON extraction first
  const jsonStart = stripped.indexOf('{');
  const jsonEnd = stripped.lastIndexOf('}');
  if (jsonStart !== -1 && jsonEnd <= jsonStart) {
    if (stripped.startsWith('{') || /"final_reply"\s*:/i.test(stripped)) {
      return { valid: false, replyText: '', reason: 'Malformed/truncated JSON response from AI.' };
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
        return validateCustomerReplyText(candidate);
      }
      return { valid: false, replyText: '', reason: 'JSON response missing string final_reply field.' };
    } catch {
      // If it started with '{' and failed JSON.parse, it's likely truncated JSON — reject!
      if (stripped.startsWith('{')) {
        return { valid: false, replyText: '', reason: 'Malformed/truncated JSON response from AI.' };
      }
    }
  }

  return validateCustomerReplyText(stripped);
}
