"use strict";

var assert = require("assert");
var fs = require("fs");
var vm = require("vm");
var webcrypto = require("crypto").webcrypto;
var script = fs.readFileSync(__dirname + "/../pair.js", "utf8");
var cryptoScript = fs.readFileSync(__dirname + "/../pair-crypto.js", "utf8");
var appScript = fs.readFileSync(__dirname + "/../app.js", "utf8");

function makeHarness(hash, pin, relayStatus, loginError) {
    var elements = {};
    var request;
    var statusValues = [];
    var ids = ["pairForm", "status", "pairPin", "email", "password", "mfa", "submitPair", "mfaWrap"];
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
            request = { url: url, options: options };
            return Promise.resolve({ ok: !relayStatus || relayStatus === 200, status: relayStatus || 200 });
        },
        history: { replaceState: function () {} }
    };
    var context = {
        window: browser,
        document: { getElementById: function (id) { return elements[id]; } },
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
        request: function () { return request; },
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

function runCase(hash, pin, topic, key) {
    var harness = makeHarness(hash, pin);
    return harness.submit().then(function () {
        var request = harness.request();
        assert.strictEqual(request.url, "https://ntfy.sh/" + topic);
        assert.strictEqual(request.options.method, "POST");
        assert.strictEqual(request.options.body, JSON.stringify(JSON.parse(request.options.body)));
        assert.strictEqual(Object.prototype.hasOwnProperty.call(request.options, "headers"), false,
            "ntfy publish must not set custom headers");
        assert.strictEqual(harness.elements.status.textContent, "Encrypted session sent to the TV. You can close this page.");
        assert.ok(harness.statuses.indexOf("Step 1/3: Connecting to MEGA...") !== -1);
        assert.ok(harness.statuses.indexOf("Step 2/3: Solving security challenge & deriving keys...") !== -1);
        assert.ok(harness.statuses.indexOf("Step 3/3: Sending encrypted session to TV...") !== -1);
        var ntfyMessage = JSON.parse(request.options.body);
        return harness.browser.MegaLitePairCrypto.decryptSession(ntfyMessage, key).then(function (decoded) {
            assert.strictEqual(decoded.email, "user@example.test");
            assert.strictEqual(decoded.userId, "user-handle");
            assert.strictEqual(decoded.masterKey, "AAAAAAAAAAAAAAAAAAAAAA");
            assert.strictEqual(decoded.sid, repeated("A", 43));
        });
    });
}

function runRelayFailure() {
    var harness = makeHarness("", "4829", 503);
    return harness.submit().then(function () {
        throw new Error("The relay failure should be reported.");
    }, function (error) {
        assert.ok(/^Step 3\/3 \(ntfy relay\) failed: HTTP 503:/.test(error.message), error.message);
    });
}

function runMegaFailure() {
    var error = new Error("MEGA API request failed (HTTP 503).");
    error.httpStatus = 503;
    error.pairStep = "Step 1/3 (MEGA API)";
    var harness = makeHarness("", "4829", 200, error);
    return harness.submit().then(function () {
        throw new Error("The MEGA failure should be reported.");
    }, function (failure) {
        assert.ok(/^Step 1\/3 \(MEGA API\) failed: MEGA API request failed \(HTTP 503\)/.test(failure.message), failure.message);
    });
}

var pin = "4829";
var pinBytes = expectedPinKey(pin);
var pinKeyBase64 = Buffer.from(pinBytes).toString("base64").replace(/=+$/, "");
var qrKey = "000102030405060708090a0b0c0d0e0f";
var qrBytes = Buffer.from(qrKey, "hex");

assert.strictEqual(appScript.indexOf("window.MegaLitePairCrypto.keyFromPin(state.pin)") !== -1, true);
assert.strictEqual(appScript.indexOf("window.MegaLitePairCrypto.decryptSession(value, keyBytes)") !== -1, true);

runCase("", pin, "mega-tv-pin-" + pin, pinBytes)
    .then(function () {
        return runCase("#topic=mega-tv-pair-1234567890abcdef&key=" + qrKey,
            "", "mega-tv-pair-1234567890abcdef", qrBytes);
    })
    .then(runMegaFailure)
    .then(runRelayFailure)
    .then(function () {
        assert.strictEqual(pinKeyBase64.length, 22);
        console.log("webos-lite QR/PIN publish-to-TV decryption tests passed");
    })
    .catch(function (error) {
        console.error(error.stack || error.message);
        process.exitCode = 1;
    });
