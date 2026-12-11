// re writed with the help of ai intriducing a websocket connection

let ws = null;
let ws_ready = false;
const pressed_keys = [];
let kb_timer = null;

const KEYMAP = {
    'z': 'forward', 'w': 'forward',
    's': 'backward',
    'q': 'fast_turn_left', 'e': 'fast_turn_right',
    'a': 'turn_left', 'd': 'turn_right',
};

function send_with_http(obj) { // back up if websocket doesnt work
    if (obj.cmd === 'mot') fetch('/control/' + obj.direction).catch(() => { });
    else if (obj.cmd === 'speed') fetch('/speed/' + obj.value).catch(() => { });
    else if (obj.cmd === 'buzzer') fetch('/buzzer').catch(() => { });
    else if (obj.cmd === 'gain') fetch('/gain/' + obj.value).catch(() => { });
    else if (obj.cmd === 'exposure') fetch('/exposure/' + obj.value).catch(() => { });
}

function send(obj) {

    if (ws_ready && ws && ws.readyState === WebSocket.OPEN) {
        try { ws.send(JSON.stringify(obj)); } catch (e) { ws_ready = false; }
    } else {  // if ws doesnt work
        send_with_http(obj);
    }

}

async function connect_ws() {
    try {
        const r = await fetch('/ws_ticket'); // get a ws ticket
        if (!r.ok) throw new Error('ticket refused');
        const t = await r.text();
        const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
        ws = new WebSocket(scheme + '://' + location.host + '/ws?ticket=' + t);
        ws.onopen = () => {
            ws_ready = true;
            console.log('ws connected');
        };
        ws.onclose = () => {
            ws_ready = false;
            setTimeout(connect_ws, 2000); // automaticly reconnects
        };
        ws.onerror = () => { try { ws.close(); } catch (e) { } };
        ws.onmessage = (e) => {
            try {
                const m = JSON.parse(e.data);
                if (m.t === 'users')
                    document.getElementById('connected-clients-display').textContent = 'people: ' + m.n;
            } catch (err) { }
        };

    } catch (e) {
        setTimeout(connect_ws, 2000);
    }
}
connect_ws();


function hold_button(id, direction) {
    const el = document.getElementById(id);
    let timer = null;
    const start = (e) => {
        e.preventDefault();
        send({ cmd: 'mot', direction: direction });
        clearInterval(timer);
        timer = setInterval(() => send({ cmd: 'mot', direction: direction }), 200);
    };
    const stop = () => {
        if (timer) { clearInterval(timer); timer = null; }
        send({ cmd: 'mot', direction: 'stop' });
    };
    el.addEventListener('pointerdown', start);
    el.addEventListener('pointerup', stop);
    el.addEventListener('pointercancel', stop);
    el.addEventListener('pointerleave', stop);
}

hold_button('forward', 'forward');
hold_button('backward', 'backward');
hold_button('turn_left', 'turn_left');
hold_button('turn_right', 'turn_right');
hold_button('fast_turn_left', 'fast_turn_left');
hold_button('fast_turn_right', 'fast_turn_right');


document.getElementById('buzzer').addEventListener('pointerdown', () => send({ cmd: 'buzzer' }));




function kb_direction(e) {
    const base = KEYMAP[e.key.toLowerCase()];
    if (!base) return null;
    if (e.shiftKey && base.startsWith('turn_')) return 'fast_' + base;
    return base;
}
function kb_send() {
    const dir = pressed_keys[pressed_keys.length - 1];
    if (dir) send({ cmd: 'mot', direction: dir });
}

window.addEventListener('keydown', (e) => {
    if (e.target && e.target.tagName === 'INPUT') return; // slider  selection
    const key = e.key.toLowerCase();

    if (key === ' ') {
        e.preventDefault();
        if (!e.repeat) send({ cmd: 'buzzer' });
        return;
    }
    const dir = kb_direction(e);
    if (!dir) return;
    e.preventDefault();
    if (e.repeat) return;
    pressed_keys.push(dir);
    kb_send();
    clearInterval(kb_timer);
    kb_timer = setInterval(kb_send, 200);
});
window.addEventListener('keyup', (e) => {
    const dir = kb_direction(e);
    if (!dir) return;
    const i = pressed_keys.lastIndexOf(dir);
    if (i !== -1) pressed_keys.splice(i, 1);
    if (pressed_keys.length) {
        kb_send();
    } else {
        clearInterval(kb_timer);
        kb_timer = null;
        send({ cmd: 'mot', direction: 'stop' });
    }
});
window.addEventListener('blur', () => { // cut communication if we change tab
    pressed_keys.length = 0;
    if (kb_timer) { clearInterval(kb_timer); kb_timer = null; }
    send({ cmd: 'mot', direction: 'stop' });
});

