"use strict";

var assert = require("assert");
var fs = require("fs");
var vm = require("vm");
var qrContext = { window: {} };
var BLOCKS = [
    null,
    { data: [19], ecc: 7 },
    { data: [34], ecc: 10 },
    { data: [55], ecc: 15 },
    { data: [80], ecc: 20 },
    { data: [108], ecc: 26 },
    { data: [68, 68], ecc: 18 },
    { data: [78, 78], ecc: 20 },
    { data: [97, 97], ecc: 24 },
    { data: [116, 116], ecc: 30 },
    { data: [68, 68, 69, 69], ecc: 18 }
];

vm.runInNewContext(fs.readFileSync(__dirname + "/../qr.js", "utf8"), qrContext);

function multiply(left, right) {
    var result = 0;
    while (right) {
        if (right & 1) { result ^= left; }
        left <<= 1;
        if (left & 256) { left ^= 0x11d; }
        right >>>= 1;
    }
    return result;
}

function fixedModules(version) {
    var size = version * 4 + 17;
    var fixed = [];
    var row;
    var col;
    var align = [
        [],
        [],
        [6, 18],
        [6, 22],
        [6, 26],
        [6, 30],
        [6, 34],
        [6, 22, 38],
        [6, 24, 42],
        [6, 26, 46],
        [6, 28, 50]
    ][version];
    for (row = 0; row < size; row++) {
        fixed[row] = [];
        for (col = 0; col < size; col++) { fixed[row][col] = false; }
    }
    function set(y, x) {
        if (y >= 0 && x >= 0 && y < size && x < size) { fixed[y][x] = true; }
    }
    function finder(top, left) {
        var y;
        var x;
        for (y = -1; y <= 7; y++) {
            for (x = -1; x <= 7; x++) { set(top + y, left + x); }
        }
    }
    finder(0, 0);
    finder(0, size - 7);
    finder(size - 7, 0);
    for (row = 8; row < size - 8; row++) {
        set(6, row);
        set(row, 6);
    }
    for (row = 0; row < align.length; row++) {
        for (col = 0; col < align.length; col++) {
            var y = align[row];
            var x = align[col];
            if ((y === 6 && (x === 6 || x === size - 7)) || (y === size - 7 && x === 6)) { continue; }
            var dy;
            var dx;
            for (dy = -2; dy <= 2; dy++) {
                for (dx = -2; dx <= 2; dx++) { set(y + dy, x + dx); }
            }
        }
    }
    for (row = 0; row <= 5; row++) { set(row, 8); }
    set(7, 8);
    set(8, 8);
    set(8, 7);
    for (row = 9; row < 15; row++) { set(8, 14 - row); }
    for (row = 0; row < 8; row++) { set(8, size - 1 - row); }
    for (row = 8; row < 15; row++) { set(size - 15 + row, 8); }
    set(size - 8, 8);
    if (version >= 7) {
        for (row = 0; row < 18; row++) {
            set(Math.floor(row / 3), size - 11 + row % 3);
            set(size - 11 + row % 3, Math.floor(row / 3));
        }
    }
    return fixed;
}

function bitsToNumber(bits) {
    return bits.reduce(function (value, bit) { return (value << 1) | bit; }, 0);
}

function bch(value, polynomial) {
    var top;
    var polynomialTop;
    while (value) {
        top = 31 - Math.clz32(value);
        polynomialTop = 31 - Math.clz32(polynomial);
        if (top < polynomialTop) { break; }
        value ^= polynomial << (top - polynomialTop);
    }
    return value;
}

function repeatCharacter(character, count) {
    var result = "";
    var i;
    for (i = 0; i < count; i++) { result += character; }
    return result;
}

