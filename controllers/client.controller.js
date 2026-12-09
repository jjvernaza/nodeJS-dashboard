const { Op } = require('sequelize');
const sequelize = require('../config/db.config');
const Cliente = require('../models/client.model');
const Pago = require('../models/payment.model');
const TipoServicio = require('../models/service_type.model');
const Estado = require('../models/estado.model');
const Plan = require('../models/plan_mb.model');
const Sector = require('../models/sector.model');
const Tarifa = require('../models/tarifa.model');
const XLSX = require('xlsx');
const { calcularEstadoCuenta, aFechaLocal, formatoISO, plazoPorDefecto } = require('../utils/cobro.helper');
const { errorInterno } = require('../utils/http.helper');

// Campos que el frontend puede escribir en un cliente (evita que se envíen ID u otros)
const CAMPOS_EDITABLES = [
  'NombreCliente', 'ApellidoCliente', 'plan_mb_id', 'FechaInstalacion', 'EstadoID',
  'tarifa_id', 'sector_id', 'IPAddress', 'Telefono', 'Ubicacion', 'Cedula', 'TipoServicioID',
  'dia_corte', 'dias_plazo_pago', 'fecha_inicio_cobro'
];

const INCLUDES_CLIENTE = [
  { model: Estado, as: 'estado', attributes: ['ID', 'Estado', 'Color', 'genera_cobro', 'exento_pago'], required: false },
  { model: TipoServicio, as: 'tipoServicio', attributes: ['ID', 'Tipo'], required: false },
  { model: Plan, as: 'plan', attributes: ['id', 'nombre', 'velocidad'], required: false },
  { model: Sector, as: 'sector', attributes: ['id', 'nombre', 'descripcion'], required: false },
  { model: Tarifa, as: 'tarifa', attributes: ['id', 'valor'], required: false }
];

function pick(obj, campos) {
  const out = {};
  for (const c of campos) {
    if (obj[c] !== undefined) out[c] = obj[c] === '' ? null : obj[c];
  }
  return out;
}

function limpiarTexto(v) {
  return typeof v === 'string' ? v.trim() : v;
}

/**
 * Valida y normaliza los datos de cobro de un cliente.
 * Devuelve un mensaje de error o null.
 */
function validarDatosCobro(datos) {
  if (datos.FechaInstalacion !== undefined && datos.FechaInstalacion !== null) {
    const f = aFechaLocal(datos.FechaInstalacion);
    if (!f) return 'La fecha de instalación no es válida (use AAAA-MM-DD).';
    if (f > new Date()) return 'La fecha de instalación no puede ser futura.';
    datos.FechaInstalacion = formatoISO(f);
  }
  if (datos.dia_corte !== undefined && datos.dia_corte !== null) {
    const d = Number(datos.dia_corte);
    if (!Number.isInteger(d) || d < 1 || d > 31) return 'El día de corte debe estar entre 1 y 31.';
    datos.dia_corte = d;
  }
  if (datos.dias_plazo_pago !== undefined && datos.dias_plazo_pago !== null) {
    const p = Number(datos.dias_plazo_pago);
    if (!Number.isInteger(p) || p < 1 || p > 120) return 'Los días de plazo deben estar entre 1 y 120.';
    datos.dias_plazo_pago = p;
  }
  if (datos.fecha_inicio_cobro) {
    const f = aFechaLocal(datos.fecha_inicio_cobro);
    if (!f) return 'La fecha de inicio de cobro no es válida (use AAAA-MM-DD).';
    datos.fecha_inicio_cobro = formatoISO(f);
  }
  if (datos.Cedula !== undefined && datos.Cedula !== null && !/^[0-9A-Za-z.-]{4,20}$/.test(String(datos.Cedula).trim())) {
    return 'La cédula solo puede tener números, letras, puntos o guiones (4 a 20 caracteres).';
  }
  if (datos.Telefono !== undefined && datos.Telefono !== null && !/^[0-9+\s()-]{7,20}$/.test(String(datos.Telefono).trim())) {
    return 'El teléfono no es válido.';
  }
  return null;
}

