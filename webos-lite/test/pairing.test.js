"use strict";

var assert = require("assert");
var fs = require("fs");
var vm = require("vm");
var webcrypto = require("crypto").webcrypto;
var script = fs.readFileSync(__dirname + "/../pair.js", "utf8");
var cryptoScript = fs.readFileSync(__dirname + "/../pair-crypto.js", "utf8");
var appScript = fs.readFileSync(__dirname + "/../app.js", "utf8");
var pairHtml = fs.readFileSync(__dirname + "/../pair.html", "utf8");

function makeHarness(hash, pin, loginError) {
    var elements = {};
    var networkCalls = 0;
    var statusValues = [];
    var ids = [
        "pairForm", "status", "pairPin", "email", "password", "mfa", "submitPair",
        "mfaWrap", "transferToken", "transferResult", "copyTransfer"
    ];
    ids.forEach(function (id) {
        elements[id] = {
            value: "",
            textContent: "",
            className: "",
            disabled: false,
            focus: function () {},
            reset: function () {}
        };
    });
    elements.transferResult.className = "hidden";
    elements.pairPin.value = pin || "";
    elements.email.value = "user@example.test";
    elements.password.value = "phone-password";
    Object.defineProperty(elements.status, "textContent", {
        get: function () { return statusValues[statusValues.length - 1] || ""; },
        set: function (value) { statusValues.push(value); }
    });
    var browser = {
        location: { hash: hash },
        crypto: webcrypto,
        atob: function (value) { return Buffer.from(value, "base64").toString("binary"); },
        btoa: function (value) { return Buffer.from(value, "binary").toString("base64"); },
        fetch: function (url, options) {
            networkCalls++;
            return Promise.reject(new Error("Phone-to-TV pairing must not use network relays."));
        },
        history: { replaceState: function () {} }
    };
    var context = {
        window: browser,
        document: {
            getElementById: function (id) { return elements[id]; },
            execCommand: function () { return true; }
        },
        Uint8Array: Uint8Array,
        Promise: Promise,
        JSON: JSON,
        encodeURIComponent: encodeURIComponent,
        decodeURIComponent: decodeURIComponent,
        unescape: unescape,
        escape: escape,
        atob: browser.atob,
        btoa: browser.btoa
    };
    browser.MegaLiteAuth = {
        login: function (email, password, mfa, progress) {
            assert.strictEqual(email, "user@example.test");
            assert.strictEqual(password, "phone-password");
            progress("Step 2/3: Solving security challenge & deriving keys...");
            if (loginError) { return Promise.reject(loginError); }
            return Promise.resolve({
                sid: repeated("A", 43),
                masterKey: "AAAAAAAAAAAAAAAAAAAAAA",
                userId: "user-handle",
                email: email
            });
        }
    };
    vm.runInNewContext(cryptoScript, context);
    vm.runInNewContext(script, context);
    return {
        browser: browser,
        elements: elements,
        networkCalls: function () { return networkCalls; },
        statuses: statusValues,
        submit: function () {
            elements.pairForm.onsubmit({ preventDefault: function () {} });
            return new Promise(function (resolve, reject) {
                var count = 0;
                function wait() {
                    if (!elements.submitPair.disabled) {
                        if (/failed:/.test(elements.status.textContent)) { reject(new Error(elements.status.textContent)); }
                        else { resolve(); }
                    }
                    else if (++count > 100) { reject(new Error("Pair form did not finish.")); }
                    else { setTimeout(wait, 0); }
                }
                wait();
            });
        }
    };
}

function expectedPinKey(pin) {
    var bytes = new Uint8Array(16);
    var i;
    for (i = 0; i < bytes.length; i++) { bytes[i] = pin.charCodeAt(i % pin.length); }
    return bytes;
}

function repeated(character, count) {
    var result = "";
    var i;
    for (i = 0; i < count; i++) { result += character; }
    return result;
}

function runCase(hash, pin, mode, key, pinCode) {
    var harness = makeHarness(hash, pin);
    return harness.submit().then(function () {
        var transfer = harness.elements.transferToken.value;
        assert.ok(transfer.indexOf(mode + "1.") === 0);
        assert.strictEqual(harness.elements.transferResult.className, "");
        assert.strictEqual(harness.networkCalls(), 0, "direct pairing must not contact a relay");
        assert.strictEqual(harness.elements.status.textContent, "Transfer code ready. Enter it on the TV to finish pairing.");
        assert.ok(harness.statuses.indexOf("Step 1/3: Connecting to MEGA...") !== -1);
        assert.ok(harness.statuses.indexOf("Step 2/3: Solving security challenge & deriving keys...") !== -1);
        assert.ok(harness.statuses.indexOf("Step 3/3: Preparing the encrypted transfer code...") !== -1);
        return harness.browser.MegaLitePairCrypto.decryptTransfer(
            transfer,
            mode === "q" ? qrKey : "",
            pinCode
        ).then(function (decoded) {
            assert.strictEqual(decoded.email, "user@example.test");
            assert.strictEqual(decoded.userId, "user-handle");
            assert.strictEqual(decoded.masterKey, "AAAAAAAAAAAAAAAAAAAAAA");
            assert.strictEqual(decoded.sid, repeated("A", 43));
        });
    });
}

function runMegaFailure() {
    var error = new Error("MEGA API request failed (HTTP 503).");
    error.httpStatus = 503;
    error.pairStep = "Step 1/3 (MEGA API)";
    var harness = makeHarness("", "4829", error);
    return harness.submit().then(function () {
        throw new Error("The MEGA failure should be reported.");
    }, function (failure) {
        assert.ok(/^Step 1\/3 \(MEGA API\) failed: MEGA API request failed \(HTTP 503\)/.test(failure.message), failure.message);
    });
}

function runMfaFailure() {
    var error = new Error("MEGA requires a two-factor code (error -26).");
    error.pairStep = "Step 1/3 (MEGA API)";
    var harness = makeHarness("", "4829", error);
    return harness.submit().then(function () {
        throw new Error("The MFA error should be shown.");
    }, function (failure) {
        assert.ok(failure.message.indexOf("error -26") !== -1);
        assert.strictEqual(harness.elements.mfaWrap.className, "");
    });
}

var pin = "4829";
var pinBytes = expectedPinKey(pin);
var qrKey = "000102030405060708090a0b0c0d0e0f";

assert.strictEqual(script.indexOf("window.MegaLitePairCrypto.keyFromPin(pin)") !== -1, true);
assert.strictEqual(appScript.indexOf("window.MegaLitePairCrypto.decryptTransfer(token, state.key, state.pin)") !== -1, true);
assert.strictEqual(script.indexOf("ntfy.sh"), -1, "phone pairing must not call a third-party relay");
assert.strictEqual(pairHtml.indexOf("ntfy.sh"), -1, "pair page must not include a third-party relay");
assert.ok(pairHtml.indexOf("pair-crypto.js") !== -1);

runCase("", pin, "p", pinBytes, pin)
    .then(function () {
        return runCase("#key=" + qrKey, "", "q", null, "");
    })
    .then(runMegaFailure)
    .then(runMfaFailure)
    .then(function () {
        assert.strictEqual(pinBytes.length, 16);
        console.log("webos-lite QR/PIN direct transfer compatibility tests passed");
    })
    .catch(function (error) {
        console.error(error.stack || error.message);
        process.exitCode = 1;
    });
