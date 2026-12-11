import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./App";
import { BusinessProvider } from "./lib/business";
// Catch the browser's one-time install prompt as soon as the app loads.
import "./lib/install";
import { SessionProvider } from "./lib/session";
import { applyTheme } from "./lib/theme";
import "./styles.css";

// Light or dark as chosen on this device (More → Light or dark), before the first paint.
applyTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <BusinessProvider>
          <App />
        </BusinessProvider>
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
