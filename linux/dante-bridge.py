#!/usr/bin/env python3
"""Timecode Logger – Dante bridge (runs on Linux next to the Dante network).

Starts Inferno's `inferno2pipe` (unofficial open-source Dante receiver – it shows up in
Dante Controller as a Dante device), reads the received audio and serves it over TCP to the
Timecode Logger app on the Mac.

Control (HTTP, port + 2, default 5102) – lets the Mac app *subscribe* our receiver to a Dante channel
without touching the console / Dante Controller (in Dante the subscription lives on the receiver):
  GET  /devices                → {"devices":[{"name","ip","tx":[{"number","name"}...]}], "source":"netaudio|mdns"}
  POST /subscribe {"device","channel","rx":1}   → writes Inferno's rx_subscriptions.toml and restarts it
  GET  /status                 → {"inferno":bool,"receiving":bool,"subscriptions":[...],"msg":...}

Wire format (TCP, default port 5100), every message:  1 byte type | 4 bytes big-endian length | payload
  'H' header JSON  {"app":"tclogger-dante","rate":48000,"channels":2,"format":"s32le","name":"TimecodeLogger"}
  'A' audio        interleaved signed 32-bit little-endian samples
  'S' status JSON  {"receiving": bool, "inferno": bool, "msg": "..."}  (once per second)
"""
import argparse, json, os, re, shutil, socket, struct, subprocess, sys, tempfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ap = argparse.ArgumentParser()
ap.add_argument('--inferno', default='/opt/tclogger/inferno2pipe')
ap.add_argument('--channels', type=int, default=2)
ap.add_argument('--rate', type=int, default=48000)
ap.add_argument('--name', default='TimecodeLogger')
ap.add_argument('--port', type=int, default=5100)
ap.add_argument('--bind-ip', default=os.environ.get('INFERNO_BIND_IP', ''))
ap.add_argument('--device-id', default=os.environ.get('INFERNO_DEVICE_ID', '7463000000000001'))
ap.add_argument('--netaudio', default=shutil.which('netaudio') or '/opt/tclogger/venv/bin/netaudio')
args = ap.parse_args()

clients = []
lock = threading.Lock()
state = {'last_audio': 0.0, 'inferno': False, 'msg': 'štartujem Inferno', 'proc': None}
STATE_DIR = os.path.join(os.environ.get('XDG_STATE_HOME') or os.path.expanduser('~/.local/state'), 'inferno_aoip', args.device_id.lower())
SUBS_FILE = os.path.join(STATE_DIR, 'rx_subscriptions.toml')

def toml_str(v):
    return '"' + str(v).replace('\\', '\\\\').replace('"', '\\"') + '"'

def read_subs():
    out = []
    try:
        cur = None
        for line in open(SUBS_FILE, encoding='utf-8'):
            line = line.strip()
            if line == '[[channels]]': cur = {}; out.append(cur); continue
            m = re.match(r'(\w+)\s*=\s*(.+)', line)
            if m and cur is not None:
                v = m.group(2).strip()
                cur[m.group(1)] = json.loads(v) if v.startswith('"') else int(v)
    except OSError:
        pass
    return out

def write_subs(subs):
    os.makedirs(STATE_DIR, exist_ok=True)
    txt = ''
    for s in subs:
        txt += '[[channels]]\nlocal_channel_id = %d\nlocal_channel_name = %s\ntx_channel_name = %s\ntx_hostname = %s\n\n' % (
            s['local_channel_id'], toml_str('%02d' % s['local_channel_id']), toml_str(s['tx_channel_name']), toml_str(s['tx_hostname']))
    tmp = SUBS_FILE + '.tmp'
    open(tmp, 'w', encoding='utf-8').write(txt); os.replace(tmp, SUBS_FILE)

def list_devices():
    # 1) netaudio: devices + their transmit channel names
    if args.netaudio and os.path.exists(args.netaudio):
        try:
            r = subprocess.run([args.netaudio, '--json', 'channel', 'list'], capture_output=True, text=True, timeout=25)
            data = json.loads(r.stdout or '{}')
            devs = []
            for server, d in data.items():
                name = d.get('name') or server
                if name == args.name: continue
                tx = [{'number': c.get('number'), 'name': c.get('friendly_name') or c.get('name')} for c in sorted((d.get('tx_channels') or {}).values(), key=lambda c: c.get('number') or 0)]
                devs.append({'name': name, 'ip': d.get('ipv4') or '', 'tx': tx})
            if devs: return {'devices': devs, 'source': 'netaudio'}
        except Exception as e:
            print('netaudio failed:', e, flush=True)
    # 2) mDNS: device names only (channel name must then be typed)
    devs = []
    if shutil.which('avahi-browse'):
        try:
            r = subprocess.run(['avahi-browse', '-ptr', '_netaudio-arc._udp'], capture_output=True, text=True, timeout=8)
            seen = set()
            for line in r.stdout.splitlines():
                f = line.split(';')
                if len(f) > 7 and f[0] == '=' and f[2] == 'IPv4':
                    name = re.sub(r'\\(\d{3})', lambda m: chr(int(m.group(1))), f[3])
                    if name != args.name and name not in seen:
                        seen.add(name); devs.append({'name': name, 'ip': f[7], 'tx': []})
        except Exception as e:
            print('avahi failed:', e, flush=True)
    return {'devices': devs, 'source': 'mdns'}

