'use strict';

module.exports = function (RED) {
  const { NovastarDevice } = require('../src');

  /**
   * Shared connection to one sending card. Every node in a flow references
   * this config node, so the serial port is opened once (only one process may
   * hold a serial port, which matters when NovaLCT is also around).
   */
  function NovastarConfigNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    node.path = String(config.path || 'auto').trim();
    node.host = String(config.host || '').trim();
    node.baudRate = config.baudRate ? Number(config.baudRate) : undefined;
    node.ports = config.ports ? Number(config.ports) : 2;
    node.model = config.model || undefined;
    node.pitchMm = config.pitchMm ? Number(config.pitchMm) : null;
    node.orientation = config.orientation || null;

    node.device = null;
    node.opening = null;

    node.open = function open() {
      if (node.device) return Promise.resolve(node.device);
      if (!node.opening) {
        node.opening = NovastarDevice.open({
          path: node.path && node.path !== 'auto' ? node.path : undefined,
          host: node.host || undefined,
          baudRate: node.baudRate,
          ports: node.ports,
          model: node.model,
          pitchMm: node.pitchMm,
          orientation: node.orientation,
        })
          .then((device) => {
            node.device = device;
            node.opening = null;
            node.log(`connected: ${device.transport.path} @ ${device.info.baudRate} baud`);
            return device;
          })
          .catch((err) => {
            node.opening = null;
            throw err;
          });
      }
      return node.opening;
    };

    node.on('close', async function (done) {
      try {
        const device = node.device || (node.opening ? await node.opening.catch(() => null) : null);
        if (device) await device.close();
      } catch (err) {
        node.warn(`close failed: ${err.message}`);
      }
      node.device = null;
      done();
    });
  }

  RED.nodes.registerType('novastar-config', NovastarConfigNode);
};
