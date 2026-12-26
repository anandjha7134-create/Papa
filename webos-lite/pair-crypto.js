(function (root) {
    "use strict";

    function decodeBase64(value) {
        var normalized = value.replace(/-/g, "+").replace(/_/g, "/");
        while (normalized.length % 4) { normalized += "="; }
        var raw = root.atob(normalized);
        var bytes = new Uint8Array(raw.length);
        var i;
        for (i = 0; i < raw.length; i++) { bytes[i] = raw.charCodeAt(i); }
        return bytes;
    }

    function encodeBase64(bytes) {
        var binary = "";
        var i;
        for (i = 0; i < bytes.length; i++) { binary += String.fromCharCode(bytes[i]); }
        return root.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }

    function encodeUtf8(value) {
        var encoded = unescape(encodeURIComponent(value));
        var bytes = new Uint8Array(encoded.length);
        var i;
        for (i = 0; i < encoded.length; i++) { bytes[i] = encoded.charCodeAt(i); }
        return bytes;
    }

    function decodeUtf8(bytes) {
        var binary = "";
        var i;
        for (i = 0; i < bytes.length; i++) { binary += String.fromCharCode(bytes[i]); }
        try { return decodeURIComponent(escape(binary)); }
        catch (error) { throw new Error("The paired session contains invalid UTF-8."); }
    }

    function keyFromPin(pin) {
        if (!/^[0-9]{4}$/.test(pin)) { throw new Error("The TV pairing PIN must contain four digits."); }
        var bytes = new Uint8Array(16);
        var i;
        for (i = 0; i < bytes.length; i++) { bytes[i] = pin.charCodeAt(i % pin.length); }
        return bytes;
    }

    function keyFromQr(value) {
        if (/^[0-9a-fA-F]{32}$/.test(value)) {
            var bytes = new Uint8Array(16);
            var i;
            for (i = 0; i < bytes.length; i++) { bytes[i] = parseInt(value.substr(i * 2, 2), 16); }
            return bytes;
        }
        bytes = decodeBase64(value);
        if (bytes.length !== 16) { throw new Error("The QR pairing key must contain 16 bytes."); }
        return bytes;
    }

    function encryptSession(keyBytes, session) {
        var iv = new Uint8Array(12);
        root.crypto.getRandomValues(iv);
        return root.crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"])
            .then(function (key) {
                return root.crypto.subtle.encrypt({
                    name: "AES-GCM",
                    iv: iv
                }, key, encodeUtf8(JSON.stringify(session)));
            })
            .then(function (ciphertext) {
                var combined = new Uint8Array(iv.length + ciphertext.byteLength);
                combined.set(iv, 0);
                combined.set(new Uint8Array(ciphertext), iv.length);
                return encodeBase64(combined);
            });
    }

    function unwrapMessage(value) {
        if (typeof value !== "string") { throw new Error("The ntfy session message is not text."); }
        try {
            var parsed = JSON.parse(value);
            if (typeof parsed === "string") { return parsed; }
            if (parsed && typeof parsed.message === "string") { return parsed.message; }
        }
        catch (ignore) {}
        return value;
    }

    function decryptSession(value, keyBytes) {
        var payload = decodeBase64(unwrapMessage(value));
        if (payload.length < 29) { return Promise.reject(new Error("The encrypted session is truncated.")); }
        return root.crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["decrypt"])
            .then(function (key) {
                return root.crypto.subtle.decrypt({
                    name: "AES-GCM",
                    iv: payload.slice(0, 12)
                }, key, payload.slice(12));
            })
            .then(function (plain) {
                return JSON.parse(decodeUtf8(new Uint8Array(plain)));
            });
    }

    root.MegaLitePairCrypto = {
        keyFromPin: keyFromPin,
        keyFromQr: keyFromQr,
        encryptSession: encryptSession,
        decryptSession: decryptSession,
        unwrapMessage: unwrapMessage
    };
}(typeof window === "undefined" ? globalThis : window));
