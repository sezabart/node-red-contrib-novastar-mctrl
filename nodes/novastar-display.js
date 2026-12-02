'use strict';

module.exports = function (RED) {
  /**
   * Display control: test patterns, blackout, freeze.
   *
   * msg.payload:
   *   "red" | "green" | ... | "normal"      -> internal test pattern
   *   "blackout" | "blackout off"           -> output off / normal
   *   "freeze" | "unfreeze"
   *   { pattern: "white" } | { blackout: true } | { freeze: false }
   */
  function NovastarDisplayNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    const cfg = RED.nodes.getNode(config.device);
    const { TestPattern } = require('../src');

    node.on('input', async function (msg, send, done) {
      send = send || ((m) => node.send(m));
      done = done || ((err) => node.error(err, msg));

      if (!cfg) {
        done(new Error('no NovaStar device configured'));
        return;
      }

      const p = msg.payload;
      try {
        const device = await cfg.open();
        let result;

        if (p && typeof p === 'object') {
          if ('pattern' in p) result = await device.setTestPattern(p.pattern);
          else if ('blackout' in p) result = await device.blackout(Boolean(p.blackout));
          else if ('freeze' in p) result = await device.freeze(Boolean(p.freeze));
          else throw new Error('object payload needs pattern / blackout / freeze');
        } else {
          const key = String(p ?? '').toLowerCase().trim();
          if (key === 'blackout') result = await device.blackout(true);
          else if (key === 'blackout off' || key === 'normal display') result = await device.blackout(false);
          else if (key === 'freeze') result = await device.freeze(true);
          else if (key === 'unfreeze') result = await device.freeze(false);
          else if (key in TestPattern) result = await device.setTestPattern(key);
          else
            throw new Error(
              `unknown display command "${key}". Try: ${Object.keys(TestPattern).join(', ')}, blackout, freeze`,
            );
        }

        node.status({ fill: 'green', shape: 'dot', text: String(p) });
        send({ ...msg, topic: 'novastar/display', payload: result });
        done();
      } catch (err) {
        node.status({ fill: 'red', shape: 'ring', text: err.message });
        done(err);
      }
    });
  }

  RED.nodes.registerType('novastar-display', NovastarDisplayNode);
};
