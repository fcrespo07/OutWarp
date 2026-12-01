# FAQ

## License

**Can I use OutWarp?** OutWarp is under the [PolyForm Noncommercial 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0)
license (see [`LICENSE`](../LICENSE)). It is *source-available*, not open source
in the OSI sense, because it forbids commercial use. The source is public, you
can read it, run it, modify it and share your changes under the same terms.

**What counts as noncommercial?** The license text is the authority; this is how
it is usually read:

| Use | Allowed? |
|---|---|
| A VPN for yourself, family and friends on your own server | Yes |
| A homelab, even if you run paid services on other machines of it | Yes, as long as OutWarp is not itself what you sell or what a business depends on |
| A school, a university or a charity (the license lists these explicitly as noncommercial organizations) | Yes |
| Research, study, a hobby project | Yes |
| Offering OutWarp (or a hosted VPN built on it) as a paid service | No |
| Bundling it into a product you sell | No |
| Using it for the day-to-day work of a company | Ask first |

For anything in the last three rows, or if you are unsure, write to the author
through the repository for a separate agreement. This FAQ is not legal advice.

**Why not MIT or GPL?** The author chose to forbid commercial use. If you need
an OSI-approved license, the pieces OutWarp is built on (WireGuard, wstunnel)
are free software and can be combined by hand; see the comparison in the
[README](../README.md#how-it-compares).

**What about the bundled components?** wstunnel (BSD-3-Clause) and WireGuard
(GPL-2.0, called as a separate program) keep their own licenses. See
[`THIRD_PARTY_LICENSES`](../THIRD_PARTY_LICENSES).

## Privacy and trust

**What does the server see?** The server is yours: it terminates the tunnel, so
it sees the destinations and volume of everything the client sends through it,
exactly like any VPN you run. Nothing is sent to the OutWarp author: there is no
telemetry and no account. The only outgoing calls are the optional public-IP
lookup in the server wizard, the connectivity probe it offers, and the update
check against GitHub releases.

**Where does the client's private key live?** On the client only. The client
generates its WireGuard key at import time and registers just the public half;
the `.owcfg` carries a single-use enrolment token valid for 15 minutes, not a key.

**Can I use Pi-hole or AdGuard Home?** Yes: put its address in the profile's DNS
(client Settings → profile, or the TUI profile editor). The DNS server must be
reachable through the tunnel, for example on the same host as the OutWarp server
at its tunnel address.

## Using it

**Does it run on a phone?** There is no mobile client; mobile is out of scope.
The client targets Windows and Linux desktops.

**Why is it slower than plain WireGuard?** WireGuard rides a TCP connection here
(TCP inside TCP). Where UDP is allowed, use plain WireGuard; OutWarp is for the
networks where it is not.

**Does it work behind Tailscale or a corporate VPN?** The two do not know about
each other; running both at once usually fights over routes. Use one at a time.