/** Verifica que existan las relaciones enviadas. Devuelve mensaje de error o null. */
async function validarRelaciones(datos) {
  const checks = [
    ['EstadoID', Estado, 'estado'],
    ['TipoServicioID', TipoServicio, 'tipo de servicio'],
    ['plan_mb_id', Plan, 'plan'],
    ['sector_id', Sector, 'sector'],
    ['tarifa_id', Tarifa, 'tarifa']
  ];
  const resultados = await Promise.all(checks.map(([campo, modelo]) =>
    datos[campo] ? modelo.findByPk(datos[campo], { attributes: [modelo.primaryKeyAttribute] }) : Promise.resolve(true)
  ));
  for (let i = 0; i < checks.length; i++) {
    if (!resultados[i]) return `El ${checks[i][2]} seleccionado no existe.`;
  }
  return null;
}

// ============================================
// MOROSOS
// ============================================

/**
 * Calcula los clientes con meses vencidos (plazo de pago superado).
 * Solo considera clientes cuyo estado genera cobro (excluye convenio, retirados,
 * suspendidos...) y con tarifa mayor a 0. Usa 2 consultas en total.
 */
async function calcularMorosos(mesesMin) {
  const clientes = await Cliente.findAll({
    attributes: ['ID', 'NombreCliente', 'ApellidoCliente', 'Cedula', 'Telefono', 'Ubicacion',
      'FechaInstalacion', 'dia_corte', 'dias_plazo_pago', 'fecha_inicio_cobro', 'EstadoID'],
    include: [
      { model: Estado, as: 'estado', attributes: ['Estado'], where: { genera_cobro: true }, required: true },
      { model: Tarifa, as: 'tarifa', attributes: ['valor'], where: { valor: { [Op.gt]: 0 } }, required: true },
      { model: TipoServicio, as: 'tipoServicio', attributes: ['Tipo'], required: false },
      { model: Sector, as: 'sector', attributes: ['nombre'], required: false }
    ]
  });

  if (clientes.length === 0) return [];

  const pagos = await Pago.findAll({
    attributes: ['ClienteID', 'Mes', 'Ano'],
    where: { ClienteID: { [Op.in]: clientes.map(c => c.ID) } },
    raw: true
  });

  const pagosPorCliente = new Map();
  for (const p of pagos) {
    if (!pagosPorCliente.has(p.ClienteID)) pagosPorCliente.set(p.ClienteID, []);
    pagosPorCliente.get(p.ClienteID).push(p);
  }

  const resultados = [];
  for (const cliente of clientes) {
    const cuenta = calcularEstadoCuenta(cliente, pagosPorCliente.get(cliente.ID) || []);
    if (cuenta.mesesDeuda < mesesMin) continue;

    const primerVencido = cuenta.periodosVencidos[0];
    resultados.push({
      ID: cliente.ID,
      Nombre: cliente.NombreCliente || '',
      Apellido: cliente.ApellidoCliente || '',
      NombreCompleto: `${cliente.NombreCliente || ''} ${cliente.ApellidoCliente || ''}`.trim(),
      Cedula: cliente.Cedula || '',
      Telefono: cliente.Telefono || '',
      Ubicacion: cliente.Ubicacion || '',
      Sector: cliente.sector?.nombre || 'Sin sector',
      Estado: cliente.estado?.Estado || '',
      TipoServicio: cliente.tipoServicio?.Tipo || 'N/A',
      FechaInstalacion: cliente.FechaInstalacion,
      DiaCorte: cuenta.diaCorte,
      DiasPlazo: cuenta.plazo,
      Tarifa: cuenta.tarifa,
      UltimoMesPagado: cuenta.ultimoPeriodoPagado
        ? `${cuenta.ultimoPeriodoPagado.nombre} ${cuenta.ultimoPeriodoPagado.ano}` : 'Sin pagos',
      MesesAdeudados: cuenta.periodosVencidos.map(p => `${p.nombre} ${p.ano}`),
      FechaLimiteVencida: primerVencido?.fechaLimite || null,
      DiasMora: cuenta.diasMora,
      MesesDeuda: cuenta.mesesDeuda,
      MontoDeuda: cuenta.montoDeuda
    });
  }

  // Los más atrasados primero
  resultados.sort((a, b) => b.DiasMora - a.DiasMora);
  return resultados;
}

exports.calcularMorosos = calcularMorosos;

function leerMesesMin(req) {
  const n = parseInt(req.query.meses, 10);
  return Number.isInteger(n) && n >= 1 && n <= 120 ? n : 1;
}

// ✅ Obtener clientes morosos
exports.obtenerMorosos = async (req, res) => {
  try {
    const resultados = await calcularMorosos(leerMesesMin(req));
    res.json(resultados);
  } catch (error) {
    errorInterno(res, 'Error al obtener morosos', error);
  }
};

