from flask import Flask, Response, render_template, request, jsonify
from signal import pause
from threading import Thread, Event, Lock
from ntfy import send_notif
import cv2 
import time
import uuid
from functools import wraps
import secrets
import json
from flask_sock import Sock
from stream import H264Broadcaster, sender_loop
from picamera2.encoders import H264Encoder
from libcamera import controls

app = Flask(__name__)

STREAM_FPS = 20
JPEG_QUALITY = 60
WATCHDOG_TIMEOUT = 0.5

current_speed = 1
current_gain = 10.0
current_exposure = 3000

connected_clients = 0
connected_clients_lock = Lock()


# ai helped me here
class CameraStream:
    def __init__(self, camera, fps=STREAM_FPS, quality=JPEG_QUALITY):
        self.camera = camera
        self.interval = 1.0 / fps
        self.quality = quality
        self.frame = None
        self.fps_measured = 0.0
        self._new_frame = Event()
        self._lock = Lock()
        self._alive = True

    def _loop(self):
        next_t = time.monotonic()
        count, t_fps = 0, time.monotonic()
        while self._alive:
            try:
                frame = self.camera.capture_array()
            except Exception as e:
                print("[streamer] capture error:", e)
                time.sleep(0.2)
                continue
            ok, buf = cv2.imencode(
                ".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), self.quality]
            )
            if ok:
                with self._lock:
                    self.frame = buf.tobytes()
                self._new_frame.set()
            next_t += self.interval
            delay = next_t - time.monotonic()
            if delay > 0:
                time.sleep(delay)
            else:
                next_t = time.monotonic()
            count += 1
            now = time.monotonic()
            if now - t_fps >= 5.0:
                self.fps_measured = round(count / (now - t_fps), 1)
                count, t_fps = 0, now

    def latest(self, timeout=0.5):
        self._new_frame.wait(timeout)
        self._new_frame.clear()
        with self._lock:
            return self.frame

    def start(self):
        Thread(target=self._loop, daemon=True).start()


def generate_frames(robot):

    while True:
        data = robot.streamer.latest(0.5)
        if data:
            yield (b'--frame\r\n'
                b'Content-Type: image/jpeg\r\n'
                b'Content-Length: ' + str(len(data)).encode() + b'\r\n\r\n'
                + data + b'\r\n')



