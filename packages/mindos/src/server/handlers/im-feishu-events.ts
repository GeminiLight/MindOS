import { existsSync, readFileSync } from 'node:fs';
import { json, type MindosServerResponse } from '../response.js';

export type FeishuWebhookDispatchInput = {
  /** The stored Feishu platform config (credentials, encrypt key, verification token). */
  config: unknown;
  body: Record<string, unknown>;
  /** Request headers, lower-cased; the Lark SDK reads the signature headers from them. */
  headers: Record<string, string>;
};

export type FeishuWebhookDispatchResult = {
  status: number;
  body: unknown;
};

/**
 * Inbound Feishu delivery. Verification (url_verification challenge, encrypt
 * key decryption, signature / verification-token checks) and message handling
 * belong to the dispatcher the host injects; the Web host wraps the Lark SDK
 * `EventDispatcher` and its headless-agent reply loop. A host without them
 * answers 501 `capability_unavailable` instead of pretending to accept events.
 */
export type ImFeishuEventServices = {
  configPath?: string;
  getPlatformConfig?(platform: 'feishu'): unknown;
  dispatchFeishuWebhook?(input: FeishuWebhookDispatchInput): Promise<FeishuWebhookDispatchResult>;
  /** Handles one `im.message.receive_v1` event from the long-connection client. */
  handleFeishuMessageEvent?(event: unknown): Promise<Record<string, unknown>>;
};

function capabilityUnavailable<T extends Record<string, unknown>>(extra: T, error: string): MindosServerResponse<T & { error: string; code: 'capability_unavailable' }> {
  return json({ ...extra, error, code: 'capability_unavailable' as const }, { status: 501 });
}

function readStoredFeishuConfig(services: ImFeishuEventServices): unknown {
  if (services.getPlatformConfig) return services.getPlatformConfig('feishu');
  // No configured store means no Feishu config, never a read of the process home.
  if (!services.configPath || !existsSync(services.configPath)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(services.configPath, 'utf-8')) as { providers?: Record<string, unknown> };
    return parsed?.providers?.feishu;
  } catch {
    return undefined;
  }
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/**
 * `POST /api/im/webhook/feishu`. The config check comes first so an
 * unconfigured install answers 503 without parsing anything; the body is read
 * lazily (`readBody` resolves `undefined` for invalid JSON, which answers 500
 * like the original Next route).
 */
export async function handleImFeishuWebhookPost(
  readBody: () => Promise<unknown>,
  headers: Headers,
  services: ImFeishuEventServices = {},
): Promise<MindosServerResponse<unknown>> {
  try {
    const config = readStoredFeishuConfig(services);
    if (!config) return json({ error: 'Feishu is not configured' }, { status: 503 });

    const body = await readBody();
    if (body === undefined) return json({ error: 'Invalid JSON body' }, { status: 500 });
    if (!services.dispatchFeishuWebhook) {
      return capabilityUnavailable({}, 'Feishu webhook delivery is not available on this MindOS host.');
    }

    const result = await services.dispatchFeishuWebhook({
      config,
      body: (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>,
      headers: Object.fromEntries(headers.entries()),
    });
    return json(result.body, { status: result.status });
  } catch (error) {
    return json({ error: errorMessage(error, 'Failed to handle Feishu webhook') }, { status: 500 });
  }
}

/** `POST /api/im/feishu/long-connection/event`: one SDK message event relayed by the long-connection client. */
export async function handleImFeishuLongConnectionEventPost(
  readBody: () => Promise<unknown>,
  services: ImFeishuEventServices = {},
): Promise<MindosServerResponse<Record<string, unknown>>> {
  try {
    const event = await readBody();
    if (event === undefined) return json({ ok: false, error: 'Invalid JSON body' }, { status: 500 });
    if (!services.handleFeishuMessageEvent) {
      return capabilityUnavailable({ ok: false }, 'Feishu message handling is not available on this MindOS host.');
    }
    return json(await services.handleFeishuMessageEvent(event));
  } catch (error) {
    return json({ ok: false, error: errorMessage(error, 'Failed to process event') }, { status: 500 });
  }
}
