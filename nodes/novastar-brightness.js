'use strict';

module.exports = function (RED) {
  /**
   * Sets (or reads) global brightness.
   *
   * msg.payload: 0-100 (percent), "75", { percent }, or { raw: 0-255 }
   * msg.topic 'get' forces a read.
   */
  function NovastarBrightnessNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    const cfg = RED.nodes.getNode(config.device);
    const mode = config.mode || 'set';

    node.on('input', async function (msg, send, done) {
      send = send || ((m) => node.send(m));
      done = done || ((err) => node.error(err, msg));

      if (!cfg) {
        done(new Error('no NovaStar device configured'));
        return;
      }

      const wantsRead = mode === 'get' || (mode === 'auto' && String(msg.topic).toLowerCase() === 'get');

      try {
        const device = await cfg.open();

        if (wantsRead) {
          const result = await device.getBrightness();
          node.status({ fill: 'green', shape: 'dot', text: `${result.percent}%` });
          send({ ...msg, topic: 'novastar/brightness', payload: result });
          done();
          return;
        }

        let target;
        const p = msg.payload;
        if (typeof p === 'number') target = p;
        else if (typeof p === 'string' && p.trim() !== '' && Number.isFinite(Number(p))) target = Number(p);
        else if (p && typeof p === 'object' && 'raw' in p) target = { raw: Number(p.raw) };
        else if (p && typeof p === 'object' && 'percent' in p) target = Number(p.percent);
        else {
          done(new Error('payload must be 0-100, "75", {percent} or {raw}'));
          return;
        }

        const result = await device.setBrightness(target);
        node.status({ fill: 'green', shape: 'dot', text: `${result.percent}%` });
        send({ ...msg, topic: 'novastar/brightness', payload: result });
        done();
      } catch (err) {
        node.status({ fill: 'red', shape: 'ring', text: err.message });
        done(err);
      }
    });
  }

  RED.nodes.registerType('novastar-brightness', NovastarBrightnessNode);
};
