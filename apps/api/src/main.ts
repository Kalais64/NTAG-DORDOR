// Titik masuk proses API: `pnpm --filter @seduhin/api start` (env dari ../../.env bila ada) atau `dev` (watch).
import { appModule } from './app.module.js';
import { loadApiConfig } from './platform/config/api-config.js';
import { createApp } from './platform/http/create-app.js';

const config = loadApiConfig(process.env);
const app = await createApp(appModule(config), { corsOrigins: config.corsOrigins });
app.enableShutdownHooks();
await app.listen({ port: config.port, host: config.host });
