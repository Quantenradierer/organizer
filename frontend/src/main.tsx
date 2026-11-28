import { registerSW } from "virtual:pwa-register";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import i18n from "./i18n";
import "./modules";
import { App } from "./App";
import { db } from "./lib/db";
import { randomDisplayName } from "./lib/names";
import { ensureIdentity, ensureSomeGroup, startSync } from "./sync/engine";

async function bootstrap() {
  await db.open();
  // First launch: create this device's identity and its personal group, fully offline.
  await ensureIdentity(randomDisplayName(i18n.language));
  await ensureSomeGroup();
  startSync();
}

registerSW({ immediate: true });

void bootstrap().then(() => {
  const root = document.getElementById("root");
  if (!root) throw new Error("#root missing");
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
