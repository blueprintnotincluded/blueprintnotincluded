// lib/server.ts
// initialize configuration
import dotenv from 'dotenv';
dotenv.config();
console.log(process.env.ENV_NAME);

import { authMode } from './api/auth-mode';
// Throws before anything else boots if AUTH_MODE is unknown, or if local
// mode is set on a production deploy (see specs/local-auth-mode-plan.md).
console.log(`[auth] mode: ${authMode()}`);

import app from './app';
import { PreviewImageService } from './api/services/preview-image-service';
import { BlueprintCounterService } from './api/services/blueprint-counter-service';
import { startMemoryHeartbeat } from './api/services/memory-heartbeat';
import { startFacetsCacheStats } from './api/services/facets-cache';
import { startFacetRowsReconcile } from './api/services/facet-rows-service';
import { isVietnameseTitleGateActive } from './api/services/vietnamese-title-translation-service';
import { AccountErasureService, workosDisposition } from './api/services/account-erasure-service';

// Loud, unmissable startup check — avatar endpoints answer 503 until the key
// exists, but the server still boots so a missing key can't take the site down.
if (!process.env.GEMINI_API_KEY) {
  console.error(
    '[avatar] GEMINI_API_KEY is not set — avatar generation DISABLED. ' +
      'Create a key at https://aistudio.google.com/apikey (see agent/AVATARS.md).'
  );
}

if (!process.env.GOOGLE_TRANSLATE_API_KEY) {
  console.error(
    '[translation] GOOGLE_TRANSLATE_API_KEY is not set — user content translation DISABLED. ' +
      'Create a key at https://console.cloud.google.com/apis/credentials.'
  );
}

// Same predicate the batch pass and save path spend against, so the banner
// cannot report a state the code disagrees with.
console.log(
  `[vi-title] ${
    isVietnameseTitleGateActive()
      ? `ENABLED (monthly cap ${process.env.GEMINI_VI_TITLE_MONTHLY_BUDGET_MICRO_USD} micro-USD)`
      : 'DISABLED (requires GEMINI_VI_TITLE_TRANSLATION_ENABLED=true, GEMINI_API_KEY, and a ' +
        'positive GEMINI_VI_TITLE_MONTHLY_BUDGET_MICRO_USD)'
  }`
);

// Stated at every boot because nothing else tells production and staging
// apart here: both run ENV_NAME=production against the same WorkOS
// environment, and only production may delete an identity from it.
console.log(
  `[account] deleting an account ${
    workosDisposition() === 'delete'
      ? 'DELETES its WorkOS identity (ACCOUNT_DELETION_WORKOS=delete)'
      : 'leaves its WorkOS identity in place (set ACCOUNT_DELETION_WORKOS=delete in production only)'
  }`
);

// PORT is a listen port only: links and og:url come from HOST / SITE_URL, so
// several checkouts can run side by side on one machine (see README).
const PORT = Number(process.env.PORT) || 3000;
const server = app.listen(PORT, () => {
  console.log(`Example app listening on port ${PORT}!`);
  startMemoryHeartbeat('api');
  startFacetsCacheStats();
  // Build or repair the slim facet rows; facets read `blueprints` until done.
  startFacetRowsReconcile();
  // Finish account deletions a crash or an outage interrupted.
  AccountErasureService.startSweep();
  // Pre-warm the preview render worker so the first preview request after a
  // deploy doesn't pay the ~10s cold start (no-op when rendering is disabled).
  PreviewImageService.instance.warmUp();
});
// Best-effort flush of pending view/download counters on shutdown (every
// deploy is a `compose up` that stops the container with SIGTERM) — without
// this each restart drops up to one flush interval of counts.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    server.close();
    void BlueprintCounterService.instance.flush().finally(() => process.exit(0));
  });
}

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `Error: port ${PORT} is already in use. Is another server or Docker container running?`
    );
    process.exit(1);
  }
  throw err;
});