// ✅ Estado de cuenta de un cliente: meses vencidos, mes en curso y fecha límite
exports.getEstadoCuenta = async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ message: 'ID de cliente inválido' });

    const cliente = await Cliente.findByPk(id, { include: INCLUDES_CLIENTE });
    if (!cliente) return res.status(404).json({ message: 'Cliente no encontrado' });

    const pagos = await Pago.findAll({ attributes: ['Mes', 'Ano'], where: { ClienteID: id }, raw: true });
    const cuenta = calcularEstadoCuenta(cliente, pagos);

    res.json({
      clienteId: cliente.ID,
      estado: cliente.estado?.Estado || null,
      generaCobro: !!cliente.estado?.genera_cobro,
      exentoPago: !!cliente.estado?.exento_pago || cuenta.tarifa <= 0,
      ...cuenta
    });
  } catch (error) {
    errorInterno(res, 'Error al calcular el estado de cuenta', error);
  }
};

// ✅ LOGIN PORTAL CLIENTE — público, sin JWT (consulta por cédula)
// Usa la misma regla de cobro que el panel: corte + 35 días; convenio no debe nada.
exports.loginCliente = async (req, res) => {
  try {
    const cedula = typeof req.body?.cedula === 'string' ? req.body.cedula.trim() : '';
    if (!cedula) return res.status(400).json({ message: 'La cédula es requerida' });

    const cliente = await Cliente.findOne({ where: { Cedula: cedula }, include: INCLUDES_CLIENTE });
    if (!cliente) return res.status(404).json({ message: 'No se encontró ningún cliente con esa cédula' });

    const MetodoDePago = require('../models/metodo_pago.model');
    const [ultimosPagos, pagos] = await Promise.all([
      Pago.findAll({
        where: { ClienteID: cliente.ID },
        order: [['FechaPago', 'DESC'], ['ID', 'DESC']],
        limit: 3,
        include: [{ model: MetodoDePago, as: 'metodoPago', attributes: ['ID', 'Metodo'] }]
      }),
      Pago.findAll({ attributes: ['Mes', 'Ano'], where: { ClienteID: cliente.ID }, raw: true })
    ]);

    const cobra = !!cliente.estado?.genera_cobro && !cliente.estado?.exento_pago;
    const cuenta = cobra ? calcularEstadoCuenta(cliente, pagos) : null;
    const pendiente = cuenta && (cuenta.periodosVencidos[0] || cuenta.periodoEnCurso || cuenta.proximoPeriodo);

    res.json({
      cliente: {
        ID: cliente.ID,
        NombreCompleto: `${cliente.NombreCliente || ''} ${cliente.ApellidoCliente || ''}`.trim(),
        NombreCliente: cliente.NombreCliente,
        ApellidoCliente: cliente.ApellidoCliente,
        Cedula: cliente.Cedula,
        Telefono: cliente.Telefono,
        Ubicacion: cliente.Ubicacion,
        FechaInstalacion: cliente.FechaInstalacion,
        IPAddress: cliente.IPAddress,
        estado: cliente.estado,
        tipoServicio: cliente.tipoServicio,
        plan: cliente.plan,
        sector: cliente.sector,
        tarifa: cliente.tarifa
      },
      ultimosPagos,
      mesesDeuda: cuenta ? cuenta.mesesDeuda : 0,
      montoDeuda: cuenta ? cuenta.montoDeuda : 0,
      proximoPago: pendiente ? pendiente.fechaLimite : null,
      estadoCobro: cuenta ? cuenta.estadoCobro : 'EXENTO'
    });
  } catch (error) {
    errorInterno(res, 'Error interno del servidor', error);
  }
};

// ============================================
// CRUD
// ============================================