class Ctl(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _json(self, code, obj):
        b = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        if self.path.startswith('/devices'): return self._json(200, list_devices())
        if self.path.startswith('/status'):
            return self._json(200, {'inferno': state['inferno'], 'receiving': time.time() - state['last_audio'] < 1.5, 'subscriptions': read_subs(), 'msg': state['msg'], 'name': args.name})
        self._json(404, {'error': 'unknown'})
    def do_POST(self):
        if not self.path.startswith('/subscribe'): return self._json(404, {'error': 'unknown'})
        try:
            body = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)) or b'{}')
            dev, ch, rx = str(body['device']).strip(), str(body['channel']).strip(), int(body.get('rx', 1))
            if not dev or not ch or not 1 <= rx <= args.channels: raise ValueError('device/channel/rx')
        except Exception as e:
            return self._json(400, {'error': 'zlá požiadavka: %s' % e})
        subs = [s for s in read_subs() if s.get('local_channel_id') != rx]
        subs.append({'local_channel_id': rx, 'tx_channel_name': ch, 'tx_hostname': dev})
        subs.sort(key=lambda s: s['local_channel_id'])
        write_subs(subs)
        print(f'subscribe rx {rx} <- {ch}@{dev}; restarting Inferno', flush=True)
        state['msg'] = f'prihlasujem sa na {ch}@{dev}…'; state['last_audio'] = 0
        p = state.get('proc')
        if p and p.poll() is None: p.terminate()
        self._json(200, {'ok': True, 'subscriptions': subs})
header = json.dumps({'app': 'tclogger-dante', 'rate': args.rate, 'channels': args.channels,
                     'format': 's32le', 'name': args.name}).encode()

def frame(t, payload):
    return t + struct.pack('>I', len(payload)) + payload

def broadcast(data):
    with lock:
        for c in clients[:]:
            try:
                c.sendall(data)
            except OSError:
                clients.remove(c)
                try: c.close()
                except OSError: pass

def server():
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(('0.0.0.0', args.port)); s.listen(4)
    while True:
        c, addr = s.accept()
        c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        c.settimeout(5)
        try:
            c.sendall(frame(b'H', header))
        except OSError:
            continue
        with lock: clients.append(c)
        print(f'client {addr[0]} connected', flush=True)

def status_loop():
    while True:
        receiving = time.time() - state['last_audio'] < 1.5
        msg = state['msg'] if not state['inferno'] else ('prijímam zvuk z Dante' if receiving else
              f'Inferno beží, ale neprichádza zvuk – v Dante Controlleri nasmerujte mix na zariadenie „{args.name}“')
        broadcast(frame(b'S', json.dumps({'receiving': receiving, 'inferno': state['inferno'], 'msg': msg}).encode()))
        time.sleep(1)

def inferno_loop():
    chunk = args.channels * 4 * 480          # 10 ms
    while True:
        d = tempfile.mkdtemp(prefix='tcl-dante-')
        fifo = os.path.join(d, 'audio.raw'); os.mkfifo(fifo)
        env = dict(os.environ, INFERNO_NAME=args.name, INFERNO_SAMPLE_RATE=str(args.rate), INFERNO_DEVICE_ID=args.device_id, RUST_LOG=os.environ.get('RUST_LOG', 'info'))
        if args.bind_ip: env['INFERNO_BIND_IP'] = args.bind_ip
        try:
            p = subprocess.Popen([args.inferno, '-c', str(args.channels), '-o', fifo], env=env)
            state['proc'] = p
        except OSError as e:
            state['inferno'] = False; state['msg'] = f'Inferno sa nedá spustiť: {e}'
            print(state['msg'], flush=True); time.sleep(5); continue
        state['inferno'] = True; state['msg'] = 'Inferno beží'
        print(f'inferno2pipe started (pid {p.pid}) as "{args.name}", {args.channels} ch @ {args.rate} Hz', flush=True)
        try:
            with open(fifo, 'rb', buffering=0) as f:
                while True:
                    data = f.read(chunk)
                    if not data: break
                    state['last_audio'] = time.time()
                    broadcast(frame(b'A', data))
        except OSError as e:
            print('pipe error', e, flush=True)
        p.wait()
        state['inferno'] = False; state['msg'] = f'Inferno skončil (kód {p.returncode}) – reštartujem'
        print(state['msg'], flush=True)
        try: os.remove(fifo); os.rmdir(d)
        except OSError: pass
        time.sleep(2)

def watchdog():
    # subscription set but no audio (e.g. PTP clock was not ready when Inferno started) → retry
    last_restart = time.time()
    while True:
        time.sleep(5)
        p = state.get('proc')
        if read_subs() and state['inferno'] and time.time() - state['last_audio'] > 40 and time.time() - last_restart > 60:
            print('no audio for 40 s with a subscription set – restarting Inferno to retry', flush=True)
            last_restart = time.time()
            if p and p.poll() is None: p.terminate()

threading.Thread(target=server, daemon=True).start()
threading.Thread(target=watchdog, daemon=True).start()
threading.Thread(target=lambda: ThreadingHTTPServer(('0.0.0.0', args.port + 2), Ctl).serve_forever(), daemon=True).start()
threading.Thread(target=status_loop, daemon=True).start()
print(f'Timecode Logger Dante bridge on TCP port {args.port}', flush=True)
inferno_loop()
