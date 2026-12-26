"use strict";

var assert = require("assert");
var fs = require("fs");
var vm = require("vm");
var nodeCrypto = require("crypto");
var webcrypto = nodeCrypto.webcrypto;
var authScript = fs.readFileSync(__dirname + "/../mega-auth.js", "utf8");
var pairScript = fs.readFileSync(__dirname + "/../pair-crypto.js", "utf8");
var appScript = fs.readFileSync(__dirname + "/../app.js", "utf8");
var repositoryRsaSource = fs.readFileSync(__dirname + "/../../nodedec.js", "utf8");
var repositoryLoginSource = fs.readFileSync(__dirname + "/../../js/security.js", "utf8");
var email = "test@example.test";
var password = "fixture-password";
var userId = "abcdefghijk";
var masterKey = Buffer.alloc(16, 0x42);
var rsa = nodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048, publicExponent: 65537 });
var jwk = rsa.privateKey.export({ format: "jwk" });
var privateKey = serializePrivateKey([jwk.q, jwk.p, jwk.d, jwk.qi]);
var sessionPlain = Buffer.alloc(255, 0x5a);
var sidBytes;
var rawBlock;
var encryptedCsid;
var encryptedMasterKey;
var passwordKey;
var accountResult;

function fromBase64Url(value) {
    var normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    while (normalized.length % 4) { normalized += "="; }
    return Buffer.from(normalized, "base64");
}

