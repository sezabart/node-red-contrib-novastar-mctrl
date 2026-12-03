'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/** Minimal Node-RED runtime stub, enough to construct the nodes. */
function fakeRed() {
  const types = {};
  return {
    types,
    nodes: {
      registerType(name, ctor) {
        types[name] = ctor;
      },
      createNode(instance, config) {
        Object.assign(instance, {
          id: 'test-node',
          name: config && config.name,
          on() {},
          send() {},
          error() {},
          warn() {},
          log() {},
          status() {},
          debug() {},
        });
      },
      getNode() {
        return null;
      },
    },
  };
}

const NODE_FILES = [
  'novastar-config',
  'novastar-status',
  'novastar-brightness',
  'novastar-display',
  'novastar-autobright',
];

test('node modules register themselves', () => {
  const RED = fakeRed();
  for (const file of NODE_FILES) {
    // eslint-disable-next-line global-require, import/no-dynamic-require
    require(`../nodes/${file}.js`)(RED);
  }
  assert.deepEqual(Object.keys(RED.types).sort(), [...NODE_FILES].sort());
});

test('config node constructs and exposes open()', () => {
  const RED = fakeRed();
  require('../nodes/novastar-config.js')(RED);
  const ConfigNode = RED.types['novastar-config'];
  const node = new ConfigNode({ name: 'wall', path: 'auto', ports: 2 });

  assert.equal(node.ports, 2);
  assert.equal(typeof node.open, 'function');
  assert.equal(node.device, null);
});

test('status node constructs and falls back gracefully without a device', () => {
  const RED = fakeRed();
  require('../nodes/novastar-status.js')(RED);
  const StatusNode = RED.types['novastar-status'];
  const node = new StatusNode({ interval: 0 });
  assert.equal(typeof node.on, 'function');
});

test('editor html exists and declares every node', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'nodes', 'novastar.html'), 'utf8');
  for (const name of NODE_FILES) {
    assert.match(html, new RegExp(`registerType\\('${name}'`), `missing ${name}`);
    assert.match(html, new RegExp(`data-template-name="${name}"`), `missing template ${name}`);
  }
});
