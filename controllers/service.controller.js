const { Op, Sequelize } = require('sequelize');
const Cliente = require('../models/client.model');
const TipoServicio = require('../models/service_type.model');
const Estado = require('../models/estado.model');
const Pago = require('../models/payment.model');
const Sector = require('../models/sector.model');
const Plan = require('../models/plan_mb.model');
const Tarifa = require('../models/tarifa.model');
const paymentController = require('./payment.controller');
const clientController = require('./client.controller');
const { MESES } = require('../utils/cobro.helper');
const { errorInterno } = require('../utils/http.helper');

// Obtener estadísticas del dashboard - VERSIÓN FINAL CON MESES EN ESPAÑOL
exports.getDashboardStats = async (req, res) => {
    try {
        console.log('📊 Obteniendo estadísticas del dashboard...');
        
        // 1. Obtener TODOS los estados con sus conteos de clientes
        const clientesPorEstado = await Cliente.findAll({
            attributes: [
                'EstadoID',
                [Sequelize.fn('COUNT', Sequelize.col('Cliente.ID')), 'cantidad']
            ],
            include: [
                {
                    model: Estado,
                    as: 'estado',
                    attributes: ['ID', 'Estado'],
                    required: false
                }
            ],
            group: ['EstadoID', 'estado.ID', 'estado.Estado'],
            raw: false
        });

        console.log('🔍 Clientes por estado encontrados:', JSON.stringify(clientesPorEstado.map(item => ({
            EstadoID: item.EstadoID,
            estado: item.estado?.Estado,
            cantidad: item.dataValues.cantidad
        })), null, 2));

        // 2. Procesar conteos por estado según tus estados específicos
        const estadisticasClientes = {
            total: 0,
            activos: 0,      // activo + convenio
            suspendidos: 0,  // solo suspendido
            retirados: 0     // retirado + inactivo
        };

        clientesPorEstado.forEach(item => {
            const cantidad = parseInt(item.dataValues.cantidad);
            const estadoNombre = item.estado?.Estado?.toLowerCase().trim();
            
            estadisticasClientes.total += cantidad;
            
            console.log(`🏷️ Procesando estado: "${estadoNombre}" con cantidad: ${cantidad}`);
            
            // Mapear según tus estados específicos
            if (estadoNombre) {
                switch (estadoNombre) {
                    case 'activo':
                    case 'convenio':
                        estadisticasClientes.activos += cantidad;
                        break;
                    case 'suspendido':
                        estadisticasClientes.suspendidos += cantidad;
                        break;
                    case 'retirado':
                    case 'inactivo':
                        estadisticasClientes.retirados += cantidad;
                        break;
                    default:
                        console.log(`⚠️ Estado no mapeado: "${estadoNombre}"`);
                        break;
                }
            }
        });

        console.log('📈 Estadísticas de clientes procesadas:', estadisticasClientes);
        
        // 3. Obtener distribución por tipo de servicio
        const clientesPorTipoServicio = await Cliente.findAll({
            attributes: [
                'TipoServicioID',
                [Sequelize.fn('COUNT', Sequelize.col('Cliente.ID')), 'cantidad']
            ],
            include: [
                {
                    model: TipoServicio,
                    as: 'tipoServicio',
                    attributes: ['ID', 'Tipo'],
                    required: false
                }
            ],
            group: ['TipoServicioID', 'tipoServicio.ID', 'tipoServicio.Tipo'],
            raw: false
        });

        const servicios = clientesPorTipoServicio.map(item => ({
            tipo: item.tipoServicio?.Tipo || 'Sin tipo',
            cantidad: parseInt(item.dataValues.cantidad)
        }));

        // 4. Obtener distribución por sector
        const clientesPorSector = await Cliente.findAll({
            attributes: [
                'sector_id',
                [Sequelize.fn('COUNT', Sequelize.col('Cliente.ID')), 'cantidad']
            ],
            include: [
                {
                    model: Sector,
                    as: 'sector',
                    attributes: ['id', 'nombre'],
                    required: false
                }
            ],
            group: ['sector_id', 'sector.id', 'sector.nombre'],
            raw: false
        });

        const sectores = clientesPorSector.map(item => ({
            sector: item.sector?.nombre || 'Sin sector',
            cantidad: parseInt(item.dataValues.cantidad)
        }));
        
        // 5. Ingresos del año actual por mes (1 consulta) y esperados (1 consulta)
        const hoy = new Date();
        const anioActual = hoy.getFullYear();
        const [totalesMes, ingresosEsperados] = await Promise.all([
            paymentController.ingresosPorMes(anioActual),
            paymentController.calcularIngresosEsperados(anioActual)
        ]);
        const ingresosPorMes = MESES.map((mes, i) => ({ mes, anio: anioActual, total: totalesMes[i] }));

        // 6. Clientes con al menos un mes vencido (plazo de pago superado)
        const morosos = await clientController.calcularMorosos(1);

        const stats = {
            clientes: { ...estadisticasClientes, morosos: morosos.length },
            servicios: servicios,
            sectores: sectores,
            pagos: {
                mesActual: totalesMes[hoy.getMonth()] || 0,
                // nombre histórico que usa el frontend
                ultimosDosMeses: ingresosPorMes,
                esperados: ingresosEsperados,
                deudaVencida: morosos.reduce((s, m) => s + m.MontoDeuda, 0)
            },
            // El frontend lo usa para el "Desglose detallado por estado"
            debug: {
                estadosEncontrados: clientesPorEstado.map(item => ({
                    id: item.EstadoID,
                    nombre: item.estado?.Estado,
                    cantidad: parseInt(item.dataValues.cantidad)
                }))
            }
        };

        res.json(stats);

    } catch (error) {
        errorInterno(res, 'Error al obtener estadísticas del dashboard', error);
    }
};

