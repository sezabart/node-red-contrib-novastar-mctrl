'use strict';

const protocol = require('./protocol');
const { NovastarDevice, NovastarError } = require('./device');
const { MODELS, model } = require('./models');
const { SerialTransport } = require('./transport/serial');
const { TcpTransport } = require('./transport/tcp');

module.exports = {
  NovastarDevice,
  NovastarError,
  SerialTransport,
  TcpTransport,
  ...protocol,
  MODELS,
  model,
};