function readBit(matrix, fixed, pattern, index) {
    var size = matrix.length;
    var col;
    var row;
    var upward = true;
    var bit = 0;
    for (col = size - 1; col > 0; col -= 2) {
        if (col === 6) { col--; }
        for (var step = 0; step < size; step++) {
            row = upward ? size - 1 - step : step;
            for (var side = 0; side < 2; side++) {
                var x = col - side;
                if (!fixed[row][x]) {
                    if (bit === index) {
                        var masked = (pattern === 0 ? (row + x) % 2 === 0 :
                            pattern === 1 ? row % 2 === 0 :
                            pattern === 2 ? x % 3 === 0 :
                            pattern === 3 ? (row + x) % 3 === 0 :
                            pattern === 4 ? (Math.floor(row / 2) + Math.floor(x / 3)) % 2 === 0 :
                            pattern === 5 ? (row * x) % 2 + (row * x) % 3 === 0 :
                            pattern === 6 ? ((row * x) % 2 + (row * x) % 3) % 2 === 0 :
                                ((row + x) % 2 + (row * x) % 3) % 2 === 0);
                        return (matrix[row][x] ? 1 : 0) ^ (masked ? 1 : 0);
                    }
                    bit++;
                }
            }
        }
        upward = !upward;
    }
    throw new Error("QR payload ended before requested bit");
}

function readWords(matrix, version, pattern, byteCount) {
    var fixed = fixedModules(version);
    var result = [];
    var i;
    for (i = 0; i < byteCount; i++) {
        var value = 0;
        var bit;
        for (bit = 0; bit < 8; bit++) {
            value = (value << 1) | readBit(matrix, fixed, pattern, i * 8 + bit);
        }
        result.push(value);
    }
    return result;
}

function formatInfo(matrix) {
    var rawBits = [];
    var i;
    for (i = 0; i <= 5; i++) { rawBits.push(matrix[i][8] ? 1 : 0); }
    rawBits.push(matrix[7][8] ? 1 : 0);
    rawBits.push(matrix[8][8] ? 1 : 0);
    rawBits.push(matrix[8][7] ? 1 : 0);
    for (i = 9; i < 15; i++) { rawBits.push(matrix[8][14 - i] ? 1 : 0); }
    return rawBits.reduce(function (value, bit, index) {
        return value | (bit << index);
    }, 0) ^ 0x5412;
}

function decodeUrl(matrix) {
    var size = matrix.length;
    var version = (size - 17) / 4;
    var format = formatInfo(matrix);
    var levelAndMask = format >>> 10;
    var pattern = levelAndMask & 7;
    assert.strictEqual(format & 1023, bch(levelAndMask << 10, 0x537), "format BCH bits must validate");
    if (version >= 7) {
        var versionBits = 0;
        var versionBit;
        for (versionBit = 0; versionBit < 18; versionBit++) {
            var versionY = Math.floor(versionBit / 3);
            var versionX = size - 11 + versionBit % 3;
            versionBits |= (matrix[versionY][versionX] ? 1 : 0) << versionBit;
        }
        assert.strictEqual(versionBits >>> 12, version, "version information must match the matrix size");
        assert.strictEqual(versionBits & 4095, bch(version << 12, 0x1f25), "version BCH bits must validate");
    }
    var config = BLOCKS[version];
    var totalData = config.data.reduce(function (sum, count) { return sum + count; }, 0);
    var totalWords = totalData + config.data.length * config.ecc;
    var words = readWords(matrix, version, pattern, totalWords);
    var blocks = [];
    var dataBlocks = [];
    var eccBlocks = [];
    var offset = 0;
    var i;
    var maxData = Math.max.apply(Math, config.data);
    var blockCount = config.data.length;
    for (i = 0; i < blockCount; i++) {
        blocks[i] = [];
        dataBlocks[i] = [];
        eccBlocks[i] = [];
    }
    for (i = 0; i < maxData; i++) {
        var b;
        for (b = 0; b < blockCount; b++) {
            if (i < config.data[b]) { blocks[b].push(words[offset++]); }
        }
    }
    for (i = 0; i < config.ecc; i++) {
        for (b = 0; b < blockCount; b++) { blocks[b].push(words[offset++]); }
    }
    assert.strictEqual(offset, totalWords);
    blocks.forEach(function (block, blockIndex) {
        var root = 1;
        var syndromeIndex;
        for (syndromeIndex = 0; syndromeIndex < config.ecc; syndromeIndex++) {
            var syndrome = block.reduce(function (value, word) {
                return multiply(value, root) ^ word;
            }, 0);
            assert.strictEqual(syndrome, 0, "Reed-Solomon parity must validate (version " +
                version + ", mask " + pattern + ", block " + blockIndex + ", syndrome " + syndromeIndex + ")");
            root = multiply(root, 2);
        }
        dataBlocks[blockIndex] = block.slice(0, config.data[blockIndex]);
        eccBlocks[blockIndex] = block.slice(config.data[blockIndex]);
    });
    var data = [];
    dataBlocks.forEach(function (block) { data = data.concat(block); });
    function readDataBits(start, length) {
        var value = 0;
        var bit;
        for (bit = 0; bit < length; bit++) {
            value = (value << 1) | ((data[Math.floor((start + bit) / 8)] >> (7 - (start + bit) % 8)) & 1);
        }
        return value;
    }
    assert.strictEqual(levelAndMask >>> 3, 1, "format bits must identify level L");
    var bitOffset = 0;
    assert.strictEqual(readDataBits(bitOffset, 4), 4, "payload must use byte mode");
    bitOffset += 4;
    var countLength = version < 10 ? 8 : 16;
    var count = readDataBits(bitOffset, countLength);
    bitOffset += countLength;
    var bytes = [];
    for (i = 0; i < count; i++) {
        bytes.push(readDataBits(bitOffset, 8));
        bitOffset += 8;
    }
    return String.fromCharCode.apply(null, bytes);
}

