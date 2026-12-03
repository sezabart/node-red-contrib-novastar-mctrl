# Deploying on the test device (node-red-host)

Node-RED 5 needs Node ≥ 22.9. Armbian ships Node 20, and `the display service`
runs on that system Node, so the upgrade is scoped to the `bart` user via nvm:

```bash
. "$HOME/.nvm/nvm.sh"
nvm install 24 && nvm alias default 24      # system /usr/bin/node stays 20
node -v                                     # v24.x
```

```bash
cd ~/.node-red
npm install node-red@5 @flowfuse/node-red-dashboard
npm install /home/bart/novastar             # our nodes
```

## Autostart (no root needed)

```bash
cp ~/novastar/deploy/start-node-red.sh ~/.node-red/start.sh
chmod +x ~/.node-red/start.sh

( crontab -l 2>/dev/null | grep -v start.sh
  echo "@reboot /bin/bash $HOME/.node-red/start.sh" ) | crontab -
```

`start.sh` sources nvm, waits for the CP210x bridge to enumerate, then execs
Node-RED in the foreground. `start.sh --stop` stops the instance (it matches on
the listening port, because the bin wrapper rewrites the process name).

Logs: `~/.node-red/node-red.log`.

A proper systemd unit (with `Restart=always`) is preferable once root is
available; the cron entry is the no-sudo stopgap.

## Dashboard

```
http://node-red-host:1880/dashboard/led-wall
```