function toBase64Url(value) {
    return Buffer.from(value).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function repeated(value, count) {
    var result = "";
    var i;
    for (i = 0; i < count; i++) { result += value; }
    return result;
}

function serializePrivateKey(parts) {
    var buffers = [];
    var i;
    for (i = 0; i < parts.length; i++) {
        var bytes = fromBase64Url(parts[i]);
        while (bytes.length > 1 && bytes[0] === 0) { bytes = bytes.slice(1); }
        var bits = (bytes.length - 1) * 8;
        var first = bytes[0];
        while (first) { bits++; first = first >>> 1; }
        var size = Buffer.alloc(2);
        size.writeUInt16BE(bits, 0);
        buffers.push(size, bytes);
    }
    var serialized = Buffer.concat(buffers);
    var padding = (16 - (serialized.length % 16)) % 16;
    return padding ? Buffer.concat([serialized, Buffer.alloc(padding)]) : serialized;
}

function aesEcbEncrypt(key, plaintext) {
    var cipher = nodeCrypto.createCipheriv("aes-128-ecb", key, null);
    cipher.setAutoPadding(false);
    return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}

function makeAuthHarness(ugResponse) {
    var requests = [];
    var browser = {
        crypto: webcrypto,
        atob: function (value) { return Buffer.from(value, "base64").toString("binary"); },
        btoa: function (value) { return Buffer.from(value, "binary").toString("base64"); },
        fetch: function (url, options) {
            var action = JSON.parse(options.body)[0];
            requests.push({ url: url, action: action });
            var response;
            if (action.a === "us0") { response = [{ v: 1 }]; }
            else if (action.a === "us") { response = [accountResult]; }
            else if (action.a === "ug") { response = ugResponse; }
            else { throw new Error("Unexpected MEGA API action: " + action.a); }
            return Promise.resolve({
                status: 200,
                ok: true,
                json: function () { return Promise.resolve(response); }
            });
        }
    };
    var context = {
        window: browser,
        Uint8Array: Uint8Array,
        Promise: Promise,
        JSON: JSON,
        encodeURIComponent: encodeURIComponent,
        decodeURIComponent: decodeURIComponent,
        escape: escape,
        unescape: unescape
    };
    vm.runInNewContext(authScript, context);
    vm.runInNewContext(pairScript, context);
    return { browser: browser, requests: requests };
}

function decryptFixtureWithRepositoryCode(ciphertext) {
    var match = /function crypto_rsadecrypt\(ciphertext, privkey\) \{[\s\S]*?\n\}/.exec(repositoryRsaSource);
    var rsaContext = {
        asmCrypto: {
            bytes_to_string: function (bytes) { return Buffer.from(bytes).toString("binary"); },
            RSA_RAW: {
                decrypt: function (input) {
                    return nodeCrypto.privateDecrypt({
                        key: rsa.privateKey,
                        padding: nodeCrypto.constants.RSA_NO_PADDING
                    }, Buffer.from(input, "binary"));
                }
            }
        },
        d: 0,
        srvlog2: function () {}
    };
    assert.ok(match, "the repository MEGA RSA session decoder must be present");
    vm.runInNewContext(match[0] + "\nthis.crypto_rsadecrypt = crypto_rsadecrypt;", rsaContext);
    return rsaContext.crypto_rsadecrypt(
        Buffer.concat([Buffer.from([8, 0]), ciphertext]).toString("binary"),
        [Buffer.alloc(256)]
    );
}

function runEndToEnd() {
    var harness = makeAuthHarness([{}]);
    return harness.browser.MegaLiteAuth.login(email, password, "").then(function (session) {
        var expectedSid = toBase64Url(sidBytes);
        var pin = "4829";
        var key = harness.browser.MegaLitePairCrypto.keyFromPin(pin);
        assert.strictEqual(session.sid, expectedSid);
        assert.strictEqual(expectedSid.length, 58,
            "MEGA encodes the first 43 decrypted session bytes as an unpadded base64url SID");
        assert.strictEqual(session.masterKey, toBase64Url(masterKey));
        assert.strictEqual(session.userId, userId);
        assert.strictEqual(session.email, email);
        assert.strictEqual(harness.requests.length, 3);
        assert.strictEqual(harness.requests[2].action.a, "ug");
        assert.ok(harness.requests[2].url.indexOf("&sid=" + encodeURIComponent(expectedSid)) !== -1);
        assert.strictEqual(harness.browser.MegaLiteAuth.isValidSessionId(expectedSid), true);
        assert.strictEqual(harness.browser.MegaLiteAuth.isValidSessionId(repeated("A", 43)), true);
        assert.strictEqual(harness.browser.MegaLiteAuth.isValidSessionId(repeated("A", 57)), false);
        assert.ok(appScript.indexOf("window.MegaLiteAuth.isValidSessionId(data.sid)") !== -1,
            "TV acceptance must use the tested MEGA session ID validator");
        return harness.browser.MegaLitePairCrypto.encryptSession(key, session).then(function (encrypted) {
            return harness.browser.MegaLitePairCrypto.decryptTransfer("p1." + encrypted, "", pin);
        });
    }).then(function (tvSession) {
        assert.strictEqual(tvSession.sid, toBase64Url(sidBytes));
        assert.strictEqual(harness.browser.MegaLiteAuth.isValidSessionId(tvSession.sid), true);
        assert.strictEqual(tvSession.masterKey, toBase64Url(masterKey));
        assert.strictEqual(tvSession.userId, userId);
        console.log("webos-lite MEGA login-to-TV session validation test passed");
    });
}

function runRejectedSession() {
    var harness = makeAuthHarness([-15]);
    return harness.browser.MegaLiteAuth.login(email, password, "").then(function () {
        throw new Error("MEGA must reject the invalid session during the phone-side ug check.");
    }, function (error) {
        assert.ok(/session \(error -15\)/.test(error.message), error.message);
        assert.strictEqual(error.pairStep, "Step 2/3 (MEGA session validation)");
    });
}

var legacyPasswordKey;
var temporaryAuth = makeAuthHarness([{}]).browser;
vm.runInNewContext(authScript, { window: temporaryAuth });
legacyPasswordKey = temporaryAuth.MegaLiteAuth._test.legacyPasswordKey(password);
passwordKey = Buffer.from(legacyPasswordKey);
encryptedMasterKey = aesEcbEncrypt(passwordKey, masterKey);
privateKey = aesEcbEncrypt(masterKey, privateKey);
sidBytes = Buffer.alloc(43, 0x33);
Buffer.from(userId, "ascii").copy(sessionPlain, 16);
sidBytes = sessionPlain.slice(0, 43);
rawBlock = Buffer.concat([Buffer.from([0]), sessionPlain]);
encryptedCsid = nodeCrypto.publicEncrypt({
    key: rsa.publicKey,
    padding: nodeCrypto.constants.RSA_NO_PADDING
}, rawBlock);
accountResult = {
    k: toBase64Url(encryptedMasterKey),
    privk: toBase64Url(privateKey),
    csid: toBase64Url(Buffer.concat([Buffer.from([8, 0]), encryptedCsid])),
    u: userId
};
assert.strictEqual(
    decryptFixtureWithRepositoryCode(fromBase64Url(accountResult.csid).slice(2)).slice(0, 255),
    sessionPlain.toString("binary"),
    "fixture csid must decode using the repository's MEGA crypto_rsadecrypt implementation"
);
assert.ok(
    repositoryLoginSource.indexOf("var decryptedSessionIdSubstring = decryptedSessionId.substr(0, 43);") !== -1,
    "the session ID fixture must match the production MEGA login extraction"
);

runEndToEnd().then(runRejectedSession).catch(function (error) {
    console.error(error.stack || error.message);
    process.exitCode = 1;
});
