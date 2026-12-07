const { Sequelize, DataTypes } = require('sequelize'); 
const sequelize = require('../config/db.config');  

const Estado = require('./estado.model'); 
const TipoServicio = require('./service_type.model');
// Nuevas relaciones
const Plan = require('./plan_mb.model');
const Sector = require('./sector.model');
const Tarifa = require('./tarifa.model');

const Cliente = sequelize.define('Cliente', {     
    ID: {         
        type: DataTypes.INTEGER,         
        primaryKey: true,         
        autoIncrement: true,     
    },     
    NombreCliente: DataTypes.STRING,
    ApellidoCliente: DataTypes.STRING,
    plan_mb_id: {  // Nueva relación
        type: DataTypes.INTEGER,
        references: {
            model: 'plan_mb',
            key: 'id'
        }
    },
    FechaInstalacion: DataTypes.DATEONLY,
    // Día del mes en que inicia cada periodo de cobro (por defecto el día de instalación)
    dia_corte: {
        type: DataTypes.TINYINT.UNSIGNED,
        allowNull: true,
        validate: { min: 1, max: 31 }
    },
    // Días para pagar cada periodo, contando el día de inicio como día 1
    dias_plazo_pago: {
        type: DataTypes.SMALLINT.UNSIGNED,
        allowNull: false,
        defaultValue: 35,
        validate: { min: 1, max: 120 }
    },
    // Desde cuándo se cobra cuando el cliente no tiene pagos (NULL = fecha de instalación)
    fecha_inicio_cobro: {
        type: DataTypes.DATEONLY,
        allowNull: true
    },
    TipoServicioID: {         
        type: DataTypes.INTEGER,         
        references: {             
            model: 'tipo_servicio',             
            key: 'ID'         
        }     
    },
    tarifa_id: {  // Nueva relación
        type: DataTypes.INTEGER,
        references: {
            model: 'tarifa',
            key: 'id'
        }
    },
    sector_id: {  // Nueva relación
        type: DataTypes.INTEGER,
        references: {
            model: 'sector',
            key: 'id'
        }
    },
    IPAddress: DataTypes.STRING,     
    Telefono: DataTypes.STRING,     
    Ubicacion: DataTypes.STRING,     
    Cedula: DataTypes.STRING,
    EstadoID: {         
        type: DataTypes.INTEGER,         
        references: {             
            model: 'Estados',             
            key: 'ID'         
        }     
    } 
}, {     
    tableName: 'clientes',     
    timestamps: false 
});  

// Relaciones corregidas y nuevas
Cliente.belongsTo(Estado, { foreignKey: 'EstadoID', as: 'estado' }); 
Cliente.belongsTo(TipoServicio, { foreignKey: 'TipoServicioID', as: 'tipoServicio' });
// Nuevas relaciones
Cliente.belongsTo(Plan, { foreignKey: 'plan_mb_id', as: 'plan' });
Cliente.belongsTo(Sector, { foreignKey: 'sector_id', as: 'sector' });
Cliente.belongsTo(Tarifa, { foreignKey: 'tarifa_id', as: 'tarifa' });

module.exports = Cliente;