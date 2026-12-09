/**
 * Parámetros del sistema editables desde el panel (tabla `parametros`).
 *
 * Se guardan en memoria y se recargan como máximo cada 60 s (una consulta por minuto).
 * Si la tabla no existe o falla la consulta se usan los valores por defecto,
 * así la API nunca se cae por esto.
 */
const sequelize = require('../config/db.config');

const TTL_MS = 60 * 1000;

// Definición de cada parámetro: valor por defecto, tipo y validación
const DEFINICIONES = {
  'cobro.dias_plazo_pago':    { def: '35', tipo: 'entero', min: 1, max: 120, grupo: 'cobro',
    etiqueta: 'Días de plazo para pagar', ayuda: 'Para clientes nuevos y los que no tienen plazo propio. Se cuenta el día de corte como día 1.' },
  'cobro.fecha_inicio_minima':{ def: '2024-01-01', tipo: 'fecha', grupo: 'cobro',
    etiqueta: 'Cobrar desde', ayuda: 'No se cobran meses anteriores a esta fecha a clientes sin pagos.' },
  'cobro.meses_para_corte':   { def: '2', tipo: 'entero', min: 1, max: 24, grupo: 'cobro',
    etiqueta: 'Meses vencidos para corte', ayuda: 'Desde cuántos meses vencidos el cliente aparece "para corte" en morosos.' },
  'empresa.nombre':       { def: 'Voz IP Company', tipo: 'texto', max: 80, grupo: 'empresa', etiqueta: 'Nombre comercial' },
  'empresa.razon_social': { def: 'Voz IP Company SAS', tipo: 'texto', max: 120, grupo: 'empresa', etiqueta: 'Razón social (titular de la cuenta)' },
  'empresa.nit':          { def: '900505805-5', tipo: 'texto', max: 30, grupo: 'empresa', etiqueta: 'NIT' },
  'empresa.email':        { def: 'proyectos@voipbx.co', tipo: 'email', max: 120, grupo: 'empresa', etiqueta: 'Correo' },
  'empresa.celular':      { def: '3180638757', tipo: 'texto', max: 30, grupo: 'empresa', etiqueta: 'Celular' },
  'empresa.slogan':       { def: 'Conéctate a la máxima velocidad', tipo: 'texto', max: 150, grupo: 'empresa', etiqueta: 'Frase de la factura' }
};

let cache = null;
let cargadoEn = 0;
let cargando = null;

function valoresPorDefecto() {
  const v = {};
  for (const [clave, d] of Object.entries(DEFINICIONES)) v[clave] = d.def;
  return v;
}

async function recargar() {
  const valores = valoresPorDefecto();
  try {
    const [filas] = await sequelize.query('SELECT clave, valor FROM parametros');
    for (const f of filas) if (f.clave in DEFINICIONES) valores[f.clave] = String(f.valor);
  } catch (e) {
    // Tabla aún no creada: se usan los valores por defecto
  }
  cache = valores;
  cargadoEn = Date.now();
  return cache;
}

/** Asegura que los parámetros estén cargados y frescos (para usar como middleware o antes de calcular). */
async function asegurar() {
  if (cache && Date.now() - cargadoEn < TTL_MS) return cache;
  if (!cargando) cargando = recargar().finally(() => { cargando = null; });
  return cargando;
}

/** Lectura síncrona (usa el último valor cargado o el valor por defecto). */
function obtener(clave) {
  const valores = cache || valoresPorDefecto();
  return valores[clave] ?? DEFINICIONES[clave]?.def ?? null;
}

function obtenerEntero(clave) {
  const n = parseInt(obtener(clave), 10);
  return Number.isInteger(n) ? n : parseInt(DEFINICIONES[clave].def, 10);
}

/** Valida y normaliza un valor. Devuelve { valor } o { error }. */
function validar(clave, valorCrudo) {
  const d = DEFINICIONES[clave];
  if (!d) return { error: `Parámetro desconocido: ${clave}` };
  const v = String(valorCrudo ?? '').trim();
  if (!v) return { error: `${d.etiqueta}: no puede quedar vacío` };

  if (d.tipo === 'entero') {
    const n = Number(v);
    if (!Number.isInteger(n) || n < d.min || n > d.max) {
      return { error: `${d.etiqueta}: debe ser un número entre ${d.min} y ${d.max}` };
    }
    return { valor: String(n) };
  }
  if (d.tipo === 'fecha') {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    const f = m && new Date(+m[1], +m[2] - 1, +m[3]);
    if (!f || f.getMonth() !== +m[2] - 1 || +m[1] < 2010 || f > new Date()) {
      return { error: `${d.etiqueta}: fecha inválida (AAAA-MM-DD, no futura)` };
    }
    return { valor: v };
  }
  if (v.length > d.max) return { error: `${d.etiqueta}: máximo ${d.max} caracteres` };
  if (d.tipo === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
    return { error: `${d.etiqueta}: correo inválido` };
  }
  return { valor: v };
}

/** Guarda varios valores (ya validados) y refresca la caché. */
async function guardar(valores, transaction) {
  for (const [clave, valor] of Object.entries(valores)) {
    await sequelize.query(
      `INSERT INTO parametros (clave, valor, descripcion) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE valor = VALUES(valor)`,
      { replacements: [clave, valor, DEFINICIONES[clave].etiqueta], transaction }
    );
  }
  cargadoEn = 0;
  return recargar();
}

/** Lista con metadatos para el panel. */
function listar() {
  const valores = cache || valoresPorDefecto();
  return Object.entries(DEFINICIONES).map(([clave, d]) => ({
    clave, valor: valores[clave], porDefecto: d.def, tipo: d.tipo, grupo: d.grupo,
    etiqueta: d.etiqueta, ayuda: d.ayuda || null, min: d.min ?? null, max: d.max ?? null
  }));
}

module.exports = { DEFINICIONES, asegurar, obtener, obtenerEntero, validar, guardar, listar };
