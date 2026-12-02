'use strict';

/**
 * Known sending-card profiles. Only the things we can act on live here:
 * how many output ports the card has, and the serial link parameters.
 *
 * The CP210x USB-UART bridge (10c4:ea60) is used by the whole MCTRL family,
 * so a USB descriptor alone cannot tell a 300 from a 600.
 */
const MODELS = Object.freeze({
  MCTRL300: {
    name: 'MCTRL300',
    ports: 2,
    baudRate: 115200,
    usb: { vendorId: '10c4', productId: 'ea60' },
  },
  MCTRL600: {
    name: 'MCTRL600',
    ports: 6,
    // NovaLCT talks 1 Mbaud to these; 1048576 is the exact rate (2^20), not 1e6.
    baudRate: 1048576,
    usb: { vendorId: '10c4', productId: 'ea60' },
  },
  MCTRL660: {
    name: 'MCTRL660',
    ports: 6,
    baudRate: 115200,
    usb: { vendorId: '10c4', productId: 'ea60' },
  },
});

const UNKNOWN = Object.freeze({ name: 'unknown', ports: 2, baudRate: 115200 });

function model(name) {
  if (!name) return UNKNOWN;
  return MODELS[String(name).toUpperCase()] || UNKNOWN;
}

module.exports = { MODELS, model };
