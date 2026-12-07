const { Op } = require('sequelize');
const sequelize = require('../config/db.config');
const Pago = require('../models/payment.model');
const Cliente = require('../models/client.model');
const MetodoDePago = require('../models/metodo_pago.model');
const Tarifa = require('../models/tarifa.model');
const PlanMB = require('../models/plan_mb.model');
const Sector = require('../models/sector.model');
const Estado = require('../models/estado.model');
const XLSX = require('xlsx');
const {
  MESES, numeroMes, normalizarMes, aFechaLocal, formatoISO, hoyLocal, clavePeriodo
} = require('../utils/cobro.helper');
const { errorInterno } = require('../utils/http.helper');

const ANO_MINIMO = 2016;
const MONTO_MAXIMO = 10000000;

class ErrorValidacion extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function validarFechaPago(valor) {
  const fecha = aFechaLocal(valor) || (valor ? null : hoyLocal());
  if (!fecha) throw new ErrorValidacion(400, 'La fecha de pago no es válida (use AAAA-MM-DD).');
  if (fecha > hoyLocal()) throw new ErrorValidacion(400, 'La fecha de pago no puede ser futura.');
  if (fecha.getFullYear() < ANO_MINIMO) throw new ErrorValidacion(400, 'La fecha de pago es demasiado antigua.');
  return formatoISO(fecha);
}

function validarPeriodo(mesTexto, anoValor) {
  const mes = normalizarMes(mesTexto);
  if (!mes) throw new ErrorValidacion(400, `El mes "${mesTexto ?? ''}" no es válido.`);
  const ano = parseInt(anoValor, 10);
  const anoMax = new Date().getFullYear() + 1;
  if (!Number.isInteger(ano) || ano < ANO_MINIMO || ano > anoMax) {
    throw new ErrorValidacion(400, `El año debe estar entre ${ANO_MINIMO} y ${anoMax}.`);
  }
  return { Mes: mes, Ano: ano, clave: clavePeriodo(ano, numeroMes(mes)) };
}

function validarMonto(valor) {
  const monto = Number(valor);
  if (!Number.isFinite(monto) || monto <= 0) throw new ErrorValidacion(400, 'El monto debe ser mayor a 0.');
  if (monto > MONTO_MAXIMO) throw new ErrorValidacion(400, 'El monto es demasiado alto. Verifica el valor.');
  return Math.round(monto * 100) / 100;
}

/** Busca pagos ya registrados para esos periodos (cliente + mes + año). */
async function periodosYaPagados(clienteId, periodos, transaction, excluirPagoId) {
  const where = {
    ClienteID: clienteId,
    Ano: { [Op.in]: [...new Set(periodos.map(p => p.Ano))] }
  };
  if (excluirPagoId) where.ID = { [Op.ne]: excluirPagoId };
  const existentes = await Pago.findAll({ attributes: ['ID', 'Mes', 'Ano'], where, transaction, raw: true });
  const claves = new Set(periodos.map(p => p.clave));
  return existentes.filter(p => {
    const m = numeroMes(p.Mes);
    return m && claves.has(clavePeriodo(p.Ano, m));
  });
}

function responderError(res, error, mensaje) {
  if (error instanceof ErrorValidacion) {
    return res.status(error.status).json({ message: error.message, ...error.extra });
  }
  return errorInterno(res, mensaje, error);
}

/**
 * ✅ Registrar pago(s).
 * Body: { ClienteID, FechaPago, Metodo_de_PagoID, Monto?, Mes, Ano }
 *   o, para pagar varios meses a la vez: { ..., periodos: [{ Mes, Ano }, ...] }
 * Monto es el valor de CADA mes (por defecto, la tarifa del cliente).
 */
