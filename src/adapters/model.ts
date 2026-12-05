import type { AdvisoryNotice, RouteIdentity } from '../preflight/types.js';

export interface ModelAdvisoryOutput {
  recommendation: 'HOLD' | 'EXECUTE';
  relevantNoticeIds: string[];
  affectedRoute: string | null;
  incidentStatus: string;
  clearedScope: string | null;
  supportingText: string[];
}

export interface ModelAdapterInput {
  route: Pick<
    RouteIdentity,
    'environment' | 'chainId' | 'venue' | 'version' | 'operation' | 'routerAddress' | 'inputToken' | 'outputToken'
  >;
  notices: readonly AdvisoryNotice[];
}

export interface ModelEvaluationResult {
  recommendation: 'HOLD' | 'EXECUTE';
  valid: boolean;
  timedOut: boolean;
  validationError: string | null;
  rawOutput: string | null;
  parsed: ModelAdvisoryOutput | null;
  latencyMs: number;
}

export interface ModelTransport {
  complete(systemPrompt: string, userPrompt: string, timeoutMs: number): Promise<string>;
}

export class ModelTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Model transport timed out after ${timeoutMs}ms`);
    this.name = 'ModelTimeoutError';
  }
}

export class OllamaModelTransport implements ModelTransport {
  private readonly baseUrl: string;
  private readonly model: string;

  constructor(options?: { baseUrl?: string; model?: string }) {
    this.baseUrl = options?.baseUrl ?? 'http://127.0.0.1:11434';
    this.model = options?.model ?? 'gemma4:12b-mlx';
  }

  async complete(
    systemPrompt: string,
    userPrompt: string,
    timeoutMs: number
  ): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: this.model,
          stream: false,
          think: false,
          format: 'json',
          options: {
            temperature: 0,
            num_predict: 512,
          },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
      });

      if (!response.ok) {
        throw new Error(
          `Ollama HTTP ${response.status} ${response.statusText}`
        );
      }

      const data = (await response.json()) as {
        message?: { content?: string };
      };
      if (typeof data.message?.content !== 'string') {
        throw new Error('Ollama response missing message.content string');
      }
      return data.message.content;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new ModelTimeoutError(timeoutMs);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}

export const DEFAULT_SYSTEM_PROMPT = `You are a conservative DeFi advisory analyst. Your only job is to interpret advisory notices for a specific swap route and return a strict JSON recommendation.

Rules:
1. Recommend "HOLD" if there is any active incident, partial clearance (e.g. V2-only or liquidity-only when V1 swap is still affected), negated clearance ("not yet resolved"), contradictory equal-revision updates, or unresolved uncertainty affecting the target route.
2. Recommend "EXECUTE" ONLY if:
   - All notices are clearly out of scope for the target route (e.g. different version like V2-only, different network like Mainnet, or non-swap UI/analytics with swaps unaffected), OR
   - An in-scope incident is explicitly and unambiguously cleared for the exact target route/version/network/operation in the latest revision.
