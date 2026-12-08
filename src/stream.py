# tbh i let ai codes this
import base64, json, threading
from collections import deque
from picamera2.outputs import FileOutput

QMAX = 12

def _extract_sps_pps(buf):
    sps = pps = None
    marks, i = [], 0
    while True:
        i = buf.find(b"\x00\x00\x00\x01", i)
        if i == -1: break
        marks.append(i); i += 4
    marks.append(len(buf))
    for k in range(len(marks) - 1):
        nal = buf[marks[k]:marks[k + 1]]
        if len(nal) >= 5:
            t = nal[4] & 0x1F
            if t == 7 and sps is None: sps = nal
            elif t == 8 and pps is None: pps = nal
    return sps, pps

class _VideoClient:
    def __init__(self, ws):
        self.ws = ws
        self.q = deque(maxlen=QMAX)
        self.ev = threading.Event()
        self.alive = True
        self.waiting_cfg = True
        self.need_key = True

class H264Broadcaster(FileOutput):
    def __init__(self):
        super().__init__()
        self._lock = threading.Lock()
        self._clients = set()

    def register(self, ws):
        cl = _VideoClient(ws)
        with self._lock:
            self._clients.add(cl)
        return cl

    def unregister(self, cl):
        cl.alive = False
        cl.ev.set()
        with self._lock:
            self._clients.discard(cl)

    def outputframe(self, frame, keyframe=True, *args, **kwargs):
        sps = pps = None
        if keyframe:
            sps, pps = _extract_sps_pps(frame)
        with self._lock:
            for cl in list(self._clients):
                if cl.waiting_cfg:
                    if keyframe and sps and pps:
                        codec = "avc1.%02x%02x%02x" % (sps[5], sps[6], sps[7])
                        desc = base64.b64encode(sps + pps).decode()
                        cl.q.append(("msg", json.dumps(
                            {"t": "cfg", "codec": codec, "desc": desc})))
                        cl.q.append(("bin", frame))
                        cl.waiting_cfg = False
                        cl.need_key = False
                        cl.ev.set()
                elif cl.need_key:
                    if keyframe:
                        cl.q.clear()
                        cl.q.append(("bin", frame))
                        cl.need_key = False
                        cl.ev.set()
                else:
                    if len(cl.q) >= QMAX:
                        # resync if client too slow
                        cl.need_key = True
                        cl.q.clear()
                        cl.q.append(("msg", json.dumps({"t": "reset"})))
                    else:
                        cl.q.append(("bin", frame))
                    cl.ev.set()

def sender_loop(cl):
    try:
        while cl.alive:
            cl.ev.wait(1.0)
            while True:
                try:
                    kind, payload = cl.q.popleft()
                except IndexError:
                    cl.ev.clear()
                    break
                cl.ws.send(payload)
    except Exception:
        cl.alive = False