#!/bin/bash
# Timecode Logger – Dante prijímač (Inferno) pre Linux (Debian / Ubuntu / Raspberry Pi OS)
#
#   curl -fsSL https://raw.githubusercontent.com/s6f8ws6nmf-wq/Timecode-Logger/main/linux/install-dante-receiver.sh | sudo bash
#
# Voliteľné premenné:  IFACE=eth0  CHANNELS=2  NAME=TimecodeLogger  PORT=5100  RATE=48000
#
# Nainštaluje: Statime (PTP hodiny, fork pre Dante/PTPv1), Inferno (inferno2pipe – neoficiálny
# open-source Dante prijímač), mostík do aplikácie Timecode Logger a spustí ich ako služby.
set -euo pipefail

[ "$(id -u)" = 0 ] || { echo "Spustite cez sudo."; exit 1; }
REAL_USER=${SUDO_USER:-root}
IFACE=${IFACE:-$(awk '$2=="00000000"{print $1; exit}' /proc/net/route)}
CHANNELS=${CHANNELS:-2}
NAME=${NAME:-TimecodeLogger}
PORT=${PORT:-5100}
RATE=${RATE:-48000}
SRC=/opt/tclogger/src
REPO_RAW=https://raw.githubusercontent.com/s6f8ws6nmf-wq/Timecode-Logger/main/linux

[ -n "$IFACE" ] || { echo "Neviem zistiť sieťové rozhranie – zadajte IFACE=eth0 (ip addr)"; exit 1; }
IP=$(python3 -c "import socket,fcntl,struct,sys;s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM);print(socket.inet_ntoa(fcntl.ioctl(s.fileno(),0x8915,struct.pack('256s',sys.argv[1][:15].encode()))[20:24]))" "$IFACE" 2>/dev/null || echo "?")
echo "== Rozhranie: $IFACE ($IP), kanály: $CHANNELS, meno v Dante: $NAME, port pre Mac: $PORT"

echo "== 1/6 Balíky"
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git curl ca-certificates build-essential pkg-config python3 python3-venv libasound2-dev clang avahi-utils avahi-daemon >/dev/null

echo "== 2/6 Rust (môže chvíľu trvať)"
export CARGO_HOME=/opt/tclogger/cargo RUSTUP_HOME=/opt/tclogger/rustup
if [ ! -x "$CARGO_HOME/bin/cargo" ]; then
  curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --no-modify-path >/dev/null
fi
export PATH="$CARGO_HOME/bin:$PATH"

mkdir -p "$SRC" /etc/tclogger
echo "== 3/6 Statime (PTP hodiny) – kompilácia, na Raspberry Pi aj 20–40 min"
if [ ! -d "$SRC/statime" ]; then git clone -q --recurse-submodules -b inferno-dev https://github.com/teodly/statime "$SRC/statime"; fi
(cd "$SRC/statime" && git pull -q --recurse-submodules || true
 # fix: do not require a MAC address when the clock identity is configured
 sed -i 's/config.identity.unwrap_or(ClockIdentity(/config.identity.unwrap_or_else(|| ClockIdentity(/' statime-linux/src/main.rs
 cargo build -q --release -p statime-linux)
install -m 755 "$SRC/statime/target/release/statime" /opt/tclogger/statime

echo "== 4/6 Inferno (Dante prijímač) – kompilácia"
if [ ! -d "$SRC/inferno" ]; then git clone -q --recursive https://github.com/teodly/inferno "$SRC/inferno"; fi
(cd "$SRC/inferno" && git pull -q --recurse-submodules || true; cargo build -q --release -p inferno2pipe)
install -m 755 "$SRC/inferno/target/release/inferno2pipe" /opt/tclogger/inferno2pipe

echo "== 5/6 Mostík pre Timecode Logger"
curl -fsSL "$REPO_RAW/dante-bridge.py" -o /opt/tclogger/dante-bridge.py
chmod 755 /opt/tclogger/dante-bridge.py
sed -e "s/^interface = .*/interface = \"$IFACE\"/" -e 's/^loglevel = .*/loglevel = "info"/' \
  "$SRC/statime/inferno-ptpv1.toml" > /etc/tclogger/statime.toml
MAC=$(cat /sys/class/net/$IFACE/address 2>/dev/null | tr -d ':')
if [ -z "$MAC" ] || [ "$MAC" = "000000000000" ]; then
  CLOCK_ID="7463$(printf '%012x' "$RANDOM$RANDOM")"
  sed -i "1i identity = \"$CLOCK_ID\"" /etc/tclogger/statime.toml
fi

echo "== 5b Zoznam pultov a kanálov (netaudio, voliteľné)"
if [ ! -x /opt/tclogger/venv/bin/netaudio ]; then
  python3 -m venv /opt/tclogger/venv && /opt/tclogger/venv/bin/pip install -q netaudio \
    || echo "   netaudio sa nepodarilo nainštalovať – názov pultu a kanála zadáte v aplikácii ručne"
fi

echo "== 6/6 Služby"
# Dante clock (PTPv1) must not fight with NTP time sync
systemctl disable --now systemd-timesyncd 2>/dev/null || true
systemctl disable --now chrony 2>/dev/null || true
systemctl disable --now chronyd 2>/dev/null || true

cat > /etc/systemd/system/tclogger-ptp.service <<UNIT
[Unit]
Description=Timecode Logger – PTP hodiny pre Dante (Statime)
After=network-online.target
Wants=network-online.target
[Service]
ExecStart=/opt/tclogger/statime -c /etc/tclogger/statime.toml
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
UNIT

cat > /etc/systemd/system/tclogger-dante.service <<UNIT
[Unit]
Description=Timecode Logger – Dante prijímač (Inferno) + mostík do Macu
After=tclogger-ptp.service
Requires=tclogger-ptp.service
[Service]
Environment=INFERNO_BIND_IP=$IFACE
ExecStart=/usr/bin/python3 /opt/tclogger/dante-bridge.py --inferno /opt/tclogger/inferno2pipe --channels $CHANNELS --rate $RATE --name $NAME --port $PORT
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable --now tclogger-ptp.service tclogger-dante.service
sleep 3
systemctl --no-pager --lines=3 status tclogger-dante.service || true

cat <<DONE

=====================================================================
 HOTOVO.  Na pulte ani v Dante Controlleri netreba nič meniť.
 V Timecode Logger na Macu: ⚙ v stĺpci Živý prepis → Zdroj zvuku:
 „Dante (Inferno prijímač)“ → IP adresa: $IP → Pripojiť →
 vyberte pult a kanál s mixom → „Prihlásiť sa na kanál“.
 Stav:  systemctl status tclogger-dante     Log:  journalctl -u tclogger-dante -f
=====================================================================
DONE
