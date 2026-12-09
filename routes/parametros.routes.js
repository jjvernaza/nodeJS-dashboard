const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/parametros.controller');
const authMiddleware = require('../middlewares/auth.middleware');
const { checkPermission } = require('../middlewares/permission.middleware');
const { auditMiddleware } = require('../middlewares/auditoria.middleware');

router.use(authMiddleware);

// Lectura: cualquier usuario autenticado (facturas y morosos usan estos valores)
router.get('/', ctrl.listar);

router.put('/',
  checkPermission(['parametros.editar']),
  auditMiddleware('PARAMETROS', (req) => {
    const claves = Object.keys(req.body?.valores || {});
    return `Parámetros actualizados: ${claves.map(c => `${c}=${req.body.valores[c]}`).join(', ')}`.slice(0, 500);
  }),
  ctrl.actualizar
);

router.get('/estados', checkPermission(['parametros.leer', 'parametros.editar']), ctrl.listarEstados);

router.put('/estados/:id',
  checkPermission(['parametros.editar']),
  auditMiddleware('PARAMETROS', (req) =>
    `Estado ID ${req.params.id}: genera_cobro=${req.body?.genera_cobro ?? '-'}, exento_pago=${req.body?.exento_pago ?? '-'}`),
  ctrl.actualizarEstado
);

router.get('/clientes', checkPermission(['parametros.leer', 'parametros.editar']), ctrl.listarClientesCorte);

router.put('/clientes/:id',
  checkPermission(['parametros.editar']),
  auditMiddleware('PARAMETROS', (req) => {
    const b = req.body || {};
    return `Corte cliente ID ${req.params.id}: dia_corte=${b.dia_corte ?? '-'}, plazo=${b.dias_plazo_pago ?? '-'}, inicio=${b.fecha_inicio_cobro ?? '-'}`;
  }),
  ctrl.actualizarClienteCorte
);

router.post('/clientes/aplicar-plazo',
  checkPermission(['parametros.editar']),
  auditMiddleware('PARAMETROS', (req) => `Plazo de ${req.body?.dias} días aplicado a todos los clientes`),
  ctrl.aplicarPlazoATodos
);

router.post('/clientes/restablecer-corte',
  checkPermission(['parametros.editar']),
  auditMiddleware('PARAMETROS', () => 'Día de corte restablecido al día de instalación en todos los clientes'),
  ctrl.restablecerDiaCorte
);

module.exports = router;
