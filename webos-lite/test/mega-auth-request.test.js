"use strict";

var assert = require("assert");
var fs = require("fs");
var vm = require("vm");
var fetchCalls = [];
var xhrCalls = [];
var challengeToken = Buffer.alloc(48, 7).toString("base64").replace(/=+$/, "");
var browser = {
    location: { hostname: "anandjha7134-create.github.io" },
    btoa: function (value) { return Buffer.from(value, "binary").toString("base64"); },
    atob: function (value) { return Buffer.from(value, "base64").toString("binary"); },
    setTimeout: setTimeout,
    crypto: {
        subtle: {
            digest: function () {
                var result = new Uint8Array(32);
                return Promise.resolve(result.buffer);
            }
        }
    },
    fetch: function (url, options) {
        fetchCalls.push({ url: url, options: options });
        if (fetchCalls.length === 1) {
            return Promise.resolve({
                status: 402,
                headers: { get: function (name) {
                    assert.strictEqual(name, "X-Hashcash");
                    return "1:0:reserved:" + challengeToken;
                } }
            });
        }
        if (fetchCalls.length === 2) {
            return Promise.resolve({
                status: 200,
                ok: true,
                json: function () { return Promise.resolve([{ ok: true }]); }
            });
        }
        return Promise.reject(new Error("Simulated fetch network/CORS failure."));
    },
    XMLHttpRequest: function () {
        this.headers = {};
        this.open = function (method, url, isAsync) {
            this.method = method;
            this.url = url;
            this.asynchronous = isAsync;
        };
        this.setRequestHeader = function (name, value) { this.headers[name] = value; };
        this.send = function (body) {
            xhrCalls.push({
                method: this.method,
                url: this.url,
                asynchronous: this.asynchronous,
                headers: this.headers,
                body: body
            });
            this.status = 200;
            this.readyState = 4;
            this.responseText = '[{"fallback":true}]';
            this.onreadystatechange();
        };
    }
};
var context = { window: browser };
vm.runInNewContext(fs.readFileSync(__dirname + "/../mega-auth.js", "utf8"), context);
var auth = browser.MegaLiteAuth._test;
var apiUrl = auth.apiUrl("");
assert.ok(/^https:\/\/g\.api\.mega\.co\.nz\/cs\?id=/.test(apiUrl));
assert.ok(apiUrl.indexOf("&v=3&lang=en&domain=meganz") !== -1);

auth.requestJson(apiUrl, "[]", "", 0).then(function (response) {
    assert.strictEqual(response[0].ok, true);
    assert.strictEqual(fetchCalls.length, 2);
    assert.strictEqual(fetchCalls[0].options.headers["Content-Type"], "text/plain;charset=UTF-8");
    assert.strictEqual(Object.prototype.hasOwnProperty.call(fetchCalls[0].options.headers, "X-Hashcash"), false);
    assert.ok(fetchCalls[1].options.headers["X-Hashcash"]);
    return auth.requestJson(apiUrl, "[]", "", 0);
}).then(function (response) {
    assert.strictEqual(response[0].fallback, true);
    assert.strictEqual(xhrCalls.length, 1);
    assert.strictEqual(xhrCalls[0].headers["Content-Type"], "text/plain;charset=UTF-8");
    assert.strictEqual(Object.prototype.hasOwnProperty.call(xhrCalls[0].headers, "X-Hashcash"), false);
    var errorCode;
    browser.fetch = function () {
        return Promise.resolve({
            status: 200,
            ok: true,
            json: function () { return Promise.resolve([errorCode]); }
        });
    };
    function verifyError(code, expected) {
        errorCode = code;
        return browser.MegaLiteAuth.request({ a: "us0", user: "user@example.test" }).then(function () {
            throw new Error("MEGA error " + code + " should be surfaced.");
        }, function (error) {
            assert.ok(error.message.indexOf(expected) !== -1, error.message);
        });
    }
    return verifyError(-9, "Invalid MEGA email or password")
        .then(function () { return verifyError(-16, "account is blocked"); })
        .then(function () { return verifyError(-26, "two-factor code"); });
}).then(function () {
    console.log("webos-lite MEGA CORS, XHR fallback, and API error tests passed");
}).catch(function (error) {
    console.error(error.stack || error.message);
    process.exitCode = 1;
});
