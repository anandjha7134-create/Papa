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

    function pairingDetails() {
        var pin = document.getElementById("pairPin").value.replace(/\s/g, "");
        if (fragment.topic && fragment.key) {
            if (!/^[A-Za-z0-9_-]{6,128}$/.test(fragment.topic)) {
                throw new Error("The QR code contains an invalid pairing topic.");
            }
            return { topic: fragment.topic, key: window.MegaLitePairCrypto.keyFromQr(fragment.key) };
        }
        if (!/^[0-9]{4}$/.test(pin)) { throw new Error("Scan the TV QR code or enter its four-digit PIN."); }
        return { topic: "mega-tv-pin-" + pin, key: window.MegaLitePairCrypto.keyFromPin(pin) };
    }

    function postSession(details, session) {
        if (typeof window.fetch !== "function") {
            var fetchError = new Error("fetch is unavailable in this phone browser.");
            fetchError.pairStep = "Step 3/3 (ntfy relay)";
            return Promise.reject(fetchError);
        }
        return window.MegaLitePairCrypto.encryptSession(details.key, session)
            .then(function (encrypted) {
                return window.fetch("https://ntfy.sh/" + encodeURIComponent(details.topic), {
                    method: "POST",
                    credentials: "omit",
                    referrerPolicy: "no-referrer",
                    cache: "no-store",
                    body: JSON.stringify(encrypted)
                });
            })
            .then(function (response) {
                if (!response.ok) {
                    var httpError = new Error("ntfy rejected the encrypted session.");
                    httpError.httpStatus = response.status;
                    httpError.pairStep = "Step 3/3 (ntfy relay)";
                    throw httpError;
                }
            }).catch(function (error) {
                if (!error.pairStep) {
                    error.pairStep = "Step 3/3 (ntfy relay)";
                    if (error.message === "Failed to fetch" || error.name === "TypeError") {
                        error.message = "network/CORS error (HTTP status unavailable): " + error.message;
                    }
                }
                throw error;
            });
    }

    form.onsubmit = function (event) {
        var email = document.getElementById("email").value.trim();
        var password = document.getElementById("password").value;
        var mfa = document.getElementById("mfa").value.replace(/\s/g, "");
        var submit = document.getElementById("submitPair");
        var details;
        event.preventDefault();
        if (!window.crypto || !window.crypto.subtle || !window.MegaLitePairCrypto) {
            status.textContent = "Step 2/3 (key derivation) failed: this phone browser does not support secure Web Crypto.";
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
            status.textContent = "Step 1/3 (MEGA API) failed: the local MEGA login helper failed to load.";
            return;
        }
        submit.disabled = true;
        status.textContent = "Step 1/3: Connecting to MEGA...";
        window.MegaLiteAuth.login(email, password, mfa, function (progress) {
            status.textContent = progress;
        }).then(function (session) {
            status.textContent = "Step 3/3: Sending encrypted session to TV...";
            return postSession(details, session);
        }).then(function () {
            form.reset();
            status.textContent = "Encrypted session sent to the TV. You can close this page.";
            window.history.replaceState(null, "", window.location.pathname);
        }).catch(function (error) {
            var stage = error.pairStep || "Step 1/3 (MEGA API)";
            var detail = error.message || "Unknown error.";
            if (error.httpStatus && detail.indexOf("HTTP " + error.httpStatus) === -1) {
                detail = "HTTP " + error.httpStatus + ": " + detail;
            }
            if (/\berror -16\b/.test(error.message)) {
                document.getElementById("mfaWrap").className = "";
                status.textContent = stage + " failed: " + detail + " Enter the two-factor code and try again.";
                document.getElementById("mfa").focus();
            }
            else { status.textContent = stage + " failed: " + detail; }
        }).then(function () {
            document.getElementById("password").value = "";
            submit.disabled = false;
        });
    };
}());
