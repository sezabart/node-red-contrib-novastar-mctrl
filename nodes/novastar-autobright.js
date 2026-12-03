'use strict';

module.exports = function (RED) {
  /**
   * Toggle the sender's hardware auto-brightness (it drives global brightness
   * from its own ambient sensor).
   *
   * msg.payload: true/false, "on"/"off", 1/0 — anything truthy-ish turns it on.
   */
  function NovastarAutobrightNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    const cfg = RED.nodes.getNode(config.device);

    node.on('input', async function (msg, send, done) {
      send = send || ((m) => node.send(m));
      done = done || ((err) => node.error(err, msg));

      if (!cfg) {
        done(new Error('no NovaStar device configured'));
        return;
      }

      const raw = msg.payload;
      const enabled =
        raw === true || raw === 1 || /^(on|true|1|enable|enabled)$/i.test(String(raw ?? '').trim());

      try {
        const device = await cfg.open();

        // Idempotent: a dashboard widget may replay its state on reconnect.
        // Never write unless the card actually needs to change.
        const current = await device.getAutoBrightness();
        if (current.enabled === enabled) {
          node.status({
            fill: current.enabled ? 'green' : 'grey',
            shape: 'dot',
            text: current.enabled ? 'auto on' : 'auto off',
          });
          send({ ...msg, topic: 'novastar/autobright', payload: current });
          done();
          return;
        }

        const result = await device.setAutoBrightness(enabled);
        node.status({
          fill: result.enabled ? 'green' : 'grey',
          shape: 'dot',
          text: result.enabled ? 'auto on' : 'auto off',
        });
        send({ ...msg, topic: 'novastar/autobright', payload: result });
        done();
      } catch (err) {
        node.status({ fill: 'red', shape: 'ring', text: err.message });
        done(err);
      }
    });
  }

  RED.nodes.registerType('novastar-autobright', NovastarAutobrightNode);
};
