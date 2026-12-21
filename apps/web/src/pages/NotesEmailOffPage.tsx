import { useEffect, useRef, useState } from "react";
import { Alert } from "../components/Alert";
import { PoweredBy } from "../components/SasLogo";
import { api } from "../lib/api";

/**
 * Turns off the evening "notes to finish" email from the link in one (owner, 2026-12-21, after the email was
 * reported as spam). No sign-in: the token after "#" is the key, sent only in the request body. A button, not
 * on opening, so a mail program that opens links to check them doesn't turn it off.
 */
export function NotesEmailOffPage() {
  const [token] = useState(() => window.location.hash.slice(1));
  const [state, setState] = useState<"ask" | "busy" | "done" | "error">(token ? "ask" : "error");
  const focusRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    document.title = "Notes to finish emails";
  }, []);
  useEffect(() => {
    if (state === "done") focusRef.current?.focus();
  }, [state]);

  async function turnOff() {
    setState("busy");
    try {
      await api("/api/webhooks/notes-email-off", { body: { token } });
      setState("done");
    } catch {
      setState("error");
    }
  }

  return (
    <main className="booking stack" id="main">
      {state === "done" ? (
        <>
          <h1 ref={focusRef} tabIndex={-1}>
            Emails turned off
          </h1>
          <p role="status">You won't get the evening "notes to finish" email anymore. Your notes still show on the home screen and on the Notes to finish page.</p>
          <p>To turn it back on, sign in and open Notes to finish.</p>
        </>
      ) : (
        <>
          <h1>Notes to finish emails</h1>
          {state === "error" ? (
            <Alert kind="error">This link doesn't work. Sign in and open Notes to finish to turn the email off there.</Alert>
          ) : (
            <>
              <p>Stop the evening email that says how many SOAP notes you have to finish? Your notes still show in the app.</p>
              <button className="btn btn-block" type="button" onClick={turnOff} disabled={state === "busy"}>
                Turn off these emails
              </button>
            </>
          )}
          <p>
            <a href="/">Sign in to No SAS Business</a>
          </p>
        </>
      )}
      <PoweredBy />
    </main>
  );
}
