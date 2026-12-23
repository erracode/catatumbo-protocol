import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';

// Build-time feature flags are read from PUBLIC_* environment variables (see .env.example).
//   PUBLIC_NET_ENABLED=false  -> hides 2P ONLINE and refuses to open a net session
//     (YouTube Playables and some CrazyGames tiers forbid cross-player networking).
// Astro inlines PUBLIC_* vars into client scripts at build time, which is the only
// reliable way to strip a feature from the client bundle.

// Static site: deploys to Cloudflare Pages / Netlify / Vercel with zero config.
export default defineConfig({
  output: 'static',
  vite: {
    plugins: [tailwindcss()],
    // Phaser ships as ESM; let Vite pre-bundle it for the island.
    optimizeDeps: { include: ['phaser', 'playroomkit'] },
  },
});