// Ingresos esperados: delegado a payment.controller (una sola consulta, excluye convenio)
exports.calcularIngresosEsperados = (anio) => paymentController.calcularIngresosEsperados(anio);

// Método auxiliar para debuggear los estados en la BD
exports.getEstadosDebug = async (req, res) => {
    try {
        console.log('🔍 Obteniendo todos los estados para debug...');
        
        const estados = await Estado.findAll({
            attributes: ['ID', 'Estado'],
            order: [['ID', 'ASC']]
        });
        
        const clientesPorEstado = await Promise.all(
            estados.map(async (estado) => {
                const count = await Cliente.count({ where: { EstadoID: estado.ID } });
                return {
                    id: estado.ID,
                    nombre: estado.Estado,
                    cantidad: count
                };
            })
        );
        
        console.log('📋 Estados disponibles:', clientesPorEstado);
        
        res.json({
            message: 'Estados encontrados en la base de datos',
            estados: clientesPorEstado,
            totalClientes: await Cliente.count()
        });
        
    } catch (error) {
        console.error("❌ Error al obtener estados debug:", error);
        res.status(500).json({ 
            message: "Error al obtener estados", 
            error: process.env.NODE_ENV === 'development' ? error.message : undefined 
        });
    }
};

// Obtener todos los tipos de servicio
exports.getTiposServicio = async (req, res) => {
    try {
        const tipos = await TipoServicio.findAll();
        res.json(tipos);
    } catch (error) {
        console.error("❌ Error al obtener tipos de servicio:", error);
        res.status(500).json({ message: "Error al obtener tipos de servicio", error: process.env.NODE_ENV === 'development' ? error.message : undefined });
    }
};

// Obtener un tipo de servicio por ID
exports.getTipoServicioById = async (req, res) => {
    try {
        const { id } = req.params;
        const tipoServicio = await TipoServicio.findByPk(id);
        
        if (!tipoServicio) {
            return res.status(404).json({ message: "Tipo de servicio no encontrado" });
        }
        
        res.json(tipoServicio);
    } catch (error) {
        console.error("❌ Error al obtener tipo de servicio:", error);
        res.status(500).json({ message: "Error al obtener tipo de servicio", error: process.env.NODE_ENV === 'development' ? error.message : undefined });
    }
};

// Crear un nuevo tipo de servicio
exports.createTipoServicio = async (req, res) => {
    try {
        const { Tipo } = req.body;
        
        if (!Tipo) {
            return res.status(400).json({ message: "El campo Tipo es obligatorio" });
        }
        
        const tipoExistente = await TipoServicio.findOne({
            where: { Tipo: { [Op.like]: Tipo } }
        });
        
        if (tipoExistente) {
            return res.status(409).json({ message: "Ya existe un tipo de servicio con ese nombre" });
        }
        
        const nuevoTipo = await TipoServicio.create({ Tipo });
        
        res.status(201).json({
            message: "Tipo de servicio creado correctamente",
            tipoServicio: nuevoTipo
        });
    } catch (error) {
        console.error("❌ Error al crear tipo de servicio:", error);
        res.status(500).json({ message: "Error al crear tipo de servicio", error: process.env.NODE_ENV === 'development' ? error.message : undefined });
    }
};

// Actualizar un tipo de servicio
exports.updateTipoServicio = async (req, res) => {
    try {
        const { id } = req.params;
        const { Tipo } = req.body;
        
        const tipoServicio = await TipoServicio.findByPk(id);
        
        if (!tipoServicio) {
            return res.status(404).json({ message: "Tipo de servicio no encontrado" });
        }
        
        if (!Tipo) {
            return res.status(400).json({ message: "El campo Tipo es obligatorio" });
        }
        
        const tipoExistente = await TipoServicio.findOne({
            where: {
                Tipo: { [Op.like]: Tipo },
                ID: { [Op.ne]: id }
            }
        });
        
        if (tipoExistente) {
            return res.status(409).json({ message: "Ya existe otro tipo de servicio con ese nombre" });
        }
        
        await tipoServicio.update({ Tipo });
        
        res.json({
            message: "Tipo de servicio actualizado correctamente",
            tipoServicio
        });
    } catch (error) {
        console.error("❌ Error al actualizar tipo de servicio:", error);
        res.status(500).json({ message: "Error al actualizar tipo de servicio", error: process.env.NODE_ENV === 'development' ? error.message : undefined });
    }
};

// Eliminar un tipo de servicio
exports.deleteTipoServicio = async (req, res) => {
    try {
        const { id } = req.params;
        
        const tipoServicio = await TipoServicio.findByPk(id);
        
        if (!tipoServicio) {
            return res.status(404).json({ message: "Tipo de servicio no encontrado" });
        }
        
        const clientesConTipo = await Cliente.count({
            where: { TipoServicioID: id }
        });
        
        if (clientesConTipo > 0) {
            return res.status(409).json({
                message: `No se puede eliminar el tipo de servicio porque está siendo utilizado por ${clientesConTipo} clientes`,
                clientesAsociados: clientesConTipo
            });
        }
        
        await tipoServicio.destroy();
        
        res.json({ message: "Tipo de servicio eliminado correctamente" });
    } catch (error) {
        console.error("❌ Error al eliminar tipo de servicio:", error);
        res.status(500).json({ message: "Error al eliminar tipo de servicio", error: process.env.NODE_ENV === 'development' ? error.message : undefined });
    }
};  