exports.addPayment = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { ClienteID, FechaPago, Monto, Metodo_de_PagoID } = req.body;
    const clienteId = parseInt(ClienteID, 10);
    if (!Number.isInteger(clienteId)) throw new ErrorValidacion(400, 'El cliente es obligatorio.');

    const periodosEntrada = Array.isArray(req.body.periodos) && req.body.periodos.length
      ? req.body.periodos
      : [{ Mes: req.body.Mes, Ano: req.body.Ano }];
    if (periodosEntrada.length > 24) throw new ErrorValidacion(400, 'Máximo 24 meses por registro.');

    const periodos = periodosEntrada.map(p => validarPeriodo(p.Mes, p.Ano));
    const repetidosEnSolicitud = periodos.filter((p, i) => periodos.findIndex(q => q.clave === p.clave) !== i);
    if (repetidosEnSolicitud.length) {
      throw new ErrorValidacion(400, `El mes ${repetidosEnSolicitud[0].Mes} ${repetidosEnSolicitud[0].Ano} está repetido.`);
    }
    const fechaPago = validarFechaPago(FechaPago);

    // Bloquea la fila del cliente: dos registros simultáneos no pueden pagar el mismo mes
    const cliente = await Cliente.findByPk(clienteId, {
      include: [
        { model: Tarifa, as: 'tarifa' },
        { model: PlanMB, as: 'plan', attributes: ['id', 'nombre', 'velocidad'] },
        { model: Estado, as: 'estado', attributes: ['Estado', 'exento_pago'] }
      ],
      transaction: t,
      lock: t.LOCK.UPDATE
    });
    if (!cliente) throw new ErrorValidacion(404, 'Cliente no encontrado.');

    if (cliente.estado?.exento_pago) {
      throw new ErrorValidacion(409, `El cliente está en estado "${cliente.estado.Estado}" y no paga mensualidad.`);
    }

    const metodo = await MetodoDePago.findByPk(Metodo_de_PagoID, { transaction: t });
    if (!metodo) throw new ErrorValidacion(400, 'Selecciona un método de pago válido.');

    const tarifa = parseFloat(cliente.tarifa?.valor) || 0;
    const monto = validarMonto(Monto !== undefined && Monto !== null && Monto !== '' ? Monto : tarifa);

    // No se puede pagar un mes anterior al de instalación
    const inst = aFechaLocal(cliente.FechaInstalacion);
    if (inst) {
      const claveInst = clavePeriodo(inst.getFullYear(), inst.getMonth() + 1);
      const anterior = periodos.find(p => p.clave < claveInst);
      if (anterior) {
        throw new ErrorValidacion(400, `${anterior.Mes} ${anterior.Ano} es anterior a la instalación del cliente.`);
      }
    }

    const duplicados = await periodosYaPagados(clienteId, periodos, t);
    if (duplicados.length) {
      const lista = duplicados.map(d => `${normalizarMes(d.Mes)} ${d.Ano}`).join(', ');
      throw new ErrorValidacion(409, `Ya existe un pago registrado para ${lista}.`, { duplicados });
    }

    const historico = {
      plan_mb_id: cliente.plan_mb_id || null,
      tarifa_id: cliente.tarifa_id || null,
      velocidad_contratada: cliente.plan?.velocidad || null
    };

    const creados = [];
    for (const p of periodos.sort((a, b) => a.clave - b.clave)) {
      creados.push(await Pago.create({
        ClienteID: clienteId,
        FechaPago: fechaPago,
        Mes: p.Mes,
        Ano: p.Ano,
        Monto: monto,
        Metodo_de_PagoID: metodo.ID,
        ...historico
      }, { transaction: t }));
    }

    await t.commit();
    res.status(201).json({
      message: creados.length === 1
        ? `Pago de ${creados[0].Mes} ${creados[0].Ano} registrado correctamente`
        : `${creados.length} meses registrados correctamente`,
      payment: creados[0],
      payments: creados
    });
  } catch (error) {
    await t.rollback().catch(() => {});
    // Si existe el índice único en BD, también se traduce a un mensaje claro
    if (error?.name === 'SequelizeUniqueConstraintError') {
      return res.status(409).json({ message: 'Ese mes ya está pagado para este cliente.' });
    }
    responderError(res, error, 'Error al agregar pago');
  }
};

// Obtener los métodos de pago
exports.getMetodosPago = async (req, res) => {
  try {
    const metodos = await MetodoDePago.findAll();
    res.json(metodos);
  } catch (error) {
    errorInterno(res, 'Error al obtener métodos de pago', error);
  }
};

const INCLUDES_PAGO = [
  { model: MetodoDePago, as: 'metodoPago', attributes: ['ID', 'Metodo'] },
  { model: PlanMB, as: 'planHistorico', attributes: ['id', 'nombre', 'velocidad'] },
  { model: Tarifa, as: 'tarifaHistorica', attributes: ['id', 'valor'] }
];

// ✅ Obtener pagos de un cliente con información histórica
exports.getPagosCliente = async (req, res) => {
  try {
    const clienteId = parseInt(req.params.clienteID, 10);
    if (!Number.isInteger(clienteId)) {
      return res.status(400).json({ message: 'El ID del cliente es requerido' });
    }
    const where = { ClienteID: clienteId };
    const ano = parseInt(req.query.ano, 10);
    if (Number.isInteger(ano)) where.Ano = ano;

    const pagos = await Pago.findAll({
      where,
      include: INCLUDES_PAGO,
      order: [['Ano', 'DESC'], [sequelize.literal('periodo_mes'), 'DESC'], ['ID', 'DESC']]
    });
    res.json(pagos);
  } catch (error) {
    errorInterno(res, 'Error al obtener pagos del cliente', error);
  }
};

