import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./App";
import { BusinessProvider } from "./lib/business";
import { SessionProvider } from "./lib/session";
import "./styles.css";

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
