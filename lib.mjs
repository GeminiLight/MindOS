const FILES = Object.freeze({
  'mac-arm': 'MindOS-arm64.dmg', 'mac-intel': 'MindOS.dmg',
  windows: 'MindOS-Setup.exe', linux: 'MindOS.AppImage',
});
export function downloadLinks(platform) {
  if (!Object.hasOwn(FILES, platform)) return null;
  return {
    official: 'https://github.com/GeminiLight/MindOS/releases/latest/download/' + FILES[platform],
    mirror: 'https://pub-a5b6991b1e3c4068b1ec9a4106f4d116.r2.dev/desktop/latest/' + FILES[platform],
  };
}
export async function copyText(text, clipboard) {
  if (typeof text !== 'string' || !text.trim() || typeof clipboard?.writeText !== 'function') return false;
  try { await clipboard.writeText(text); return true; } catch { return false; }
}
export function releaseDetails(value) {
  if (!value || value.draft || value.prerelease || typeof value.tag_name !== 'string') return null;
  const version = /^desktop-v(\d+\.\d+\.\d+)$/.exec(value.tag_name)?.[1];
  const url = 'https://github.com/GeminiLight/MindOS/releases/tag/' + value.tag_name;
  return version && value.html_url === url ? { version, url } : null;
}
// Pick the desktop build for this visitor. Returns null whenever a guess could mislead
// (phones, tablets, ChromeOS, unknown systems) so every platform stays equally visible.
export function recommendPlatform(info) {
  const ua = typeof info?.userAgent === 'string' ? info.userAgent : '';
  const platform = typeof info?.platform === 'string' ? info.platform : '';
  if (info?.mobile === true || /Android|iPhone|iPad|iPod|CrOS|Mobile/i.test(ua)) return null;
  const system = (platform + ' ' + ua).toLowerCase();
  if (system.includes('mac')) {
    // iPadOS reports a Mac user agent; only real Macs lack multi-touch.
    if (Number(info?.touchPoints) > 1) return null;
    // Browsers report "Intel Mac" on Apple Silicon too, so Intel needs a positive signal.
    return info?.architecture === 'x86' ? 'mac-intel' : 'mac-arm';
  }
  if (system.includes('win')) return 'windows';
  if (system.includes('linux')) return 'linux';
  return null;
}
export function formatStars(value) {
  if (!Number.isSafeInteger(value) || value < 0) return null;
  if (value < 1000) return String(value);
  const [divisor, suffix] = value < 1_000_000 ? [1000, 'k'] : [1_000_000, 'm'];
  const scaled = value / divisor;
  return (scaled < 10 ? Math.round(scaled * 10) / 10 : Math.round(scaled)) + suffix;
}
