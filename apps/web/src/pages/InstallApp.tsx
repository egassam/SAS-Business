import { useEffect, useState } from "react";
import { Link } from "react-router";
import { PageTitle } from "../components/PageTitle";
import QRCode from "qrcode";
import { canPromptInstall, deviceKind, isComputerOnlyAddress, isInstalled, onInstallChange, promptInstall, type Device } from "../lib/install";

function IphoneSteps() {
  return (
    <ol className="install-steps">
      <li>Open this page in <strong>Safari</strong> (the compass icon).</li>
      <li>
        Tap the <strong>Share</strong> button (a square with an arrow pointing up), at the bottom of the screen or next to the address.
      </li>
      <li>
        Scroll down and tap <strong>Add to Home Screen</strong>. If you don't see it, tap <strong>Edit Actions</strong> and add it.
      </li>
      <li>
        Tap <strong>Add</strong>. The No SAS Business icon is now on your home screen.
      </li>
    </ol>
  );
}

function AndroidSteps() {
  return (
    <ol className="install-steps">
      <li>Open this page in <strong>Chrome</strong>.</li>
      <li>
        Tap the <strong>menu</strong> (three dots ⋮) at the top right.
      </li>
      <li>
        Tap <strong>Install app</strong> (on some phones it says <strong>Add to Home screen</strong>).
      </li>
      <li>
        Tap <strong>Install</strong>. The No SAS Business icon is now with your other apps.
      </li>
    </ol>
  );
}

/** The QR code a phone camera can scan to open the app. Made in the browser: nothing is sent anywhere. */
function AddressCode({ url }: { url: string }) {
  const qr = QRCode.create(url, { errorCorrectionLevel: "M" });
  const n = qr.modules.size;
  let d = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.modules.get(x, y)) d += `M${x + 2} ${y + 2}h1v1h-1z`;
  return (
    <svg className="install-qr" viewBox={`0 0 ${n + 4} ${n + 4}`} role="img" aria-label={`QR code that opens ${url}`}>
      <rect width={n + 4} height={n + 4} fill="#ffffff" />
      <path d={d} fill="#000000" />
    </svg>
  );
}

/** How to put No SAS Business on a phone's home screen, like an app from the store. */
export function InstallApp() {
  const [device] = useState<Device>(() => deviceKind());
  const [installed, setInstalled] = useState(isInstalled);
  const [canPrompt, setCanPrompt] = useState(canPromptInstall);
  const [done, setDone] = useState(false);
  useEffect(() => onInstallChange(() => setCanPrompt(canPromptInstall())), []);
  const address = location.origin;
  const computerOnly = isComputerOnlyAddress();

  async function install() {
    if (await promptInstall()) {
      setDone(true);
      setInstalled(true);
    }
  }

  return (
    <div className="stack">
      <PageTitle>Install on your phone</PageTitle>
      <p>Put No SAS Business on your home screen. It opens like any other app, full screen, and you sign in the same way.</p>

      {installed ? (
        <p className="card" role="status">
          {done ? "Installed. Look for the No SAS Business icon on your home screen." : "You're using the installed app. Nothing more to do on this device."}
        </p>
      ) : (
        <>
          {canPrompt && (
            <div className="card stack">
              <button type="button" className="btn btn-primary btn-block" onClick={() => void install()}>
                Install No SAS Business
              </button>
              <p className="hint" style={{ margin: 0 }}>
                Your browser asks once to confirm.
              </p>
            </div>
          )}

          {device === "computer" && (
            <section className="card stack" aria-labelledby="install-scan">
              <h2 id="install-scan" style={{ margin: 0 }}>
                Open it on your phone
              </h2>
              {computerOnly ? (
                <p style={{ margin: 0 }}>
                  This address only works on this computer. To use your phone, open the address that <strong>Phone mode</strong> shows (see the install guide), then come back
                  to this page on the phone.
                </p>
              ) : (
                <>
                  <p style={{ margin: 0 }}>Point your phone's camera at this code, or type the address below in the phone's browser. Then follow the steps for your phone.</p>
                  <AddressCode url={address} />
                  <p style={{ margin: 0 }}>
                    <strong className="install-address">{address}</strong>
                  </p>
                </>
              )}
            </section>
          )}

          {device === "android" ? (
            <>
              <section className="card stack" aria-labelledby="install-android">
                <h2 id="install-android" style={{ margin: 0 }}>
                  On this Android phone
                </h2>
                <AndroidSteps />
              </section>
              <section className="card stack" aria-labelledby="install-iphone">
                <h2 id="install-iphone" style={{ margin: 0 }}>
                  On an iPhone or iPad
                </h2>
                <IphoneSteps />
              </section>
            </>
          ) : (
            <>
              <section className="card stack" aria-labelledby="install-iphone">
                <h2 id="install-iphone" style={{ margin: 0 }}>
                  {device === "iphone" ? "On this iPhone or iPad" : "On an iPhone or iPad"}
                </h2>
                <IphoneSteps />
              </section>
              <section className="card stack" aria-labelledby="install-android">
                <h2 id="install-android" style={{ margin: 0 }}>
                  On an Android phone
                </h2>
                <AndroidSteps />
              </section>
            </>
          )}
        </>
      )}

      <section className="card stack" aria-labelledby="install-good">
        <h2 id="install-good" style={{ margin: 0 }}>
          Good to know
        </h2>
        <ul className="install-steps">
          <li>Each person installs it on their own phone and signs in with their own account. Add people under <Link to="/team">Team</Link>.</li>
          <li>Updates arrive by themselves: there is nothing to update in an app store.</li>
          <li>Lock your phone with a passcode, since the app can show client information. The app also signs you out after 15 minutes without use.</li>
          <li>To remove it, press and hold the icon and choose Remove (or Uninstall). Your business's information stays safe in your account.</li>
        </ul>
      </section>
    </div>
  );
}