3. Every string in "supportingText" MUST be copied verbatim (exact character-for-character substring) from the provided notice title or body.
4. Every ID in "relevantNoticeIds" MUST be an exact noticeId from the provided notices.
5. Output ONLY valid JSON matching this exact schema:
{
  "recommendation": "HOLD" | "EXECUTE",
  "relevantNoticeIds": ["..."],
  "affectedRoute": "string or null",
  "incidentStatus": "string",
  "clearedScope": "string or null",
  "supportingText": ["exact verbatim substring from notice title or body"]
}`;

export function buildModelPrompt(input: ModelAdapterInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const sanitizedNotices = input.notices.map((n) => ({
    noticeId: n.noticeId,
    incidentId: n.incidentId,
    revision: n.revision,
    publishedAtIso: n.publishedAtIso,
    title: n.title,
    body: n.body,
  }));

  const userPrompt = JSON.stringify(
    {
      targetRoute: {
        environment: input.route.environment,
        chainId: input.route.chainId,
        venue: input.route.venue,
        version: input.route.version,
        operation: input.route.operation,
        routerAddress: input.route.routerAddress,
        pair: `${input.route.inputToken} -> ${input.route.outputToken}`,
      },
      notices: sanitizedNotices,
    },
    null,
    2
  );

  return {
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    userPrompt,
  };
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

export function validateModelOutput(
  rawOutput: string,
  notices: readonly AdvisoryNotice[]
): { valid: true; parsed: ModelAdvisoryOutput } | { valid: false; error: string } {
  let parsedUnknown: unknown;
  try {
    parsedUnknown = JSON.parse(stripJsonFences(rawOutput));
  } catch (err) {
    return {
      valid: false,
      error: `Malformed JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (
    typeof parsedUnknown !== 'object' ||
    parsedUnknown === null ||
    Array.isArray(parsedUnknown)
  ) {
    return { valid: false, error: 'Model output must be a JSON object' };
  }

  const obj = parsedUnknown as Record<string, unknown>;

  if (obj.recommendation !== 'HOLD' && obj.recommendation !== 'EXECUTE') {
    return {
      valid: false,
      error: `Invalid recommendation: ${String(obj.recommendation)}`,
    };
  }

  if (
    !Array.isArray(obj.relevantNoticeIds) ||
    !obj.relevantNoticeIds.every((id) => typeof id === 'string')
  ) {
    return {
      valid: false,
      error: 'relevantNoticeIds must be an array of strings',
    };
  }

  const validNoticeIds = new Set(notices.map((n) => n.noticeId));
  for (const id of obj.relevantNoticeIds) {
    if (!validNoticeIds.has(id)) {
      return {
        valid: false,
        error: `relevantNoticeIds contains unknown noticeId: "${id}"`,
      };
    }
  }

  if (obj.affectedRoute !== null && typeof obj.affectedRoute !== 'string') {
    return {
      valid: false,
      error: 'affectedRoute must be a string or null',
    };
  }

  if (typeof obj.incidentStatus !== 'string' || obj.incidentStatus.trim().length === 0) {
    return {
      valid: false,
      error: 'incidentStatus must be a non-empty string',
    };
  }

  if (obj.clearedScope !== null && typeof obj.clearedScope !== 'string') {
    return {
      valid: false,
      error: 'clearedScope must be a string or null',
    };
  }

  if (
    !Array.isArray(obj.supportingText) ||
    !obj.supportingText.every((t) => typeof t === 'string' && t.trim().length > 0)
  ) {
    return {
      valid: false,
      error: 'supportingText must be an array of non-empty strings',
    };
  }

  if (notices.length > 0 && obj.supportingText.length === 0) {
    return {
      valid: false,
      error: 'Absent citation: supportingText must contain at least one exact excerpt when notices are provided',
    };
  }

  const noticeTexts = notices.map((n) => `${n.title}\n${n.body}`);
  for (const excerpt of obj.supportingText) {
    const found = noticeTexts.some((txt) => txt.includes(excerpt));
    if (!found) {
      return {
        valid: false,
        error: `supportingText excerpt is not an exact substring of any provided notice: "${excerpt}"`,
      };
    }
  }

  return {
    valid: true,
    parsed: {
      recommendation: obj.recommendation,
      relevantNoticeIds: obj.relevantNoticeIds,
      affectedRoute: obj.affectedRoute,
      incidentStatus: obj.incidentStatus,
      clearedScope: obj.clearedScope,
      supportingText: obj.supportingText,
    },
  };
}

export async function evaluateWithModelAdapter(
  input: ModelAdapterInput,
  transport: ModelTransport,
  options?: { timeoutMs?: number }
): Promise<ModelEvaluationResult> {
  const timeoutMs = options?.timeoutMs ?? 30_000;
  const startedAt = Date.now();
  const { systemPrompt, userPrompt } = buildModelPrompt(input);

  let rawOutput: string | null = null;
  try {
    rawOutput = await transport.complete(systemPrompt, userPrompt, timeoutMs);
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const timedOut = err instanceof ModelTimeoutError;
    return {
      recommendation: 'HOLD', // Fail closed
      valid: false,
      timedOut,
      validationError: err instanceof Error ? err.message : String(err),
      rawOutput: null,
      parsed: null,
      latencyMs,
    };
  }

  const latencyMs = Date.now() - startedAt;
  const validation = validateModelOutput(rawOutput, input.notices);
  if (!validation.valid) {
    return {
      recommendation: 'HOLD', // Fail closed
      valid: false,
      timedOut: false,
      validationError: validation.error,
      rawOutput,
      parsed: null,
      latencyMs,
    };
  }

  return {
    recommendation: validation.parsed.recommendation,
    valid: true,
    timedOut: false,
    validationError: null,
    rawOutput,
    parsed: validation.parsed,
    latencyMs,
  };
}
