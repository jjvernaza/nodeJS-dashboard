/**
 * Reglas de cobro mensual de VozIP.
 *
 * - Cada cliente tiene un día de corte (por defecto, el día de instalación).
 *   El periodo de un mes (p. ej. ENERO 2026) empieza ese día de ese mes.
 * - El cliente tiene `dias_plazo_pago` días (35 por defecto) para pagarlo,
 *   contando el día de inicio como día 1. Instalado el día 1 -> puede pagar
 *   hasta el día 35 (4 de febrero); desde el día 36 el mes está VENCIDO.
 * - Si el día de corte no existe en un mes (29-31), se usa el último día del mes.
 *
 * Todas las fechas se manejan como fechas locales sin hora (no UTC), para que
 * un "2026-01-01" no se convierta en el 31 de diciembre en Colombia (UTC-5).
 */

const MESES = [
  'ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO',
  'JULIO', 'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'
];

const parametros = require('./parametros');

// Valores editables en Parametrización (tabla parametros); 35 días y 2024-01-01 por defecto
const PLAZO_PAGO_DEFAULT = 35;
const plazoPorDefecto = () => parametros.obtenerEntero('cobro.dias_plazo_pago');
const inicioCobroMinimo = () => parametros.obtener('cobro.fecha_inicio_minima');

/** Devuelve el número de mes (1-12) o null si el texto no es un mes válido. */
function numeroMes(mes) {
  if (mes === null || mes === undefined) return null;
  const idx = MESES.indexOf(String(mes).toUpperCase().trim());
  return idx === -1 ? null : idx + 1;
}

/** Normaliza el texto de un mes ("junio " -> "JUNIO") o null si no es válido. */
function normalizarMes(mes) {
  const n = numeroMes(mes);
  return n ? MESES[n - 1] : null;
}

