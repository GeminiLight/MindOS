import { webStudyModel } from '@/lib/study-coaching-config';

/** Public configuration only; credential material never leaves the shared study executor. */
export const currentComparisonRuntime = () => webStudyModel.currentComparisonRuntime();
