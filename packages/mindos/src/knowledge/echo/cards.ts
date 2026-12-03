export const ECHO_CARD_SEGMENTS = ['imprint', 'insight', 'promotion'] as const;
export type EchoCardSegment = (typeof ECHO_CARD_SEGMENTS)[number];

export type EchoCardKind = 'digest' | 'moment' | 'pattern' | 'judgment' | 'agreement' | 'playbook' | 'practice';

export type EchoCardSourceMessageRef = {
  messageIndex: number;
  role: string;
  quote: string;
};

export type EchoCardSourceSession = {
  id: string;
  title?: string;
  runtime?: string;
  createdAt?: number;
  updatedAt?: number;
  messageRefs?: EchoCardSourceMessageRef[];
};

/**
 * Why an agreement card exists, as data rather than a sentence. The label used
 * to be baked in at generation time in the generation's locale, so a card made
 * in English stayed English in the Chinese UI — and an approved card is never
 * regenerated, so it stayed that way for good. The UI renders this instead.
 */
export type EchoAgreementProvenance =
  | { trigger: 'directive' }
  | { trigger: 'repetition'; occurrences: number; sessions: number };

export type EchoCardSource = {
  label: string;
  sessions: EchoCardSourceSession[];
  agreement?: EchoAgreementProvenance;
};

export type EchoGenerationTrigger = 'auto' | 'manual';
export type EchoScheduleMode = 'manual' | 'daily' | 'interval';
export type EchoOutputLocale = 'en' | 'zh';
export type EchoGenerationMode = 'deterministic' | 'lm';

export type EchoSchedule = {
  mode: EchoScheduleMode;
  dailyTime: string;
  intervalHours: number;
};

export type EchoScheduleStatus = EchoSchedule & {
  due: boolean;
  nextRunAt?: string;
};

export type EchoCardGeneration = {
  method: EchoGenerationMode;
  trigger: EchoGenerationTrigger;
  locale: EchoOutputLocale;
  taskId?: string;
  promptVersion?: string;
};

export type EchoCardReview = {
  status: 'pending' | 'approved' | 'rejected';
  reviewedAt?: string;
  note?: string;
  assetId?: string;
  targetPath?: string;
};

export type EchoCard = {
  id: string;
  segment: EchoCardSegment;
  kind: EchoCardKind;
  title: string;
  content: string;
  createdAt: string;
  updatedAt: string;
  source: EchoCardSource;
  confidence: number;
  status: 'active' | 'deleted';
  generatedAt: string;
  generation: EchoCardGeneration;
  userEdited?: boolean;
  review?: EchoCardReview;
};

export type EchoSegmentGenerationState = {
  checkpointAt?: string;
  lastGeneratedAt?: string;
  lastTrigger?: EchoGenerationTrigger;
  lastGenerationMode?: EchoGenerationMode;
  lastGenerationError?: string;
  schedule: EchoSchedule;
  runCount: number;
  windowMinutes: number;
};

export type EchoCardsState = {
  schemaVersion: 1;
  segments: Record<EchoCardSegment, EchoSegmentGenerationState>;
  cards: EchoCard[];
};

export function normalizeEchoCardSegment(value: unknown): EchoCardSegment | null {
  return typeof value === 'string' && ECHO_CARD_SEGMENTS.includes(value as EchoCardSegment)
    ? value as EchoCardSegment
    : null;
}

export function normalizeEchoCardLocale(value: unknown): EchoOutputLocale {
  return value === 'zh' ? 'zh' : 'en';
}

export function normalizeEchoAgreementProvenance(value: unknown): EchoAgreementProvenance | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.trigger === 'directive') return { trigger: 'directive' };
  if (record.trigger !== 'repetition') return undefined;
  const occurrences = positiveCount(record.occurrences);
  const sessions = positiveCount(record.sessions);
  return occurrences && sessions ? { trigger: 'repetition', occurrences, sessions } : undefined;
}

/**
 * Cards stored before provenance was structured only have the sentence. These
 * are the exact sentences the generator wrote in each locale, so they can be
 * read back; anything else (a hand edit) is left as the user wrote it.
 */
export function agreementProvenanceFromLabel(label: string): EchoAgreementProvenance | undefined {
  const text = label.trim();
  if (text === 'You stated this as a standing rule' || text === '你明确说过这是长期规则') return { trigger: 'directive' };
  const en = text.match(/^You said this (\d+) times across (\d+) sessions$/);
  if (en) return normalizeEchoAgreementProvenance({ trigger: 'repetition', occurrences: Number(en[1]), sessions: Number(en[2]) });
  const zh = text.match(/^你在 (\d+) 次对话里说过 (\d+) 次$/);
  if (zh) return normalizeEchoAgreementProvenance({ trigger: 'repetition', occurrences: Number(zh[2]), sessions: Number(zh[1]) });
  return undefined;
}

function positiveCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}