// ✅ Agregar cliente
exports.addCliente = async (req, res) => {
  try {
    const datos = pick(req.body, CAMPOS_EDITABLES);
    for (const k of Object.keys(datos)) datos[k] = limpiarTexto(datos[k]);

    const obligatorios = ['NombreCliente', 'plan_mb_id', 'FechaInstalacion', 'EstadoID', 'tarifa_id',
      'sector_id', 'IPAddress', 'Telefono', 'Ubicacion', 'Cedula', 'TipoServicioID'];
    const faltantes = obligatorios.filter(c => datos[c] === undefined || datos[c] === null || datos[c] === '');
    if (faltantes.length) {
      return res.status(400).json({ message: 'Todos los campos son obligatorios', faltantes });
    }

    const errorCobro = validarDatosCobro(datos);
    if (errorCobro) return res.status(400).json({ message: errorCobro });

    const errorRel = await validarRelaciones(datos);
    if (errorRel) return res.status(400).json({ message: errorRel });

    const duplicado = await Cliente.findOne({ where: { Cedula: datos.Cedula }, attributes: ['ID'] });
    if (duplicado) {
      return res.status(409).json({ message: `Ya existe un cliente con la cédula ${datos.Cedula} (ID ${duplicado.ID}).` });
    }

    // Por defecto el día de corte es el día de instalación
    if (!datos.dia_corte) datos.dia_corte = aFechaLocal(datos.FechaInstalacion).getDate();
    if (!datos.dias_plazo_pago) datos.dias_plazo_pago = plazoPorDefecto();
    if (!datos.fecha_inicio_cobro) datos.fecha_inicio_cobro = datos.FechaInstalacion;

    const nuevoCliente = await Cliente.create(datos);
    res.status(201).json({ message: 'Cliente agregado correctamente', id: nuevoCliente.ID });
  } catch (error) {
    errorInterno(res, 'Error al agregar cliente', error);
  }
};

// ✅ Buscar cliente por nombre, apellido, cédula o teléfono
exports.searchClient = async (req, res) => {
  const termino = String(req.query.nombre || req.query.q || '').trim();
  try {
    if (termino.length < 2) {
      return res.status(400).json({ message: 'Escribe al menos 2 caracteres para buscar' });
    }
    // Escapar comodines de LIKE para que "%" o "_" se busquen literalmente
    const like = `%${termino.replace(/[\\%_]/g, '\\$&')}%`;

    const clientes = await Cliente.findAll({
      where: {
        [Op.or]: [
          { NombreCliente: { [Op.like]: like } },
          { ApellidoCliente: { [Op.like]: like } },
          { Cedula: { [Op.like]: like } },
          { Telefono: { [Op.like]: like } },
          sequelize.where(
            sequelize.fn('CONCAT', sequelize.col('NombreCliente'), ' ', sequelize.fn('IFNULL', sequelize.col('ApellidoCliente'), '')),
            { [Op.like]: like }
          )
        ]
      },
      include: INCLUDES_CLIENTE,
      order: [['NombreCliente', 'ASC'], ['ApellidoCliente', 'ASC']],
      limit: 50
    });

    if (clientes.length === 0) {
      return res.status(404).json({ message: 'No se encontraron clientes con ese criterio' });
    }
    res.json(clientes);
  } catch (error) {
    errorInterno(res, 'Error al buscar cliente', error);
  }
};

// ✅ Actualizar cliente
exports.updateClient = async (req, res) => {
  try {
    const client = await Cliente.findByPk(req.params.id);
    if (!client) return res.status(404).json({ message: 'Cliente no encontrado' });

    const datos = pick(req.body, CAMPOS_EDITABLES);
    for (const k of Object.keys(datos)) datos[k] = limpiarTexto(datos[k]);

    const errorCobro = validarDatosCobro(datos);
    if (errorCobro) return res.status(400).json({ message: errorCobro });

    const errorRel = await validarRelaciones(datos);
    if (errorRel) return res.status(400).json({ message: errorRel });

    if (datos.Cedula && datos.Cedula !== client.Cedula) {
      const duplicado = await Cliente.findOne({
        where: { Cedula: datos.Cedula, ID: { [Op.ne]: client.ID } }, attributes: ['ID']
      });
      if (duplicado) {
        return res.status(409).json({ message: `Ya existe otro cliente con la cédula ${datos.Cedula} (ID ${duplicado.ID}).` });
      }
    }

    // Guardar datos anteriores para la bitácora
    req.datosAnteriores = client.toJSON();
    await client.update(datos);

    const clienteActualizado = await Cliente.findByPk(client.ID, { include: INCLUDES_CLIENTE });
    res.json(clienteActualizado);
  } catch (error) {
    errorInterno(res, 'Error al actualizar cliente', error);
  }
};

