import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

function resolveAllowedViteHosts(): string[] {
  const baseLocalHosts = ['localhost', '127.0.0.1'];
  const isCloudEnv = Boolean(
    String(process.env.K_SERVICE || '').trim() ||
      String(process.env.K_REVISION || '').trim() ||
      String(process.env.CLOUD_RUN_JOB || '').trim()
  );

  let appHostname = '';
  let isCloudAppUrl = false;
  if (process.env.APP_URL) {
    try {
      const parsed = new URL(process.env.APP_URL);
      appHostname = parsed.hostname.toLowerCase();
      isCloudAppUrl =
        parsed.protocol === 'https:' && appHostname.endsWith('.run.app');
    } catch {
      appHostname = '';
    }
  }

  // Windows local E Linux/macOS local: permite exclusivamente loopback
  if (!isCloudEnv && !isCloudAppUrl) {
    return baseLocalHosts;
  }

  // Cloud Preview (AI Studio / Cloud Run): permite apenas o host exato de APP_URL + loopback local
  if (appHostname && !baseLocalHosts.includes(appHostname)) {
    return [appHostname, ...baseLocalHosts];
  }

  return baseLocalHosts;
}

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      // V4: Restringe allowedHosts ao host exato de APP_URL na cloud e apenas loopback em ambientes locais
      allowedHosts: resolveAllowedViteHosts(),
    },
  };
});