def require_auth(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        auth = request.authorization
        if not auth or auth.username != secrets.USERNAME or auth.password != secrets.PASSWORD:
            return Response(
                'Authentification requise', 401,
                {'WWW-Authenticate': 'Basic realm="camover"'}
            )
        return f(*args, **kwargs)
    return decorated


# websocket management (ai)
_tickets = {}
ws_users = set()

def broadcast_users():
    payload = json.dumps({"t": "users", "n": len(ws_users)})
    for cl in list(ws_users):
        try:
            cl.send(payload)
        except Exception:
            pass

def _new_ticket():
    t = uuid.uuid4().hex
    _tickets[t] = time.monotonic() + 30 # expiration
    return t


def _consume_ticket(t):
    exp = _tickets.pop(t, 0)
    return exp != 0 and time.monotonic() <= exp


def _register_ws(robot):

    sock = Sock(app)

    @sock.route('/ws')
    def ws_entry(ws):
        if not _consume_ticket(request.args.get("ticket", "")):
            try:
                ws.close()
            except Exception:
                pass
            return
        global current_speed
        ws_users.add(ws)
        broadcast_users()
        
        try:
            while True:
                raw = ws.receive()
                if raw is None:
                    break

                try:
                    msg = json.loads(raw)
                except Exception:
                    continue
                cmd = msg.get("cmd")
                if cmd == "drive":
                    robot.last_cmd = time.monotonic()
                    thrust = float(msg.get("thrust") or 0)
                    angle = float(msg.get("angle") or 0)
                    forward = float(msg.get("forward") or 0)
                    robot.drive(thrust, angle, forward)
                    print("[fpv.py] drive !")
                if cmd == "mot":
                    robot.last_cmd = time.monotonic()
                    robot.mot(msg.get("direction", "stop"), current_speed)
                elif cmd == "speed":
                    current_speed = float(msg.get("value", 1.0))
                elif cmd == "buzzer":
                    robot.toggle_buzzer()
                elif cmd == "gain":
                    robot.set_camera_gain(float(msg.get("value", 10.0)))
                elif cmd == "exposure":
                    robot.set_camera_exposure(float(msg.get("value", 3000)))
                elif cmd == "focus":
                    robot.camera.set_controls({
                        "AfMode": controls.AfModeEnum.Manual,
                        "LensPosition": float(msg.get("value", 1.0)),
                    })

        except Exception:
            pass
        finally:
            ws_users.discard(ws)
            broadcast_users()
        

    @sock.route('/ws_video')
    def ws_video(ws):
        if not _consume_ticket(request.args.get("ticket", "")):
            return
        cl = robot.h264.register(ws)
        Thread(target=sender_loop, args=(cl,), daemon=True).start()
        try:
            while cl.alive:
                time.sleep(1)
        finally:
            robot.h264.unregister(cl)


    print("[fpv.py] active ws")


def _read_cpu_temp():
    with open("/sys/class/thermal/thermal_zone0/temp") as f:
        return round(int(f.read()) / 1000)

# watchdog that cuts motors after WATCHDOG_TIMEOUT s of no commands
def start_watchdog(robot):
    robot.last_cmd = time.monotonic()
    def _watch():
        while True:
            if time.monotonic() - getattr(robot, "last_cmd", 0) > WATCHDOG_TIMEOUT:
                robot.mot("stop")
                robot.last_cmd = time.monotonic()
            time.sleep(0.2)
    Thread(target=_watch, daemon=True).start()

def start_fpv(robot):
    print("** fpv mode selected **")
    send_notif("fpv.py launched", "visit the website to control the robot", "default", "white_check_mark")
    robot.red_led.on()
    
    robot.streamer = CameraStream(robot.camera)
    robot.streamer.start()
    
    start_watchdog(robot)

    robot.h264 = H264Broadcaster()
    encoder = H264Encoder(bitrate=1_500_000, repeat=True, iperiod=15)
    robot.camera.start_encoder(encoder, output=robot.h264, name="lores")

    _register_ws(robot)

    @app.route('/video_feed')
    @require_auth
    def video_feed():
        #return Response(generate_frames(robot), mimetype='multipart/x-mixed-replace; boundary=frame')
        return True
        
    @app.route('/')
    @require_auth
    def index():
        return render_template('index.html')

    @app.route('/control/<direction>')
    @require_auth
    def control(direction):
        robot.last_cmd = time.monotonic()
        robot.mot(direction, current_speed)
        return "[fpv.py] command sent to motor"

    @app.route('/speed/<speed>')
    @require_auth
    def speed(speed):
        global current_speed
        current_speed = float(speed)
        print(f"[fpv.py] global speed : {current_speed}")
        return f"[fpv.py] global speed : {current_speed}"

    @app.route('/gain/<gain>')
    @require_auth
    def gain(gain):
        robot.set_camera_gain(float(gain))
        return "[fpv.py] new gain set" 

    @app.route('/exposure/<exposure>')
    @require_auth
    def exposure(exposure):
        robot.set_camera_exposure(float(exposure))
        return "[fpv.py] new exposure set"


    @app.route('/battery')
    @require_auth
    def battery():
        return str(robot.battery_level())  

    @app.route('/buzzer')
    @require_auth
    def buzzer():
        robot.toggle_buzzer()
        return "[fpv.py] command sent to buzzer"
    
    @app.route("/cpu_temp")
    @require_auth
    def cpu_temp():
        return str(_read_cpu_temp())

    @app.route('/status')
    @require_auth
    def status():
        return jsonify(
            battery=robot.battery_level(),
            cpu_temp=_read_cpu_temp(),
            clients=len(ws_users),
        )

    @app.route('/ws_ticket')
    @require_auth
    def ws_ticket():
        return _new_ticket()
    
    app.run(host='0.0.0.0', port=8080, threaded=True)
    print("[fpv.py] web server launched")
