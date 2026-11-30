// Mini Program sources are CommonJS even when a developer's parent directory is ESM.
// Limit this test-process hook to this repository; do not alter application/package config.
const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..') + path.sep;
const original = Module._extensions['.js'];
Module._extensions['.js'] = function load(module, filename) {
  if (filename.startsWith(root) && !filename.includes(path.sep + 'node_modules' + path.sep)) {
    module._compile(fs.readFileSync(filename, 'utf8'), filename);
  } else original(module, filename);
};
