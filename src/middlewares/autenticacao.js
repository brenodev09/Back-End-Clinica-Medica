import jwt from "jsonwebtoken";
import db from "../database.js";

export async function autenticarToken(req, res, next) {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
        return res.status(401).json({ erro: "Token não informado" });
    }

    let usuario;
    try {
        usuario = jwt.verify(authHeader.split(" ")[1], process.env.JWT_SECRET);
    } catch {
        return res.status(401).json({ erro: "Token inválido" });
    }

    if (usuario.tipo === "paciente") {
        // O token pode ter sido emitido antes de a conta ser desativada.
        try {
            const [[cadastro]] = await db.execute(
                "SELECT ativo FROM usuarios WHERE id = ? AND tipo = 'paciente'",
                [usuario.id]
            );
            if (!cadastro?.ativo) {
                return res.status(403).json({ erro: "Sua conta está desativada. Entre em contato com a clínica." });
            }
        } catch (error) {
            console.error("Erro ao verificar a conta do paciente:", error.code ?? error.name);
            return res.status(500).json({ erro: "Não foi possível verificar a conta." });
        }
    }

    req.usuario = usuario;
    next();
}
