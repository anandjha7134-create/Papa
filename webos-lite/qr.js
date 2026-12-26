(function () {
    "use strict";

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

    function generator(degree) {
        var result = [1];
        var root = 1;
        var i;
        var j;
        for (i = 0; i < degree; i++) {
            var next = [];
            for (j = 0; j <= result.length; j++) { next[j] = 0; }
            for (j = 0; j < result.length; j++) {
                next[j] ^= result[j];
                next[j + 1] ^= multiply(result[j], root);
            }
            result = next;
            root = multiply(root, 2);
        }
        return result;
    }

    function remainder(data, degree) {
        var divisor = generator(degree);
        var result = data.slice();
        var i;
        var j;
        for (i = 0; i < degree; i++) { result.push(0); }
        for (i = 0; i < data.length; i++) {
            var factor = result[i];
            if (!factor) { continue; }
            for (j = 0; j < divisor.length; j++) {
                result[i + j] ^= multiply(divisor[j], factor);
            }
        }
        return result.slice(data.length);
    }

    function bits(value, length) {
        var result = [];
        var i;
        for (i = length - 1; i >= 0; i--) { result.push((value >>> i) & 1); }
        return result;
    }

    function utf8(text) {
        var encoded = unescape(encodeURIComponent(text));
        var result = [];
        var i;
        for (i = 0; i < encoded.length; i++) { result.push(encoded.charCodeAt(i)); }
        return result;
    }

    function makeCodewords(payload) {
        var version;
        var config;
        var dataBits = [];
        var totalData;
        var lengthBits;
        var i;
        var data = [];
        var blocks = [];
        var eccBlocks = [];
        var result = [];

        for (version = 1; version < BLOCKS.length; version++) {
            lengthBits = version < 10 ? 8 : 16;
            totalData = BLOCKS[version].data.reduce(function (sum, count) { return sum + count; }, 0);
            if (4 + lengthBits + payload.length * 8 <= totalData * 8) { break; }
        }
        if (version >= BLOCKS.length) { throw new Error("The pairing URL is too long for a QR code."); }
        config = BLOCKS[version];
        dataBits = dataBits.concat(bits(4, 4), bits(payload.length, lengthBits));
        for (i = 0; i < payload.length; i++) { dataBits = dataBits.concat(bits(payload[i], 8)); }
        totalData = config.data.reduce(function (sum, count) { return sum + count; }, 0);
        dataBits = dataBits.concat(bits(0, Math.min(4, totalData * 8 - dataBits.length)));
        while (dataBits.length % 8) { dataBits.push(0); }
        for (i = 0; i < dataBits.length; i += 8) {
            data.push(dataBits.slice(i, i + 8).reduce(function (value, bit) { return (value << 1) | bit; }, 0));
        }
        for (i = 0; data.length < totalData; i++) { data.push(i % 2 ? 0x11 : 0xec); }

        var offset = 0;
        for (i = 0; i < config.data.length; i++) {
            blocks.push(data.slice(offset, offset + config.data[i]));
            offset += config.data[i];
            eccBlocks.push(remainder(blocks[i], config.ecc));
        }
        for (i = 0; i < Math.max.apply(Math, config.data); i++) {
            blocks.forEach(function (block) {
                if (i < block.length) { result.push(block[i]); }
            });
        }
        for (i = 0; i < config.ecc; i++) {
            eccBlocks.forEach(function (block) { result.push(block[i]); });
        }
        return { version: version, words: result };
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

    function maskBit(pattern, row, col) {
        if (pattern === 0) { return (row + col) % 2 === 0; }
        if (pattern === 1) { return row % 2 === 0; }
        if (pattern === 2) { return col % 3 === 0; }
        if (pattern === 3) { return (row + col) % 3 === 0; }
        if (pattern === 4) { return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0; }
        if (pattern === 5) { return row * col % 2 + row * col % 3 === 0; }
        if (pattern === 6) { return (row * col % 2 + row * col % 3) % 2 === 0; }
        return ((row + col) % 2 + row * col % 3) % 2 === 0;
    }

    function buildMatrix(version, words, pattern) {
        var size = version * 4 + 17;
        var matrix = [];
        var fixed = [];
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
        var row;
        var col;

        for (row = 0; row < size; row++) {
            matrix[row] = [];
            fixed[row] = [];
            for (col = 0; col < size; col++) {
                matrix[row][col] = false;
                fixed[row][col] = false;
            }
        }
        function set(y, x, value) {
            if (y < 0 || x < 0 || y >= size || x >= size) { return; }
            matrix[y][x] = !!value;
            fixed[y][x] = true;
        }
        function finder(top, left) {
            var y;
            var x;
            for (y = -1; y <= 7; y++) {
                for (x = -1; x <= 7; x++) {
                    set(top + y, left + x,
                        y >= 0 && y <= 6 && x >= 0 && x <= 6 &&
                        (y === 0 || y === 6 || x === 0 || x === 6 ||
                            (y >= 2 && y <= 4 && x >= 2 && x <= 4)));
                }
            }
        }
        finder(0, 0);
        finder(0, size - 7);
        finder(size - 7, 0);
        for (row = 8; row < size - 8; row++) {
            if (!fixed[6][row]) { set(6, row, row % 2 === 0); }
            if (!fixed[row][6]) { set(row, 6, row % 2 === 0); }
        }
        for (row = 0; row < align.length; row++) {
            for (col = 0; col < align.length; col++) {
                var centerY = align[row];
                var centerX = align[col];
                if ((centerY === 6 && (centerX === 6 || centerX === size - 7)) ||
                        (centerY === size - 7 && centerX === 6)) { continue; }
                var dy;
                var dx;
                for (dy = -2; dy <= 2; dy++) {
                    for (dx = -2; dx <= 2; dx++) {
                        set(centerY + dy, centerX + dx, Math.max(Math.abs(dy), Math.abs(dx)) !== 1);
                    }
                }
            }
        }
        var format = (1 << 3) | pattern;
        format = ((format << 10) | bch(format << 10, 0x537)) ^ 0x5412;
        for (row = 0; row <= 5; row++) { set(row, 8, (format >>> row) & 1); }
        set(7, 8, (format >>> 6) & 1);
        set(8, 8, (format >>> 7) & 1);
        set(8, 7, (format >>> 8) & 1);
        for (row = 9; row < 15; row++) { set(8, 14 - row, (format >>> row) & 1); }
        for (row = 0; row < 8; row++) { set(8, size - 1 - row, (format >>> row) & 1); }
        for (row = 8; row < 15; row++) { set(size - 15 + row, 8, (format >>> row) & 1); }
        set(size - 8, 8, true);
        if (version >= 7) {
            var versionInfo = (version << 12) | bch(version << 12, 0x1f25);
            for (row = 0; row < 18; row++) {
                var versionBit = (versionInfo >>> row) & 1;
                var a = size - 11 + row % 3;
                var b = Math.floor(row / 3);
                set(b, a, versionBit);
                set(a, b, versionBit);
            }
        }
        var stream = [];
        words.forEach(function (word) { stream = stream.concat(bits(word, 8)); });
        var index = 0;
        var upward = true;
        for (col = size - 1; col > 0; col -= 2) {
            if (col === 6) { col--; }
            for (var step = 0; step < size; step++) {
                row = upward ? size - 1 - step : step;
                for (var side = 0; side < 2; side++) {
                    var x = col - side;
                    if (!fixed[row][x]) {
                        var value = index < stream.length ? stream[index++] : 0;
                        matrix[row][x] = !!(value ^ (maskBit(pattern, row, x) ? 1 : 0));
                    }
                }
            }
            upward = !upward;
        }
        return matrix;
    }

    function linePenalty(line) {
        var score = 0;
        var runColor = line[0];
        var runLength = 1;
        var i;
        function hasFourWhiteBefore(index) {
            return index >= 4 && !line[index - 1] && !line[index - 2] &&
                !line[index - 3] && !line[index - 4];
        }
        function hasFourWhiteAfter(index) {
            var j;
            if (index + 4 >= line.length) { return false; }
            for (j = 1; j <= 4; j++) { if (line[index + j]) { return false; } }
            return true;
        }
        for (i = 1; i <= line.length; i++) {
            if (i < line.length && line[i] === runColor) { runLength++; }
            else {
                if (runLength >= 5) { score += 3 + runLength - 5; }
                runColor = line[i];
                runLength = 1;
            }
        }
        for (i = 0; i + 6 < line.length; i++) {
            if (line[i] && !line[i + 1] && line[i + 2] && line[i + 3] &&
                    line[i + 4] && !line[i + 5] && line[i + 6] &&
                    (hasFourWhiteBefore(i) || hasFourWhiteAfter(i + 6))) { score += 40; }
        }
        return score;
    }

    function penalty(matrix) {
        var size = matrix.length;
        var score = 0;
        var dark = 0;
        var row;
        var col;
        var line;
        for (row = 0; row < size; row++) {
            line = matrix[row];
            score += linePenalty(line);
            for (col = 0; col < size; col++) {
                if (line[col]) { dark++; }
                if (row < size - 1 && col < size - 1 &&
                        line[col] === line[col + 1] &&
                        line[col] === matrix[row + 1][col] &&
                        line[col] === matrix[row + 1][col + 1]) { score += 3; }
            }
        }
        for (col = 0; col < size; col++) {
            line = [];
            for (row = 0; row < size; row++) { line.push(matrix[row][col]); }
            score += linePenalty(line);
        }
        score += Math.floor(Math.abs(dark * 100 / (size * size) - 50) / 5) * 10;
        return score;
    }

    function encode(text) {
        var encoded = makeCodewords(utf8(text));
        var best = null;
        var bestScore = Infinity;
        var pattern;
        for (pattern = 0; pattern < 8; pattern++) {
            var candidate = buildMatrix(encoded.version, encoded.words, pattern);
            var score = penalty(candidate);
            if (score < bestScore) {
                best = candidate;
                bestScore = score;
            }
        }
        return best;
    }

    function draw(canvas, text) {
        var matrix = encode(text);
        var context = canvas.getContext("2d");
        var size = matrix.length;
        var modules = size + 8;
        var scale = Math.floor(Math.min(canvas.width, canvas.height) / modules);
        var offsetX = Math.floor((canvas.width - scale * modules) / 2);
        var offsetY = Math.floor((canvas.height - scale * modules) / 2);
        var row;
        var col;
        context.fillStyle = "#FFFFFF";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = "#000000";
        for (row = 0; row < size; row++) {
            for (col = 0; col < size; col++) {
                if (matrix[row][col]) {
                    context.fillRect(offsetX + (col + 4) * scale, offsetY + (row + 4) * scale, scale, scale);
                }
            }
        }
        return matrix;
    }

    window.MegaLiteQR = { draw: draw, encode: encode };
}());
