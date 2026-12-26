# Kairos

The dedicated screen client for Chronos. It mirrors what Chronos sends; all configuration after pairing is done in Chronos.

## Screenshots

| | |
|---|---|
| **Setup**<br>![Setup screen](docs/screenshots/setup.png) | **Pairing code**<br>![Pairing code and QR](docs/screenshots/pairing.png) |
| **Mirroring a Chronos timer**<br>![Timer mirrored from Chronos](docs/screenshots/timer.png) | **Screen settings**<br>![Screen settings dialog](docs/screenshots/settings.png) |

## Install

| Step | Action |
|---|---|
| 1 | `cp .env.example .env` (optionally set `CHRONOS_URL`) |
| 2 | `docker compose up -d --build` |
| 3 | On the screen, open `http://localhost:8090` (or `http://<kairos-host>:8090`) |
| 4 | Enter the Chronos address, for example `http://192.168.1.10:8080` |
| 5 | Pair using one of the methods below |

`localhost` inside the address field means the Kairos container itself. Use the Chronos host's IP or name.

## Pairing

| Method | Steps |
|---|---|
| 6-digit code | **Pair with a 6-digit code** → in Chronos, Devices & Casts → Claim a display → enter the code |
| QR | Scan the QR on the Kairos screen, sign in to Chronos, claim |
| Token | Chronos → Devices & Casts → Add a Kairos client → paste the token under **Use a token instead** |
| Environment | Set `CHRONOS_URL` and `KAIROS_TOKEN` |

The QR opens the address Chronos knows itself by. Set `PUBLIC_URL` on Chronos so phones can reach it.

## On screen

| Control | Action |
|---|---|
| ⚙ (top right, faint; `S`) | Scale, edge margin, position, mute, unpair |
| ⛶ (`F`) | Full screen |
| ✕ | Leave full screen; press again to close the window |

Browsers only let a page close a window in some cases (installed app or app window). Otherwise use Ctrl+W or Alt+F4.
In Chrome's `--kiosk` mode use Alt+F4.

## Set in Chronos

What Kairos mirrors, visual style, colors, time zone, rotation, dimming, blackout, banners, alert audio and volume.

## Dedicated screen setup

| Goal | Command or action |
|---|---|
| Chromium app window (✕ works best) | `chromium --app=http://localhost:8090 --start-fullscreen --autoplay-policy=no-user-gesture-required` |
| Locked kiosk | `chromium --kiosk http://localhost:8090 --autoplay-policy=no-user-gesture-required` |
| Tablet | Open the address, then Add to Home Screen |

Keeping the screen awake needs `localhost` or HTTPS. Otherwise turn off sleep in the operating system.

## Publish the container

| Step | Action |
|---|---|
| 1 | Create a GitHub repository named `kairos` and upload this folder, including `.github` |
| 2 | Settings → Actions → General → Workflow permissions → **Read and write** |
| 3 | Push to `main`, or tag `v1.0.0` |
| 4 | The image is published to `ghcr.io/<owner>/kairos` |

## Security

Anyone who can open the Kairos page can see the screen and change its settings. Set `KAIROS_PIN` to protect pairing
and unpairing, and do not expose Kairos to the internet. The token is stored in `/appdata/kairos.json`.
