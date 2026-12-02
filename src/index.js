'use strict';

const protocol = require('./protocol');
const { NovastarDevice, NovastarError } = require('./device');
const { MODELS, model } = require('./models');

module.exports = {
  NovastarDevice,
  NovastarError,
  ...protocol,
  MODELS,
  model,
};
