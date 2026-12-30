// app.js - connects to the board, records its raw CAN log on this device, and shows the values live
'use strict';

const EVENTS = ['Engine start', 'Engine off', 'Lights on', 'Lights off', 'Left indicator', 'Right indicator', 'Window', 'Door',
    'Boot', 'Reverse gear', 'Steering wheel button', 'Corner left', 'Corner right', 'Firm braking', 'Accelerating',
    'Cruise control', 'Coasting in gear'];
const RECONNECT_S = 60;
const ANSWER_MS = 20000; // the board can be starting, or busy saving

const $ = id => document.getElementById(id);
let link = null;        // the open connection, or a file that is playing
let way = USB.preferred;
let recording = null;   // { info, lines, part }
let saving = Promise.resolve();
let live;               // what was received since connecting
let answer = null;      // the last "CAN log: ..." from the board
let restarted = false;  // the board started while busy
let busy = false;       // connecting or disconnecting
let lostLink = false;   // the connection broke while busy
let wakeLock = null;
const messages = new Map();

// ── Small helpers ───────────────────────────────────────────────
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(done, ms) {
    for (const end = performance.now() + ms; performance.now() < end; await wait(20)) if (done()) return true;
    return done();
}
function element(tag, text, className) {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (className) e.className = className;
    return e;
}
function button(text, action) {
    const b = element('button', text);
    b.onclick = action;
    return b;
}
const setText = (e, text) => { if (e.textContent !== text) e.textContent = text; };
const status = text => setText($('status'), text);
function showError(text) {
    $('error').textContent = text || '';
    $('error').hidden = !text;
}
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const idText = id => '0x' + id.toString(16).toUpperCase().padStart(3, '0');

// ── Received lines ──────────────────────────────────────────────
function resetLive() {
    live = { bytes: 0, rest: '', count: 0, number: null, lost: 0, boardMs: null, at: 0, second: { at: performance.now(), count: 0 } };
    messages.clear();
    $('messages').replaceChildren();
}

function onText(text) {
    live.bytes += text.length;
    const lines = (live.rest + text).split('\n');
    live.rest = lines.pop();
    for (const line of lines) onLine(line.replace(/\r$/, ''));
}

function onLine(line) {
    const m = CAN.parse(line);
    if (m?.type === 'message') {
        // The board numbers its messages, so a jump means that some got lost on the way
        if (live.number !== null && m.number > live.number + 1) live.lost += m.number - live.number - 1;
        live.number = m.number;
        if (!live.count++ && !link?.playing) status('Connected');
        live.boardMs = m.ms;
        live.at = performance.now();
        track(m);
        record(line);
        if (recording) recording.info.messages++;
    } else if (m) {
        status(`Playing a recording: ${m.name}`);
    } else if (line.startsWith('CAN log: ')) {
        answer = line.slice(9);
    } else if (line.startsWith('#')) {
        if (line === CAN.HEADER) live.number = null; // the board starts counting again
    } else if (/^(fix=|CAN listening at)/.test(line)) {
        // Only without the raw log: the board restarted, for example while starting the engine
        if (!busy) rawLogAgain();
        else if (line.startsWith('CAN')) restarted = true;
    } else if (/^(No )?CAN /.test(line)) {
        // Other lines are not saved: they can contain your position
        if (line.startsWith('CAN messages lost')) live.lost++;
        if (line.startsWith('No CAN messages')) status('Connected, but the car sends nothing: is it asleep?');
        record('#board,' + line);
    }
}

function track(m) {
    let t = messages.get(m.id);
    if (!t) {
        const known = CAN_MESSAGES.find(([id]) => id === m.id);
        t = {
            id: m.id, name: known ? known[1] : 'Unknown message', count: 0, shownCount: 0, rate: 0, changed: 0, byteChanged: [],
            signals: CAN_SIGNALS.filter(s => s[0] === m.id).map(signal => ({ signal, text: '', changed: 0 })),
        };
        messages.set(m.id, t);
    }
    const now = performance.now();
    for (let i = 0; i < 8; i++)
        if (t.last && t.last.data[i] !== m.data[i]) t.changed = t.byteChanged[i] = now;
    t.last = m;
    t.count++;
}

