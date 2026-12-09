const sequelize = require('../config/db.config');
const Cliente = require('../models/client.model');
const Estado = require('../models/estado.model');
const parametros = require('../utils/parametros');
const { aFechaLocal } = require('../utils/cobro.helper');
const { errorInterno } = require('../utils/http.helper');

const aBool = (v) => v === true || v === 1 || v === '1' || v === 'true';

// GET /api/parametros — cualquier usuario autenticado (facturas y morosos los usan)
exports.listar = async (req, res) => {
  try {
    await parametros.asegurar();
    res.json(parametros.listar());
  } catch (error) {
    errorInterno(res, 'Error al obtener parámetros', error);
  }
};

// PUT /api/parametros  { valores: { clave: valor, ... } }
exports.actualizar = async (req, res) => {
  try {
    const entrada = req.body?.valores;
    if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada)) {
      return res.status(400).json({ message: 'Envía los valores a guardar' });
    }
    const limpios = {};
    const errores = [];
    for (const [clave, valor] of Object.entries(entrada)) {
      const r = parametros.validar(clave, valor);
      if (r.error) errores.push(r.error); else limpios[clave] = r.valor;
    }
    if (errores.length) return res.status(400).json({ message: errores.join('. '), errores });
    if (!Object.keys(limpios).length) return res.status(400).json({ message: 'No hay cambios para guardar' });

    await parametros.guardar(limpios);
    res.json({ message: 'Parámetros guardados', parametros: parametros.listar() });
  } catch (error) {
    errorInterno(res, 'Error al guardar parámetros', error);
  }
};

// GET /api/parametros/estados
exports.listarEstados = async (req, res) => {
  try {
    const estados = await Estado.findAll({ order: [['ID', 'ASC']] });
    const conteo = await Cliente.findAll({
      attributes: ['EstadoID', [sequelize.fn('COUNT', sequelize.col('ID')), 'total']],
      group: ['EstadoID'], raw: true
    });
    const porEstado = Object.fromEntries(conteo.map(c => [c.EstadoID, Number(c.total)]));
    res.json(estados.map(e => ({ ...e.toJSON(), clientes: porEstado[e.ID] || 0 })));
  } catch (error) {
    errorInterno(res, 'Error al obtener estados', error);
  }
};

// PUT /api/parametros/estados/:id  { genera_cobro, exento_pago }
exports.actualizarEstado = async (req, res) => {
  try {
    const estado = await Estado.findByPk(req.params.id);
    if (!estado) return res.status(404).json({ message: 'Estado no encontrado' });

    const cambios = {};
    if ('genera_cobro' in req.body) cambios.genera_cobro = aBool(req.body.genera_cobro);
    if ('exento_pago' in req.body) cambios.exento_pago = aBool(req.body.exento_pago);
    if (!Object.keys(cambios).length) return res.status(400).json({ message: 'No hay cambios para guardar' });

    const genera = cambios.genera_cobro ?? estado.genera_cobro;
    const exento = cambios.exento_pago ?? estado.exento_pago;
    if (genera && exento) {
      return res.status(400).json({ message: 'Un estado no puede generar cobro y estar exento de pago a la vez' });
    }

    req.datosAnteriores = estado.toJSON();
    await estado.update(cambios);
    res.json({ message: 'Estado actualizado', estado });
  } catch (error) {
    errorInterno(res, 'Error al actualizar el estado', error);
  }
};

// GET /api/parametros/clientes — datos de corte de todos los clientes (liviano)
exports.listarClientesCorte = async (req, res) => {
  try {
    const clientes = await Cliente.findAll({
      attributes: ['ID', 'NombreCliente', 'ApellidoCliente', 'Cedula', 'FechaInstalacion',
        'dia_corte', 'dias_plazo_pago', 'fecha_inicio_cobro', 'EstadoID'],
      include: [{ model: Estado, as: 'estado', attributes: ['ID', 'Estado', 'Color', 'genera_cobro'] }],
      order: [['NombreCliente', 'ASC']]
    });
    res.json(clientes);
  } catch (error) {
    errorInterno(res, 'Error al obtener clientes', error);
  }
};

function validarCorte(body) {
  const datos = {};
  if ('dia_corte' in body) {
    const d = Number(body.dia_corte);
    if (!Number.isInteger(d) || d < 1 || d > 31) return { error: 'El día de corte debe estar entre 1 y 31' };
    datos.dia_corte = d;
  }
  if ('dias_plazo_pago' in body) {
    const p = Number(body.dias_plazo_pago);
    if (!Number.isInteger(p) || p < 1 || p > 120) return { error: 'El plazo de pago debe estar entre 1 y 120 días' };
    datos.dias_plazo_pago = p;
  }
  if ('fecha_inicio_cobro' in body) {
    const v = body.fecha_inicio_cobro;
    if (v === null || v === '') datos.fecha_inicio_cobro = null;
    else {
      const f = aFechaLocal(v);
      if (!f || !/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return { error: 'Fecha de inicio de cobro inválida' };
      datos.fecha_inicio_cobro = String(v);
    }
  }
  if (!Object.keys(datos).length) return { error: 'No hay cambios para guardar' };
  return { datos };
}

// PUT /api/parametros/clientes/:id  { dia_corte, dias_plazo_pago, fecha_inicio_cobro }
exports.actualizarClienteCorte = async (req, res) => {
  try {
    const cliente = await Cliente.findByPk(req.params.id, {
      attributes: ['ID', 'NombreCliente', 'ApellidoCliente', 'dia_corte', 'dias_plazo_pago', 'fecha_inicio_cobro']
    });
    if (!cliente) return res.status(404).json({ message: 'Cliente no encontrado' });

    const r = validarCorte(req.body || {});
    if (r.error) return res.status(400).json({ message: r.error });

    req.datosAnteriores = cliente.toJSON();
    await cliente.update(r.datos);
    res.json({ message: 'Datos de corte actualizados', cliente });
  } catch (error) {
    errorInterno(res, 'Error al actualizar el cliente', error);
  }
};

// POST /api/parametros/clientes/aplicar-plazo  { dias }
exports.aplicarPlazoATodos = async (req, res) => {
  try {
    const dias = Number(req.body?.dias);
    if (!Number.isInteger(dias) || dias < 1 || dias > 120) {
      return res.status(400).json({ message: 'El plazo debe estar entre 1 y 120 días' });
    }
    const [afectados] = await Cliente.update({ dias_plazo_pago: dias }, { where: {} });
    res.json({ message: `Plazo de ${dias} días aplicado a ${afectados} clientes`, afectados });
  } catch (error) {
    errorInterno(res, 'Error al aplicar el plazo', error);
  }
};

// POST /api/parametros/clientes/restablecer-corte — día de corte = día de instalación
exports.restablecerDiaCorte = async (req, res) => {
  try {
    const [resultado] = await sequelize.query(
      'UPDATE clientes SET dia_corte = DAY(FechaInstalacion) WHERE FechaInstalacion IS NOT NULL'
    );
    const afectados = resultado?.affectedRows ?? 0;
    res.json({ message: `Día de corte restablecido al día de instalación en ${afectados} clientes`, afectados });
  } catch (error) {
    errorInterno(res, 'Error al restablecer el día de corte', error);
  }
};
