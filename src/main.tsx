import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";

import { App } from "./app/App";
import { installRedactorNavigation, isRedactorDocument, isRedactorPath } from "./app/redactorIsolation";
import { installChunkRecovery, recoverChunkError } from "./app/chunkRecovery";
import i18n, { ensureLanguageLoaded } from "./i18n/config";
import { resolveInitialLanguages } from "./i18n/initialLanguages";
import { registerServiceWorker } from "./pwa/registerServiceWorker";
import { initPwaInstallStore } from "./pwa/pwaInstallStore";
import { initLaunchQueueConsumer } from "./pwa/launchQueueConsumer";
import "./styles/tailwind.css";
import "./styles/global.css";
import "./styles/worklazy-theme.css";

const basePath = import.meta.env.BASE_URL === "/" ? undefined : import.meta.env.BASE_URL.replace(/\/$/, "");
installRedactorNavigation();
installChunkRecovery();
initPwaInstallStore();
initLaunchQueueConsumer();
// Retire only the former video-scoped isolation workers; other tool/PWA workers stay intact.
if ("serviceWorker" in navigator) {
  void navigator.serviceWorker.getRegistrations().then((registrations) => {
    for (const registration of registrations) {
      if (/\/(?:ko\/|en\/)?tools\/video-studio\/$/.test(new URL(registration.scope).pathname)) {
        void registration.unregister();
      }
    }
  }).catch(() => {});
}

function MountedApp() {
  useEffect(() => { window.dispatchEvent(new Event("worklazy:mounted")); }, []);
  return <App />;
}

async function start() {
  const initialLanguages = resolveInitialLanguages(window.location.pathname, import.meta.env.BASE_URL);
  try {
    await Promise.all(initialLanguages.map((language) => ensureLanguageLoaded(language)));
    await i18n.changeLanguage(initialLanguages[0]);
    document.documentElement.lang = initialLanguages[0];
  } catch (error) {
    const recovered = await Promise.resolve(recoverChunkError(error));
    if (!recovered) window.dispatchEvent(new Event("worklazy:startup-failed"));
    return;
  }
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <BrowserRouter basename={basePath}>
        <MountedApp />
      </BrowserRouter>
    </StrictMode>,
  );
}

void start();

if (!isRedactorDocument() && !isRedactorPath(location.pathname, import.meta.env.BASE_URL)) registerServiceWorker();
