-- =====================================================================
-- Migración: ciclo de cobro con plazo de 35 días, convenios y rendimiento
-- Fecha: 2026-12-07
-- Base:  u196367747_VozIpCompany (MariaDB 12.x)
--
-- Regla de negocio:
--   * Cada cliente tiene un "día de corte" (por defecto, el día de su
--     instalación). El periodo de un mes empieza ese día.
--   * El cliente tiene `dias_plazo_pago` días (35 por defecto) contando el
--     día de inicio como día 1. Ej: instalado el 1 de enero -> el mes de
--     ENERO se puede pagar hasta el 4 de febrero (día 35). Desde el día 36
--     el mes queda vencido: el cliente aparece en morosos / se debe cortar.
--   * Los estados con `genera_cobro = 0` (convenio, retirado, suspendido,
--     inactivo, retirar equipos) no aparecen para cobrar.
--   * Los estados con `exento_pago = 1` (convenio) no pueden registrar pagos.
--
-- Todo es aditivo (columnas e índices nuevos); no borra ni cambia datos
-- existentes. Ver la sección ROLLBACK al final.
-- =====================================================================

-- ---------- 1. Clientes: ciclo de cobro ----------
ALTER TABLE clientes
  ADD COLUMN IF NOT EXISTS dia_corte TINYINT UNSIGNED NULL
      COMMENT 'Día del mes en que inicia el periodo de cobro (1-31). Por defecto el día de instalación'
      AFTER FechaInstalacion,
  ADD COLUMN IF NOT EXISTS dias_plazo_pago SMALLINT UNSIGNED NOT NULL DEFAULT 35
      COMMENT 'Días para pagar cada periodo, contando el día de inicio como día 1'
      AFTER dia_corte,
  ADD COLUMN IF NOT EXISTS fecha_inicio_cobro DATE NULL
      COMMENT 'Desde cuándo se cobra (si no hay pagos). NULL = fecha de instalación'
      AFTER dias_plazo_pago;

UPDATE clientes
   SET dia_corte = DAY(FechaInstalacion)
 WHERE dia_corte IS NULL AND FechaInstalacion IS NOT NULL;

-- Mantiene la regla que ya usaba el sistema: la deuda se cuenta desde 2024
UPDATE clientes
   SET fecha_inicio_cobro = GREATEST(FechaInstalacion, '2024-01-01')
 WHERE fecha_inicio_cobro IS NULL AND FechaInstalacion IS NOT NULL;

-- ---------- 2. Estados: quién se cobra y quién no ----------
ALTER TABLE Estados
  ADD COLUMN IF NOT EXISTS genera_cobro TINYINT(1) NOT NULL DEFAULT 0
      COMMENT '1 = los clientes en este estado deben pagar mensualmente',
  ADD COLUMN IF NOT EXISTS exento_pago TINYINT(1) NOT NULL DEFAULT 0
      COMMENT '1 = no paga (convenio): no se le pueden registrar pagos';

UPDATE Estados SET genera_cobro = 1 WHERE LOWER(TRIM(Estado)) = 'activo';
UPDATE Estados SET exento_pago  = 1 WHERE LOWER(TRIM(Estado)) = 'convenio';

-- ---------- 3. Pagos: periodo numérico e índices ----------
-- Columna calculada a partir de Mes (1..12; 0 si el texto no es un mes válido)
ALTER TABLE pagos
  ADD COLUMN IF NOT EXISTS periodo_mes TINYINT UNSIGNED
      AS (FIELD(UPPER(TRIM(Mes)),
                'ENERO','FEBRERO','MARZO','ABRIL','MAYO','JUNIO',
                'JULIO','AGOSTO','SEPTIEMBRE','OCTUBRE','NOVIEMBRE','DICIEMBRE')) STORED
      COMMENT 'Número de mes calculado desde Mes';

-- Búsqueda de pagos de un cliente y validación de mes duplicado
CREATE INDEX IF NOT EXISTS idx_pagos_cliente_periodo ON pagos (ClienteID, Ano, periodo_mes);
-- Reportes de ingresos por año/mes
CREATE INDEX IF NOT EXISTS idx_pagos_ano_mes ON pagos (Ano, periodo_mes);
-- Búsqueda / verificación de clientes por cédula
CREATE INDEX IF NOT EXISTS idx_clientes_cedula ON clientes (Cedula);

-- ---------- 4. (PENDIENTE) Bloqueo definitivo de meses duplicados ----------
-- Solo se puede crear cuando no existan pagos duplicados (cliente + mes + año).
-- Hoy hay 32 casos. Revisarlos con:
--   SELECT ClienteID, Mes, Ano, COUNT(*) n, GROUP_CONCAT(ID) ids
--     FROM pagos GROUP BY ClienteID, periodo_mes, Ano HAVING n > 1;
-- y luego:
--   ALTER TABLE pagos ADD UNIQUE KEY uq_pago_cliente_periodo (ClienteID, Ano, periodo_mes);

-- =====================================================================
-- ROLLBACK
-- =====================================================================
-- DROP INDEX idx_pagos_cliente_periodo ON pagos;
-- DROP INDEX idx_pagos_ano_mes ON pagos;
-- DROP INDEX idx_clientes_cedula ON clientes;
-- ALTER TABLE pagos    DROP COLUMN periodo_mes;
-- ALTER TABLE Estados  DROP COLUMN genera_cobro, DROP COLUMN exento_pago;
-- ALTER TABLE clientes DROP COLUMN dia_corte, DROP COLUMN dias_plazo_pago, DROP COLUMN fecha_inicio_cobro;
