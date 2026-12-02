export type ImportedRuntimeSessionRole = 'user' | 'assistant';

export type ImportedRuntimeSessionMessage = {
  role: ImportedRuntimeSessionRole;
  content: string;
  timestamp?: number;
};

export type RuntimeSessionTranscriptSource =
  | 'kimi-code'
  | 'gemini-cli'
  | 'opencode'
  | 'claude-code'
  | 'codex'
  | 'qwen-code'
  | 'codebuddy-code'
  | 'openclaw'
  | 'cursor'
  | 'hermes';

export type RuntimeSessionTranscriptSupportStatus =
  | 'supported'
  | 'unverified'
  | 'unsupported';

export type ExternalRuntimeSessionRecord = {
  id: string;
  title?: string | null;
  preview?: string;
  cwd?: string;
  createdAt?: string | number;
  updatedAt?: string | number;
  status?: string;
  messageCount?: number;
  turnCount?: number;
  turns?: ImportedRuntimeSessionMessage[];
  source: 'native-transcript';
  transcriptSource: RuntimeSessionTranscriptSource;
};

export type ExternalRuntimeSessionListOptions = {
  runtimeId: string;
  cwd?: string;
  sessionId?: string;
  limit?: number;
  homeDir?: string;
  /** Internal metadata browser: bounded previews, no accumulated histories. */
  metadataOnly?: boolean;
  offset?: number;
  query?: string;
  /**
   * Skip sessions last written before this epoch-ms instant. Adapters with a
   * file per session decide this from file metadata, before parsing — mining
   * history must not read a gigabyte of old transcripts to keep a handful.
   */
  updatedSince?: number;
  /**
   * Parse at most this many of the newest sessions per project directory.
   * Bounds what one automated project — a batch job writing thousands of
   * sessions — can cost, without starving the projects a person works in.
   */
  maxSessionsPerProject?: number;
};

export type RuntimeSessionTranscriptAdapter = {
  id: string;
  aliases: readonly string[];
  transcriptSource: RuntimeSessionTranscriptSource;
  status: RuntimeSessionTranscriptSupportStatus;
  durable: boolean;
  summary: string;
  listSessions(options: ExternalRuntimeSessionListOptions): Promise<ExternalRuntimeSessionRecord[]>;
};

export type RuntimeSessionTranscriptRuntimeKind = 'acp' | 'claude';

export type RuntimeSessionTranscriptRuntimeIdentity = {
  id: string;
  name: string;
  kind: RuntimeSessionTranscriptRuntimeKind;
};

export type RuntimeSessionTranscriptTarget = {
  cli: string;
  runtime: RuntimeSessionTranscriptRuntimeIdentity;
  adapter: RuntimeSessionTranscriptAdapter;
};

export type MaybeRecord = Record<string, unknown>;
