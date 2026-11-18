// Construit l'installateur Windows de Thunder.
//
//   npm run dist:win            → build/release/Thunder-Setup-<version>.exe (+ win-unpacked/)
//   npm run dist:win -- --dir   → application décompressée seulement (sans installateur), pour test
//
// Étapes : interface (Vite) → service local regroupé (esbuild) → dossier d'application minimal
// (seule dépendance d'exécution : better-sqlite3, binaire précompilé pour Electron) → electron-builder (NSIS).
// Signature : si les variables CSC_LINK / CSC_KEY_PASSWORD (certificat de signature de code) sont
// définies, electron-builder signe l'exécutable et l'installateur ; sinon le build n'est pas signé.
import { execSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pos = join(root, "apps", "pos-desktop");
const stage = join(root, "build", "desktop-app");
const out = join(root, "build", "release");
const dirOnly = process.argv.includes("--dir");

const rootPkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const version = rootPkg.version;
const sqliteVersion = JSON.parse(readFileSync(join(root, "packages", "database-local", "package.json"), "utf8")).dependencies["better-sqlite3"];
const electronVersion = JSON.parse(readFileSync(join(root, "node_modules", "electron", "package.json"), "utf8")).version;

const step = (msg) => console.log(`\n▶ ${msg}`);
const run = (cmd, cwd = root) => execSync(cmd, { cwd, stdio: "inherit" });

step("Nettoyage");
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

step("Interface (Vite)");
run("npx vite build", pos);

step("Service local (esbuild)");
const esbuild = require("esbuild");
await esbuild.build({
  entryPoints: [join(root, "apps", "local-service", "src", "main.ts")],
  outfile: join(stage, "service", "main.cjs"),
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  sourcemap: true,
  minify: false,
  legalComments: "external",
  external: ["better-sqlite3"],
  logLevel: "warning"
});

step("Dossier d'application");
cpSync(join(pos, "dist"), join(stage, "dist"), { recursive: true });
cpSync(join(pos, "electron"), join(stage, "electron"), { recursive: true });
cpSync(join(pos, "build-resources"), join(stage, "build-resources"), { recursive: true });
writeFileSync(
  join(stage, "package.json"),
  JSON.stringify(
    {
      name: "thunder",
      productName: "Thunder",
      version,
      description: "Thunder — logiciel de caisse et de gestion multi-activité",
      author: "Thunder",
      license: "UNLICENSED",
      private: true,
      main: "electron/main.cjs",
      dependencies: { "better-sqlite3": sqliteVersion }
    },
    null,
    2
  )
);
run("npm install --omit=dev --no-audit --no-fund --ignore-scripts", stage);
// Binaire natif précompilé pour Electron (publié par better-sqlite3) : aucune chaîne de compilation C++ requise.
run(`npx --yes prebuild-install@7.1.3 --runtime electron --target ${electronVersion} --arch x64 --platform win32`, join(stage, "node_modules", "better-sqlite3"));

// Outils de signature Windows d'electron-builder : leur archive contient des liens symboliques macOS que
// Windows refuse de créer sans le « mode développeur ». On l'extrait nous-mêmes sans le dossier macOS.
if (process.platform === "win32") {
  const cache = join(process.env.LOCALAPPDATA ?? "", "electron-builder", "Cache", "winCodeSign");
  const ready = join(cache, "winCodeSign-2.6.0");
  if (!existsSync(join(ready, "rcedit-x64.exe"))) {
    step("Préparation des outils de signature Windows (winCodeSign 2.6.0)");
    mkdirSync(cache, { recursive: true });
    const archive = join(cache, "winCodeSign-2.6.0.7z");
    if (!existsSync(archive)) {
      run(`curl -fsSL -o "${archive}" https://github.com/electron-userland/electron-builder-binaries/releases/download/winCodeSign-2.6.0/winCodeSign-2.6.0.7z`);
    }
    const sevenZip = require("7zip-bin").path7za;
    run(`"${sevenZip}" x -y -bd "${archive}" "-o${ready}" "-xr!darwin"`);
  }
}

step(`electron-builder (Electron ${electronVersion})`);
const { build, Platform } = require("electron-builder");
const electronDist = join(root, "node_modules", "electron", "dist");
await build({
  projectDir: stage,
  publish: "never", // aucune publication automatique (pas de serveur de mise à jour)
  targets: Platform.WINDOWS.createTarget(dirOnly ? ["dir"] : ["nsis"], 1 /* x64 */),
  config: {
    appId: "ma.thunder.caisse",
    productName: "Thunder",
    copyright: `© ${new Date().getFullYear()} Thunder`,
    electronVersion,
    ...(existsSync(electronDist) ? { electronDist } : {}),
    directories: { output: out, buildResources: "build-resources" },
    files: ["**/*", "!**/*.map"],
    asar: true,
    // Service et modules natifs hors de l'archive : exécutés par le processus utilitaire d'Electron.
    asarUnpack: ["service/**", "node_modules/**"],
    npmRebuild: false, // binaire Electron déjà installé ci-dessus
    nodeGypRebuild: false,
    win: {
      target: dirOnly ? "dir" : "nsis",
      icon: "build-resources/icon.ico",
      executableName: "Thunder",
      // sans certificat, l'exécutable reçoit quand même son icône et ses informations de version
      signAndEditExecutable: true
    },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowElevation: true,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: "always",
      createStartMenuShortcut: true,
      shortcutName: "Thunder",
      // les données de caisse (%LOCALAPPDATA%\Thunder\data) ne sont jamais supprimées à la désinstallation
      deleteAppDataOnUninstall: false,
      installerIcon: "build-resources/icon.ico",
      uninstallerIcon: "build-resources/icon.ico",
      language: "1036",
      artifactName: "Thunder-Setup-${version}.${ext}"
    }
  }
});

console.log(`\n✔ Terminé : ${out}`);
