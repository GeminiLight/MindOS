import { json, type MindosServerResponse } from './response.js';

/** Capability id the Obsidian compatibility host (community plugin runtime) is reported under. */
export const OBSIDIAN_PLUGINS_CAPABILITY = 'obsidian-plugins' as const;

/**
 * Optional host runtimes a client may ask about. The Next/Web host injects
 * them; the standalone Product Server leaves the slot empty, so every flag
 * reads `false` there. Surfaced to the UI through `GET /api/settings`.
 */
export type MindosHostCapabilities = {
  /** Obsidian community plugins run inside the Web host's Node process. */
  obsidianPlugins?: boolean;
};

/** The resolved, always-boolean projection returned in the settings payload. */
export type MindosHostCapabilityFlags = {
  obsidianPlugins: boolean;
};

export function resolveHostCapabilities(capabilities: MindosHostCapabilities | undefined): MindosHostCapabilityFlags {
  return { obsidianPlugins: capabilities?.obsidianPlugins === true };
}

export type CapabilityUnavailableBody = {
  ok: false;
  error: string;
  code: 'capability_unavailable';
  capability: string;
};

export const OBSIDIAN_PLUGINS_UNAVAILABLE_MESSAGE =
  'Obsidian plugins are not available on this MindOS server. They run only in the MindOS Web host; '
  + 'your notes, search and agents are unaffected.';

/**
 * Same 501 shape the Feishu inbound routes answer with (`error` + `code`),
 * plus the capability id so clients can hide the feature instead of retrying.
 */
export function capabilityUnavailable(capability: string, error: string): MindosServerResponse<CapabilityUnavailableBody> {
  return json({ ok: false as const, error, code: 'capability_unavailable' as const, capability }, { status: 501 });
}
