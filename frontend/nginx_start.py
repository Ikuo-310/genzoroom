"""Validate the Docker network boundary before starting nginx or Export recovery."""
import ipaddress
import os
from pathlib import Path
import re
import sys
import tempfile


def render(value):
    families = {4: set(), 6: set()}
    for entry in value.split(","):
        cidr = entry.strip()
        # Exclude zone IDs, bare addresses, dotted masks and nginx syntax.
        if not re.fullmatch(r"[0-9a-fA-F:.]+/[0-9]{1,3}", cidr):
            raise ValueError
        network = ipaddress.ip_network(cidr, strict=True)
        if network.version == 6 and network.network_address.ipv4_mapped is not None:
            raise ValueError
        families[network.version].add(network)

    rules = []
    for networks in families.values():
        # Adjacent ranges must not combine into an unrestricted address family.
        for network in ipaddress.collapse_addresses(networks):
            if network.prefixlen == 0:
                raise ValueError
            rules.append(f"{network.with_prefixlen} 1;\n")
    return "".join(rules)


def main():
    try:
        rules = render(os.environ.get("GENZOROOM_ALLOWED_CIDRS", ""))
    except ValueError:
        sys.exit("GENZOROOM_ALLOWED_CIDRS requires comma-separated IPv4/IPv6 network CIDRs; empty, invalid or unrestricted networks are forbidden")
    destination = Path("/tmp/genzoroom-cidrs.conf")
    with tempfile.NamedTemporaryFile(mode="w", dir=destination.parent, delete=False) as output:
        output.write(rules)
    os.replace(output.name, destination)
    os.execvp(sys.argv[1], sys.argv[1:])


if __name__ == "__main__":
    main()
