# Run SAS Business on your own computer

Use this to test SAS Business in your own business before it is hosted online.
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
   - Mac: **Start SAS Business (Mac).command**. The first time, Mac may block it:
     right-click it, choose **Open**, then **Open** again.
   - Windows: **Start SAS Business (Windows).bat**
3. The first start takes a few minutes. Your browser then opens **http://localhost:8080**.
4. Create your account and set up your business.

The first start creates a file named **.env** in the folder. It holds the key that
encrypts your client information. **Copy it somewhere safe right away**, such as a
password manager. Without it, your data and backups cannot be read.

## Use it on your phone

Your phone must be on the same private Wi-Fi as the computer (never public Wi-Fi).

- Mac: open Terminal in the project folder and run `./scripts/local.sh phone`
- Windows: open PowerShell in the project folder and run `.\scripts\local.ps1 phone`

It prints an address like `http://192.168.1.20:8080`. Open it on your phone.
To add it to your home screen: Safari → Share → **Add to Home Screen**
(Android Chrome: menu → **Add to Home screen**).

## Everyday commands

Run these in Terminal (Mac) or PowerShell (Windows) from the project folder.

| What | Mac | Windows |
| --- | --- | --- |
| Start | `./scripts/local.sh start` | `.\scripts\local.ps1 start` |
| Allow your phone | `./scripts/local.sh phone` | `.\scripts\local.ps1 phone` |
| Stop | `./scripts/local.sh stop` | `.\scripts\local.ps1 stop` |
| Back up | `./scripts/local.sh backup` | `.\scripts\local.ps1 backup` |
| Restore a backup | `./scripts/local.sh restore backups/FILE.dump` | `.\scripts\local.ps1 restore backups\FILE.dump` |
| Update to the newest version | download the new version, then `./scripts/local.sh update` | download the new version, then `.\scripts\local.ps1 update` |

When you update by downloading a new ZIP, copy your **.env** file and **backups**
folder into the new folder first.

## Backups

Back up at least once a day while testing. Backups go to the **backups** folder.
Copy them to an encrypted USB drive or an encrypted cloud folder, and keep the
.env key separately from them. A backup without the key cannot be read, which
protects your clients if a backup is lost.

## Good to know

- The AI coach uses built-in guidance in this version. Nothing is sent to an AI service.
- Nothing is sent to SAS Business, Anthropic or anyone else. The app only runs on your computer.
- If the computer is off, the app is off, including on your phone.
- When testing is done, your data can move to the hosted version (backup, then restore there).
