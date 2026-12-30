// usb.js - the USB connection to the board, in two ways:
//   serial: Web Serial, for a Chromebook or computer. Also in Chrome on Android since version 148
//   usb:    WebUSB, for Android. Not on a Chromebook, where the system keeps the serial port for itself
// Both give the same object: { send(text), close(), about }, and call onText(text) and onClosed(error).
// `about` says how the connection was made, for the error message.
'use strict';

const BOARD_IDS = [0x303A, 0x2886]; // Espressif, Seeed

const USB = {
    ways: { serial: 'serial' in navigator, usb: 'usb' in navigator },
    preferred: /Android/.test(navigator.userAgent) && 'usb' in navigator ? 'usb' : 'serial' in navigator ? 'serial' : 'usb',

    // Lets you choose the board. Must be called from a tap
    choose(way) {
        return way === 'serial'
            ? navigator.serial.requestPort({ filters: BOARD_IDS.map(usbVendorId => ({ usbVendorId })) })
            : navigator.usb.requestDevice({ filters: BOARD_IDS.map(vendorId => ({ vendorId })) });
    },

    // The board after it was unplugged and is back, without asking again
    async again(way) {
        const all = way === 'serial' ? await navigator.serial.getPorts() : await navigator.usb.getDevices();
        return all.find(d => BOARD_IDS.includes(way === 'serial' ? d.getInfo().usbVendorId : d.vendorId));
    },

    open(way, device, onText, onClosed) {
        return way === 'serial' ? openSerial(device, onText, onClosed) : openUsb(device, onText, onClosed);
    },
};

async function openSerial(port, onText, onClosed) {
    await port.open({ baudRate: 115200, bufferSize: 65536 });
    // DTR and RTS on together, as a serial monitor does. RTS alone would restart the board.
    let about = 'serial';
    await port.setSignals({ dataTerminalReady: true, requestToSend: true }).catch(e => { about += `, no DTR: ${e.message}`; });
    const decoder = new TextDecoder();
    let reader, closing = false;
    const reading = (async () => {
        let error;
        try {
            while (port.readable && !closing) {
                reader = port.readable.getReader();
                try {
                    for (;;) {
                        const { value, done } = await reader.read();
                        if (done) break;
                        onText(decoder.decode(value, { stream: true }));
                    }
                } catch (e) {
                    error = e; // after a small error port.readable is new, and reading continues
                } finally {
                    reader.releaseLock();
                }
            }
        } catch (e) {
            error = e;
        }
        await port.close().catch(() => {});
        if (!closing) onClosed(error);
    })();
    return {
        about,
        async send(text) {
            const writer = port.writable.getWriter();
            try { await writer.write(new TextEncoder().encode(text)); } finally { writer.releaseLock(); }
        },
        async close() {
            closing = true;
            await reader?.cancel().catch(() => {});
            await reading;
        },
    };
}

async function openUsb(device, onText, onClosed) {
    await device.open();
    try {
        if (!device.configuration) await device.selectConfiguration(1);
        // The board has a control part (class 2), a data part (class 10) and a debugger that we leave alone
        const part = classCode => device.configuration.interfaces.find(i => i.alternates[0].interfaceClass === classCode);
        const data = part(10);
        if (!data) throw new Error('This USB device has no serial port.');
        const control = part(2);
        let about = 'USB';
        try {
            // What a computer does when it opens the port: 115200 baud 8N1, then DTR and RTS on together.
            // RTS alone would restart the board.
            await device.claimInterface(control.interfaceNumber);
            const request = (request, value, bytes) => device.controlTransferOut(
                { requestType: 'class', recipient: 'interface', request, value, index: control.interfaceNumber }, bytes);
            await request(0x20, 0, new Uint8Array([0x00, 0xC2, 0x01, 0x00, 0, 0, 8]));
            await request(0x22, 3);
        } catch (e) {
            about += `, no DTR: ${e.message}`; // it may work without
        }
        await device.claimInterface(data.interfaceNumber);
        const end = direction => data.alternates[0].endpoints.find(e => e.direction === direction && e.type === 'bulk').endpointNumber;
        const from = end('in'), to = end('out');

        const decoder = new TextDecoder();
        let closing = false;
        (async () => {
            // Several requests at once, so no data has to wait while we handle the last part. They finish in order.
            const waiting = Array.from({ length: 4 }, () => device.transferIn(from, 4096));
            for (const w of waiting) w.catch(() => {});
            try {
                while (!closing) {
                    const result = await waiting.shift();
                    if (result.status === 'stall') await device.clearHalt('in', from);
                    const next = device.transferIn(from, 4096);
                    next.catch(() => {});
                    waiting.push(next);
                    if (result.data?.byteLength) onText(decoder.decode(result.data, { stream: true }));
                }
            } catch (e) {
                if (closing) return;
                await device.close().catch(() => {});
                onClosed(e);
            }
        })();
        return {
            about,
            async send(text) {
                const result = await device.transferOut(to, new TextEncoder().encode(text));
                if (result.status !== 'ok') throw new Error(`the board refused the data (${result.status})`);
            },
            async close() { closing = true; await device.close().catch(() => {}); },
        };
    } catch (e) {
        await device.close().catch(() => {});
        throw e;
    }
}
