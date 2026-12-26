"use strict";

var assert = require("assert");
var fs = require("fs");
var vm = require("vm");
var timeoutCount = 0;
var digestCount = 0;
var browser = {
    btoa: function (value) { return Buffer.from(value, "binary").toString("base64"); },
    atob: function (value) { return Buffer.from(value, "base64").toString("binary"); },
    setTimeout: function (callback, delay) {
        assert.strictEqual(delay, 0);
        timeoutCount++;
        return setTimeout(callback, delay);
    },
    crypto: {
        subtle: {
            digest: function () {
                var digest = new Uint8Array(32);
                digestCount++;
                new DataView(digest.buffer).setUint32(0, digestCount === 1 ? 0xffffffff : 0);
                return Promise.resolve(digest.buffer);
            }
        }
    }
};
var context = { window: browser };
vm.runInNewContext(fs.readFileSync(__dirname + "/../mega-auth.js", "utf8"), context);
var token = Buffer.alloc(48, 7).toString("base64").replace(/=+$/, "");

context.window.MegaLiteAuth._test.hashcashProof("1:0:reserved:" + token).then(function (proof) {
    assert.strictEqual(proof.split(":").length, 3);
    assert.strictEqual(digestCount, 2);
    assert.strictEqual(timeoutCount, 1, "failed Hashcash attempts should yield with setTimeout");
    console.log("webos-lite Hashcash yield test passed");
}).catch(function (error) {
    console.error(error.message);
    process.exitCode = 1;
});
