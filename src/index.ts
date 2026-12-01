import { createSignalServer } from './server.js';

const port = Number(process.env.PORT ?? 8787);
const maxConnections = Number(process.env.MAX_CONNECTIONS ?? 256);

const server = createSignalServer({ maxConnections });
server.listen(port, () => {
  console.log(new Date().toISOString(), `drauf-signal listening on :${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
