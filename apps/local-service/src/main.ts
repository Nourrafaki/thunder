import { loadConfig } from "./config.js";
import { buildServer } from "./server.js";
import { applyPendingRestore } from "./backup/manager.js";

const config = loadConfig();
// Restauration préparée : appliquée avant d'ouvrir la base ; l'ancienne base est conservée.
const restored = applyPendingRestore(config.databasePath);
const { app, engine, backup } = buildServer({ config, logger: true });
if (restored.applied) app.log.warn({ previous: restored.previous }, "sauvegarde restaurée au démarrage");
backup.start();

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "arrêt du service local");
  backup.stop();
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
