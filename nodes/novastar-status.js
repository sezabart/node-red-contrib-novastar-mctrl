'use strict';

module.exports = function (RED) {
  /**
   * Reads controller + port + receiving-card status and emits it as
   * msg.payload. Can poll on an interval and/or be triggered by an input.
   */
  function NovastarStatusNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    const cfg = RED.nodes.getNode(config.device);
    const interval = Number(config.interval || 0);

    async function publish(msg) {
      if (!cfg) {
        node.error('no NovaStar device configured', msg);
        return;
      }
      try {
        node.status({ fill: 'blue', shape: 'dot', text: 'reading…' });
        const device = await cfg.open();
        const status = await device.getStatus({ ports: cfg.ports });

        const bright = status.brightness ? `${status.brightness.percent}%` : '?';
        const size = status.screen.width ? `${status.screen.width}x${status.screen.height}` : '?';
        node.status({
          fill: status.ok ? 'green' : 'yellow',
          shape: 'dot',
          text: `${bright} · ${size}`,
        });

        const card = status.ports.find((p) => p.present) || {};
        const metrics = {
          brightness: status.brightness ? status.brightness.percent : null,
          temperature: card.temperatureC ?? null,
          voltage: card.voltageV ?? null,
          lux: status.light && status.light.valid ? status.light.lux : null,
        };

        node.send({
          ...(msg || {}),
          topic: (msg && msg.topic) || 'novastar/status',
          payload: status,
          metrics,
        });
      } catch (err) {
        node.status({ fill: 'red', shape: 'ring', text: err.message });
        node.error(err, msg);
      }
    }

    let timer = null;
    if (interval > 0) {
      timer = setInterval(() => publish({}), interval * 1000);
      publish({});
    }

    node.on('input', (msg) => publish(msg));
    node.on('close', () => {
      if (timer) clearInterval(timer);
    });
  }

  RED.nodes.registerType('novastar-status', NovastarStatusNode);
};
