-- =====================================================================
-- Parametrización: valores de cobro y datos de empresa editables desde el panel
-- Solo agrega una tabla, filas y permisos. No modifica datos existentes.
-- =====================================================================

CREATE TABLE IF NOT EXISTS parametros (
  clave VARCHAR(60) NOT NULL PRIMARY KEY,
  valor VARCHAR(255) NOT NULL,
  descripcion VARCHAR(255) NULL,
  actualizado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO parametros (clave, valor, descripcion) VALUES
('cobro.dias_plazo_pago',   '35',          'Días de plazo para pagar cada mes (clientes nuevos y sin plazo propio)'),
('cobro.fecha_inicio_minima','2024-01-01', 'No se cobran meses anteriores a esta fecha'),
('cobro.meses_para_corte',  '2',           'Meses vencidos a partir de los cuales el cliente queda para corte'),
('empresa.nombre',          'Voz IP Company',            'Nombre en facturas'),
('empresa.razon_social',    'Voz IP Company SAS',        'Titular de la cuenta para pagos'),
('empresa.nit',             '900505805-5',               'NIT en facturas'),
('empresa.email',           'proyectos@voipbx.co',       'Correo en facturas'),
('empresa.celular',         '3180638757',                'Celular en facturas'),
('empresa.slogan',          'Conéctate a la máxima velocidad', 'Frase en facturas');

-- Permisos nuevos
INSERT INTO permisos (nombre, descripcion)
SELECT 'parametros.leer', 'Ver la parametrización de cobro y empresa'
WHERE NOT EXISTS (SELECT 1 FROM permisos WHERE nombre = 'parametros.leer');

INSERT INTO permisos (nombre, descripcion)
SELECT 'parametros.editar', 'Editar la parametrización de cobro, estados y día de corte'
WHERE NOT EXISTS (SELECT 1 FROM permisos WHERE nombre = 'parametros.editar');

-- Se asignan a quienes ya administran permisos (administradores)
INSERT INTO usuario_permiso (usuario_id, permiso_id, fecha_asignacion)
SELECT DISTINCT up.usuario_id, p.id, NOW()
FROM usuario_permiso up
JOIN permisos admin ON admin.id = up.permiso_id AND admin.nombre = 'usuarios.asignar_permisos'
JOIN permisos p ON p.nombre IN ('parametros.leer', 'parametros.editar')
WHERE NOT EXISTS (
  SELECT 1 FROM usuario_permiso x WHERE x.usuario_id = up.usuario_id AND x.permiso_id = p.id
);

-- ROLLBACK
-- DELETE up FROM usuario_permiso up JOIN permisos p ON p.id = up.permiso_id WHERE p.nombre IN ('parametros.leer','parametros.editar');
-- DELETE FROM permisos WHERE nombre IN ('parametros.leer','parametros.editar');
-- DROP TABLE parametros;