// ── Live view ───────────────────────────────────────────────────
function makeRow(t) {
    t.row = element('li');
    const name = element('div', undefined, 'name');
    t.rateText = element('span', '', 'dim');
    name.append(element('b', t.name), t.rateText);
    t.bytes = element('div', undefined, 'bytes');
    t.byteTexts = Array.from({ length: 8 }, () => t.bytes.appendChild(element('span')));
    t.row.append(name, t.bytes);
    if (t.signals.length) {
        const values = t.row.appendChild(element('div', undefined, 'values'));
        for (const s of t.signals) {
            s.box = values.appendChild(element('div'));
            s.box.append(element('span', s.signal[1]), s.value = element('span'));
        }
    }
    t.search = [t.name, idText(t.id), ...t.signals.map(s => s.signal[1])].join(' ').toLowerCase();
    const after = [...messages.values()].filter(o => o.row && o.id > t.id).sort((a, b) => a.id - b.id)[0];
    $('messages').insertBefore(t.row, after?.row ?? null);
}

function draw() {
    if (!live) return;
    const now = performance.now(), seconds = (now - live.second.at) / 1000;
    if (seconds >= 1) {
        setText($('rate'), String(Math.round((live.count - live.second.count) / seconds)));
        for (const t of messages.values()) {
            t.rate = (t.count - t.shownCount) / seconds;
            t.shownCount = t.count;
        }
        live.second = { at: now, count: live.count };
    }
    setText($('time'), recording ? clock((Date.now() - recording.info.started) / 1000) : '–');
    setText($('count'), String(recording ? recording.info.messages : live.count));
    setText($('lost'), String(live.lost));
    $('lostBox').classList.toggle('bad', live.lost > 0);
    if (document.hidden) return;

    const words = $('search').value.trim().toLowerCase(), onlyChanging = $('changing').checked;
    let shown = 0;
    for (const t of messages.values()) {
        if (!t.row) makeRow(t);
        const show = t.search.includes(words) && (!onlyChanging || (t.changed && now - t.changed < 10000));
        t.row.hidden = !show;
        for (const s of t.signals) {
            const raw = CAN.raw(s.signal, t.last), text = raw === null ? '–' : CAN.format(s.signal, raw);
            if (text !== s.text) {
                if (s.text) s.changed = now;
                s.text = text;
            }
        }
        if (!show) continue;
        shown++;
        setText(t.rateText, `${idText(t.id)} · ${t.rate >= 10 ? t.rate.toFixed(0) : t.rate.toFixed(1)}/s`);
        t.byteTexts.forEach((e, i) => {
            e.hidden = i >= t.last.data.length;
            setText(e, e.hidden ? '' : t.last.data[i].toString(16).toUpperCase().padStart(2, '0'));
            e.classList.toggle('changed', !!t.byteChanged[i] && now - t.byteChanged[i] < 1500);
        });
        for (const s of t.signals) {
            setText(s.value, s.text);
            s.box.classList.toggle('changed', !!s.changed && now - s.changed < 1500);
        }
    }
    setText($('shown'), messages.size ? `${shown} of ${messages.size} messages` : 'Waiting for messages from the car.');
}

// ── Recording ───────────────────────────────────────────────────
function record(line) { if (recording) recording.lines.push(line + '\n'); }

// Board time now: its last message plus the time since
const boardNow = () => live.boardMs === null ? '' : Math.round(live.boardMs + performance.now() - live.at);

function addEvent(name) {
    name = name.replace(/[\s,]+/g, ' ').trim();
    if (!recording || !name) return;
    record(`#event,${boardNow()},${name}`);
    recording.info.events++;
    $('lastEvent').textContent = `Saved: ${name}, at ${clock((Date.now() - recording.info.started) / 1000)}`;
}

function saveNow(r = recording) {
    if (!r) return saving;
    return saving = saving.then(async () => {
        const text = r.lines.join('');
        if (!text) return;
        r.lines = [];
        r.info.seconds = Math.round((Date.now() - r.info.started) / 1000);
        r.info.lost = live.lost - r.lostBefore;
        try {
            await STORE.save(r.info, r.part, text);
            if (text) r.part++;
        } catch (e) {
            r.lines.unshift(text); // keep it, and try again in a second
            showError('Saving failed, is this device full? ' + e.message);
        }
    });
}