// ✅ Eliminar cliente (no se permite si tiene pagos, para no perder historial)
exports.deleteClient = async (req, res) => {
  try {
    const client = await Cliente.findByPk(req.params.id);
    if (!client) return res.status(404).json({ message: 'Cliente no encontrado' });

    const pagos = await Pago.count({ where: { ClienteID: client.ID } });
    if (pagos > 0) {
      return res.status(409).json({
        message: `El cliente tiene ${pagos} pago(s) registrados. Cámbialo a estado "retirado" en lugar de eliminarlo para conservar el historial.`
      });
    }

    req.datosAnteriores = client.toJSON();
    await client.destroy();
    res.json({ message: 'Cliente eliminado correctamente' });
  } catch (error) {
    errorInterno(res, 'Error al eliminar cliente', error);
  }
};

// ✅ Obtener todos los clientes con TODAS las relaciones
exports.getAllClients = async (req, res) => {
  try {
    const clientes = await Cliente.findAll({
      include: INCLUDES_CLIENTE,
      order: [['ID', 'ASC']]
    });
    res.json(clientes);
  } catch (error) {
    errorInterno(res, 'Error al obtener clientes', error);
  }
};

// ============================================
// EXPORTACIONES
// ============================================

function enviarExcel(res, filas, nombreHoja, nombreArchivo, anchos) {
  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.json_to_sheet(filas);
  if (anchos) worksheet['!cols'] = anchos.map(wch => ({ wch }));
  XLSX.utils.book_append_sheet(workbook, worksheet, nombreHoja);
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${nombreArchivo}"`);
  res.setHeader('Content-Length', buffer.length);
  res.send(buffer);
}

// ✅ Exportar clientes a Excel
exports.exportClientsToExcel = async (req, res) => {
  try {
    const clientes = await Cliente.findAll({ include: INCLUDES_CLIENTE, order: [['ID', 'ASC']] });

    const filas = clientes.map(c => ({
      'ID': c.ID,
      'Nombre': c.NombreCliente || '',
      'Apellido': c.ApellidoCliente || '',
      'Cédula': c.Cedula || '',
      'Plan MB': c.plan ? `${c.plan.nombre} (${c.plan.velocidad})` : 'Sin plan',
      'Fecha Instalación': c.FechaInstalacion || '',
      'Día de corte': c.dia_corte || '',
      'Días de plazo': c.dias_plazo_pago || 35,
      'Tipo de Servicio': c.tipoServicio ? c.tipoServicio.Tipo : 'Sin tipo',
      'Tarifa': c.tarifa ? Number(c.tarifa.valor) : 0,
      'IP Address': c.IPAddress || '',
      'Teléfono': c.Telefono || '',
      'Ubicación': c.Ubicacion || '',
      'Sector': c.sector ? c.sector.nombre : 'Sin sector',
      'Estado': c.estado ? c.estado.Estado : 'Sin estado'
    }));

    const fecha = formatoISO(new Date());
    enviarExcel(res, filas, 'Clientes', `clientes_vozipcompany_${fecha}.xlsx`,
      [6, 18, 18, 15, 20, 15, 10, 10, 16, 12, 16, 15, 30, 16, 12]);
  } catch (error) {
    errorInterno(res, 'Error al generar archivo Excel', error);
  }
};

// ✅ Exportar morosos a Excel
exports.exportMorososToExcel = async (req, res) => {
  try {
    const morosos = await calcularMorosos(leerMesesMin(req));

    const filas = morosos.map(m => ({
      'ID': m.ID,
      'Nombre': m.Nombre,
      'Apellido': m.Apellido,
      'Cédula': m.Cedula,
      'Teléfono': m.Telefono,
      'Ubicación': m.Ubicacion,
      'Sector': m.Sector,
      'Tipo de Servicio': m.TipoServicio,
      'Fecha de Instalación': m.FechaInstalacion,
      'Día de corte': m.DiaCorte,
      'Último mes pagado': m.UltimoMesPagado,
      'Meses adeudados': m.MesesAdeudados.join(', '),
      'Meses Deuda': m.MesesDeuda,
      'Días de mora': m.DiasMora,
      'Tarifa': m.Tarifa,
      'Monto Deuda': m.MontoDeuda
    }));

    const fecha = formatoISO(new Date());
    enviarExcel(res, filas, 'Morosos', `morosos_vozipcompany_${fecha}.xlsx`,
      [6, 16, 16, 14, 14, 28, 16, 16, 14, 10, 18, 40, 10, 10, 12, 14]);
  } catch (error) {
    errorInterno(res, 'Error al generar archivo Excel', error);
  }
};