function bind_slider(sliderId, displayId, fmt, cmd) {
    const slider = document.getElementById(sliderId);
    const display = document.getElementById(displayId);
    let pending = null;
    let lastSent = 0;
    const apply = () => {
        const v = parseFloat(slider.value);
        display.textContent = fmt(v);
        const now = Date.now();
        if (now - lastSent >= 150) {
            lastSent = now;
            send({ cmd: cmd, value: v });
        } else {
            clearTimeout(pending);
            pending = setTimeout(() => {
                lastSent = Date.now();
                send({ cmd: cmd, value: parseFloat(slider.value) });
            }, 160);
        }
    };
    slider.addEventListener('input', apply);
    display.textContent = fmt(parseFloat(slider.value));
}

bind_slider('speed-slider', 'speed-display', v => v.toFixed(2), 'speed');
bind_slider('gain-slider', 'gain-display', v => v.toFixed(2), 'gain');
bind_slider('exposure-slider', 'exposure-display', v => v.toFixed(0), 'exposure');
bind_slider('dioptres-slider', 'dioptres-display', v => (1 / v).toFixed(2) + 'm', 'focus');


async function poll_status() {
    try {
        const r = await fetch('/status');
        if (!r.ok) return;
        const s = await r.json();
        const bat = document.getElementById('battery-level');
        if (s.battery !== null && s.battery !== undefined) {
            bat.textContent = s.battery.toFixed(2) + 'V';
        }
        document.getElementById('cpu-temp').textContent = s.cpu_temp + '°C';
        document.getElementById('connected-clients-display').textContent = 'people: ' + s.clients;
    } catch (e) { }
}
setInterval(poll_status, 1000);
poll_status();

document.getElementById('fullscreen').addEventListener('pointerdown', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen();
});

document.addEventListener('contextmenu', (e) => e.preventDefault());



// gamepad section (associated with the drive() function)
let gamepad_loop_started = false;
let gamepad_loop_start;
let gamepad_thrust;
let gamepad_steering_wheel;
let gamepad_reverse;
let gamepad_stop;
let gamepad_fast_turn_right;
let gamepad_fast_turn_left;
let gamepad_buzzer;
let gamepad_frames = 0;
let gamepad_ready = false;
let last_drive = null;
let last_drive_time = 0;
const DEAD_ZONE = 0.1;

window.addEventListener("gamepadconnected", (e) => {
    if (!gamepad_loop_started) {
        gamepad_loop();
        gamepad_loop_started = true;
        gamepad_frames = 0;
        gamepad_ready = false;

        const to_hide = document.querySelectorAll(".gamepad");
        to_hide.forEach(el => el.classList.add("hided"));
    }

});
window.addEventListener("gamepaddisconnected", (e) => {
    cancelAnimationFrame(gamepad_loop_start);
    gamepad_loop_started = false;
    gamepad_frames = 0;
    gamepad_ready = false;
    send({ cmd: 'mot', direction: 'stop' });
    const to_hide = document.querySelectorAll(".gamepad");
    to_hide.forEach(el => el.classList.remove("hided"));
});

