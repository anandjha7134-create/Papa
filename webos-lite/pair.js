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
        if (fragment.key) {
            return { mode: "q", key: window.MegaLitePairCrypto.keyFromQr(fragment.key) };
        }
        if (!/^[0-9]{4}$/.test(pin)) { throw new Error("Scan the TV QR code or enter its four-digit PIN."); }
        return { mode: "p", key: window.MegaLitePairCrypto.keyFromPin(pin) };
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
            status.textContent = "Step 3/3: Preparing the encrypted transfer code...";
            return window.MegaLitePairCrypto.encryptSession(details.key, session).then(function (encrypted) {
                var transfer = details.mode + "1." + encrypted;
                document.getElementById("transferToken").value = transfer;
                form.className = "hidden";
                document.getElementById("transferResult").className = "";
                status.textContent = "Transfer code ready. Enter it on the TV to finish pairing.";
                window.history.replaceState(null, "", window.location.pathname);
            }).catch(function (error) {
                if (!error.pairStep) { error.pairStep = "Step 3/3 (local encryption)"; }
                throw error;
            });
        }).then(function () {
            document.getElementById("password").value = "";
        }).catch(function (error) {
            var stage = error.pairStep || "Step 1/3 (MEGA API)";
            var detail = error.message || "Unknown error.";
            if (error.httpStatus && detail.indexOf("HTTP " + error.httpStatus) === -1) {
                detail = "HTTP " + error.httpStatus + ": " + detail;
            }
            if (/\berror -26\b/.test(error.message)) {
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

    document.getElementById("copyTransfer").onclick = function () {
        var input = document.getElementById("transferToken");
        input.focus();
        input.select();
        try {
            if (!document.execCommand("copy")) { throw new Error("Copy was not permitted by this browser."); }
            status.textContent = "Transfer code copied. Paste it into the TV.";
        }
        catch (error) {
            status.textContent = "Select and copy the transfer code manually, then paste it into the TV. " + error.message;
        }
    };
}());
