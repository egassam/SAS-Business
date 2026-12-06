# Run No SAS Business on your own computer

Use this to test No SAS Business in your own business before it is hosted online.
Everything (the app and your data) stays on your computer.

## What you need

- A Windows 10/11 PC (or a Mac) that stays on while you work (8 GB of memory or more).
- **Docker Desktop**, which is free for small businesses: https://www.docker.com/products/docker-desktop/
  On Windows, the installer asks to turn on **WSL 2**; say yes and restart when asked.
- This project folder: on GitHub, open the repository, click **Code → Download ZIP**, and unzip it
  (or `git clone` it if you use Git).

## Protect the computer first

Your client information will be on this computer, so:

1. Turn on disk encryption: **FileVault** (Mac: System Settings → Privacy & Security) or
   **BitLocker / Device encryption** (Windows: Settings → Privacy & security).
2. Use a password and a screen lock that turns on after a few minutes.
3. Do not use a shared or family computer.

## Start it

1. Open Docker Desktop and wait until it says it is running.
2. In the project folder, double-click:
   - Mac: **Start No SAS Business (Mac).command**. The first time, Mac may block it:
     right-click it, choose **Open**, then **Open** again.
   - Windows: **Start No SAS Business (Windows).bat**
3. The first start takes a few minutes. Your browser then opens **http://localhost:8080**.
4. Create your account and set up your business.

The first start creates a file named **.env** in the folder. It holds the key that
encrypts your client information. **Copy it somewhere safe right away**, such as a
password manager. Without it, your data and backups cannot be read.

## Bring in your clients and calendar

In No SAS Business, open **More → Import**. Do clients first, so calendar events can be matched to them.

1. **QuickBooks clients.** QuickBooks Online: Sales → Customers → the export button above the list (Export to Excel).
   QuickBooks Desktop: Customer Center → Excel → Export Customer List (save as CSV).
   Choose the file; check the preview (names already in No SAS Business are skipped); choose **Import**.
2. **Google Calendar.** On a computer: Google Calendar → Settings (gear) → Import & export → **Export**.
   A .zip file downloads; choose it directly (no need to unzip). Pick the calendar, the date to start from,
   and check the list: events whose title contains a client's name are matched for you. Choose a client for
   the others or leave them out (for example personal events). Choose **Import**.
   - Repeating events with no end keep repeating forever in No SAS Business.
   - Anything that would double-book is not imported, and the list says which date collides.

The files are read in your browser on your computer. Delete the downloaded files when you are done,
since they contain your clients' information.

## Appointment reminders by email

In No SAS Business, open **More → Email and reminders**, choose your email (Gmail, Yahoo, iCloud,
Outlook or other) and follow the steps on the screen. Gmail, Yahoo and iCloud need an "app
password", which the screen explains how to make. Send yourself a test email, then turn reminders
on and choose when they go out (for example 1 day before). Reminders are only sent while the
computer is on and Docker Desktop is running.

Booking confirmations and reminders include a link clients can use to **cancel or change the time**
of that visit themselves, up to 24 hours before it (after that, the email tells them to call). You
get an email each time a client does this, and your schedule updates on its own. For a repeating
client, only that one visit changes. The link only works where clients can reach SAS Business: while
it runs on your computer, that means your own Wi-Fi; from home, once SAS Business is online.

## Online booking

**More → Online booking**: set your working hours first, choose which services clients can book,
then turn it on. The screen shows the page's address and a QR code. While No SAS Business runs on your
computer, the page only opens on your own Wi-Fi (for example on a tablet at the front desk); clients
can book from home once No SAS Business is online.

## Use it on your phone

Your phone must be on the same private Wi-Fi as the computer (never public Wi-Fi).

- Windows: double-click **Phone mode (Windows).bat** in the project folder.
- Mac: open Terminal in the project folder and run `./scripts/local.sh phone`

On Windows, set your Wi-Fi to **Private** first (Settings → Network & internet → Wi-Fi → your network →
Network profile type), and if Windows Firewall asks, allow **Private networks** only. (On the first
Windows laptop tested, no firewall change was needed.)

It prints an address like `http://192.168.1.20:8080`. Open it on your phone.

Phone mode **stays on** after that: the Start file, restarting the computer and updates all keep it.
To turn it off (this computer only), double-click **Computer only (Windows).bat** (Mac:
`./scripts/local.sh computer`). Your laptop's Wi-Fi address can change after a restart; the Start
file and Phone mode both print the current one, so check it if the phone stops connecting.
To add it to your home screen: Safari → Share → **Add to Home Screen**
(Android Chrome: menu → **Add to Home screen**).

## Use it from anywhere (Tailscale)

Phone mode works only on your own Wi-Fi. To open No SAS Business from your phone anywhere (cellular data, another
Wi-Fi), use **Tailscale**: a private network between your own devices. No SAS Business stays off the open
internet: only phones and computers you add to your Tailscale network can reach it, and the connection is
encrypted end to end (WireGuard).

**Before you start**

- **Plan:** Tailscale's free Personal plan is for non-commercial use. For your practice, choose one of their
  business plans (see tailscale.com/pricing).
- **HIPAA:** Tailscale does not sign Business Associate Agreements. Its position is that it only sees
  connection metadata, not your data, because traffic is encrypted between your devices. Whether that is
  acceptable for your practice is your decision (ask whoever advises you on compliance).
- **The laptop must be on, awake and signed in**, with Docker Desktop and No SAS Business running. If it sleeps,
  No SAS Business cannot be reached.

**Set it up (about 15 minutes)**