// ✅ Obtener pagos (paginado: ?page=1&limit=100, ?ano=2026)
exports.getAllPagos = async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit, 10) || 500, 2000);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const where = {};
    const ano = parseInt(req.query.ano, 10);
    if (Number.isInteger(ano)) where.Ano = ano;

    const pagos = await Pago.findAll({
      where,
      include: [
        { model: Cliente, as: 'cliente', attributes: ['ID', 'NombreCliente', 'ApellidoCliente', 'Cedula'] },
        ...INCLUDES_PAGO
      ],
      order: [['FechaPago', 'DESC'], ['ID', 'DESC']],
      limit,
      offset: (page - 1) * limit
    });
    res.json(pagos);
  } catch (error) {
    errorInterno(res, 'Error al obtener los pagos', error);
  }
};

// ✅ Actualizar pago (con las mismas validaciones que al crear)
exports.updatePayment = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const pago = await Pago.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!pago) throw new ErrorValidacion(404, 'Pago no encontrado.');

    const { FechaPago, Mes, Ano, Monto, Metodo_de_PagoID } = req.body;
    const cambios = {};

    if (FechaPago !== undefined) cambios.FechaPago = validarFechaPago(FechaPago);
    if (Monto !== undefined && Monto !== null && Monto !== '') cambios.Monto = validarMonto(Monto);
    if (Metodo_de_PagoID !== undefined) {
      const metodo = await MetodoDePago.findByPk(Metodo_de_PagoID, { transaction: t });
      if (!metodo) throw new ErrorValidacion(400, 'Selecciona un método de pago válido.');
      cambios.Metodo_de_PagoID = metodo.ID;
    }

    if (Mes !== undefined || Ano !== undefined) {
      const periodo = validarPeriodo(Mes ?? pago.Mes, Ano ?? pago.Ano);
      const duplicados = await periodosYaPagados(pago.ClienteID, [periodo], t, pago.ID);
      if (duplicados.length) {
        throw new ErrorValidacion(409, `Ya existe otro pago para ${periodo.Mes} ${periodo.Ano} (pago #${duplicados[0].ID}).`);
      }
      cambios.Mes = periodo.Mes;
      cambios.Ano = periodo.Ano;
    }

    // plan_mb_id, tarifa_id y velocidad_contratada son históricos: no se modifican
    req.datosAnteriores = pago.toJSON();
    await pago.update(cambios, { transaction: t });
    await t.commit();

    res.json({ message: 'Pago actualizado correctamente', payment: pago });
  } catch (error) {
    await t.rollback().catch(() => {});
    if (error?.name === 'SequelizeUniqueConstraintError') {
      return res.status(409).json({ message: 'Ese mes ya está pagado para este cliente.' });
    }
    responderError(res, error, 'Error al actualizar pago');
  }
};

// Eliminar pago
exports.deletePayment = async (req, res) => {
  try {
    const pago = await Pago.findByPk(req.params.id);
    if (!pago) return res.status(404).json({ message: 'Pago no encontrado' });

    req.datosAnteriores = pago.toJSON();
    await pago.destroy();
    res.json({ message: 'Pago eliminado correctamente' });
  } catch (error) {
    errorInterno(res, 'Error al eliminar pago', error);
  }
};

/** Suma de pagos por mes de un año, en una sola consulta. Devuelve 12 números. */
async function ingresosPorMes(anio) {
  const filas = await Pago.findAll({
    // periodo_mes es una columna calculada en BD (no se define en el modelo para que Sequelize nunca la escriba)
    attributes: [[sequelize.col('periodo_mes'), 'periodo_mes'], [sequelize.fn('SUM', sequelize.col('Monto')), 'total']],
    where: { Ano: anio },
    group: [sequelize.col('periodo_mes')],
    raw: true
  });
  const totales = new Array(12).fill(0);
  for (const f of filas) {
    if (f.periodo_mes >= 1 && f.periodo_mes <= 12) totales[f.periodo_mes - 1] = parseFloat(f.total) || 0;
  }
  return totales;
}
exports.ingresosPorMes = ingresosPorMes;

function leerAnio(req) {
  const anio = parseInt(req.query.anio ?? req.query.ano, 10);
  return Number.isInteger(anio) && anio >= ANO_MINIMO && anio <= 2100 ? anio : new Date().getFullYear();
}

// ✅ Ingresos mensuales de un año
exports.getMonthlyIncome = async (req, res) => {
  try {
    const anio = leerAnio(req);
    const totales = await ingresosPorMes(anio);
    res.json(MESES.map((Mes, i) => ({ Mes, anio, total: totales[i] })));
  } catch (error) {
    errorInterno(res, 'Error al obtener ingresos mensuales', error);
  }
};

