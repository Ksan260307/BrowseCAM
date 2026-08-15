from __future__ import annotations

import pytest

from browsecam.net import access_urls, all_local_ips, is_usable_lan_ip, primary_local_ip


@pytest.mark.parametrize("addr", ["192.168.1.4", "10.2.3.4", "172.20.0.5"])
def test_usable_lan_ip(addr: str):
    assert is_usable_lan_ip(addr) is True


@pytest.mark.parametrize("addr", ["127.0.0.1", "169.254.1.2", "8.8.8.8", "not-an-ip", ""])
def test_unusable_lan_ip(addr: str):
    assert is_usable_lan_ip(addr) is False


def test_access_urls_always_include_localhost():
    urls = access_urls(8443, tls=True, addresses=[])
    assert urls == ["https://localhost:8443/"]


def test_access_urls_use_the_right_scheme():
    assert access_urls(8080, tls=False, addresses=[])[0].startswith("http://")


def test_access_urls_include_lan_addresses():
    urls = access_urls(8443, tls=True, addresses=["192.168.1.20", "8.8.8.8", "127.0.0.1"])
    assert urls == ["https://localhost:8443/", "https://192.168.1.20:8443/"]


def test_access_urls_deduplicate():
    urls = access_urls(8443, tls=True, addresses=["192.168.1.20", "192.168.1.20"])
    assert len(urls) == 2


def test_primary_local_ip_returns_an_address_or_none():
    result = primary_local_ip()
    assert result is None or result.count(".") == 3


def test_all_local_ips_includes_the_primary():
    addresses = all_local_ips()
    primary = primary_local_ip()
    assert isinstance(addresses, list)
    if primary:
        assert primary in addresses