async function startRecording() {
    showError();
    $('record').disabled = true;
    try {
        navigator.storage?.persist?.(); // ask the browser not to clean up the recordings by itself
        const started = Date.now();
        const info = { started, seconds: 0, messages: 0, events: 0, lost: 0 };
        info.id = await STORE.add({ ...info });
        recording = { info, part: 0, lostBefore: live.lost, lines: [CAN.HEADER + '\n', `#start,${new Date(started).toISOString()}\n`] };
        $('lastEvent').textContent = 'Tap when you do something. It is saved in the recording with its time.';
        await saveNow();
    } catch (e) {
        showError('Could not start the recording: ' + e.message);
    }
    $('record').disabled = false;
    refresh();
}

async function stopRecording() {
    if (!recording) return;
    record(`#stop,${new Date().toISOString()}`);
    const r = recording;
    recording = null;
    refresh();
    await saveNow(r);
    if (r.lines.length) await saveNow(r); // failed: try once more
    await listRecordings();
}

const fileName = info => {
    const d = new Date(info.started), two = n => String(n).padStart(2, '0');
    return `can-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.csv`;
};

async function listRecordings() {
    const all = (await STORE.all()).reverse();
    $('noRecordings').hidden = all.length > 0;
    $('recordings').replaceChildren(...all.map(info => {
        const row = element('li'), name = element('div', undefined, 'name'), buttons = element('div', undefined, 'buttons');
        name.append(element('b', new Date(info.started).toLocaleString()),
            element('span', `${clock(info.seconds)} · ${info.messages} messages · ${info.events} events${info.lost ? ` · ${info.lost} lost` : ''}`, 'dim'));
        const running = recording?.info.id === info.id;
        const file = async () => new File(await STORE.texts(info.id), fileName(info), { type: 'text/csv' });
        const download = button('Download', async () => {
            const a = element('a');
            a.href = URL.createObjectURL(await file());
            a.download = fileName(info);
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        });
        const play = button('Play', async () => playText((await STORE.texts(info.id)).join('')));
        play.disabled = !!link;
        const remove = button('Delete', async () => {
            if (!confirm(`Delete the recording of ${new Date(info.started).toLocaleString()}?`)) return;
            await STORE.remove(info.id);
            listRecordings();
        });
        buttons.append(download, play, remove);
        for (const b of buttons.children) b.disabled ||= running;
        row.append(name, buttons);
        return row;
    }));
}

// ── Connection ──────────────────────────────────────────────────
function refresh() {
    const playing = !!link?.playing;
    $('connect').hidden = !!link;
    $('other').hidden = !!link || !(USB.ways.serial && USB.ways.usb);
    $('other').textContent = `Board not in the list? Try the other connection (${way === 'usb' ? 'serial' : 'USB'})`;
    $('record').hidden = !link || playing;
    $('record').textContent = recording ? 'Stop recording' : 'Record';
    $('disconnect').hidden = !link;
    $('disconnect').textContent = playing ? 'Stop playing' : 'Disconnect';
    $('disconnect').disabled = !!recording;
    $('numbers').hidden = $('live').hidden = !live;
    $('events').hidden = !recording;
    listRecordings();
    keepScreenOn();
}

async function keepScreenOn() {
    try {
        if (link && !wakeLock && !document.hidden) {
            wakeLock = await navigator.wakeLock?.request('screen');
            wakeLock?.addEventListener('release', () => { wakeLock = null; });
        } else if (!link && wakeLock) await wakeLock.release();
    } catch { /* not possible now, for example with a low battery */ }
}

// The key r turns the raw log on or off, so first find out which one it is
async function rawLogOn() {
    const before = live.count, receiving = () => live.count > before;
    const check = () => { if (lostLink) throw new Error('the USB connection broke'); };
    if (await until(() => receiving() || lostLink, 1200) && !lostLink) return;
    for (let i = 0; i < 4; i++) {
        check();
        answer = null;
        restarted = false;
        await link.send('r');
        // Don't send r again without an answer, that could turn it off
        const done = () => answer || receiving() || lostLink;
        await until(() => done() || restarted, ANSWER_MS);
        if (restarted) await until(done, 3000); // it may have missed the key
        check();
        if (receiving() || answer === 'raw') return;
        if (!answer && !restarted) throw new Error(`the board does not answer. Received: ${live.bytes} characters (${link.about})`);
    }
    throw new Error('the board did not start its raw log');
}

async function rawLogAgain() {
    busy = true;
    record('#board,Restarted');
    live.number = null;
    try { await rawLogOn(); } catch (e) { if (!lostLink) showError('The board restarted, but ' + e.message); }
    busy = false;
    if (lostLink) reconnect();
}