/** Convierte 'YYYY-MM-DD', Date o null a una fecha local a medianoche. */
function aFechaLocal(valor) {
  if (!valor) return null;
  if (valor instanceof Date) {
    if (isNaN(valor)) return null;
    // Las columnas DATE llegan como medianoche UTC: se toman sus partes UTC
    return new Date(valor.getUTCFullYear(), valor.getUTCMonth(), valor.getUTCDate());
  }
  const m = String(valor).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function hoyLocal() {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function formatoISO(fecha) {
  if (!fecha) return null;
  const y = fecha.getFullYear();
  const m = String(fecha.getMonth() + 1).padStart(2, '0');
  const d = String(fecha.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function sumarDias(fecha, dias) {
  return new Date(fecha.getFullYear(), fecha.getMonth(), fecha.getDate() + dias);
}

function diasEntre(desde, hasta) {
  return Math.round((hasta - desde) / 86400000);
}

/** Clave única de un periodo: 202601 para ENERO 2026. */
function clavePeriodo(ano, mes) {
  return Number(ano) * 100 + Number(mes);
}

function siguientePeriodo(ano, mes) {
  return mes === 12 ? { ano: ano + 1, mes: 1 } : { ano, mes: mes + 1 };
}

/** Día de corte efectivo del cliente (1-31). */
function diaCorteCliente(cliente) {
  const dia = Number(cliente.dia_corte);
  if (dia >= 1 && dia <= 31) return dia;
  const inst = aFechaLocal(cliente.FechaInstalacion);
  return inst ? inst.getDate() : 1;
}

function plazoCliente(cliente) {
  const p = Number(cliente.dias_plazo_pago);
  return p > 0 ? p : plazoPorDefecto();
}

/** Fecha en que empieza el periodo (ano, mes) para un día de corte. */
function inicioPeriodo(ano, mes, diaCorte) {
  const ultimoDia = new Date(ano, mes, 0).getDate();
  return new Date(ano, mes - 1, Math.min(diaCorte, ultimoDia));
}

/** Último día para pagar el periodo (inclusive): inicio + (plazo - 1) días. */
function fechaLimitePeriodo(ano, mes, diaCorte, plazo) {
  return sumarDias(inicioPeriodo(ano, mes, diaCorte), plazo - 1);
}

/** Primer periodo que se le cobra al cliente si nunca ha pagado. */
function primerPeriodoCobrable(cliente) {
  const base = aFechaLocal(cliente.fecha_inicio_cobro)
    || aFechaLocal(cliente.FechaInstalacion);
  if (!base) return null;
  const minimo = aFechaLocal(inicioCobroMinimo());
  const desde = base < minimo ? minimo : base;
  return { ano: desde.getFullYear(), mes: desde.getMonth() + 1 };
}

/**
 * Calcula el estado de cuenta de un cliente.
 *
 * @param {object} cliente  Cliente con FechaInstalacion, dia_corte, dias_plazo_pago,
 *                          fecha_inicio_cobro y tarifa ({ valor }).
 * @param {Array}  pagos    Pagos del cliente: [{ Mes, Ano }]
 * @param {Date}   [hoy]
 * @returns {{
 *   diaCorte:number, plazo:number, tarifa:number,
 *   ultimoPeriodoPagado:{ano:number,mes:number,nombre:string}|null,
 *   periodosVencidos:Array, periodoEnCurso:object|null, proximoPeriodo:object|null,
 *   mesesDeuda:number, montoDeuda:number, diasMora:number,
 *   estadoCobro:'AL_DIA'|'PENDIENTE'|'VENCIDO'|'SIN_DATOS'
 * }}
 */
function calcularEstadoCuenta(cliente, pagos = [], hoy = hoyLocal()) {
  const diaCorte = diaCorteCliente(cliente);
  const plazo = plazoCliente(cliente);
  const tarifa = parseFloat(cliente.tarifa?.valor ?? cliente.tarifa ?? 0) || 0;

  const pagados = new Set();
  let ultimaClave = null;
  for (const p of pagos) {
    const m = numeroMes(p.Mes);
    const a = Number(p.Ano);
    if (!m || !a) continue;
    const clave = clavePeriodo(a, m);
    pagados.add(clave);
    if (ultimaClave === null || clave > ultimaClave) ultimaClave = clave;
  }

  // Igual que antes: la deuda se cuenta desde el mes siguiente al último pagado
  // (meses anteriores sin pago no se cobran retroactivamente).
  let inicio;
  if (ultimaClave !== null) {
    inicio = siguientePeriodo(Math.floor(ultimaClave / 100), ultimaClave % 100);
  } else {
    inicio = primerPeriodoCobrable(cliente);
  }

  const resultado = {
    diaCorte,
    plazo,
    tarifa,
    ultimoPeriodoPagado: ultimaClave !== null ? {
      ano: Math.floor(ultimaClave / 100),
      mes: ultimaClave % 100,
      nombre: MESES[(ultimaClave % 100) - 1]
    } : null,
    periodosVencidos: [],
    periodoEnCurso: null,
    proximoPeriodo: null,
    mesesDeuda: 0,
    montoDeuda: 0,
    diasMora: 0,
    estadoCobro: 'SIN_DATOS'
  };

  if (!inicio) return resultado;

  let { ano, mes } = inicio;
  // Tope de seguridad: 20 años de periodos
  for (let i = 0; i < 240; i++) {
    const ini = inicioPeriodo(ano, mes, diaCorte);
    if (ini > hoy) {
      resultado.proximoPeriodo = describirPeriodo(ano, mes, diaCorte, plazo, tarifa, hoy);
      break;
    }
    if (!pagados.has(clavePeriodo(ano, mes))) {
      const periodo = describirPeriodo(ano, mes, diaCorte, plazo, tarifa, hoy);
      if (periodo.vencido) {
        resultado.periodosVencidos.push(periodo);
      } else if (!resultado.periodoEnCurso) {
        resultado.periodoEnCurso = periodo;
      }
    }
    ({ ano, mes } = siguientePeriodo(ano, mes));
  }

  resultado.mesesDeuda = resultado.periodosVencidos.length;
  resultado.montoDeuda = resultado.mesesDeuda * tarifa;
  if (resultado.mesesDeuda > 0) {
    resultado.diasMora = resultado.periodosVencidos[0].diasVencido;
    resultado.estadoCobro = 'VENCIDO';
  } else if (resultado.periodoEnCurso) {
    resultado.estadoCobro = 'PENDIENTE';
  } else {
    resultado.estadoCobro = 'AL_DIA';
  }
  return resultado;
}

function describirPeriodo(ano, mes, diaCorte, plazo, tarifa, hoy) {
  const inicio = inicioPeriodo(ano, mes, diaCorte);
  const limite = sumarDias(inicio, plazo - 1);
  const vencido = hoy > limite;
  return {
    ano,
    mes,
    nombre: MESES[mes - 1],
    fechaInicio: formatoISO(inicio),
    fechaLimite: formatoISO(limite),
    vencido,
    diasVencido: vencido ? diasEntre(limite, hoy) : 0,
    diasRestantes: vencido ? 0 : diasEntre(hoy, limite),
    valor: tarifa
  };
}

module.exports = {
  MESES,
  PLAZO_PAGO_DEFAULT,
  plazoPorDefecto,
  numeroMes,
  normalizarMes,
  aFechaLocal,
  formatoISO,
  hoyLocal,
  clavePeriodo,
  diaCorteCliente,
  inicioPeriodo,
  fechaLimitePeriodo,
  calcularEstadoCuenta
};
