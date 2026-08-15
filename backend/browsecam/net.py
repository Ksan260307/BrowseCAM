"""Local network discovery helpers (used for the startup banner)."""

from __future__ import annotations

import ipaddress
import socket
from collections.abc import Iterable


def primary_local_ip() -> str | None:
    """Best-effort guess of the address other LAN devices should dial.

    Uses a connectionless UDP socket, so no traffic is actually sent.
    """
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("192.0.2.1", 9))  # TEST-NET-1, never routed
        return str(sock.getsockname()[0])
    except OSError:
        return None
    finally:
        sock.close()


def all_local_ips() -> list[str]:
    """Every IPv4 address bound to this host, most useful first."""
    found: list[str] = []
    primary = primary_local_ip()
    if primary:
        found.append(primary)
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            addr = str(info[4][0])
            if addr not in found:
                found.append(addr)
    except OSError:
        pass
    return found


def is_usable_lan_ip(addr: str) -> bool:
    try:
        ip = ipaddress.ip_address(addr)
    except ValueError:
        return False
    return bool(ip.is_private and not ip.is_loopback and not ip.is_link_local)


def access_urls(port: int, *, tls: bool, addresses: Iterable[str] | None = None) -> list[str]:
    """Build the list of URLs to print at startup."""
    scheme = "https" if tls else "http"
    candidates = list(addresses) if addresses is not None else all_local_ips()
    urls = [f"{scheme}://localhost:{port}/"]
    for addr in candidates:
        if is_usable_lan_ip(addr):
            url = f"{scheme}://{addr}:{port}/"
            if url not in urls:
                urls.append(url)
    return urls
