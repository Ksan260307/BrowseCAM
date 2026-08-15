from __future__ import annotations

import ipaddress
import time

import pytest

from browsecam.security import (
    FrameThrottle,
    RateLimiter,
    TokenError,
    check_passphrase,
    client_ip,
    ip_allowed,
    is_lan_address,
    networks_summary,
    origin_allowed,
    parse_ip,
    redact,
    security_headers,
    sign_token,
    verify_token,
)

LAN = [ipaddress.ip_network("192.168.0.0/16"), ipaddress.ip_network("127.0.0.0/8")]


# --------------------------------------------------------------------------- #
# Address parsing / gating
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("192.168.1.5", "192.168.1.5"),
        ("[::1]", "::1"),
        ("fe80::1%eth0", "fe80::1"),
        (" 10.0.0.1 ", "10.0.0.1"),
    ],
)
def test_parse_ip_variants(raw: str, expected: str):
    assert str(parse_ip(raw)) == expected


@pytest.mark.parametrize("raw", [None, "", "testclient", "not-an-ip", "999.1.1.1"])
def test_parse_ip_rejects_garbage(raw):
    assert parse_ip(raw) is None


@pytest.mark.parametrize(
    "addr",
    ["192.168.1.1", "10.0.0.5", "172.16.4.4", "127.0.0.1", "169.254.1.1", "::1", "fe80::1"],
)
def test_is_lan_address_true(addr: str):
    assert is_lan_address(ipaddress.ip_address(addr)) is True


@pytest.mark.parametrize("addr", ["8.8.8.8", "1.1.1.1", "2001:4860:4860::8888"])
def test_is_lan_address_false(addr: str):
    assert is_lan_address(ipaddress.ip_address(addr)) is False


def test_ipv4_mapped_ipv6_is_unwrapped():
    assert is_lan_address(ipaddress.ip_address("::ffff:192.168.1.9")) is True
    assert is_lan_address(ipaddress.ip_address("::ffff:8.8.8.8")) is False


def test_ip_allowed_matches_configured_networks():
    assert ip_allowed(ipaddress.ip_address("192.168.5.5"), LAN) is True
    assert ip_allowed(ipaddress.ip_address("10.0.0.1"), LAN) is False
    assert ip_allowed(None, LAN) is False


def test_ip_allowed_ignores_version_mismatch():
    assert ip_allowed(ipaddress.ip_address("::1"), LAN) is False


def test_ip_allowed_mapped_address_matches_ipv4_rule():
    assert ip_allowed(ipaddress.ip_address("::ffff:192.168.1.9"), LAN) is True


def test_client_ip_ignores_forwarded_header_by_default():
    result = client_ip("192.168.1.10", "8.8.8.8")
    assert str(result) == "192.168.1.10"


def test_client_ip_uses_forwarded_header_when_trusted():
    result = client_ip("192.168.1.10", "8.8.8.8, 10.0.0.1", trust_forwarded_for=True)
    assert str(result) == "8.8.8.8"


def test_client_ip_falls_back_when_forwarded_is_junk():
    result = client_ip("192.168.1.10", "garbage", trust_forwarded_for=True)
    assert str(result) == "192.168.1.10"


# --------------------------------------------------------------------------- #
# Origin guard
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize(
    ("origin", "host", "expected"),
    [
        ("https://192.168.1.5:8443", "192.168.1.5:8443", True),
        ("https://192.168.1.5:8443", "192.168.1.5:9999", False),
        ("https://evil.example", "192.168.1.5:8443", False),
        (None, "192.168.1.5:8443", True),  # non-browser client
        ("null", "192.168.1.5:8443", False),
        ("https://192.168.1.5:8443", None, False),
    ],
)
def test_origin_allowed(origin, host, expected):
    assert origin_allowed(origin, host) is expected


def test_origin_comparison_is_case_insensitive():
    assert origin_allowed("https://BrowseCAM.local:8443", "browsecam.local:8443") is True


