#!/usr/bin/env python
"""End-to-end smoke test: boot the hub, relay a frame, verify the roster.

Run from the repository root (or ``backend/``) after building the web UI::

    python scripts/smoke_test.py
"""

from __future__ import annotations

import asyncio
import json
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

PORT = 8479
BASE = f"http://127.0.0.1:{PORT}"
JPEG = b"\xff\xd8\xff\xe0" + b"smoke-test-frame" * 8 + b"\xff\xd9"


def free_port_or_die() -> None:
    with socket.socket() as probe:
        if probe.connect_ex(("127.0.0.1", PORT)) == 0:
            sys.exit(f"port {PORT} is already in use")


def wait_for_server(timeout: float = 30.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"{BASE}/api/health", timeout=2) as response:
                if json.load(response)["status"] == "ok":
                    return
        except (urllib.error.URLError, OSError, KeyError):
            time.sleep(0.3)
    sys.exit("server did not become healthy in time")


def check(label: str, condition: bool) -> None:
    print(f"  {'PASS' if condition else 'FAIL'}  {label}")
    if not condition:
        raise SystemExit(1)


def http_json(path: str) -> dict:
    with urllib.request.urlopen(f"{BASE}{path}", timeout=5) as response:
        return json.load(response)


async def exercise_hub() -> None:
    import websockets

    viewer_uri = f"ws://127.0.0.1:{PORT}/ws?role=viewer"
    camera_uri = f"ws://127.0.0.1:{PORT}/ws?role=camera&name=Smoke"

    async with websockets.connect(viewer_uri) as viewer:
        welcome = json.loads(await viewer.recv())
        check("viewer receives a welcome", welcome["type"] == "welcome")

        async with websockets.connect(camera_uri) as camera:
            camera_welcome = json.loads(await camera.recv())
            camera_id = camera_welcome["peerId"]
            check("camera receives a peer id", bool(camera_id))

            await camera.send(JPEG)

            # Skip roster/analysis chatter until the binary frame arrives.
            deadline = time.monotonic() + 10
            payload = None
            while time.monotonic() < deadline:
                message = await asyncio.wait_for(viewer.recv(), timeout=5)
                if isinstance(message, bytes):
                    payload = message
                    break
            check("viewer receives a relayed frame", payload is not None)
            assert payload is not None
            check("frame carries the BrowseCAM header", payload[0] == 0xBC)
            check("frame payload survives the relay", payload.endswith(JPEG))

            roster = http_json("/api/cameras")
            check("roster lists the camera", any(c["id"] == camera_id for c in roster["cameras"]))
            check("roster keeps the camera name", any(c["name"] == "Smoke" for c in roster["cameras"]))


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    free_port_or_die()

    print("booting BrowseCAM...")
    server = subprocess.Popen(
        [sys.executable, "-m", "browsecam", "--port", str(PORT), "--no-auth", "--analysis", "size"],
        cwd=root / "backend",
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    try:
        wait_for_server()
        print("running checks...")
        health = http_json("/api/health")
        check("health endpoint responds", health["status"] == "ok")

        config = http_json("/api/config")
        check("config hides the passphrase", "passphrase" not in config)
        check("analysis mode is reported", config["analysisMode"] == "size")

        asyncio.run(exercise_hub())

        stats = http_json("/api/stats")
        check("stats report relayed frames", stats["framesSent"] >= 1)
        print("\nall smoke checks passed")
        return 0
    finally:
        server.terminate()
        try:
            output, _ = server.communicate(timeout=10)
        except subprocess.TimeoutExpired:
            server.kill()
            output, _ = server.communicate()
        if server.returncode not in (0, None) and "--verbose" in sys.argv:
            print(output)


if __name__ == "__main__":
    raise SystemExit(main())