async function openLink(device) {
    lostLink = false;
    live.rest = '';
    live.number = null;
    link = await USB.open(way, device, onText, onLinkClosed);
    try {
        await rawLogOn();
    } catch (e) {
        await link.close();
        link = null;
        throw e;
    }
    status(live.count ? 'Connected' : 'Connected, waiting for messages from the car');
}

async function connect() {
    showError();
    if (!USB.ways[way]) return showError('This browser can\'t use USB. Use Chrome on a Chromebook, computer or Android.');
    let device;
    try {
        device = await USB.choose(way);
    } catch (e) {
        if (e.name !== 'NotFoundError') showError(e.message); // NotFoundError: you closed the list
        return;
    }
    busy = $('connect').disabled = true;
    status('Connecting…');
    resetLive();
    try {
        await openLink(device);
    } catch (e) {
        showError(`Could not connect: ${e.message}.`);
        live = null;
        status('Not connected');
    }
    busy = $('connect').disabled = false;
    refresh();
}

function onLinkClosed() {
    lostLink = true;
    if (!busy) reconnect();
}

// Continues the same recording when the board is back
async function reconnect() {
    const wasRecording = !!recording;
    busy = true;
    link = null;
    $('disconnect').disabled = true;
    record('#board,USB connection lost');
    for (const end = Date.now() + RECONNECT_S * 1000; Date.now() < end;) {
        status(`Connection lost, trying again for ${Math.ceil((end - Date.now()) / 1000)} s`);
        await wait(1000);
        try {
            const device = await USB.again(way);
            if (!device) continue;
            await openLink(device);
            record('#board,USB connected again');
            busy = false;
            return refresh();
        } catch { /* not ready yet */ }
    }
    busy = false;
    status('Not connected');
    showError('The connection was lost.' + (wasRecording ? ' The recording up to that moment is saved.' : ''));
    await stopRecording();
    refresh();
}

async function disconnect() {
    const l = link;
    if (!l) return;
    busy = $('disconnect').disabled = true;
    if (!l.playing) {
        // Raw log off, normal log on, so the GPS board saves its data again
        answer = null;
        await l.send('r').catch(() => {});
        await until(() => answer || lostLink, 6000);
        if (answer === 'off') await l.send('v').catch(() => {});
        else showError('The board did not confirm. Restart it, so that it saves its GPS data again.');
        await wait(100);
    }
    await l.close();
    link = null;
    busy = false;
    status('Not connected');
    refresh();
}

// Plays a recording at its own speed, through the same code as the board
function playText(text) {
    showError();
    const lines = text.split(/\r?\n/), first = lines.map(CAN.parse).find(m => m?.type === 'message');
    if (!first) return showError('There are no CAN messages in this file.');
    resetLive();
    const started = performance.now();
    let next = 0;
    const timer = setInterval(() => {
        const now = first.ms + performance.now() - started;
        for (; next < lines.length; next++) {
            const m = CAN.parse(lines[next]);
            if (m?.ms > now) return;
            onLine(lines[next]);
        }
        clearInterval(timer);
        status('End of the recording');
    }, 50);
    link = { playing: true, send: async () => {}, close: async () => clearInterval(timer) };
    status('Playing a recording');
    refresh();
}

// ── Start ───────────────────────────────────────────────────────
$('connect').onclick = connect;
$('other').onclick = () => { way = way === 'usb' ? 'serial' : 'usb'; connect(); refresh(); };
$('record').onclick = () => recording ? stopRecording() : startRecording();
$('disconnect').onclick = disconnect;
$('eventButtons').append(...EVENTS.map(name => button(name, () => addEvent(name))));
$('ownEvent').onsubmit = e => {
    e.preventDefault();
    addEvent($('ownText').value);
    $('ownText').value = '';
};
$('file').onchange = async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (link) return showError('Disconnect first, then play the file.');
    playText(await file.text());
};
document.addEventListener('visibilitychange', () => { saveNow(); keepScreenOn(); });
addEventListener('beforeunload', e => { if (recording) { saveNow(); e.preventDefault(); } });
setInterval(draw, 250);
setInterval(() => saveNow(), 1000);
STORE.open().then(refresh, e => showError('This browser can\'t save recordings here: ' + e.message));
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js'); // works without internet
