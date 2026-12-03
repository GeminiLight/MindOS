// Moved to core (handlers/turn-runtime-check.ts) so both hosts share one cache.
export {
  getCachedAvailableNativeRuntimeDescriptor,
  rememberAvailableNativeRuntimeDescriptor,
  rememberAvailableNativeRuntimeDescriptorsFromPayload,
  resetNativeRuntimeDescriptorCacheForTest,
} from '@geminilight/mindos/server';
