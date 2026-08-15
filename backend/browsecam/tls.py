"""Self-signed certificate helper.

``getUserMedia`` only works in a *secure context*. ``http://localhost`` counts,
but ``http://192.168.1.20`` does not -- so phones on the LAN cannot share their
camera over plain HTTP. Generating a self-signed cert (and accepting the
browser warning once per device) is the shortest path to a working setup.
"""

from __future__ import annotations

import contextlib
import datetime as dt
import ipaddress
import logging
from pathlib import Path

from .net import all_local_ips, is_usable_lan_ip

logger = logging.getLogger(__name__)

CERT_NAME = "browsecam-cert.pem"
KEY_NAME = "browsecam-key.pem"


class TLSUnavailable(RuntimeError):
    """Raised when the ``cryptography`` package is not installed."""


def default_cert_dir() -> Path:
    return Path.home() / ".browsecam"


def ensure_self_signed(
    directory: Path | None = None,
    *,
    hostnames: list[str] | None = None,
    days: int = 825,
    force: bool = False,
) -> tuple[Path, Path]:
    """Return ``(certfile, keyfile)``, generating them when missing."""
    try:
        from cryptography import x509
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import rsa
        from cryptography.x509.oid import NameOID
    except ImportError as exc:  # pragma: no cover - depends on the environment
        raise TLSUnavailable(
            "TLS certificate generation needs the 'cryptography' package (pip install browsecam[tls])"
        ) from exc

    target = directory or default_cert_dir()
    target.mkdir(parents=True, exist_ok=True)
    certfile = target / CERT_NAME
    keyfile = target / KEY_NAME
    if certfile.exists() and keyfile.exists() and not force:
        return certfile, keyfile

    names = hostnames or ["localhost"]
    addresses = [a for a in all_local_ips() if is_usable_lan_ip(a)]

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = x509.Name(
        [
            x509.NameAttribute(NameOID.COMMON_NAME, "BrowseCAM"),
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, "BrowseCAM Local"),
        ]
    )
    alt_names: list[x509.GeneralName] = [x509.DNSName(n) for n in names]
    alt_names.append(x509.IPAddress(ipaddress.ip_address("127.0.0.1")))
    for addr in addresses:
        alt_names.append(x509.IPAddress(ipaddress.ip_address(addr)))

    now = dt.datetime.now(dt.UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5))
        .not_valid_after(now + dt.timedelta(days=days))
        .add_extension(x509.SubjectAlternativeName(alt_names), critical=False)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )

    keyfile.write_bytes(
        key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        )
    )
    certfile.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
    with contextlib.suppress(OSError):  # Windows ACLs differ; best effort only
        keyfile.chmod(0o600)
    logger.info("generated self-signed certificate at %s", certfile)
    return certfile, keyfile
