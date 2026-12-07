require('dotenv').config();
const { Sequelize } = require('sequelize');

const sequelize = new Sequelize(
    process.env.DB_NAME,
    process.env.DB_USER,
    process.env.DB_PASSWORD,
    {
        host: process.env.DB_HOST,
        port: Number(process.env.DB_PORT) || 3306,
        dialect: 'mysql',
        // Registrar cada SQL solo si se pide explícitamente (DB_LOGGING=true)
        logging: process.env.DB_LOGGING === 'true' ? console.log : false,
        dialectOptions: {
            connectTimeout: 20000,
            // Devuelve DECIMAL como texto exacto (se convierte en el código)
            decimalNumbers: false
        },
        pool: {
            max: 10,
            min: 0,
            acquire: 30000,
            idle: 10000
        }
    }
);

module.exports = sequelize;
