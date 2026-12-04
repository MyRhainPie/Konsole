import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

const ROOT_PWA_FILES = [
  '.nojekyll',
  'manifest.json',
  'sw.js',
  'jsQR.js',
  'qr-cv.js',
  'qr-worker.js',
  'icon.svg',
  'pwa-192x192.png',
  'pwa-512x512.png',
  'pwa-maskable-512x512.png',
  'apple-touch-icon.png',
];

export default defineConfig(() => {
  return {
    base: './',
    publicDir: false as const,
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
      // Copies root PWA files into dist/ and injects relative ./assets/* URLs into dist/sw.js.
      {
        name: 'copy-root-pwa-and-precache',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          if (!fs.existsSync(distDir)) {
            return;
          }
          for (const filename of ROOT_PWA_FILES) {
            const srcFile = path.resolve(__dirname, filename);
            const destFile = path.join(distDir, filename);
            if (fs.existsSync(srcFile)) {
              fs.copyFileSync(srcFile, destFile);
            }
          }
          const swPath = path.join(distDir, 'sw.js');
          const assetsDir = path.join(distDir, 'assets');
          if (fs.existsSync(swPath) && fs.existsSync(assetsDir)) {
            const assetFiles = fs
              .readdirSync(assetsDir)
              .filter((name) => !name.endsWith('.map'))
              .map((name) => `./assets/${name}`);
            const swContent = fs.readFileSync(swPath, 'utf8');
            const updated = swContent.replace(
              '/* __PRECACHE_BUILD_ASSETS__ */ []',
              JSON.stringify(assetFiles),
            );
            fs.writeFileSync(swPath, updated, 'utf8');
          }
        },
      },
    ],
    resolve: {
      dedupe: ['react', 'react-dom'],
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
    },
  };
});
