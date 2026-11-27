import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { ThemeProvider } from "./theme.tsx";
// Polices embarquées (hors ligne), d'après la maquette de marque : Inter (interface), Space Grotesk (logo,
// titres, grands montants), IBM Plex Sans Arabic (arabe).
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";
import "@fontsource/inter/latin-ext-400.css";
import "@fontsource/inter/latin-ext-600.css";
import "@fontsource/space-grotesk/latin-500.css";
import "@fontsource/space-grotesk/latin-700.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-400.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-500.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-600.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-700.css";
import "./styles.css";
import { CustomerDisplay } from "./screens/CustomerDisplay.tsx";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>{window.location.hash === "#customer" ? <CustomerDisplay /> : <App />}</ThemeProvider>
  </StrictMode>
);
