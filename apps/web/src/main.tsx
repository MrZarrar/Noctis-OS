import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App.js";
import { MotionPolicy } from "./layout/motion.js";
import { LARP_KEY, larpEnabled } from "./larp/mode.js";
import { PopoutProvider } from "./workbench/PopoutProvider.js";

import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import { announceShell } from "./shell/host.js";
import "./index.css";

const container = document.getElementById("root");

if (container === null) {
  throw new Error("#root is missing from index.html");
}

// The node finds the glance window by this title, including while it still shows the login screen.
if (new URL(window.location.href).searchParams.get("screen") === "Glance") {
  document.title = "Noctis glance";
  // It has no Settings page of its own, so it follows the switch in the main window.
  window.addEventListener("storage", (event) => {
    if (event.key === LARP_KEY) window.location.reload();
  });
}
announceShell();

async function boot(root: HTMLElement): Promise<void> {
  // LARP mode loads only when this device turned it on in Settings.
  if (larpEnabled()) {
    await (await import("./larp/install.js")).installLarp();
  }

  createRoot(root).render(
    <StrictMode>
      <MotionPolicy>
        <PopoutProvider>
          <App />
        </PopoutProvider>
      </MotionPolicy>
    </StrictMode>,
  );
}

void boot(container);