function gamepad_loop() {
    gamepad_loop_start = requestAnimationFrame(gamepad_loop);

    const gamepads = navigator.getGamepads();
    if (!gamepads) {
        return;
    }

    const gp = gamepads && [...gamepads].find(p => p && p.connected);
    if (!gp) return;
    
    if (!gamepad_ready) {
        gamepad_frames++;
        if (gamepad_frames > 10 && gp.buttons[7].value > 0.9 && gp.axes[1] > 0.9) {
            gamepad_ready = true;
        }
        return;
    }

    gamepad_stop = gp.buttons[4].value;
    if (gamepad_stop == 0) {

        gamepad_buzzer = gp.buttons[8].value;
        if (gamepad_buzzer) {
            send({ cmd: 'buzzer' });
        }

        gamepad_thrust = gp.axes[1];
        gamepad_thrust = (gamepad_thrust - 1) / -2; // remap gamepad thrust to a value between 0 and 1


        gamepad_reverse = gp.buttons[7].value;
        gamepad_reverse = (gamepad_reverse - 1) / -1; // trustmaster specific


        let forward = true;
        if (gamepad_reverse > DEAD_ZONE) {
            forward = false;
            gamepad_thrust = gamepad_reverse;
        } else {
            gamepad_reverse = 0;
        }

        gamepad_steering_wheel = gp.axes[0];

        // if (gamepad_steering_wheel > -DEAD_ZONE && gamepad_steering_wheel < DEAD_ZONE) {
        //     gamepad_steering_wheel = 0;
        // } else {
        //     if (gamepad_steering_wheel > 0) {
        //         gamepad_steering_wheel = (gamepad_steering_wheel - DEAD_ZONE) / (1 - DEAD_ZONE);
        //     } else {
        //         gamepad_steering_wheel = (gamepad_steering_wheel + DEAD_ZONE) / (1 - DEAD_ZONE);
        //     }

        // }
        if (Math.abs(gamepad_steering_wheel) < DEAD_ZONE) {
            gamepad_steering_wheel = 0;
        } else {
            gamepad_steering_wheel = Math.sign(gamepad_steering_wheel) * (Math.abs(gamepad_steering_wheel) - DEAD_ZONE) / (1 - DEAD_ZONE);
        }

        gamepad_steering_wheel = Math.sign(gamepad_steering_wheel) * Math.pow(Math.abs(gamepad_steering_wheel), 2);


        // if (gamepad_thrust == 0 && gamepad_steering_wheel == 0) {
        //     send({ cmd: 'mot', direction: 'stop' });
        // } else {
        //     send({ cmd: 'drive', thrust: gamepad_thrust, angle: gamepad_steering_wheel, forward: forward });
        // }

        // ai help
        const now = performance.now();
        const stopped = gamepad_stop > 0 || (gamepad_thrust === 0 && gamepad_steering_wheel === 0);

        if (stopped) {
            if (last_drive !== null || now - last_drive_time > 200) {
                send({ cmd: 'mot', direction: 'stop' });
                last_drive = null;
                last_drive_time = now;
            }
        } else {
            const changed = last_drive === null
                || forward !== last_drive.forward
                || Math.abs(gamepad_thrust - last_drive.thrust) > 0.04
                || Math.abs(gamepad_steering_wheel - last_drive.angle) > 0.04;
            if (changed || now - last_drive_time > 200) {
                send({ cmd: 'drive', thrust: gamepad_thrust, angle: gamepad_steering_wheel, forward: forward });
                last_drive = { thrust: gamepad_thrust, angle: gamepad_steering_wheel, forward: forward };
                last_drive_time = now;
            }
        }
    } else {
        send({ cmd: 'mot', direction: 'stop' });
    }


}



// websocket encoder camera part (ai)


let vws = null, decoder = null, vCodec = null, vDesc = null, needKey = true;
const canvas = document.getElementById('stream-id');
const vctx = canvas.getContext('2d');

function b64bytes(b64) {
    const s = atob(b64), a = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
    return a;
}

function make_decoder() {
    if (decoder) { try { decoder.close(); } catch (e) { } }
    decoder = new VideoDecoder({
        output: (f) => {
            canvas.width = f.displayWidth;
            canvas.height = f.displayHeight;
            vctx.drawImage(f, 0, 0);
            f.close();
        },
        error: () => { needKey = true; }
    });
    decoder.configure({
        codec: vCodec,
        description: vDesc,
        optimizeForLatency: true
    });
}

function feed_video(buf) {
    if (needKey) {
        if (!vCodec) return;
        make_decoder();
        decoder.decode(new EncodedVideoChunk(
            { type: 'key', timestamp: performance.now() * 1000, data: buf }));
        needKey = false;
        return;
    }
    if (decoder && decoder.state === 'configured') {
        decoder.decode(new EncodedVideoChunk(
            { type: 'delta', timestamp: performance.now() * 1000, data: buf }));
    }
}

async function connect_video() {
    try {
        const r = await fetch('/ws_ticket');
        if (!r.ok) throw 0;
        const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
        vws = new WebSocket(scheme + '://' + location.host + '/ws_video?ticket=' + await r.text());
        vws.binaryType = 'arraybuffer';
        vws.onmessage = (e) => {
            if (typeof e.data === 'string') {
                const m = JSON.parse(e.data);
                if (m.t === 'cfg') { vCodec = m.codec; vDesc = b64bytes(m.desc); }
                if (m.t === 'reset') needKey = true;
                return;
            }
            feed_video(e.data);
        };
        vws.onclose = () => { needKey = true; setTimeout(connect_video, 2000); };
        vws.onerror = () => { try { vws.close(); } catch (e) { } };
    } catch (e) { setTimeout(connect_video, 2000); }
}

if ('VideoDecoder' in window) {
    connect_video();
} else {
    const img = document.createElement('img');
    img.src = '/video_feed';
    document.querySelector('.stream').prepend(img);
}