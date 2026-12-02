import { expect, it } from 'vitest';
import { build } from 'esbuild';
import path from 'node:path';

it('bundles chat attachment, reconnect and event helpers without Node runtime dependencies', async () => {
  const result = await build({
    entryPoints: [
      'packages/web/lib/agent/attachment-limits.ts',
      'packages/web/lib/agent/reconnect.ts',
      'packages/mindos/src/agent/turn/ui-events.ts',
      'packages/web/lib/agent/stream-consumer.ts',
    ].map(file => path.resolve(file)),
    bundle: true, platform: 'browser', write: false, outdir: '/tmp/mindos-browser-boundary', logLevel: 'silent',
  });
  expect(result.outputFiles).toHaveLength(4);
});
