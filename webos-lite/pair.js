(function () {
    "use strict";
    var form = document.getElementById("pairForm");
    var status = document.getElementById("status");
    var fragment = {};

    window.location.hash.slice(1).split("&").forEach(function (part) {
        var pair = part.split("=");
        try {
            fragment[decodeURIComponent(pair[0])] = decodeURIComponent(pair.slice(1).join("="));
        }
        catch (error) { fragment = {}; }
    });

    function decodeKey(value) {
        if (/^[0-9a-fA-F]{32}$/.test(value)) {
            var hexBytes = new Uint8Array(16);
            var hexIndex;
            for (hexIndex = 0; hexIndex < hexBytes.length; hexIndex++) {
                hexBytes[hexIndex] = parseInt(value.substr(hexIndex * 2, 2), 16);
            }
            return hexBytes;
        }
        var normalized = value.replace(/-/g, "+").replace(/_/g, "/");
        while (normalized.length % 4) { normalized += "="; }
        var raw = atob(normalized);
        var bytes = new Uint8Array(raw.length);
        var i;
        for (i = 0; i < raw.length; i++) { bytes[i] = raw.charCodeAt(i); }
        return bytes;
    }

    function keyFromPin(pin) {
        var bytes = new Uint8Array(16);
        var i;
        for (i = 0; i < bytes.length; i++) { bytes[i] = pin.charCodeAt(i % pin.length); }
        return bytes;
    }

    function encode(value) {
        var binary = "";
        var i;
        for (i = 0; i < value.length; i++) { binary += String.fromCharCode(value[i]); }
        return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }

    function encodeUtf8(value) {
        var encoded = unescape(encodeURIComponent(value));
        var result = new Uint8Array(encoded.length);
        var i;
        for (i = 0; i < encoded.length; i++) { result[i] = encoded.charCodeAt(i); }
        return result;
    }

    function pairingDetails() {
        var pin = document.getElementById("pairPin").value.replace(/\s/g, "");
        if (fragment.topic && fragment.key) {
            if (!/^[A-Za-z0-9_-]{6,128}$/.test(fragment.topic)) {
                throw new Error("The QR code contains an invalid pairing topic.");
            }
            return { topic: fragment.topic, key: decodeKey(fragment.key) };
        }
        if (!/^[0-9]{4}$/.test(pin)) { throw new Error("Scan the TV QR code or enter its four-digit PIN."); }
        return { topic: "mega-tv-pin-" + pin, key: keyFromPin(pin) };
    }

    function postSession(details, session) {
        var iv = new Uint8Array(12);
        window.crypto.getRandomValues(iv);
        var plain = encodeUtf8(JSON.stringify(session));
        return window.crypto.subtle.importKey("raw", details.key, "AES-GCM", false, ["encrypt"])
            .then(function (key) {
                return window.crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, key, plain);
            })
            .then(function (ciphertext) {
                var combined = new Uint8Array(iv.length + ciphertext.byteLength);
                combined.set(iv, 0);
                combined.set(new Uint8Array(ciphertext), iv.length);
                return fetch("https://ntfy.sh/" + encodeURIComponent(details.topic), {
                    method: "POST",
                    headers: { "Content-Type": "text/plain" },
                    body: encode(combined),
                    mode: "cors",
                    credentials: "omit",
                    referrerPolicy: "no-referrer",
                    cache: "no-store"
                });
            })
            .then(function (response) {
                if (!response.ok) { throw new Error("The pairing service returned HTTP " + response.status + "."); }
            });
    }

    form.onsubmit = function (event) {
        var email = document.getElementById("email").value.trim();
        var password = document.getElementById("password").value;
        var mfa = document.getElementById("mfa").value.replace(/\s/g, "");
        var submit = document.getElementById("submitPair");
        var details;
        event.preventDefault();
        if (!window.crypto || !window.crypto.subtle || typeof window.fetch !== "function") {
            status.textContent = "This phone browser needs HTTPS, Web Crypto, and fetch to pair securely.";
            return;
        }
        if (!email || !password) {
            status.textContent = "Enter your MEGA email and password.";
            return;
        }
        try { details = pairingDetails(); }
        catch (error) {
            status.textContent = error.message;
            return;
        }
        if (!window.MegaLiteAuth) {
            status.textContent = "The local MEGA login helper failed to load.";
            return;
        }
        submit.disabled = true;
        status.textContent = "Authenticating with MEGA on this phone…";
        window.MegaLiteAuth.login(email, password, mfa).then(function (session) {
            return postSession(details, session);
        }).then(function () {
            form.reset();
            status.textContent = "Encrypted session sent to the TV. You can close this page.";
            window.history.replaceState(null, "", window.location.pathname);
        }).catch(function (error) {
            if (/\berror -16\b/.test(error.message)) {
                document.getElementById("mfaWrap").className = "";
                status.textContent = "MEGA requires a two-factor code. Enter it and sign in again.";
                document.getElementById("mfa").focus();
            }
            else { status.textContent = "Could not pair this TV: " + error.message; }
        }).then(function () {
            document.getElementById("password").value = "";
            submit.disabled = false;
        });
    };
}());
