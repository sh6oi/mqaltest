import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    base: './',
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

          // Also sync compiled single-file JS/CSS into /gh-pages/ so root index.html
          // works directly on GitHub Pages "Deploy from a branch (root)" without a build step.
          const distAssetsDir = path.resolve(distDir, 'assets');
          const ghPagesDir = path.resolve(__dirname, 'gh-pages');
          if (fs.existsSync(distAssetsDir)) {
            fs.mkdirSync(ghPagesDir, {recursive: true});
            const files = fs.readdirSync(distAssetsDir);
            const jsFile = files.find((f) => f.endsWith('.js'));
            const cssFile = files.find((f) => f.endsWith('.css'));
            if (jsFile) {
              fs.copyFileSync(
                path.join(distAssetsDir, jsFile),
                path.join(ghPagesDir, 'app.js')
              );
            }
            if (cssFile) {
              fs.copyFileSync(
                path.join(distAssetsDir, cssFile),
                path.join(ghPagesDir, 'app.css')
              );
            }
          }
        },
      },
    ],
    build: {
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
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
    },
  };
});
