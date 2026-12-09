// ✅ Cargar variables del archivo .env antes que cualquier otro módulo
require('dotenv').config();

const express = require('express');
const cors = require('cors');
const db = require('./config/db.config');

// helmet y express-rate-limit son opcionales: si el servidor aún no corrió
// `npm install`, la API arranca igual (sin esas protecciones) en vez de caerse.
function requireOpcional(nombre) {
  try { return require(nombre); } catch (e) {
    console.warn(`⚠️ Falta el paquete "${nombre}". Ejecuta npm install para activarlo.`);
    return null;
  }
}
const helmet = requireOpcional('helmet');
const rateLimit = requireOpcional('express-rate-limit');


// ✅ Importar rutas
const userRoutes = require('./routes/user.routes');
const clientRoutes = require('./routes/client.routes');
const paymentRoutes = require('./routes/payment.routes');
const serviceRoutes = require('./routes/service.routes');
const estadoRoutes = require('./routes/estado.routes');
const planRoutes = require('./routes/plan.routes');
const sectorRoutes = require('./routes/sector.routes');
const tarifaRoutes = require('./routes/tarifa.routes');
const permisosRoutes = require('./routes/permisos.routes');
const usuarioPermisoRoutes = require('./routes/usuario_permiso.routes');
const metodoPagoRoutes = require('./routes/metodo_pago.routes');
const bitacoraRoutes = require('./routes/bitacora.routes');
const parametrosRoutes = require('./routes/parametros.routes');
const parametros = require('./utils/parametros');

const app = express();
const isProduction = process.env.NODE_ENV === 'production';

// Detrás de un proxy (Hostinger / nginx) para obtener la IP real del cliente
app.set('trust proxy', 1);
app.disable('x-powered-by');

// ✅ Cabeceras de seguridad (es una API JSON: sin CSP de páginas)
if (helmet) app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));

// ✅ CORS: orígenes permitidos configurables con CORS_ORIGINS (separados por coma)
const allowedOrigins = (process.env.CORS_ORIGINS || 'http://localhost:4200,https://ictlatam.com,https://www.ictlatam.com,https://administracion.ictlatam.com')
  .split(',').map(o => o.trim()).filter(Boolean);

app.use(cors({
  origin: (origin, callback) => {
    // Peticiones sin origen (curl, apps de servidor) o de un origen permitido
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(null, false);
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  exposedHeaders: ['Content-Disposition'],
  credentials: true
}));

// ✅ Limitar el tamaño del cuerpo de las peticiones
app.use(express.json({ limit: '200kb' }));

// ✅ Límite general de peticiones por IP
if (rateLimit) app.use('/api', rateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Demasiadas peticiones. Intenta de nuevo en un minuto.' }
}));

// ✅ Límite estricto para el login (fuerza bruta de contraseñas)
if (rateLimit) app.use('/api/users/login', rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Demasiados intentos de inicio de sesión. Espera 15 minutos e intenta de nuevo.' }
}));

// ✅ Conectar a la base de datos.
// No se usa sync({ alter }) para no modificar el esquema de producción automáticamente:
// los cambios de estructura van en database/migrations/*.sql
db.authenticate()
  .then(() => console.log('✅ Conectado a la base de datos'))
  .catch(err => console.error('❌ Error en la conexión a la base de datos:', err.message));

// ========================================
// RUTAS DE LA API
// ========================================
// Parámetros editables (plazo de pago, fecha mínima de cobro...): se refrescan como máximo cada minuto
app.use('/api', (req, res, next) => { parametros.asegurar().then(() => next(), () => next()); });

app.use('/api/users', userRoutes);
app.use('/api/parametros', parametrosRoutes);
app.use('/api/clientes', clientRoutes);
app.use('/api/pagos', paymentRoutes);
app.use('/api/servicios', serviceRoutes);
app.use('/api/estados', estadoRoutes);
app.use('/api/planes', planRoutes);
app.use('/api/sectores', sectorRoutes);
app.use('/api/tarifas', tarifaRoutes);
app.use('/api/permisos', permisosRoutes);
app.use('/api/usuario-permisos', usuarioPermisoRoutes);
app.use('/api/metodos-pago', metodoPagoRoutes);
app.use('/api/bitacora', bitacoraRoutes);

// ✅ Estado del servidor
app.get('/api/status', (req, res) => {
  res.json({ status: 'online', timestamp: new Date(), version: '2.1.0' });
});

// ========================================
// MANEJO DE ERRORES
// ========================================
app.use((req, res) => {
  res.status(404).json({ message: 'Ruta no encontrada' });
});

app.use((err, req, res, next) => {
  // JSON mal formado o cuerpo demasiado grande
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'El cuerpo de la petición no es un JSON válido' });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ message: 'La petición es demasiado grande' });
  }
  console.error('❌ Error de servidor:', err);
  res.status(500).json({
    message: 'Error interno del servidor',
    ...(isProduction ? {} : { error: err.message })
  });
});

// ========================================
// LEVANTAR SERVIDOR
// ========================================
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 Servidor corriendo en el puerto ${PORT} (${process.env.NODE_ENV || 'development'})`);
});
