# BrowseCAM

**A browser-based surveillance camera that works only inside your own Wi-Fi network.**

No app to install. Open the page on a phone or a laptop and that device automatically joins as a camera, visible to every other device on the same network.

[日本語 README](README.md)

---

## Contents

- [Highlights](#highlights)
- [How it works](#how-it-works)
- [Quick start](#quick-start)
- [Why HTTPS is required](#why-https-is-required)
- [Using the app](#using-the-app)
- [Configuration](#configuration)
- [Security](#security)
- [Extending the analysis pipeline](#extending-the-analysis-pipeline)
- [Development](#development)
- [Testing](#testing)
- [CI / CD](#ci--cd)
- [Docker](#docker)
- [Troubleshooting](#troubleshooting)
- [License](#license)

---

## Highlights

| | |
|---|---|
| 🎥 **Join by visiting** | Opening the page makes the device a camera automatically (can be turned off) |
| 🗂 **Tabbed camera switching** | A grid overview plus one tab per camera, with full keyboard navigation |
| 🎨 **Five theme colours, light/dark** | Ocean / Forest / Sunset / Violet / Monochrome, with an option to follow the OS |
| 📱 **Responsive** | Tuned for phone, tablet and desktop; touch targets are at least 44px |
| 🌐 **Japanese and English** | Japanese by default, one tap to switch; the choice is remembered per device |
| 🔒 **Local network only** | Anything outside RFC1918 / loopback / link-local is rejected, for HTTP *and* WebSocket |
| 🕹 **The usual camera controls** | Pause/resume, front/back switching, torch, resolution, frame rate, quality, still capture, fullscreen, digital zoom, mirroring |
| 🧠 **Built for future analysis** | Every frame passes through the Python server, so detectors drop straight in |
| ✅ **Thorough test suite** | 258 backend tests (pytest), 266 frontend tests (Vitest), plus an end-to-end smoke test |

---

## How it works

```
 ┌────────────┐   JPEG frames    ┌──────────────────┐   JPEG frames   ┌────────────┐
 │   Camera   │ ══════════════▶  │  BrowseCAM hub    │ ══════════════▶ │   Viewer   │
 │  (browser) │   WebSocket      │  (Python/FastAPI) │   WebSocket     │  (browser) │
 └────────────┘                  │                  │                 └────────────┘
        ▲                        │  ┌────────────┐  │
        │    control JSON        │  │  analysis  │  │
        └────────────────────────│  │  pipeline  │  │
                                 │  └────────────┘  │
                                 └──────────────────┘
```

The camera device captures `getUserMedia` output onto a `<canvas>`, encodes it as JPEG, and pushes it over a WebSocket. The server tags each frame with a three-byte sender header and relays it to viewers.

**Why not WebRTC?** WebRTC is peer-to-peer, so the server never sees the pixels. BrowseCAM deliberately routes every frame through the hub so that screen detection and analysis can be added later — OpenCV, NumPy or PyTorch plug straight into the pipeline.

### Protocol

| Kind | Contents |
|---|---|
| Text frames | JSON control messages (`welcome`, `roster`, `status`, `subscribe`, `command`, `audience`, `analysis`, `ping`, `pong`, `error`) |
| Binary frames | `[0xBC][version][idLen][peerId][JPEG]` — roughly 20 bytes of overhead |

---

## Quick start

### Requirements

- Python 3.11+
- Node.js 20+ (only to build the web UI)

### 1. Set up

```bash
git clone https://github.com/your-org/BrowseCAM.git
```

```bash
cd BrowseCAM/frontend && npm ci && npm run build
```

```bash
cd ../backend && pip install -e ".[tls,analysis]"
```

`npm run build` emits the UI into `backend/browsecam/static/`, which the Python app serves automatically.

### 2. Run

```bash
browsecam --tls --passphrase your-shared-secret
```

The first run generates a self-signed certificate under `~/.browsecam/` and prints the access URLs:

```
  BrowseCAM 1.0.0
  ----------------------------------------------
  https://localhost:8443/
  https://192.168.1.20:8443/
  ----------------------------------------------
  LAN filter : 127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, ...
  Auth       : passphrase
  TLS        : on
  Analysis   : off
  Limits     : 8 cameras / 24 viewers / 15 fps
```

### 3. Open it on your devices

On any device joined to the same Wi-Fi, visit `https://192.168.1.20:8443/`. The self-signed certificate triggers a warning; accept it once per device. Grant camera permission and the device joins as a camera.

---

## Why HTTPS is required

`getUserMedia` only works in a **secure context**. `http://localhost` is exempt; `http://192.168.1.20` is not.

In practice that means **over plain HTTP only the machine running the server can share its camera**. To use a phone as a camera you need HTTPS, so start with `--tls`.

With a real certificate:

```bash
browsecam --cert /path/to/fullchain.pem --key /path/to/privkey.pem
```

[mkcert](https://github.com/FiloSottile/mkcert) installs a locally trusted CA and removes the warning screen entirely.

---

## Using the app

### Layout

- **Top bar** — connection status, camera and viewer counts, language toggle, settings
- **Tabs** — "All" (grid) plus one per camera; arrow keys, Home and End work as expected
- **Main area** — the selected camera, or the grid
- **Side panel** — controls for this device's camera, and the detection log

### Controls for your own camera

| Control | Behaviour |
|---|---|
| Join / Stop sharing | Start or end publishing |
| Pause / Resume | Stop sending frames without dropping the connection |
| Switch camera | Toggle between the front and rear camera |
| Light | Torch on supported devices (shown only when the track reports the capability) |
| Camera device | Pick a specific camera when the device has several |
| Resolution / Frame rate / Quality | Adjustable in settings; the server cap is enforced |

### Controls for viewing others

| Control | Behaviour |
|---|---|
| Digital zoom | 1x / 1.5x / 2x / 3x |
| Mirror | Flip the image horizontally |
| Save still | Download the current frame as JPEG |
| Fullscreen | Where the browser supports it |
| Remote pause / resume | Control the other camera (disable with `BROWSECAM_ALLOW_REMOTE_CONTROL=false`) |
| Remote torch | Toggle the other device's light |

### Theme and language

The settings panel offers five themes, light/dark/system, and Japanese/English. Choices persist in `localStorage`.

---

## Configuration

Everything is configurable through `BROWSECAM_`-prefixed environment variables or CLI flags; CLI flags win. See [`.env.example`](.env.example) for the full list.

### CLI

```
browsecam --help

  --host HOST            bind address (default 0.0.0.0)
  --port PORT            bind port (default 8443)
  --passphrase PASS      require a shared passphrase
  --no-auth              run without a login (LAN restriction still applies)
  --tls                  serve HTTPS, generating a certificate if needed
  --cert / --key         certificate and private key paths
  --analysis {off,size,pixel}   frame analysis mode
  --max-fps N            server-side frame rate cap
  --static DIR           directory holding the built web UI
  --log-level LEVEL      log level
```

### Key environment variables

| Variable | Default | Purpose |
|---|---|---|
| `BROWSECAM_PASSPHRASE` | (empty) | Shared passphrase; empty means no login step |
| `BROWSECAM_SECRET_KEY` | random | Session signing key; set it to survive restarts |
| `BROWSECAM_ALLOWED_CIDRS` | all private ranges | Networks allowed to connect, e.g. `192.168.1.0/24` |
| `BROWSECAM_MAX_FPS` | `15` | Server-side frame rate cap |
| `BROWSECAM_MAX_FRAME_BYTES` | `524288` | Largest accepted frame |
| `BROWSECAM_MAX_CAMERAS` | `8` | Concurrent camera limit |
| `BROWSECAM_MAX_VIEWERS` | `24` | Concurrent viewer limit |
| `BROWSECAM_MAX_CONNECTIONS_PER_IP` | `6` | Connections per device |
| `BROWSECAM_ALLOW_REMOTE_CONTROL` | `true` | Whether viewers may command cameras |
| `BROWSECAM_ANALYSIS` | `off` | `off`, `size` or `pixel` |
| `BROWSECAM_TRUST_FORWARDED_FOR` | `false` | Enable only behind a reverse proxy you own |

---

## Security

BrowseCAM aims to be effortless on a home LAN while being hard to expose by accident.

### What is implemented

| Control | Details |
|---|---|
| **Network filter** | Non-private client addresses are refused for HTTP and WebSocket alike, enforced in ASGI middleware so neither path can slip through |
| **`X-Forwarded-For` distrusted** | Ignored by default — trusting it would let any client spoof its way past the filter with one header |
| **Origin check** | WebSockets are not covered by CORS, so `Origin` is matched against `Host` explicitly. Without it, any web page the user visits could open a socket to their camera hub |
| **Passphrase auth** | HMAC-SHA256 signed session tokens in an `HttpOnly` / `SameSite=Strict` / `Secure` cookie |
| **Brute-force protection** | Per-IP login rate limiting (10 attempts per 5 minutes by default) |
| **Timing-safe comparisons** | Passphrases and signatures use `hmac.compare_digest` |
| **Security headers** | CSP with `default-src 'self'` and no external origins, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy` |
| **Input validation** | Every message is validated by Pydantic with unknown fields rejected; payloads are checked for the JPEG magic number before relay |
| **Resource limits** | Frame size and rate, camera and viewer counts, per-IP connections, 90-second idle timeout |
| **Path traversal guard** | Static serving only returns files that genuinely resolve inside the static directory |
| **Reduced attack surface** | Swagger UI, ReDoc and the OpenAPI schema are disabled; no CDN dependencies at all |
| **Non-root container** | The Docker image runs as UID 10001 and works with a read-only root filesystem |

### Operational notes

- ⚠️ **Do not port-forward this on your router.** BrowseCAM is not built for internet exposure.
- Without a passphrase, anyone on the Wi-Fi can watch. Always set `--passphrase` on guest or shared networks.
- Without `BROWSECAM_SECRET_KEY`, every restart logs everyone out.
- Audio is never captured — `getUserMedia` is called with `audio: false`.

---

## Extending the analysis pipeline

Because every frame passes through the server, adding detection is a drop-in change.

### What ships today

| Mode | Dependency | Behaviour |
|---|---|---|
| `off` | — | No analysis (default) |
| `size` | none | Infers motion from variation in compressed frame size; always available |
| `pixel` | Pillow | Classic frame differencing on a 32×32 grayscale thumbnail |

```bash
browsecam --tls --analysis pixel
```

Detections appear in the side panel with a timestamp, camera name and score.

### Adding your own detector

Implement the `FrameAnalyzer` protocol and register it:

```python
# backend/browsecam/analysis/person.py
import cv2
import numpy as np
from .base import AnalysisEvent, BaseAnalyzer


class PersonDetector(BaseAnalyzer):
    name = "person"

    def __init__(self, threshold: float = 0.5) -> None:
        super().__init__()
        self.threshold = threshold
        self.hog = cv2.HOGDescriptor()
        self.hog.setSVMDetector(cv2.HOGDescriptor_getDefaultPeopleDetector())

    def analyze(self, camera_id: str, payload: bytes, *, at: float) -> list[AnalysisEvent]:
        image = cv2.imdecode(np.frombuffer(payload, np.uint8), cv2.IMREAD_COLOR)
        boxes, weights = self.hog.detectMultiScale(image)
        if len(boxes) == 0:
            return []
        return [
            AnalysisEvent(
                camera_id=camera_id,
                kind="person",
                score=float(max(weights)),
                at=at,
                detail={"count": len(boxes), "boxes": boxes.tolist()},
            )
        ]
```

1. Register it in `ANALYZERS` in `browsecam/analysis/__init__.py`
2. Add a branch to `build_analyzer()` in `browsecam/analysis/pipeline.py`
3. Add the mode name to `ANALYSIS_MODES` in `browsecam/config.py`

Events are broadcast to every client as `analysis` messages and rendered in the UI.

`AnalysisPipeline` enforces a per-camera sampling interval (0.5s) and cooldown (3s), so a heavy detector never adds latency to the video relay — and a detector that raises never stops the video.

---

## Development

### Layout

```
BrowseCAM/
├── backend/
│   ├── browsecam/
│   │   ├── app.py           # application factory
│   │   ├── cli.py           # command line entry point
│   │   ├── config.py        # environment-driven settings
│   │   ├── security.py      # IP checks, tokens, rate limits, headers
│   │   ├── middleware.py    # LAN and origin guards (ASGI level)
│   │   ├── protocol.py      # wire protocol (binary + JSON)
│   │   ├── hub.py           # peer registry and frame relay
│   │   ├── net.py           # local address discovery
│   │   ├── tls.py           # self-signed certificate generation
│   │   ├── routes/          # HTTP API and WebSocket
│   │   └── analysis/        # analysis pipeline
│   └── tests/               # pytest (258 tests)
├── frontend/
│   ├── src/
│   │   ├── lib/             # protocol, transport, capture, storage
│   │   ├── hooks/           # React hooks
│   │   ├── components/      # UI components
│   │   ├── i18n/            # Japanese and English dictionaries
│   │   └── theme/           # theme palettes
│   └── tests/               # Vitest (266 tests)
├── scripts/smoke_test.py    # end-to-end smoke test
└── .github/workflows/ci.yml
```

### Dev servers

In two terminals:

```bash
cd backend && python -m browsecam --no-auth --port 8443
```

```bash
cd frontend && npm run dev
```

Vite (`http://localhost:5173`) proxies `/api` and `/ws` to the backend; point it elsewhere with `BROWSECAM_DEV_BACKEND`.

---

## Testing

### Backend

```bash
cd backend && pytest --cov=browsecam --cov-report=term-missing
```

258 tests covering configuration parsing and rejection of bad values; IP classification, token signing/tampering/expiry, rate limiting and frame throttling; binary protocol round-trips and malformed input; hub membership, limits, relay, subscription filtering and command routing; analysis sampling, cooldown and fault tolerance; the HTTP API including auth, rate limiting and security headers; the WebSocket handshake, auth, capacity, relay, control messages and malformed input; middleware; the CLI and TLS generation.

### Frontend

```bash
cd frontend && npm run coverage
```

266 tests covering the binary protocol; dictionary key parity, placeholder consistency and fallbacks; theme application and CSS variable generation; capture setting clamps and `getUserMedia` constraint building; the WebSocket client's state machine, reconnect backoff, fatal closes and ping loop; the frame store's object-URL lifecycle; the camera publisher; the React hooks; and every component plus whole-app integration flows.

### End to end

```bash
python scripts/smoke_test.py
```

Boots a real server and verifies the camera → server → viewer relay.

---

## CI / CD

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs:

| Job | What it does |
|---|---|
| `backend` | ruff, mypy and pytest on Python 3.11/3.12 (Ubuntu) and 3.12 (Windows) |
| `frontend` | typecheck, Vitest and build on Node 20/22 |
| `integration` | end-to-end smoke test against the built artefacts |
| `security` | `pip-audit` and `npm audit` |
| `package` | builds and pushes the container image to GHCR on `main` and tags |
| `release` | builds a wheel and attaches it to the GitHub Release on `v*` tags |

To cut a release:

```bash
git tag v1.0.0 && git push origin v1.0.0
```

---

## Docker

```bash
docker compose up -d
```

`network_mode: host` matters: on a bridge network every client appears as the Docker gateway address, which would defeat both the network filter and the per-IP connection limit.

Docker Desktop (macOS/Windows) has no host networking, so switch to the `ports` mapping and add the Docker bridge range (e.g. `172.17.0.0/16`) to `BROWSECAM_ALLOWED_CIDRS`.

Generate certificates ahead of time and copy the `.pem` files from `~/.browsecam/` into `./certs/`.

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| **Camera will not start on a phone** | You are on HTTP. Restart with `--tls` and use `https://` |
| **"Camera access was denied"** | The browser blocked the camera for this site; allow it in site settings |
| **Other devices cannot reach the page** | A firewall is blocking the port. On Windows, allow inbound TCP 8443 |
| **"This network cannot connect"** | The client address is outside the private ranges. Disable the VPN or widen `BROWSECAM_ALLOWED_CIDRS` |
| **Choppy video** | Lower the frame rate or resolution in settings, and check Wi-Fi signal |
| **"The hub is at capacity"** | Raise `BROWSECAM_MAX_CAMERAS` / `MAX_VIEWERS` / `MAX_CONNECTIONS_PER_IP` |
| **Logged out after every restart** | Set a fixed `BROWSECAM_SECRET_KEY` |
| **No web UI** | Run `cd frontend && npm run build` |

---

## Known limitations

- **No audio.** Video only.
- **No recording.** Frames are never written to disk on the server (viewers can still download stills).
- Relaying JPEG is less bandwidth-efficient than H.264 over WebRTC at the same quality — a deliberate trade for server-side analysis on a LAN.

---

## License

[MIT License](LICENSE)
