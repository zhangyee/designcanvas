import { defineConfig } from 'vite';
import { runtimeInventoryPlugin } from '../../scripts/check-licenses.mjs';
export default defineConfig({ base: '/studio-assets/', plugins: [runtimeInventoryPlugin()], build: { target: 'es2023', sourcemap: false } });
