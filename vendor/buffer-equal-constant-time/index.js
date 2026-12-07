'use strict';
/**
 * Reemplazo de `buffer-equal-constant-time@1.0.1` (dependencia de jsonwebtoken -> jws -> jwa).
 * El paquete original usa `SlowBuffer`, que no existe en Node 26+, y el backend
 * no podía arrancar. Misma API, implementada con crypto.timingSafeEqual.
 */
const { Buffer } = require('buffer');
const { timingSafeEqual } = require('crypto');

function bufferEq(a, b) {
  if (!Buffer.isBuffer(a) || !Buffer.isBuffer(b)) return false;
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// API original: permitía instalar `Buffer.prototype.equal`; aquí no se modifica Buffer
bufferEq.install = function () {};
bufferEq.restore = function () {};

module.exports = bufferEq;