var pairingUrl = "https://anandjha7134-create.github.io/Papa/webos-lite/pair.html#topic=mega-tv-pair-1234567890abcdef&key=000102030405060708090a0b0c0d0e0f";
var matrix = qrContext.window.MegaLiteQR.encode(pairingUrl);
var recovered = decodeUrl(matrix);
assert.strictEqual(recovered, pairingUrl);
assert.ok(recovered.indexOf("anandjha7134-create.github.io/Papa") !== -1);
assert.ok(matrix.length >= 21 && matrix.length <= 57);
[
    { text: "1234567890", version: 1 },
    { text: repeatCharacter("A", 20), version: 2 },
    { text: repeatCharacter("A", 40), version: 3 },
    { text: repeatCharacter("A", 60), version: 4 },
    { text: repeatCharacter("B", 100), version: 5 },
    { text: repeatCharacter("C", 120), version: 6 },
    { text: repeatCharacter("D", 160), version: 8 },
    { text: repeatCharacter("E", 220), version: 9 },
    { text: repeatCharacter("F", 260), version: 10 }
].forEach(function (testCase) {
    var testMatrix = qrContext.window.MegaLiteQR.encode(testCase.text);
    assert.strictEqual(testMatrix.length, testCase.version * 4 + 17);
    try { assert.strictEqual(decodeUrl(testMatrix), testCase.text); }
    catch (error) {
        error.message = "QR version " + testCase.version + ": " + error.message;
        throw error;
    }
});

var draws = [];
var drawStyles = [];
var canvas = {
    width: 240,
    height: 240,
    getContext: function () {
        return {
            fillRect: function (x, y, width, height) {
                draws.push([x, y, width, height]);
                drawStyles.push(this.color);
            },
            set fillStyle(value) { this.color = value; }
        };
    }
};
qrContext.window.MegaLiteQR.draw(canvas, pairingUrl);
assert.ok(draws.length > 1, "the QR should be drawn to the canvas");
assert.ok(draws.every(function (rect) { return rect[2] > 0 && rect[3] > 0; }));
assert.deepStrictEqual(draws[0], [0, 0, canvas.width, canvas.height]);
assert.strictEqual(drawStyles[0], "#FFFFFF");
assert.ok(drawStyles.slice(1).every(function (color) { return color === "#000000"; }));
var scale = Math.floor(canvas.width / (matrix.length + 8));
var offset = Math.floor((canvas.width - scale * (matrix.length + 8)) / 2);
var darkRects = draws.slice(1);
assert.ok(darkRects.every(function (rect) {
    return rect[0] >= offset + 4 * scale && rect[1] >= offset + 4 * scale &&
        rect[0] + rect[2] <= canvas.width - offset - 4 * scale &&
        rect[1] + rect[3] <= canvas.height - offset - 4 * scale;
}));
console.log("webos-lite QR matrix decode and Reed-Solomon validation passed");
