import { loadConfig } from "./config.js";
import { buildServer } from "./server.js";

const config = loadConfig();
const { app, engine } = buildServer({ config, logger: true });

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "arrêt du service local");
  await app.close();
  engine.close();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

app
  .listen({ host: config.host, port: config.port })
  .then(() => {
    app.log.info({ host: config.host, port: config.port, db: config.databasePath }, "service local Thunder démarré");
  })
  .catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
