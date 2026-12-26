import importlib.util
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("nginx_start", ROOT / "frontend/nginx_start.py")
startup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(startup)


@pytest.mark.parametrize("value", [
    None, "", " ", "10.0.0.1", "10.0.0.1/24", "10.0.0.0/33", "2001:db8::/129",
    "0.0.0.0/0", "::/0", "0.0.0.0/1,128.0.0.0/1", "::/1,8000::/1",
    "192.0.2.0/24,", "192.0.2.0/24,bad", "fe80::%eth0/64", "::ffff:0:0/96",
    "10.0.0.0/8; allow all;", "$(echo 10.0.0.0/8)", "10.0.0.0/8\ninclude file;",
])
def test_invalid_policy_stops_before_services(monkeypatch, value):
    if value is None:
        monkeypatch.delenv("GENZOROOM_ALLOWED_CIDRS", raising=False)
    else:
        monkeypatch.setenv("GENZOROOM_ALLOWED_CIDRS", value)
    monkeypatch.setattr(startup.os, "execvp", lambda *_: pytest.fail("unexpected service start"))
    with pytest.raises(SystemExit, match="GENZOROOM_ALLOWED_CIDRS"):
        startup.main()


def test_normalized_dual_stack_policy():
    assert startup.render("192.0.2.0/24, 10.0.0.0/8,2001:0DB8::/64,::1/128") == (
        "10.0.0.0/8 1;\n192.0.2.0/24 1;\n::1/128 1;\n2001:db8::/64 1;\n")


@pytest.mark.parametrize("dockerfile,config", [
    ("frontend/Dockerfile", "frontend/nginx.conf"), ("Dockerfile.release", "release/nginx.conf"),
])
def test_server_policy_precedes_every_location(dockerfile, config):
    build = (ROOT / dockerfile).read_text()
    assert "nginx_start.py /opt/genzoroom/nginx_start.py" in build
    assert '"/opt/genzoroom/nginx_start.py"' in build.split("ENTRYPOINT")[-1]
    text = (ROOT / config).read_text()
    assert "geo $genzoroom_allowed {" in text and "default 0;" in text
    assert "include /tmp/genzoroom-cidrs.conf;" in text
    assert "listen [::]:3190;" in text
    assert text.index("if ($genzoroom_allowed = 0) { return 403; }") < text.index("        location ")
    assert "real_ip_header" not in text and "set_real_ip_from" not in text