# --------------------------------------------------------------------------- #
# Session tokens
# --------------------------------------------------------------------------- #
def test_token_roundtrip():
    token = sign_token("secret", "operator", 60)
    assert verify_token("secret", token) == "operator"


def test_token_rejects_wrong_secret():
    token = sign_token("secret", "operator", 60)
    with pytest.raises(TokenError):
        verify_token("other-secret", token)


def test_token_rejects_tampering():
    token = sign_token("secret", "operator", 60)
    subject, expires, signature = token.split(".")
    forged = f"{subject}.{int(expires) + 10_000}.{signature}"
    with pytest.raises(TokenError):
        verify_token("secret", forged)


def test_token_expires():
    token = sign_token("secret", "operator", 10, now=time.time() - 100)
    with pytest.raises(TokenError):
        verify_token("secret", token)


@pytest.mark.parametrize("token", [None, "", "a.b", "a.b.c.d", "not-a-token"])
def test_token_rejects_malformed(token):
    with pytest.raises(TokenError):
        verify_token("secret", token)


def test_token_subject_cannot_contain_separator():
    with pytest.raises(ValueError):
        sign_token("secret", "bad.subject", 60)


def test_check_passphrase():
    assert check_passphrase("hunter2", "hunter2") is True
    assert check_passphrase("hunter2", "hunter3") is False
    assert check_passphrase("hunter2", "") is False


# --------------------------------------------------------------------------- #
# Rate limiting / throttling
# --------------------------------------------------------------------------- #
def test_rate_limiter_blocks_after_limit():
    limiter = RateLimiter(limit=3, window_seconds=60)
    assert [limiter.allow("ip", now=0) for _ in range(3)] == [True, True, True]
    assert limiter.allow("ip", now=0) is False


def test_rate_limiter_window_slides():
    limiter = RateLimiter(limit=1, window_seconds=10)
    assert limiter.allow("ip", now=0) is True
    assert limiter.allow("ip", now=5) is False
    assert limiter.allow("ip", now=11) is True


def test_rate_limiter_is_per_key():
    limiter = RateLimiter(limit=1, window_seconds=60)
    assert limiter.allow("a", now=0) is True
    assert limiter.allow("b", now=0) is True


def test_rate_limiter_retry_after_and_reset():
    limiter = RateLimiter(limit=1, window_seconds=10)
    limiter.allow("ip", now=0)
    assert limiter.retry_after("ip", now=4) == pytest.approx(6.0)
    assert limiter.retry_after("unknown") == 0.0
    limiter.reset("ip")
    assert limiter.allow("ip", now=1) is True
    limiter.reset()
    assert limiter.allow("ip", now=1) is True


def test_frame_throttle_paces_frames():
    throttle = FrameThrottle(max_fps=10)
    assert throttle.accept(now=0.0) is True
    assert throttle.accept(now=0.01) is False
    assert throttle.accept(now=0.2) is True
    assert throttle.dropped == 1


def test_frame_throttle_min_interval():
    assert FrameThrottle(max_fps=20).min_interval == pytest.approx(0.05)


# --------------------------------------------------------------------------- #
# Headers / misc
# --------------------------------------------------------------------------- #
def test_security_headers_lock_down_the_page():
    headers = security_headers(tls=False)
    assert headers["X-Frame-Options"] == "DENY"
    assert "frame-ancestors 'none'" in headers["Content-Security-Policy"]
    assert "default-src 'self'" in headers["Content-Security-Policy"]
    assert "Strict-Transport-Security" not in headers


def test_hsts_only_with_tls():
    assert "Strict-Transport-Security" in security_headers(tls=True)


def test_permissions_policy_allows_camera_for_self():
    assert "camera=(self)" in security_headers(tls=True)["Permissions-Policy"]


def test_redact():
    assert redact("supersecret") == "su*********"
    assert redact("ab") == "**"


def test_networks_summary():
    assert networks_summary(LAN) == "192.168.0.0/16, 127.0.0.0/8"
