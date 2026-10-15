
export function apenasAdmin(req, res, next) {
    if (!req.usuario) {
        return res.status(401).json({
            erro: "Usuário não autenticado"
        });
    }

    if (req.usuario.tipo !== "admin") {
        return res.status(403).json({
            erro: "Acesso permitido somente para administradores"
        });
    }

    next();
}

export function apenasDonoOuAdmin(req, res, next) {
    if (!req.usuario) {
        return res.status(401).json({
            erro: "Usuário não autenticado"
        });
    }

    const ehDono =
        String(req.usuario.id) === String(req.params.id);

    const ehAdmin = req.usuario.tipo === "admin";

    if (!ehDono && !ehAdmin) {
        return res.status(403).json({
            erro: "Você não tem permissão para acessar este recurso"
        });
    }

    next();
}

export function apenasMedico(req, res, next) {
    if (!req.usuario) {
        return res.status(401).json({
            erro: "Usuário não autenticado"
        });
    }

    if (req.usuario.tipo !== "medico") {
        return res.status(403).json({
            erro: "Acesso permitido somente para médicos"
        });
    }

    next();
}
