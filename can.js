// can.js - reads the lines of the raw log and decodes the values. The same rules as src/CanBus.h.
'use strict';

const CAN = {
    HEADER: '#,timestamp_ms,can_id,type,dlc,d0,d1,d2,d3,d4,d5,d6,d7',

    // Returns a message, an event, or null for any other line
    parse(line) {
        const m = /^(\d+),(\d+),0x([0-9A-F]+),(STD|EXT|RTR|ERTR),(\d),(.*)$/i.exec(line);
        if (m) {
            const length = Number(m[5]), remote = m[4].endsWith('RTR');
            const data = remote ? [] : m[6].split(',').filter(Boolean).map(Number);
            // A line that was cut off or mixed with another one must not be decoded
            if (length > 8 || m[6].split(',').length !== 8 || (!remote && data.length !== length) || data.some(b => !(b <= 255))) return null;
            return { type: 'message', number: Number(m[1]), ms: Number(m[2]), id: parseInt(m[3], 16), remote, length, data };
        }
        const e = /^#event,(\d*),(.*)$/.exec(line);
        return e ? { type: 'event', ms: e[1] ? Number(e[1]) : null, name: e[2] } : null;
    },

    // The bits of one value, or null if the message is too short
    raw(signal, message) {
        const [, , , byte, bit, length] = signal, start = byte * 8 + bit;
        if (message.remote || start + length > message.length * 8) return null;
        let all = 0n;
        for (let i = message.length - 1; i >= 0; i--) all = (all << 8n) | BigInt(message.data[i]); // low byte first
        return Number((all >> BigInt(start)) & ((1n << BigInt(length)) - 1n));
    },

    // Finds the text for a number in "0=off; 1=on". With flags, collects the text of every bit that is set.
    valueText(values, raw) {
        const flags = values.startsWith('Bit flags: ');
        const found = [];
        for (const part of (flags ? values.slice(11) : values).split('; ')) {
            const at = part.indexOf('='), code = Number(part.slice(0, at));
            if (at > 0 && (flags ? (BigInt(raw) & BigInt(code)) !== 0n : raw === code)) found.push(part.slice(at + 1));
        }
        return found.length ? found.join(' + ') : flags ? 'none' : '';
    },

    format(signal, raw) {
        const [, , unit, , , length, signed, factor, offset, values] = signal;
        const text = values ? CAN.valueText(values, raw) : '';
        if (text) return text;
        // Bytes and longer values use one code for "no value": all ones, or the lowest number if signed
        if (length >= 8 && raw === (signed ? 2 ** (length - 1) : 2 ** length - 1)) return 'no value';
        const number = signed && raw >= 2 ** (length - 1) ? raw - 2 ** length : raw;
        const decimals = factor >= 1 ? 0 : factor >= 0.1 ? 1 : factor >= 0.001 ? 2 : 6;
        return (number * factor + offset).toFixed(decimals) + (unit ? ' ' + unit : '');
    },
};

if (typeof module !== 'undefined') module.exports = CAN;
