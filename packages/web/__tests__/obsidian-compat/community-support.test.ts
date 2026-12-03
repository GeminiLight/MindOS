import { describe, expect, it } from 'vitest';
import {
  buildObsidianCommunitySurfacePreview,
  type ObsidianCommunitySupportInput,
} from '@/lib/obsidian-compat/community-support';

function supportInput(overrides: Partial<ObsidianCommunitySupportInput> = {}): ObsidianCommunitySupportInput {
  const compatibility = overrides.compatibility ?? {
    level: 'compatible',
    report: {
      obsidianApis: ['Plugin'],
      moduleImports: [],
      nodeModules: [],
      unsupportedModules: [],
      supportedApis: ['Plugin'],
      partialApis: [],
      unsupportedApis: [],
      blockers: [],
    },
  };

  return {
    compatibility,
    installable: overrides.installable ?? true,
    installBlockedReasons: overrides.installBlockedReasons ?? [],
    stylesCss: overrides.stylesCss ?? false,
  };
}

describe('Obsidian plugin surface preview', () => {
  it('projects fully supported APIs into mounted MindOS surfaces', () => {
    const input = supportInput({
      compatibility: {
        level: 'compatible',
        report: {
          obsidianApis: ['Plugin', 'addCommand', 'addSettingTab', 'Vault.create'],
          moduleImports: [],
          nodeModules: [],
          unsupportedModules: [],
          supportedApis: ['Plugin', 'addCommand', 'addSettingTab', 'Vault.create'],
          partialApis: [],
          unsupportedApis: [],
          blockers: [],
        },
      },
      stylesCss: true,
    });

    expect(buildObsidianCommunitySurfacePreview(input)).toEqual([
      { id: 'commands', state: 'mounted', count: 1 },
      { id: 'settings', state: 'mounted', count: 1 },
      { id: 'styles', state: 'mounted', count: 1 },
      { id: 'vault', state: 'mounted', count: 1 },
    ]);
  });

  it('keeps partial hosts installable but labels their surfaces as limited or catalog-only', () => {
    const input = supportInput({
      compatibility: {
        level: 'partial',
        report: {
          obsidianApis: ['Plugin', 'registerView', 'registerMarkdownCodeBlockProcessor', 'registerEditorExtension', 'requestUrl'],
          moduleImports: [],
          nodeModules: [],
          unsupportedModules: [],
          supportedApis: ['Plugin', 'requestUrl'],
          partialApis: ['registerView', 'registerMarkdownCodeBlockProcessor', 'registerEditorExtension'],
          unsupportedApis: [],
          blockers: [],
        },
      },
    });

    expect(buildObsidianCommunitySurfacePreview(input)).toEqual([
      { id: 'views', state: 'limited', count: 1 },
      { id: 'document', state: 'limited', count: 1 },
      { id: 'editor', state: 'catalog', count: 1 },
      { id: 'network', state: 'limited', count: 1 },
    ]);
  });

  it('projects declarative settings definitions into the settings catalog', () => {
    const input = supportInput({
      compatibility: {
        level: 'partial',
        report: {
          obsidianApis: ['Plugin', 'Plugin.getSettingDefinitions'],
          moduleImports: [],
          nodeModules: [],
          unsupportedModules: [],
          supportedApis: ['Plugin'],
          partialApis: ['Plugin.getSettingDefinitions'],
          unsupportedApis: [],
          blockers: [],
        },
      },
    });

    expect(buildObsidianCommunitySurfacePreview(input)).toEqual([
      { id: 'settings', state: 'mounted', count: 1 },
    ]);
  });

  it('routes SecretStorage to the limited secret runtime surface', () => {
    const input = supportInput({
      compatibility: {
        level: 'partial',
        report: {
          obsidianApis: ['Plugin', 'SecretStorage'],
          moduleImports: [],
          nodeModules: [],
          unsupportedModules: [],
          supportedApis: ['Plugin'],
          partialApis: ['SecretStorage'],
          unsupportedApis: [],
          blockers: [],
        },
      },
    });

    expect(buildObsidianCommunitySurfacePreview(input)).toEqual([
      { id: 'secret', state: 'limited', count: 1 },
    ]);
  });

  it('marks unsupported APIs as review when no install blocker exists', () => {
    const input = supportInput({
      compatibility: {
        level: 'partial',
        report: {
          obsidianApis: ['Plugin', 'ImaginaryNativeApi'],
          moduleImports: [],
          nodeModules: [],
          unsupportedModules: [],
          supportedApis: ['Plugin'],
          partialApis: [],
          unsupportedApis: ['ImaginaryNativeApi'],
          blockers: [],
        },
      },
    });

    expect(buildObsidianCommunitySurfacePreview(input)).toEqual([]);
  });

  it('forces blocked support and blocked surface diagnostics when install is not allowed', () => {
    const input = supportInput({
      compatibility: {
        level: 'compatible',
        report: {
          obsidianApis: ['Plugin', 'addCommand'],
          moduleImports: [],
          nodeModules: [],
          unsupportedModules: [],
          supportedApis: ['Plugin', 'addCommand'],
          partialApis: [],
          unsupportedApis: [],
          blockers: [],
        },
      },
      installable: false,
      installBlockedReasons: ['Manifest id "remote" does not match requested plugin id "local".'],
    });

    expect(buildObsidianCommunitySurfacePreview(input)).toEqual([
      { id: 'commands', state: 'blocked', count: 1 },
    ]);
  });

  it('labels native runtime module blockers without turning every detected surface red', () => {
    const input = supportInput({
      compatibility: {
        level: 'blocked',
        report: {
          obsidianApis: ['Plugin', 'addCommand'],
          moduleImports: ['fs'],
          nodeModules: ['fs'],
          unsupportedModules: ['fs'],
          supportedApis: ['Plugin', 'addCommand'],
          partialApis: [],
          unsupportedApis: [],
          blockers: ['Requires unsupported runtime module: fs'],
        },
      },
      installable: false,
      installBlockedReasons: ['Requires unsupported runtime module: fs'],
    });

    expect(buildObsidianCommunitySurfacePreview(input)).toEqual([
      { id: 'commands', state: 'mounted', count: 1 },
    ]);
  });
});
