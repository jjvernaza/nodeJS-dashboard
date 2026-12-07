/**
 * Responde un error 500 sin filtrar detalles internos (SQL, rutas, stack)
 * fuera de desarrollo. El detalle completo queda en el log del servidor.
 */
function errorInterno(res, mensaje, error) {
  console.error(`❌ ${mensaje}:`, error);
  const body = { message: mensaje };
  if (process.env.NODE_ENV === 'development') {
    body.error = error?.message;
  }
  return res.status(500).json(body);
}

module.exports = { errorInterno };
