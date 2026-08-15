# BrowseCAM (backend)

LAN-only browser surveillance camera hub: a FastAPI server that relays JPEG
frames between browsers on the same local network, with a pluggable
frame-analysis pipeline for motion detection and future detectors.

```bash
pip install "browsecam[tls,analysis]"
browsecam --tls --passphrase your-shared-secret
```

- Accepts connections only from private / loopback / link-local addresses
- Optional shared passphrase with HMAC-signed session cookies
- Every frame passes through the server, so detectors plug straight in
- Ships the built web UI when installed from a release wheel

Full documentation, including the web UI, security notes and deployment:
<https://github.com/your-org/BrowseCAM>
(日本語のドキュメントはリポジトリの `README.md` を参照してください)

MIT licensed.
