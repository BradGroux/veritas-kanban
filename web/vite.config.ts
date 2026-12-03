import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import type { IncomingMessage } from 'node:http';
import type { ServerOptions } from 'vite';

const viteAllowedHostsEnv = process.env.VITE_ALLOWED_HOSTS?.trim();
const viteAllowedHosts =
  viteAllowedHostsEnv && viteAllowedHostsEnv.length > 0
    ? viteAllowedHostsEnv === '*'
      ? true
      : viteAllowedHostsEnv
          .split(',')
          .map((host) => host.trim())
          .filter(Boolean)
    : undefined;
const apiProxyTarget = process.env.VITE_API_PROXY_TARGET || 'http://localhost:3001';
const wsProxyTarget = process.env.VITE_WS_PROXY_TARGET || apiProxyTarget.replace(/^http/, 'ws');

// Preserve browser authority for local dev. Explicitly mark requests passed through
// an exposed dev/preview listener, including WebSocket upgrades and CLI --host.
function markExposedProxy({ host, proxy }: Pick<ServerOptions, 'host' | 'proxy'>): void {
  const localListener =
    host === undefined ||
    host === false ||
    (typeof host === 'string' && ['localhost', '127.0.0.1', '::1'].includes(host));
  for (const prefix of ['/api', '/ws']) {
    const options = proxy?.[prefix];
    if (typeof options === 'object') {
      options.bypass = (req: IncomingMessage) => {
        if (
          !localListener ||
          !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')
        ) {
          req.headers['x-forwarded-for'] = req.socket.remoteAddress || 'unknown';
        }
      };
    }
  }
}

export default defineConfig({
  // Support deployment under a sub-path (e.g., VITE_BASE_PATH=/kanban/)
  base: process.env.VITE_BASE_PATH || '/',
  plugins: [
    react(),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    tailwindcss() as any,
    {
      name: 'veritas-proxy-transport',
      configureServer(server) {
        markExposedProxy(server.config.server);
      },
      configurePreviewServer(server) {
        markExposedProxy(server.config.preview);
      },
    },
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    globals: false,
    setupFiles: [],
    testTimeout: 15_000,
  },
  build: {
    chunkSizeWarningLimit: 400,
    modulePreload: {
      resolveDependencies(_filename, deps, context) {
        if (context.hostType !== 'html') return deps;
        return deps.filter((dep) => !dep.includes('vendor-dnd'));
      },
    },
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) {
            return 'vendor-react';
          }
          if (
            id.includes('node_modules/@radix-ui/react-dialog/') ||
            id.includes('node_modules/@radix-ui/react-popover/') ||
            id.includes('node_modules/@radix-ui/react-select/') ||
            id.includes('node_modules/@radix-ui/react-tabs/') ||
            id.includes('node_modules/@radix-ui/react-tooltip/') ||
            id.includes('node_modules/@radix-ui/react-slot/')
          ) {
            return 'vendor-radix';
          }
          if (
            id.includes('node_modules/@dnd-kit/core/') ||
            id.includes('node_modules/@dnd-kit/sortable/') ||
            id.includes('node_modules/@dnd-kit/utilities/')
          ) {
            return 'vendor-dnd';
          }
          if (id.includes('node_modules/@tanstack/react-query/')) {
            return 'vendor-query';
          }
        },
      },
    },
  },
  server: {
    // A browser qualification run must keep the same component tree throughout a gesture.
    ...(process.env.VK_PLAYWRIGHT_ENVIRONMENT ? { hmr: false, watch: null } : {}),
    host: process.env.VITE_HOST || undefined,
    port: 3000,
    allowedHosts: viteAllowedHosts,
    proxy: {
      '/api': {
        target: apiProxyTarget,
        changeOrigin: !['localhost', '127.0.0.1', '[::1]'].includes(
          new URL(apiProxyTarget).hostname
        ),
        xfwd: !['localhost', '127.0.0.1', '[::1]'].includes(new URL(apiProxyTarget).hostname),
      },
      '/ws': {
        target: wsProxyTarget,
        ws: true,
        xfwd: !['localhost', '127.0.0.1', '[::1]'].includes(new URL(wsProxyTarget).hostname),
      },
    },
  },
});