1. Create a Tailscale account at tailscale.com.
2. **Laptop:** install Tailscale for Windows and sign in.
3. **Give the laptop a plain name:** in the Tailscale admin console (login.tailscale.com/admin), open
   **Machines**, choose the laptop and rename it, for example `sas-laptop`. The name becomes part of the
   address, and with HTTPS on (next step) it is published in public certificate logs, so do not use a
   client's or a person's name.
4. **Turn on HTTPS:** in the admin console, open **DNS**, make sure **MagicDNS** is on, and under
   **HTTPS Certificates** choose **Enable HTTPS** (it asks you to accept that machine names are published).
5. **Start No SAS Business** with **Start No SAS Business (Windows).bat** as usual. (Tailscale reaches it on the
   laptop itself, so **Computer only (Windows).bat** is enough, and the most private. Keep Phone mode if phones
   on your Wi-Fi without Tailscale also use it.)
6. **Share it on your Tailscale network:** on the laptop, open **Command Prompt** and run:

   ```
   tailscale serve --bg 8080
   ```

   It shows the address, like `https://sas-laptop.tail1234.ts.net`. It keeps running in the background and
   comes back after a restart. To check it: `tailscale serve status`. To stop it: `tailscale serve off`.
   If it shows a web link instead, open it, allow HTTPS for your network, and run the command again.
7. **Phone:** install the **Tailscale** app (App Store or Google Play), sign in with the same account and turn
   it on. Open the `https://...ts.net` address and add it to your home screen
   (Safari: Share → **Add to Home Screen**; Android Chrome: menu → **Add to Home screen**).
8. **Keep the laptop awake:** Windows **Settings → System → Power & battery → Screen, sleep, & hibernate
   timeouts** → set **When plugged in, put my device to sleep after** to **Never**, and keep it plugged in. In
   Docker Desktop **Settings → General**, turn on **Start Docker Desktop when you sign in**, so No SAS Business
   comes back after Windows restarts for updates (you still need to sign in to Windows after a restart).

**Your team**

Invite each person to your Tailscale network (admin console → **Users** → **Invite users**); they install the
Tailscale app and use the same `https://...ts.net` address. They still sign in to No SAS Business with their own
account. If a phone is lost, remove it in the admin console under **Machines**.

**What it does not do**

- **Your clients cannot use it.** Online booking, intake form links and links in emails only work for devices
  on your Tailscale network, and clients will not install Tailscale. No SAS Business never puts a Tailscale
  address in emails to clients; it keeps using your Wi-Fi address for those. For clients at home, No SAS Business
  needs to be online (see `docs/AWS_SETUP.md`).
- **Do not use Tailscale Funnel.** Funnel makes the address public to the whole internet. `tailscale serve`
  (above) keeps it private.

## Everyday commands

Run these in Terminal (Mac) or Terminal/PowerShell (Windows) from the project folder. On Windows, use
`scripts\local.cmd`: it works even though Windows blocks downloaded PowerShell scripts by default
(typing `.\scripts\local.ps1` directly shows a "not digitally signed" error). Backups also have a
double-click file: **Back up (Windows).bat**.

**Someone forgot their password:** there is no reset by email yet. With the app running, double-click
**Reset a password (Windows).bat** (Mac: `docker compose exec app node --import tsx src/password-reset-cli.ts`),
type the account's email and the new password twice. The account is signed out everywhere, a lockout and
its PIN are cleared, and the activity log records it.

| What | Mac | Windows |
| --- | --- | --- |
| Start (keeps phone mode as it was) | `./scripts/local.sh start` | `scripts\local.cmd start` |
| Allow your phone (stays on) | `./scripts/local.sh phone` | `scripts\local.cmd phone` |
| This computer only (phone off) | `./scripts/local.sh computer` | `scripts\local.cmd computer` |
| Stop | `./scripts/local.sh stop` | `scripts\local.cmd stop` |
| Back up | `./scripts/local.sh backup` | `scripts\local.cmd backup` |
| Restore a backup | `./scripts/local.sh restore backups/FILE.dump` | `scripts\local.cmd restore backups\FILE.dump` |
| Update to the newest version | `./scripts/local.sh update` | double-click **Update (Windows).bat** (or `scripts\local.cmd update`) |
| Change the data key (if `.env` may have been seen) | `./scripts/local.sh change-key` | `scripts\local.cmd change-key` |

**Changing the data key** makes a backup, puts a new key in **.env** (the old one stays there as
`DATA_KEY_PREVIOUS`, so older backups can still be read), and encrypts all your data again with the
new key while the app keeps running. Back up the new **.env** right after. See `docs/KEY_CHANGE.md`.

**Updating** makes a backup, downloads the newest No SAS Business from GitHub, keeps your **.env** key,
your **backups** folder and all your data, rebuilds, and keeps phone mode on or off as it was.

If your copy is older than the Update file: download the new ZIP, choose **Extract All**, click
**Browse** and pick the folder you extracted into the first time, then choose **Replace the files in the
destination**. Your .env key and backups stay. Then double-click **Phone mode (Windows).bat** (or the
Start file).

## Backups

Back up at least once a day while testing. Backups go to the **backups** folder.
Copy them to an encrypted USB drive or an encrypted cloud folder, and keep the
.env key separately from them. A backup without the key cannot be read, which
protects your clients if a backup is lost.

## Good to know

- The AI coach uses built-in guidance in this version. Nothing is sent to an AI service.
- Nothing is sent to No SAS Business, Anthropic or anyone else. The app only runs on your computer.
- If the computer is off, the app is off, including on your phone.
- When testing is done, your data can move to the hosted version (backup, then restore there).