/**
 * Ingresos esperados por mes: suma de tarifas de los clientes que generan cobro
 * (excluye convenio, retirados, etc.) instalados a más tardar al final de cada mes.
 * Una sola consulta.
 */
async function calcularIngresosEsperados(anio) {
  const clientes = await Cliente.findAll({
    attributes: ['FechaInstalacion'],
    include: [
      { model: Estado, as: 'estado', attributes: [], where: { genera_cobro: true }, required: true },
      { model: Tarifa, as: 'tarifa', attributes: ['valor'], required: true }
    ],
    raw: true,
    nest: true
  });

  return MESES.map((mes, i) => {
    const finMes = new Date(anio, i + 1, 0);
    let total = 0;
    let cantidad = 0;
    for (const c of clientes) {
      const inst = aFechaLocal(c.FechaInstalacion);
      if (inst && inst <= finMes) {
        total += parseFloat(c.tarifa?.valor) || 0;
        cantidad++;
      }
    }
    return { mes, numeroMes: i + 1, anio, totalEsperado: total, cantidadClientes: cantidad };
  });
}
exports.calcularIngresosEsperados = calcularIngresosEsperados;

// ✅ Endpoint que el dashboard ya usaba y no existía: /api/pagos/ingresos-esperados
exports.getIngresosEsperados = async (req, res) => {
  try {
    res.json(await calcularIngresosEsperados(leerAnio(req)));
  } catch (error) {
    errorInterno(res, 'Error al calcular ingresos esperados', error);
  }
};

// ✅ Reporte de clientes con pagos anuales en Excel
exports.generarReporteClientesPagos = async (req, res) => {
  try {
    const anio = leerAnio(req);

    const [clientes, pagos] = await Promise.all([
      Cliente.findAll({
        include: [
          { model: PlanMB, as: 'plan', attributes: ['id', 'nombre', 'velocidad'] },
          { model: Tarifa, as: 'tarifa', attributes: ['id', 'valor'] },
          { model: Sector, as: 'sector', attributes: ['id', 'nombre'] },
          { model: Estado, as: 'estado', attributes: ['ID', 'Estado'] }
        ],
        order: [['NombreCliente', 'ASC'], ['ApellidoCliente', 'ASC']]
      }),
      Pago.findAll({
        where: { Ano: anio },
        include: [{ model: PlanMB, as: 'planHistorico', attributes: ['nombre'] }],
        attributes: ['ClienteID', 'Mes', 'Monto', 'velocidad_contratada']
      })
    ]);

    // Índice cliente -> mes -> pago (evita recorrer todos los pagos por cada celda)
    const indice = new Map();
    for (const p of pagos) {
      const m = numeroMes(p.Mes);
      if (!m) continue;
      if (!indice.has(p.ClienteID)) indice.set(p.ClienteID, new Map());
      indice.get(p.ClienteID).set(m, p);
    }

    const filas = [['Nombre', 'Apellido', 'CC', 'Plan MB', 'Tarifa', 'Teléfono', 'Ubicación', 'Sector', 'Estado', ...MESES]];
    for (const c of clientes) {
      const fila = [
        c.NombreCliente || '',
        c.ApellidoCliente || '',
        c.Cedula || '',
        c.plan?.nombre || 'Sin plan',
        c.tarifa ? Number(c.tarifa.valor) : 0,
        c.Telefono || '',
        c.Ubicacion || '',
        c.sector?.nombre || 'Sin sector',
        c.estado?.Estado || 'Sin estado'
      ];
      const pagosCliente = indice.get(c.ID);
      for (let m = 1; m <= 12; m++) {
        const p = pagosCliente?.get(m);
        if (p) {
          let texto = `$${parseFloat(p.Monto).toLocaleString('es-CO')}`;
          if (p.planHistorico?.nombre) texto += ` (${p.planHistorico.nombre})`;
          if (p.velocidad_contratada) texto += ` ${p.velocidad_contratada}`;
          fila.push(texto);
        } else {
          fila.push('No ha pagado aún');
        }
      }
      filas.push(fila);
    }

    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.aoa_to_sheet(filas);
    worksheet['!cols'] = [20, 20, 15, 18, 12, 15, 30, 15, 12, ...MESES.map(() => 20)].map(wch => ({ wch }));
    XLSX.utils.book_append_sheet(workbook, worksheet, `Pagos ${anio}`);
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

    const nombreArchivo = `reporte_clientes_pagos_${anio}_${formatoISO(new Date())}.xlsx`;
    res.setHeader('Content-Disposition', `attachment; filename="${nombreArchivo}"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Length', buffer.length);
    res.send(buffer);
  } catch (error) {
    errorInterno(res, 'Error al generar reporte', error);
  }
};
