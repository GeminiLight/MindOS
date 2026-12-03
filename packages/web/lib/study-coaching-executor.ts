import type { StudyCoachingRequest } from '@geminilight/mindos/knowledge';
import { webStudyModel } from '@/lib/study-coaching-config';

/** One stateless provider request through the shared isolated study runtime, with Web provider settings. */
export const executeStudyCoaching = (input: StudyCoachingRequest, caller?: AbortSignal) => webStudyModel.executeStudyCoaching(input, caller);
export const executeMethodComparison = (input: StudyCoachingRequest, caller?: AbortSignal) => webStudyModel.executeMethodComparison(input, caller);
