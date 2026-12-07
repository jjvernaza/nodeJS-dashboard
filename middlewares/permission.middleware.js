/**
 * Middleware para verificar si el usuario tiene al menos uno de los permisos indicados
 * @param {string|string[]} requiredPermissions - Permiso(s) requerido(s)
 */
function checkPermission(requiredPermissions) {
    const permisos = Array.isArray(requiredPermissions) ? requiredPermissions : [requiredPermissions];
    return (req, res, next) => {
        const userPermissions = req.user?.permisos || [];
        if (!permisos.some(p => userPermissions.includes(p))) {
            // No se devuelve la lista de permisos del usuario para no exponer la configuración
            return res.status(403).json({
                message: 'No tienes permisos suficientes para realizar esta acción',
                permisosRequeridos: permisos
            });
        }
        next();
    };
}

/**
 * Middleware para verificar si el usuario tiene TODOS los permisos especificados
 */
function checkAllPermissions(requiredPermissions) {
    return (req, res, next) => {
        const userPermissions = req.user?.permisos || [];
        if (!requiredPermissions.every(p => userPermissions.includes(p))) {
            return res.status(403).json({
                message: 'No tienes todos los permisos necesarios para realizar esta acción',
                permisosRequeridos: requiredPermissions
            });
        }
        next();
    };
}

/**
 * Middleware para verificar si el usuario es administrador o gerente
 */
function isAdmin(req, res, next) {
    const userRole = req.user?.funcion || req.user?.Funcion;
    if (!['Administrador', 'Gerente', 'Admin'].includes(userRole)) {
        return res.status(403).json({ message: 'Esta acción requiere permisos de administrador' });
    }
    next();
}

module.exports = {
    checkPermission,
    checkAllPermissions,
    isAdmin
};
