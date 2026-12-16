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

// A newer version of the app opened the database with a higher schema version: this tab's
// code is outdated and Dexie would close its connection, so reload into the new version.
db.on("versionchange", () => {
  db.close();
  location.reload();
  return false;
});

async function bootstrap() {
  await db.open();
  // First launch: create this device's identity and its personal group, fully offline.
  await ensureIdentity(randomDisplayName(i18n.language));
  await ensureSomeGroup();
  startSync();
}

// Installed PWAs are rarely reloaded, so look for a new deploy whenever the app comes back to
// the foreground and hourly while it stays open. With registerType "autoUpdate" the page then
// reloads itself once the new service worker takes over.
registerSW({
  immediate: true,
  onRegisteredSW(_url, registration) {
    if (!registration) return;
    const check = () => {
      if (navigator.onLine) void registration.update().catch(() => {});
    };
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") check();
    });
    setInterval(check, 60 * 60 * 1000);
  },
});

void bootstrap().then(() => {
  const root = document.getElementById("root");
  if (!root) throw new Error("#root missing");
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
