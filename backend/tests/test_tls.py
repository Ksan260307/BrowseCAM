from __future__ import annotations

from pathlib import Path

import pytest

from browsecam.tls import CERT_NAME, KEY_NAME, default_cert_dir, ensure_self_signed

cryptography = pytest.importorskip("cryptography", reason="TLS helper needs the cryptography package")


def test_default_cert_dir_is_under_home():
    assert default_cert_dir().name == ".browsecam"


def test_generates_a_certificate_pair(tmp_path: Path):
    certfile, keyfile = ensure_self_signed(tmp_path)
    assert certfile.name == CERT_NAME
    assert keyfile.name == KEY_NAME
    assert certfile.read_bytes().startswith(b"-----BEGIN CERTIFICATE-----")
    assert b"PRIVATE KEY" in keyfile.read_bytes()


def test_existing_files_are_reused(tmp_path: Path):
    first, _ = ensure_self_signed(tmp_path)
    original = first.read_bytes()
    second, _ = ensure_self_signed(tmp_path)
    assert second.read_bytes() == original


def test_force_regenerates(tmp_path: Path):
    first, _ = ensure_self_signed(tmp_path)
    original = first.read_bytes()
    again, _ = ensure_self_signed(tmp_path, force=True)
    assert again.read_bytes() != original


def test_certificate_covers_localhost_and_loopback(tmp_path: Path):
    from cryptography import x509

    certfile, _ = ensure_self_signed(tmp_path, hostnames=["localhost", "browsecam.local"])
    certificate = x509.load_pem_x509_certificate(certfile.read_bytes())
    san = certificate.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
    dns_names = san.get_values_for_type(x509.DNSName)
    ips = [str(ip) for ip in san.get_values_for_type(x509.IPAddress)]
    assert "localhost" in dns_names
    assert "browsecam.local" in dns_names
    assert "127.0.0.1" in ips


def test_certificate_is_not_a_ca(tmp_path: Path):
    from cryptography import x509

    certfile, _ = ensure_self_signed(tmp_path)
    certificate = x509.load_pem_x509_certificate(certfile.read_bytes())
    basic = certificate.extensions.get_extension_for_class(x509.BasicConstraints).value
    assert basic.ca is False
