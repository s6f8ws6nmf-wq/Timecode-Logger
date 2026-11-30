#!/usr/bin/env python3
"""Timecode Logger – Dante bridge (runs on Linux next to the Dante network).

Starts Inferno's `inferno2pipe` (unofficial open-source Dante receiver – it shows up in
Dante Controller as a Dante device), reads the received audio and serves it over TCP to the
Timecode Logger app on the Mac.

Wire format (TCP, default port 5100), every message:  1 byte type | 4 bytes big-endian length | payload
  'H' header JSON  {"app":"tclogger-dante","rate":48000,"channels":2,"format":"s32le","name":"TimecodeLogger"}
  'A' audio        interleaved signed 32-bit little-endian samples
  'S' status JSON  {"receiving": bool, "inferno": bool, "msg": "..."}  (once per second)
"""
import argparse, json, os, socket, struct, subprocess, sys, tempfile, threading, time

ap = argparse.ArgumentParser()
ap.add_argument('--inferno', default='/opt/tclogger/inferno2pipe')
ap.add_argument('--channels', type=int, default=2)
ap.add_argument('--rate', type=int, default=48000)
ap.add_argument('--name', default='TimecodeLogger')
ap.add_argument('--port', type=int, default=5100)
ap.add_argument('--bind-ip', default=os.environ.get('INFERNO_BIND_IP', ''))
args = ap.parse_args()

clients = []
lock = threading.Lock()
state = {'last_audio': 0.0, 'inferno': False, 'msg': 'štartujem Inferno'}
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
        env = dict(os.environ, INFERNO_NAME=args.name, INFERNO_SAMPLE_RATE=str(args.rate), RUST_LOG=os.environ.get('RUST_LOG', 'info'))
        if args.bind_ip: env['INFERNO_BIND_IP'] = args.bind_ip
        try:
            p = subprocess.Popen([args.inferno, '-c', str(args.channels), '-o', fifo], env=env)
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

threading.Thread(target=server, daemon=True).start()
threading.Thread(target=status_loop, daemon=True).start()
print(f'Timecode Logger Dante bridge on TCP port {args.port}', flush=True)
inferno_loop()
